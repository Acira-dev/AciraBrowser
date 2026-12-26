// SPDX-License-Identifier: AGPL-3.0-only
// The page side of "Teach by showing": a passive recorder injected into an ISOLATED world (its own JS globals: the page
// cannot see it, call it or forge its messages; the binding it reports through exists only in that world).
//
// What it does: listens (capture phase, passive) for the user's own trusted input events and reports small descriptions:
// clicks with the role and accessible name of the target, typed fields with their label, selects, checkbox/radio toggles,
// file choices (no file names), Enter/submit. What it NEVER does: change the page, call preventDefault, read the value of a
// password / card / one-time-code field (or any field it cannot rule out: it errs towards "sensitive"), record mouse
// coordinates, scrolling, hovering, or events the page itself generated (`isTrusted` must be true).
//
// Field classification mirrors `src/cdp/target-facts.ts` `classifyField` (a parity test compares them); Node re-classifies
// every field it receives and drops the value if the page script missed one.

const SCRIPT_BODY = String.raw`function (CFG) {
  'use strict';
  var NON_TEXT = {};
  ['button','submit','reset','image','checkbox','radio','file','range','color','hidden'].forEach(function (t) { NON_TEXT[t] = 1; });
  function set(a) { var o = {}; for (var i = 0; i < a.length; i++) o[a[i]] = 1; return o; }
  var CRED_AC = set(['current-password', 'new-password', 'one-time-code']);
  var CRED_TOK = set(['password', 'passwd', 'pwd', 'passcode', 'passphrase', 'otp', 'totp', '2fa', 'mfa', 'pin', 'ssn', 'secret']);
  var OTP_TOK = set(['otp', 'totp', 'hotp', '2fa', 'mfa', 'tfa', 'authenticator']);
  var CODE_COMP = set(['verification', 'verify', 'security', 'auth', 'authentication', 'sms', 'login', 'confirmation', 'confirm', 'onetime', 'one', 'time', 'passcode', 'twostep', 'token']);
  var PAY_STRONG = set(['cardnumber', 'ccnumber', 'ccnum', 'ccname', 'cvv', 'cvc', 'cvn', 'csc', 'cvv2', 'cvc2', 'iban', 'creditcard', 'debitcard', 'cardholder', 'expiry']);
  var CARD_COMP = set(['number', 'num', 'no', 'cvv', 'cvc', 'csc', 'exp', 'expiry', 'expiration', 'security', 'holder', 'name', 'month', 'year']);
  var CC_COMP = set(['number', 'num', 'exp', 'expiry', 'month', 'year', 'cvv', 'cvc', 'csc', 'name', 'type']);

  function tokenize(parts) {
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p) continue;
      var spaced = String(p).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
      var pieces = spaced.split(/[^a-z0-9]+/);
      for (var j = 0; j < pieces.length; j++) if (pieces[j]) out.push(pieces[j]);
    }
    return out;
  }
  function anyIn(tokens, s) { for (var i = 0; i < tokens.length; i++) if (s[tokens[i]]) return true; return false; }
  function has(tokens, t) { return tokens.indexOf(t) >= 0; }

  // Returns {credential, payment, otp}. Errs towards true.
  function classify(info) {
    var isTextEntry = (info.tag === 'input' && !NON_TEXT[info.type]) || info.tag === 'textarea' || !!info.isEditable ||
      info.roleAttr === 'textbox' || info.roleAttr === 'combobox' || info.roleAttr === 'spinbutton';
    var ac = String(info.autocomplete || '').split(/\s+/).filter(Boolean);
    var ccAc = ac.some(function (t) { return t.indexOf('cc-') === 0; });
    var credAc = ac.some(function (t) { return !!CRED_AC[t]; });
    var isPasswordType = info.tag === 'input' && info.type === 'password';
    var tokens = tokenize([info.id, info.name, info.placeholder, info.ariaLabel, info.labelsText]);
    var otp = ac.indexOf('one-time-code') >= 0;
    var cred = isPasswordType || credAc;
    var pay = ccAc;
    if (isTextEntry) {
      if (anyIn(tokens, CRED_TOK)) cred = true;
      if (anyIn(tokens, OTP_TOK)) otp = true;
      if (has(tokens, 'code') && anyIn(tokens, CODE_COMP)) otp = true;
      if (has(tokens, 'social') && has(tokens, 'security')) cred = true;
      if (has(tokens, 'security') && has(tokens, 'code') && !anyIn(tokens, OTP_TOK)) otp = ac.indexOf('one-time-code') >= 0;
      if (anyIn(tokens, PAY_STRONG)) pay = true;
      if (has(tokens, 'card') && anyIn(tokens, CARD_COMP)) pay = true;
      if (has(tokens, 'cc') && anyIn(tokens, CC_COMP)) pay = true;
      if (has(tokens, 'security') && has(tokens, 'code')) pay = true;
      if (has(tokens, 'exp') && (has(tokens, 'date') || has(tokens, 'mm') || has(tokens, 'yy') || has(tokens, 'month') || has(tokens, 'year'))) pay = true;
    }
    if (otp) cred = true;
    return { credential: cred, payment: pay, otp: otp };
  }

  if (typeof document === 'undefined') {
    // Not a page (the unit-test sandbox): expose the pure functions only.
    if (CFG.expose) { globalThis.__aciraTeachTest = { classify: classify, tokenize: tokenize }; }
    return;
  }
  var send = globalThis[CFG.binding];
  if (typeof send !== 'function') return;
  if (globalThis.__aciraTeachOff) return;

  var count = 0, windowStart = Date.now(), submitClickAt = 0, enterAt = 0;
  // Acira's own on-page UI (the recording indicator and its Stop button, the working pill) marks its host element with
  // data-acira-overlay: a click on it is the person talking to Acira, never a step of the task. composedPath() covers open and
  // closed shadow roots (a closed root shows up as its host), and closest() covers plain DOM.
  function inOverlay(e) {
    try {
      var p = e.composedPath && e.composedPath();
      if (p) for (var i = 0; i < p.length; i++) { var n = p[i]; if (n && n.nodeType === 1 && n.hasAttribute && n.hasAttribute('data-acira-overlay')) return true; }
      var t = e.target;
      if (t && t.nodeType !== 1) t = t.parentElement;
      return !!(t && t.closest && t.closest('[data-acira-overlay]'));
    } catch (x) { return false; }
  }
  function trusted(e) { return e && (e.isTrusted === true || CFG.trustSynthetic === true) && !inOverlay(e); }
  function clip(s, n) {
    s = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) : s;
  }
  function attr(el, n) { try { return el.getAttribute(n) || ''; } catch (e) { return ''; } }
  function safeUrl(u) {
    try { var x = new URL(u, location.href); return (x.protocol === 'http:' || x.protocol === 'https:') ? x.origin + x.pathname : ''; } catch (e) { return ''; }
  }
  function emit(o) {
    try {
      var now = Date.now();
      if (now - windowStart > 60000) { windowStart = now; count = 0; }
      if (++count > CFG.maxPerMinute) return;
      o.url = safeUrl(location.href);
      var s = JSON.stringify(o);
      if (s.length > 4000) return;
      send(s);
    } catch (e) { /* never break the page */ }
  }
  function targetOf(e) {
    var p = null;
    try { p = e.composedPath && e.composedPath(); } catch (x) { /* ignore */ }
    var t = (p && p[0]) || e.target;
    return t && t.nodeType === 1 ? t : (t && t.parentElement) || null;
  }
  function labelsOf(el) {
    var t = '';
    try { if (el.labels && el.labels.length) for (var i = 0; i < el.labels.length; i++) t += ' ' + (el.labels[i].textContent || ''); } catch (e) { /* ignore */ }
    var lb = attr(el, 'aria-labelledby');
    if (lb) lb.split(/\s+/).forEach(function (id) { var n = el.ownerDocument.getElementById(id); if (n) t += ' ' + (n.textContent || ''); });
    return clip(t, 120);
  }
  function nameOf(el) {
    var n = attr(el, 'aria-label');
    if (n) return clip(n, 80);
    n = labelsOf(el);
    if (n) return clip(n, 80);
    var tag = el.tagName.toLowerCase(), type = attr(el, 'type').toLowerCase();
    if (tag === 'input' && (type === 'submit' || type === 'button' || type === 'reset' || type === 'image')) return clip(attr(el, 'value') || attr(el, 'alt') || attr(el, 'title') || type, 80);
    if (tag === 'img') return clip(attr(el, 'alt'), 80);
    var txt = clip(el.innerText || el.textContent || '', 80);
    if (txt) return txt;
    return clip(attr(el, 'title') || attr(el, 'placeholder') || attr(el, 'name') || attr(el, 'id'), 80);
  }
  function roleOf(el) {
    var r = attr(el, 'role');
    if (r) return r.split(/\s+/)[0];
    var tag = el.tagName.toLowerCase(), type = attr(el, 'type').toLowerCase();
    switch (tag) {
      case 'a': return attr(el, 'href') ? 'link' : 'generic';
      case 'button': case 'summary': return 'button';
      case 'select': return 'combobox';
      case 'textarea': return 'textbox';
      case 'input':
        if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') return 'button';
        if (type === 'checkbox') return 'checkbox';
        if (type === 'radio') return 'radio';
        if (type === 'range') return 'slider';
        if (type === 'search') return 'searchbox';
        return 'textbox';
      default: return tag;
    }
  }
  function describeField(el) {
    var tag = el.tagName.toLowerCase();
    var editable = !!el.isContentEditable && tag !== 'input' && tag !== 'textarea';
    return {
      tag: editable ? 'div' : tag, type: attr(el, 'type').toLowerCase(), role: editable ? 'textbox' : roleOf(el), label: nameOf(el),
      autocomplete: attr(el, 'autocomplete').toLowerCase(), id: clip(attr(el, 'id'), 60), name: clip(attr(el, 'name'), 60),
      placeholder: clip(attr(el, 'placeholder') || attr(el, 'data-placeholder'), 80), ariaLabel: clip(attr(el, 'aria-label'), 80),
      labelsText: labelsOf(el), isEditable: editable
    };
  }
  function classifyEl(el) {
    var f = describeField(el);
    return { f: f, c: classify({ tag: f.tag, type: f.type, autocomplete: f.autocomplete, id: f.id, name: f.name, placeholder: f.placeholder, ariaLabel: f.ariaLabel, labelsText: f.labelsText, roleAttr: attr(el, 'role'), isEditable: f.isEditable }) };
  }
  var ACT = 'a[href],button,input,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="checkbox"],[role="radio"],[role="switch"],[role="option"],[role="treeitem"]';
  function actionableOf(t) {
    var el = t.closest ? t.closest(ACT + ',label') : null;
    if (!el) return null;
    if (el.tagName === 'LABEL') return el.control || null;
    return el;
  }
  function position(el, role, name) {
    var nth = 0, of = 0;
    try {
      var all = document.querySelectorAll(ACT);
      var limit = Math.min(all.length, 600);
      for (var i = 0; i < limit; i++) {
        var o = all[i];
        if (roleOf(o) !== role || nameOf(o) !== name) continue;
        of++;
        if (o === el) nth = of;
      }
    } catch (e) { /* ignore */ }
    return of > 1 ? { nth: nth || 1, of: of } : {};
  }

  function onClick(e) {
    try {
      if (!trusted(e)) return;
      var t = targetOf(e); if (!t) return;
      var el = actionableOf(t); if (!el) return;
      var tag = el.tagName.toLowerCase(), type = attr(el, 'type').toLowerCase();
      if (tag === 'input' && !NON_TEXT[type]) return;
      if (tag === 'input' && type === 'file') return;
      var role = roleOf(el), name = nameOf(el);
      var isCheck = (tag === 'input' && (type === 'checkbox' || type === 'radio')) || role === 'checkbox' || role === 'radio' || role === 'switch';
      var form = null; try { form = el.form || (el.closest ? el.closest('form') : null); } catch (x) { /* ignore */ }
      var submits = false;
      if (form) {
        if (tag === 'button') submits = (attr(el, 'type') || 'submit').toLowerCase() === 'submit';
        else if (tag === 'input' && (type === 'submit' || type === 'image')) submits = true;
      }
      if (submits) submitClickAt = Date.now();
      var o = { k: isCheck ? 'check' : 'click', role: role, name: name, tag: tag, type: type, submits: submits };
      var pos = position(el, role, name); if (pos.nth) { o.nth = pos.nth; o.of = pos.of; }
      if (isCheck && tag === 'input') o.checked = !!el.checked;
      var a = el.closest ? el.closest('a[href]') : null; if (a) o.href = safeUrl(a.getAttribute('href'));
      if (form) { o.formAction = safeUrl(attr(form, 'action') || location.href); o.formMethod = (attr(form, 'method') || 'get').toLowerCase(); }
      emit(o);
    } catch (e2) { /* ignore */ }
  }
  function onChange(e) {
    try {
      if (!trusted(e)) return;
      var el = targetOf(e); if (!el) return;
      var tag = el.tagName.toLowerCase(), type = attr(el, 'type').toLowerCase();
      if (tag === 'select') {
        var opt = el.options && el.options[el.selectedIndex];
        emit({ k: 'select', field: describeField(el), option: opt ? clip(opt.label || opt.text, 80) : '' });
        return;
      }
      if (tag === 'input' && type === 'file') { emit({ k: 'upload', field: describeField(el) }); return; }
      if (tag !== 'input' && tag !== 'textarea') return;
      if (NON_TEXT[type]) return;
      var r = classifyEl(el);
      var o = { k: 'type', field: r.f };
      var sens = r.c.credential ? 'credential' : r.c.payment ? 'payment' : r.c.otp ? 'otp' : '';
      if (sens) o.sensitive = sens;
      else { var v = String(el.value == null ? '' : el.value); o.value = v.length > 500 ? v.slice(0, 500) : v; o.len = v.length; }
      emit(o);
    } catch (e2) { /* ignore */ }
  }
  var dirty = typeof WeakSet === 'function' ? new WeakSet() : null;
  function editableRoot(t) { var r = t; while (r.parentElement && r.parentElement.isContentEditable) r = r.parentElement; return r; }
  function onInput(e) {
    try {
      if (!trusted(e) || !dirty) return;
      var t = targetOf(e);
      if (t && t.isContentEditable && t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA') dirty.add(editableRoot(t));
    } catch (e2) { /* ignore */ }
  }
  function onFocusOut(e) {
    try {
      if (!dirty) return;
      var t = targetOf(e); if (!t || !t.isContentEditable) return;
      var root = editableRoot(t);
      if (!dirty.has(root)) return;
      dirty.delete(root);
      var r = classifyEl(root);
      var o = { k: 'type', field: r.f };
      var sens = r.c.credential ? 'credential' : r.c.payment ? 'payment' : r.c.otp ? 'otp' : '';
      if (sens) o.sensitive = sens;
      else { var v = String(root.innerText || ''); o.value = v.length > 500 ? v.slice(0, 500) : v; o.len = v.length; }
      emit(o);
    } catch (e2) { /* ignore */ }
  }
  function onKeyDown(e) {
    try {
      if (!trusted(e) || e.key !== 'Enter' || e.isComposing) return;
      var t = targetOf(e); if (!t) return;
      var tag = t.tagName.toLowerCase(), type = attr(t, 'type').toLowerCase();
      if (tag !== 'input' || NON_TEXT[type]) return;
      enterAt = Date.now();
      var inForm = false; try { inForm = !!(t.form || (t.closest && t.closest('form'))); } catch (x) { /* ignore */ }
      if (inForm) return; // the submit event records it
      var f = describeField(t);
      setTimeout(function () { emit({ k: 'press', key: 'Enter', field: f }); }, 0);
    } catch (e2) { /* ignore */ }
  }
  function onSubmit(e) {
    try {
      if (!trusted(e)) return;
      var now = Date.now();
      if (now - submitClickAt < 800) return; // the click that caused it was already recorded
      if (now - enterAt > 800) return; // not caused by the user pressing Enter
      var f = targetOf(e);
      var o = { k: 'submit', via: 'enter' };
      if (f && f.tagName === 'FORM') { o.formAction = safeUrl(attr(f, 'action') || location.href); o.formMethod = (attr(f, 'method') || 'get').toLowerCase(); }
      setTimeout(function () { emit(o); }, 0);
    } catch (e2) { /* ignore */ }
  }
  function sendTitle() { emit({ k: 'doc', title: clip(document.title, 80) }); }

  var opts = { capture: true, passive: true };
  document.addEventListener('click', onClick, opts);
  document.addEventListener('change', onChange, opts);
  document.addEventListener('input', onInput, opts);
  document.addEventListener('focusout', onFocusOut, opts);
  document.addEventListener('keydown', onKeyDown, opts);
  document.addEventListener('submit', onSubmit, opts);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sendTitle, { once: true }); else sendTitle();
  globalThis.__aciraTeachOff = function () {
    document.removeEventListener('click', onClick, opts);
    document.removeEventListener('change', onChange, opts);
    document.removeEventListener('input', onInput, opts);
    document.removeEventListener('focusout', onFocusOut, opts);
    document.removeEventListener('keydown', onKeyDown, opts);
    document.removeEventListener('submit', onSubmit, opts);
    try { delete globalThis.__aciraTeachOff; } catch (e) { globalThis.__aciraTeachOff = null; }
  };
}`

export interface PageScriptOptions {
  /** Name of the binding that exists only in the recorder's isolated world. */
  binding: string
  /** Events reported per minute at most (a runaway page cannot flood Node). */
  maxPerMinute?: number
  /** TESTS ONLY: accept events whose `isTrusted` is false (jsdom). Never set in production. */
  trustSynthetic?: boolean
  /** TESTS ONLY: expose `classify`/`tokenize` on globalThis when there is no `document` (a plain vm sandbox). */
  expose?: boolean
}

/** The injectable source: an IIFE with its config baked in. */
export function buildRecorderScript(o: PageScriptOptions): string {
  const cfg = { binding: o.binding, maxPerMinute: o.maxPerMinute ?? 600, trustSynthetic: o.trustSynthetic === true, expose: o.expose === true }
  return `(${SCRIPT_BODY})(${JSON.stringify(cfg)});`
}
