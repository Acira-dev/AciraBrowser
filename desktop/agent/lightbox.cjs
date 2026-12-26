'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 (founder, 17 Dec): the enlarged screenshot of an approval card (and the replay's full-size snapshot) opens in the middle of the BROWSER WINDOW, not inside the narrow panel.
//
// The agent's panel is one view as wide as the side panel; no CSS can make a view larger than itself, and growing it for a picture would reflow the panel under the person's eyes for the frames the
// resize takes. So the large view is a view of its own: a transparent page laid over the whole window above everything (the dimming is its own), drawn only while it is open and then thrown away.
//   - It holds a picture and a close button: nothing to answer, no script of the web's, no preload, no channel to the agent. It cannot reach the agent and the agent cannot be reached through it.
//   - The picture is the recording frame's own address (acira-agent://frames/<run>/<n>.jpg, parsed by protocol.cjs), shown through the panel's session, so a sealed frame stays answered only while it is waiting for the person.
//   - What the page tells main, it says in the console (`acira-lightbox:close`, `:ready`, `:gone`); main reads that and nothing else. Escape is read by main itself, before the page sees the key.
//   - It closes on Escape, its button or a click beside the picture; at once when the panel asks (a new question, the surface leaving); and when the window's tab changes or the panel's view is gone.
//   - Closing is never a click through: while it fades out (about 160 ms) it still covers the window, so a click lands on it and goes nowhere.
const protocol = require('./protocol.cjs');

