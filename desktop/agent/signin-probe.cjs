// SPDX-License-Identifier: AGPL-3.0-only
// GH2: is a provider's sign-in page still waiting for the PERSON? The sign-in safety net (cloud-auth.cjs) may reload the authorize step only when the page is finished with them. This one fixed function runs in the
// sign-in tab, in an isolated world (its own globals: the page cannot see, call or change it; the DOM is shared and read only), and answers three facts, nothing else:
//   needsPerson  true when the page still shows something the person must fill or press to finish signing in (structural, no names, no paths):
//                 - a visible, enabled password field, or a one-time-code field (autocomplete one-time-code), or a short numeric code field (numeric input mode or digit pattern, at most 10 characters);
//                 - a visible, enabled text / e-mail / phone / number field inside a POST form that has a visible, enabled submit control (a "confirm your recovery e-mail" step). A search box does not count:
//                   a GET form, type=search, role=search, and a text area never count, so a provider's home page with a search field in its header is finished with the person;
//                 - a visible cross-origin frame of real size (a hosted code, device or challenge step we cannot look into);
//                 - GH3: the document is hidden (another tab is in front) or does not have focus (the window is in the background, or an operating-system dialog has it: a security key or passkey prompt, which shows no
//                   field and gets no input in the page). Only focus and visibility are read; nothing is hooked in the page's world.
//   quietMs      how long since the person last typed, clicked, touched or scrolled in this tab (a real input only: a script's synthetic event is ignored; the clock starts when the probe first runs).
//   ready        the document finished loading.
// No page text, no address and no field value is read or returned; never an input's value. The listeners only store one timestamp in the isolated world.
// Visible = shown, not hidden, not zero-sized (Element.checkVisibility where the engine has it). A page that hides a fake field can at worst keep the net from acting: the sign-in card's sentence then appears
// after a longer wait (cloud-auth.cjs).

/** Runs INSIDE the tab (its source is sent as text), and directly in tests with a fake `document` / `isVisible` / `now` / `trusted`. Self-contained: no closure variables. */
function probe(inject) {
  const o = inject || {};
  const doc = o.document || document;
  const win = o.win || (typeof window !== 'undefined' ? window : {});
  const now = o.now || Date.now;
  const trusted = o.trusted || (e => e.isTrusted === true);
  const KEY = '__aciraSignInQuiet';
  let quiet = win[KEY];
  if (!quiet) {
    quiet = win[KEY] = { last: now() };
    const mark = e => { if (trusted(e)) quiet.last = now(); };
    for (const type of ['keydown', 'pointerdown', 'mousedown', 'touchstart', 'wheel', 'input', 'paste']) {
      try { doc.addEventListener(type, mark, true); } catch (e) { /* a document that refuses listeners: quietMs then only counts from the first probe */ }
    }
  }
  const shown = el => {
    try {
      if (o.isVisible) return Boolean(o.isVisible(el));
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      if (!el.getClientRects().length) return false;
      const b = el.getBoundingClientRect();
      return b.width > 0 && b.height > 0;
    } catch (e) { return false; }
  };
  const usable = el => shown(el) && !el.disabled && !el.readOnly && !el.hasAttribute('inert') && el.getAttribute('aria-hidden') !== 'true';
  const attr = (el, n) => String(el.getAttribute(n) || '').toLowerCase();
  const TEXT = /^(?:|text|email|tel|number|url)$/;
  // GH3: a hidden document, or one that does not have focus, is waiting for the person somewhere else (another tab, an operating-system dialog).
  const seen = o.visibilityState || doc.visibilityState;
  const focused = typeof o.hasFocus === 'function' ? o.hasFocus() : typeof doc.hasFocus === 'function' ? doc.hasFocus() : true;
  let needsPerson = seen !== 'visible' || !focused;
  const inputs = needsPerson ? [] : Array.from(doc.querySelectorAll('input'));
  for (const el of inputs) {
    const type = attr(el, 'type');
    if (type === 'hidden' || !usable(el)) continue;
    const max = Number(el.getAttribute('maxlength'));
    const short = Number.isFinite(max) && max >= 1 && max <= 10;
    if (type === 'password' || /\bone-time-code\b/.test(attr(el, 'autocomplete'))) { needsPerson = true; break; }
    if (short && (attr(el, 'inputmode') === 'numeric' || /^\^?(?:\\d|\[0-9\])/.test(attr(el, 'pattern')) || type === 'number' || type === 'tel')) { needsPerson = true; break; }
  }
  if (!needsPerson) {
    for (const form of Array.from(doc.querySelectorAll('form'))) {
      if (String(form.method || '').toLowerCase() !== 'post' || attr(form, 'role') === 'search' || !shown(form)) continue;
      const submit = Array.from(form.querySelectorAll('button, input[type="submit"], input[type="image"]')).some(b => usable(b) && (b.tagName !== 'BUTTON' || (attr(b, 'type') || 'submit') === 'submit'));
      if (!submit) continue;
      if (Array.from(form.querySelectorAll('input')).some(el => TEXT.test(attr(el, 'type')) && attr(el, 'role') !== 'search' && usable(el))) { needsPerson = true; break; }
    }
  }
  if (!needsPerson) {
    const here = o.origin || (doc.location && doc.location.origin) || '';
    for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
      let there = '';
      try { there = new URL(frame.src, doc.baseURI || 'about:blank').origin; } catch (e) { there = ''; }
      if (!there || there === 'null' || there === here) continue;
      let big = true;
      try { const r = frame.getBoundingClientRect(); big = r.width >= 150 && r.height >= 100; } catch (e) { big = true; }
      if (big && usable(frame)) { needsPerson = true; break; }
    }
  }
  return { needsPerson, quietMs: Math.max(0, now() - quiet.last), ready: doc.readyState === 'complete' };
}

/** The text run in the tab. */
const PROBE_SOURCE = `(${probe.toString()})()`;
/** Electron isolated-world number (0 = the page, 999 = contextIsolation, 1196 = glow luminance, 1999 = clipboard guard). */
const PROBE_WORLD = 2113;

/** Whatever came back, as the three facts: unknown shapes mean "still needs the person" (fail closed). */
function readAnswer(value) {
  if (!value || typeof value !== 'object') return null;
  const quietMs = typeof value.quietMs === 'number' && Number.isFinite(value.quietMs) && value.quietMs >= 0 ? Math.min(value.quietMs, 24 * 3_600_000) : 0;
  return { needsPerson: value.needsPerson !== false, quietMs, ready: value.ready === true };
}

module.exports = { probe, PROBE_SOURCE, PROBE_WORLD, readAnswer };
