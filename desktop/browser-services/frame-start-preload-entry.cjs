'use strict';
// 14.6 (RAM, lever 3): the page-start scripts that every session has, as ONE preload. Each script registered with session.registerPreloadScript is read and held by
// the renderer of EVERY frame of EVERY page (iframes included), as its own wrapped function; on the bench a preload's text costs about 7 KB of renderer memory
// for each KB of source (14.4: the 193 KB cookie-banner library, 1.4 MB a page). They are built into one file (scripts/desktop-bundle.mjs bundleFrameStartPreload:
// esbuild, no comments, no white space, one byte per character) that main registers once, in content-blocking.cjs attach(). Same scripts, same order, same
// conditions; each one runs in its own module scope, as it did in its own file, and one that throws does not stop the others.
//   zap (every website's removed parts)          pip-signal                      scriptlets           farbling
//   store-bar (Chrome Web Store)                passkey guard                    mac-passkey (macOS)  page-risk
//   privacy (Privacy mode's stub; the script itself comes from main, only while the mode is on)
// NOT in this file: scripts that only some sessions or some settings have (media-session, de-amp, search-preview, content-filter, autoconsent, protected-media,
// permission-state, js-dialog, capture-tracker, chrome-identity, user-scripts, the site and secured notification wrappers). They are registered where their
// condition is known, as before.
// Keep this file ASCII only (the built file is read as one byte per character).
const darwin = () => typeof process === 'object' && process.platform === 'darwin';
const parts = [
  ['zap', () => require('./zap-preload.cjs')],
  ['pip-signal', () => require('./pip-signal-preload.cjs')],
  ['scriptlet', () => require('./scriptlet-preload.cjs')],
  ['farbling', () => require('./farbling-preload.cjs')],
  ['store-bar', () => require('./store-bar-preload.cjs')],
  ['passkey-guard', () => require('./passkey-guard-preload.cjs')],
  ['mac-passkey', () => { if (darwin()) require('./mac-passkey-preload.cjs'); }],
  ['page-risk', () => require('./page-risk-preload.cjs')],
  ['privacy', () => require('./privacy-preload.cjs')],
];
let first = null;
for (const [name, run] of parts) {
  try { run(); } catch (error) { if (!first) first = error; try { console.error('[frame-start preload]', name, error && error.message); } catch { /* no console */ } }
}
// Electron reports a preload that threw (the 'preload-error' event): one report for the file, naming the first script that failed.
if (first) throw first;