const MARGIN = 40;       // css px kept free around the picture on every side (the close button sits in the corner)
const MAX_ALT = 300;
const OPEN_VARS = ['--raised', '--text-1', '--text-2', '--ip-line-2', '--ed-blue', '--shadow-dialog', '--shadow-popover-light'];
const SAFE_VALUE = /^[#a-zA-Z0-9(),.%\s/-]{1,400}$/; // a colour or a shadow as the panel's computed style gives it: no quote, semicolon, brace, backslash, url or at-rule can get through
const PAGE_HOLD_MS = 600; // longest wait for the page's own closing motion

/** The size a picture is drawn at: whole inside the room, its own proportions, never enlarged. (frameFit in the page; apps/agent-panel/src/approvals/lightboxFit.ts is the same rule.) */
function fit(natural, room) {
  const ok = [natural && natural.w, natural && natural.h, room && room.w, room && room.h].every(n => Number.isFinite(n) && n > 0);
  if (!ok) return null;
  const scale = Math.min(1, room.w / natural.w, room.h / natural.h);
  return { w: Math.round(natural.w * scale), h: Math.round(natural.h * scale) };
}

/** The highlight in percent of the drawn picture, or null when it does not fit the picture (never a guessed box). (Frame.tsx boxStyle is the same rule.) */
function boxPercent(box, natural) {
  if (!box || !natural || !(natural.w > 0) || !(natural.h > 0)) return null;
  const { x, y, width, height } = box;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  if (x < -2 || y < -2 || x + width > natural.w + 2 || y + height > natural.h + 2) return null;
  const pct = (n, d) => Math.max(0, Math.min(100, (n / d) * 100));
  return { left: pct(x, natural.w), top: pct(y, natural.h), width: pct(width, natural.w), height: pct(height, natural.h) };
}

/** What main accepts of the panel's request, or null. Every string is plain text; nothing is ever put into the page as markup. */
function clean(request) {
  if (!request || typeof request !== 'object') return null;
  const parsed = typeof request.url === 'string' ? protocol.parse(request.url) : null;
  if (!parsed || parsed.kind !== 'frames') return null;
  const url = `acira-agent://frames/${parsed.segments[0]}/${parsed.segments[1]}`;
  const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const rect = r => (r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null);
  const vars = {};
  if (request.vars && typeof request.vars === 'object') for (const name of OPEN_VARS) { const v = request.vars[name]; if (typeof v === 'string' && SAFE_VALUE.test(v) && !/url\s*\(|expression|@import/i.test(v)) vars[name] = v; }
  const b = request.box;
  const box = b && typeof b === 'object' && [b.x, b.y, b.width, b.height].every(Number.isFinite) ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
  return { url, alt: text(request.alt, MAX_ALT), label: text(request.label, 80) || 'Screenshot', closeLabel: text(request.closeLabel, 80) || 'Close', box, from: rect(request.from), dark: request.dark === true, reduced: request.reduced === true, vars };
}

// The page. Its script is a function of this file so the two rules above are the ones it runs (fit, boxPercent are put in by source).
function pageScript() {
  const q = s => document.querySelector(s);
  const say = word => { try { console.debug('acira-lightbox:' + word); } catch (e) { /* no console */ } };
  let cfg = null, closing = false;
  const scrim = q('#scrim'), body = q('#body'), inner = q('#inner'), img = q('#img'), mark = q('#mark'), shut = q('#shut');
  const layout = () => {
    if (!cfg || !img.naturalWidth) return;
    const natural = { w: img.naturalWidth, h: img.naturalHeight };
    const size = FIT(natural, { w: innerWidth - 2 * MARGIN, h: innerHeight - 2 * MARGIN });
    if (!size) return;
    inner.style.width = size.w + 'px'; inner.style.height = size.h + 'px';
    const p = BOX(cfg.box, natural);
    if (p) { mark.style.display = 'block'; mark.style.left = p.left + '%'; mark.style.top = p.top + '%'; mark.style.width = p.width + '%'; mark.style.height = p.height + '%'; } else mark.style.display = 'none';
  };
  const play = (dir, done) => {
    const instant = cfg.reduced || typeof body.animate !== 'function';
    const clear = 'rgba(0,0,0,0)', dim = 'rgba(0,0,0,.4)';
    if (instant) { scrim.style.background = dir === 'in' ? dim : clear; body.style.opacity = dir === 'in' ? '1' : '0'; if (done) done(); return; }
    const s = cfg.from, b = body.getBoundingClientRect();
    const travel = s && b.width > 0 && b.height > 0 ? 'translate(' + (s.x - b.left) + 'px,' + (s.y - b.top) + 'px) scale(' + (s.width / b.width) + ',' + (s.height / b.height) + ')' : 'scale(.96)';
    const ms = dir === 'in' ? 240 : 160, ease = dir === 'in' ? 'cubic-bezier(.2,0,0,1)' : 'cubic-bezier(.4,0,1,1)';
    body.style.transformOrigin = '0 0';
    const moves = dir === 'in' ? [{ transform: travel, opacity: 0 }, { transform: 'none', opacity: 1 }] : [{ transform: 'none', opacity: 1 }, { transform: travel, opacity: 0 }];
    const a = body.animate(moves, { duration: ms, easing: ease, fill: 'both' });
    scrim.animate(dir === 'in' ? [{ background: clear }, { background: dim }] : [{ background: dim }, { background: clear }], { duration: ms * .8, easing: 'cubic-bezier(.2,0,0,1)', fill: 'both' });
    a.onfinish = () => { if (done) done(); };
  };
  window.__open = c => {
    cfg = c;
    const root = document.documentElement.style;
    for (const k of Object.keys(c.vars)) root.setProperty(k, c.vars[k]);
    root.setProperty('--box-wash', c.dark ? '.18' : '.08');
    root.setProperty('--box-glow', c.dark ? '.09' : '.04');
    q('#dialog').setAttribute('aria-label', c.label);
    shut.setAttribute('aria-label', c.closeLabel);
    img.alt = c.alt;
    const start = () => { layout(); body.style.visibility = 'visible'; play('in'); shut.focus({ preventScroll: true }); say('ready'); };
    img.onload = start;
    img.onerror = () => say('failed');
    img.src = c.url;
    if (img.complete && img.naturalWidth) start();
  };
  window.__close = instant => {
    if (closing) return; closing = true;
    if (instant || !cfg) { say('gone'); return; }
    play('out', () => say('gone'));
  };
  addEventListener('resize', layout);
  scrim.addEventListener('click', () => say('close'));
  body.addEventListener('click', e => e.stopPropagation());
  shut.addEventListener('click', e => { e.stopPropagation(); say('close'); });
  addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); say('close'); } });
  addEventListener('contextmenu', e => e.preventDefault());
  addEventListener('dragstart', e => e.preventDefault());
}

