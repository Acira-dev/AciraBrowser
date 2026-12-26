// SPDX-License-Identifier: AGPL-3.0-only
'use strict';
// Q-REL (board finding 5): only when the person chose "Keep Acira running in the background for scheduled tasks" (behaviour.runInBackground) AND a schedule is on does closing the last window HIDE it
// (keep-alive.cjs: the app stays in the tray so schedules can run); otherwise closing quits and this module never has a hidden app to act on. Updates install at a quit or on "Restart to update", so a person who never chooses Quit kept the old build (and its unfixed bugs and
// security issues) for as long as the tray icon lived. This installs a downloaded update by itself, but only when nobody can lose anything:
//   - an update is downloaded and ready (the updater's own state);
//   - no window is visible (the app lives in the tray: nobody is browsing);
//   - no agent run has been going for QUIET_MS in a row (a run that starts resets the clock).
// The install is the same path as "Restart to update" (flush, silent setup, Acira opens again; the existing What's new notice follows), and
// the updater's own busy() check still refuses while a run is going. A refusal or failure is logged and tried again on a later check.

const CHECK_MS = 60_000;
const QUIET_MS = 10 * 60_000;

/** Is any of these windows in use? A minimized window is (its pages, forms and downloads are the person's): isVisible() is false for it, so it is asked about separately. Only windows hidden out of
 *  sight (the tray) or destroyed are not. A window that cannot be read counts as in use: nothing is installed under a person on a doubtful read. */
function anyWindowInUse(windows) {
  for (const w of windows || []) {
    try {
      if (!w || w.isDestroyed()) continue;
      if (w.isVisible() || (typeof w.isMinimized === 'function' && w.isMinimized())) return true;
    } catch { return true; }
  }
  return false;
}

function startIdleUpdate({ updater, activeRuns = () => 0, anyWindowVisible, now = Date.now, checkMs = CHECK_MS, quietMs = QUIET_MS, log = () => {}, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  if (!updater || typeof updater.status !== 'function' || typeof updater.install !== 'function') return { stop() {}, check: async () => false };
  const visible = typeof anyWindowVisible === 'function' ? anyWindowVisible : () => {
    try {
      const { BrowserWindow, app } = require('electron');
      // macOS: the person hid the whole app (Cmd+H): their windows and pages are still theirs, it is not the tray
      if (app && typeof app.isHidden === 'function' && app.isHidden()) return true;
      // a minimized window still counts as in use (a page or a download may be going on in it): only a fully hidden app is idle
      return anyWindowInUse(BrowserWindow.getAllWindows());
    } catch { return true; }
  };
  let quietSince = null, trying = false, stopped = false;
  async function check() {
    if (stopped || trying) return false;
    let runs = 0;
    try { runs = Number(activeRuns()) || 0; } catch { runs = 1; }
    let shown = true;
    try { shown = visible(); } catch { shown = true; }
    if (runs > 0 || shown) { quietSince = null; return false; }
    const t = now();
    if (quietSince === null) quietSince = t;
    if (t - quietSince < quietMs) return false;
    let ready = false;
    try { ready = updater.status()?.status === 'ready'; } catch { ready = false; }
    if (!ready) return false;
    trying = true;
    try {
      log('installing the downloaded update: the app is in the tray and nothing has run for', Math.round((t - quietSince) / 60000), 'min');
      await updater.install();
      return true;
    } catch (error) {
      log('idle install did not happen:', (error && (error.code || error.message)) || 'unknown');
      quietSince = null; // start the quiet window again
      return false;
    } finally {
      trying = false;
    }
  }
  const timer = setTimer(() => { void check(); }, checkMs);
  try { timer && timer.unref && timer.unref(); } catch { /* fake timer */ }
  return { check, stop() { stopped = true; try { clearTimer(timer); } catch { /* gone */ } } };
}

module.exports = { startIdleUpdate, anyWindowInUse, CHECK_MS, QUIET_MS };
