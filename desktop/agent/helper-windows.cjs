'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The one registry of windows the AGENT layer makes for itself (the glow strips, the quick-ask box, a hidden PDF printer ...). They are not browser windows:
// the original browser quits when its last browser window closes (main.cjs 'window-all-closed'), and an agent helper window alive at that moment would keep the app running
// with nothing on screen. So every agent module that creates a window registers it here (`register(win)`), and the shell calls `destroyAll()` when the last browser window is gone.
// tests/agent-shell/helper-windows.test.cjs fails when a module under desktop/agent creates a window without registering it.
const helpers = new Set();

/** Remember a helper window; it forgets itself when it closes. Returns the same window (so it can wrap a window just made). */
function register(win) {
  if (!win || typeof win !== 'object') return win;
  helpers.add(win);
  try { win.once('closed', () => { helpers.delete(win); }); } catch { /* a fake without events */ }
  return win;
}

const isHelper = (win) => helpers.has(win);
const live = () => [...helpers].filter((w) => { try { return !w.isDestroyed(); } catch { return false; } });

/** The last browser window is gone: every helper window is destroyed now (not closed politely: nothing of theirs can ask a question or hold the quit). Returns how many were destroyed. */
function destroyAll() {
  let n = 0;
  for (const win of [...helpers]) {
    helpers.delete(win);
    try { if (!win.isDestroyed()) { win.destroy(); n++; } } catch { /* already gone */ }
  }
  return n;
}

module.exports = { register, isHelper, live, destroyAll };