function pageHtml() {
  const script = `(${pageScript.toString()})()`
    .replace(/\bFIT\(/g, '__fit(').replace(/\bBOX\(/g, '__box(').replace(/\bMARGIN\b/g, String(MARGIN));
  const lib = `const __fit=${fit.toString()};const __box=${boxPercent.toString()};`;
  const css = `
html,body{margin:0;height:100%;background:transparent;overflow:hidden;user-select:none;-webkit-user-select:none}
#scrim{position:fixed;inset:0;display:grid;place-items:center;background:rgba(0,0,0,0)}
#body{visibility:hidden;border-radius:8px;overflow:hidden;background:var(--raised,#fff);box-shadow:var(--shadow-dialog,var(--shadow-popover-light,0 8px 32px rgba(0,0,0,.28)))}
#inner{position:relative;display:block;line-height:0}
#img{display:block;width:100%;height:100%;object-fit:fill}
#mark{display:none;position:absolute;border-radius:4px;pointer-events:none;box-shadow:0 0 0 2px var(--ed-blue,#2563eb),0 0 0 6px color-mix(in srgb,var(--ed-blue,#2563eb) 28%,transparent),0 0 8px 6px rgba(0,0,0,var(--box-glow,.04)),0 0 0 100vmax rgba(0,0,0,var(--box-wash,.08))}
#shut{position:absolute;top:12px;right:12px;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:var(--raised,#fff);color:var(--text-2,#555);box-shadow:0 0 0 1px var(--ip-line-2,rgba(0,0,0,.14));cursor:default}
#shut:hover{color:var(--text-1,#111)}
#shut:focus-visible{outline:2px solid var(--ed-blue,#2563eb);outline-offset:2px}
@media (forced-colors:active){#body,#shut{border:1px solid CanvasText}}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src acira-agent:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><title>Acira</title><style>${css}</style></head><body>
<div id="scrim"><div id="dialog" role="dialog" aria-modal="true" aria-label=""><div id="body"><span id="inner"><img id="img" alt="" draggable="false"><span id="mark"></span></span></div></div>
<button id="shut" type="button" aria-label="Close"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div>
<script>${lib}${script}</script></body></html>`;
}

/**
 * createLightbox({electron, window, session, panelContents, log, onClosed})
 *   window():        the browser window to cover (BaseWindow / BrowserWindow) or null
 *   session():       the panel's session (it serves acira-agent://frames)
 *   panelContents(): the panel view's web contents, which gets the keyboard back when this closes
 *   onClosed(reason): told once when an open view has gone ('escape' | 'button' | 'outside' | 'asked' | 'window' ...)
 * Returns {open(request) -> boolean, close(reason, instant), raise(), isOpen(), dispose()}.
 */
function createLightbox(opts) {
  const { electron, window, session, panelContents = () => null, log = () => {}, onClosed = () => {} } = opts;
  let current = null; // {view, closing, timer, reason, off:[]}

  const area = () => { const win = window(); if (!win || win.isDestroyed()) return null; const b = win.getContentBounds(); return { win, bounds: { x: 0, y: 0, width: b.width, height: b.height } }; };

  function teardown(entry, silent = false) {
    if (entry.torn) return; entry.torn = true;
    clearTimeout(entry.timer);
    for (const off of entry.off) { try { off(); } catch { /* gone */ } }
    try { const a = area(); if (a) a.win.contentView.removeChildView(entry.view); } catch { /* gone */ }
    try { if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close({ waitForBeforeUnload: false }); } catch { /* gone */ }
    if (current === entry) current = null;
    if (silent) return; // replaced by another picture: nothing closed as far as the panel is concerned
    // the keyboard goes back to the panel, then the panel is told (it puts focus on its picture)
    try { const pc = panelContents(); if (pc && !pc.isDestroyed()) pc.focus(); } catch { /* gone */ }
    try { onClosed(entry.reason); } catch (error) { log('lightbox close hook failed:', error && error.message); }
  }

  function close(reason = 'asked', instant = false) {
    const entry = current;
    if (!entry || entry.torn) return false;
    if (entry.closing) { if (instant) teardown(entry); return true; }
    entry.closing = true; entry.reason = reason;
    const wc = entry.view.webContents;
    if (instant || wc.isDestroyed()) { teardown(entry); return true; }
    // the view stays on top and takes every click until the page has finished its closing motion
    try { void wc.executeJavaScript('window.__close(false)', false).catch(() => undefined); } catch { /* gone */ }
    entry.timer = setTimeout(() => teardown(entry), PAGE_HOLD_MS);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
    return true;
  }

  function open(request) {
    const req = clean(request);
    const a = area();
    if (!req || !a) return false;
    if (current) teardown(current, true);
    const sess = session();
    let view;
    try {
      view = new electron.WebContentsView({ webPreferences: { session: sess, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false, devTools: !electron.app.isPackaged, backgroundThrottling: false } });
    } catch (error) { log('lightbox view failed:', error && error.message); return false; }
    const wc = view.webContents;
    const entry = { view, closing: false, torn: false, timer: null, reason: 'closed', off: [] };
    current = entry;
    try { view.setBackgroundColor('#00000000'); } catch { /* older Electron */ }
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => event.preventDefault());
    wc.on('will-attach-webview', event => event.preventDefault());
    wc.on('will-prevent-unload', event => event.preventDefault());
    wc.on('render-process-gone', () => close('window', true));
    wc.on('before-input-event', (event, input) => {
      if (!input || input.type !== 'keyDown') return;
      if (input.key === 'Escape') { event.preventDefault(); close('escape'); }
    });
    wc.on('console-message', (...args) => {
      const first = args[0], message = typeof first === 'object' && first && typeof first.message === 'string' ? first.message : typeof args[2] === 'string' ? args[2] : '';
      if (!message.startsWith('acira-lightbox:')) return;
      const word = message.slice('acira-lightbox:'.length);
      if (word === 'close') close('outside');
      else if (word === 'gone') teardown(entry);
      else if (word === 'failed') close('failed', true);
    });
    const onResize = () => { const b = area(); if (b && !entry.torn) try { view.setBounds(b.bounds); } catch { /* gone */ } };
    a.win.on('resize', onResize); entry.off.push(() => a.win.removeListener('resize', onResize));
    a.win.contentView.addChildView(view);
    view.setBounds(a.bounds);
    wc.once('did-finish-load', () => {
      if (entry.torn || wc.isDestroyed()) return;
      void wc.executeJavaScript(`window.__open(${JSON.stringify(req)})`, false).then(() => { if (!entry.torn && !entry.closing) { try { wc.focus(); } catch { /* gone */ } } }).catch(error => { log('lightbox open failed:', error && error.message); close('failed', true); });
    });
    void wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(pageHtml())).catch(error => { log('lightbox load failed:', error && error.message); close('failed', true); });
    return true;
  }

  /** Back on top of the browser's own views (a Seamless reveal floats the interface above the page views and the panel). */
  function raise() {
    const entry = current; if (!entry || entry.torn) return;
    const a = area(); if (!a) return;
    try { a.win.contentView.removeChildView(entry.view); a.win.contentView.addChildView(entry.view); } catch { /* gone */ }
  }

  return { open, close, raise, isOpen: () => Boolean(current && !current.torn && !current.closing), dispose: () => { if (current) { current.reason = 'window'; teardown(current); } } };
}

module.exports = { createLightbox, clean, fit, boxPercent, pageHtml, MARGIN };
