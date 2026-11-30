'use strict';
// Beta 14.7: a NEW install starts with the tabs in a sidebar (core.ts newInstallState). Existing profiles keep the layout they have.
/** True only for the first window of an install that has never saved one: setup is still to come (browser-services/setup-gate.cjs setupDue, read BEFORE the database exists) AND the database holds no window.
 *  An existing profile fails the second half even when its setup was started over or never finished; a private window and a window that joins a running Acira (it takes that window's settings) never ask.
 *  A saved-window table that cannot be read counts as an existing profile: nothing changes on doubt. */
function isNewInstall({ setupWasDue, privateMode, joinsRunningApp, restoredWindow, database }) {
  if (!setupWasDue || privateMode || joinsRunningApp || restoredWindow) return false;
  try { return !database.hasWindows(); } catch { return false; }
}
module.exports = { isNewInstall };
