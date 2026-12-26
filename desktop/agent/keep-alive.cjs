'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Run lifecycle around the browser's windows (launch audit PL-14, reworked 29 Nov 2026). Four things:
//   1. The computer does not go to sleep under a run: powerSaveBlocker('prevent-app-suspension') is held while ANY run is not finished (running, planning, waiting for an approval or for the person,
//      stopping; scheduled runs included) and released the moment the last one finishes or is stopped. Screen blanking is unaffected: only suspension is blocked.
//   2. DEFAULT = the original browser: closing the last browser window quits ('window-all-closed' -> app.quit() on Windows / Linux). With a run going, the run is STOPPED first, through the same stop
//      path as the panel's Stop (open approvals are cancelled, held requests failed), for at most 3 seconds, then the close goes on. A running task alone NEVER keeps the app alive.
//      Agent helper windows never count as "a browser window is open" (helper-windows.cjs; the shell destroys them with the last window).
//   3. Staying in the background exists ONLY as the person's explicit choice: the Behaviour setting "Keep Acira running in the background for scheduled tasks" (behaviour.runInBackground, OFF by
//      default, forced off by managed policy agent.background = false) AND at least one schedule switched on. Then closing the last window hides it, a tray icon that names Acira appears
//      (Open Acira / Quit Acira), and the first time the person is told once, plainly. When the last schedule or the setting is switched off, the hidden app quits by itself.
//   4. Quitting on purpose while a run is going asks first ("Stop and quit" / "Keep running"), then stops every run the same way before the app goes away.
// The shell (main.cjs) calls interceptWindowClose(event, window) at the top of a window's 'close' handler and confirmQuit() before it quits on the person's request; agent-main.cjs calls refresh()
// whenever a run changes state (and when the setting changes). Everything is injected, so tests/keep-alive.test.cjs runs it against fakes; tests/agent-shell/keep-alive-real.cjs runs it in the real browser.
const path = require('node:path');

const ACTIVE_STATES = new Set(['running', 'planning', 'quarantined', 'stopping', 'awaiting_approval', 'awaiting_rules', 'user_control']);
const BLOCKER_KIND = 'prevent-app-suspension';
/** The longest the close waits for the runs to stop. After this the app goes on closing whatever is still pending (the stop itself keeps going until the process ends). */
const STOP_BOUND_MS = 3000;

/**
 * @param {{
 *   electron: { powerSaveBlocker: any, Tray?: any, Menu?: any, Notification?: any, nativeImage?: any, dialog?: any, BrowserWindow?: any, BaseWindow?: any },
 *   app: { quit(): void },
 *   runStates: () => Map<string, string> | Iterable<[string, string]>,   // run id -> state, as agent-main.cjs tracks them
 *   schedulesActive?: () => boolean,                                      // is any schedule switched on (a few ms, read-only)
 *   backgroundAllowed?: () => boolean,                                    // the person's setting is on AND the organisation does not force it off; absent = never stay in the background
 *   noticeShown?: () => boolean, markNoticeShown?: () => void,            // the one-time "still running in the background" notice
 *   agentTabs?: () => Iterable<string>,                                   // the tab ids the active runs hold (agent-main.cjs)
 *   stopAll?: () => Promise<unknown>,                                     // the panel's Stop all
 *   pauseAgent?: () => Promise<unknown>, resumeAgent?: () => Promise<unknown>, agentPaused?: () => boolean,   // ENTERPRISE control 3a: the kill switch
 *   isHelper?: (win: any) => boolean,                                     // agent-owned windows (helper-windows.cjs): never "another browser window"
 *   iconFile?: string, log?: (...args: unknown[]) => void, platform?: string, setTimeoutFn?: typeof setTimeout, stopBoundMs?: number,
 * }} opts
 */
function createKeepAlive(opts) {
  const { electron, app } = opts;
  const log = opts.log || (() => {});
  const platform = opts.platform || process.platform;
  const isHelper = opts.isHelper || ((win) => { try { return require('./helper-windows.cjs').isHelper(win); } catch { return false; } });
  const bound = Number.isFinite(opts.stopBoundMs) ? opts.stopBoundMs : STOP_BOUND_MS;
  const hidden = new Set();          // windows this module hid (they come back through Open, the tray icon or a second start)
  let tray = null;
  let blockerId = null;
  const stoppedTabs = new Set();     // agent-owned tabs of the runs a close / quit is stopping: the shell's "Close Acira?" question does not count them
  let closing = false;               // the runs are being stopped for a close that is on its way
  let quitting = false;              // the stop is done (or the person chose Stop and quit): the close / quit goes on untouched
  let disposed = false;

  const activeRuns = () => {
    let n = 0;
    for (const [, state] of opts.runStates() || []) if (ACTIVE_STATES.has(state)) n++;
    return n;
  };
  // SEC-R110: a Stop a moment ago whose coding-agent process tree is still being taken down (Windows needs a few hundred milliseconds): not a run, but the browser must not close or restart under it
  const killsPending = () => { try { return Boolean(opts.killsPending && opts.killsPending()); } catch { return false; } };
  const schedulesOn = () => { try { return Boolean(opts.schedulesActive && opts.schedulesActive()); } catch { return false; } };
  const backgroundOn = () => { try { return Boolean(opts.backgroundAllowed && opts.backgroundAllowed()); } catch { return false; } };

  function blocker() {
    const wanted = activeRuns() > 0;
    try {
      if (wanted && blockerId === null) { blockerId = electron.powerSaveBlocker.start(BLOCKER_KIND); log('keeping the computer awake for a run'); }
      else if (!wanted && blockerId !== null) {
        const id = blockerId; blockerId = null;
        if (electron.powerSaveBlocker.isStarted(id)) electron.powerSaveBlocker.stop(id);
        log('a run no longer needs the computer awake');
      }
    } catch (error) { log('power save blocker failed:', error && error.message); }
  }

  const liveWindows = () => {
    const kind = electron.BaseWindow || electron.BrowserWindow;
    try { return kind && kind.getAllWindows ? kind.getAllWindows().filter((w) => w && !w.isDestroyed() && !isHelper(w)) : []; } catch { return []; }
  };

  /** The menu (the same entries the tests read through menuItems / clickMenu). */
  function menuTemplate() {
    const n = activeRuns();
    return [
      { label: 'Open Acira', click: () => show() },
      { label: n > 0 ? `Stop all runs (${n})` : 'Stop all runs', enabled: n > 0, click: () => { void stopEverything(); } },
      // ENTERPRISE control 3a: the kill switch: stops every run, hosted coding agent and outside app, and keeps the agent paused until a person resumes (core: enterprise.pause / enterprise.resume)
      ...(opts.pauseAgent ? [(opts.agentPaused && opts.agentPaused()) && opts.resumeAgent
        ? { label: 'Resume the agent', click: () => { Promise.resolve(opts.resumeAgent()).catch((error) => log('resume failed:', error && error.message)).finally(refreshTray); } }
        : { label: 'Stop everything and pause the agent', click: () => { Promise.resolve(opts.pauseAgent()).catch((error) => log('pause failed:', error && error.message)).finally(refreshTray); } }] : []),
      { type: 'separator' },
      { label: 'Quit Acira', click: () => { void quitFromMenu(); } },
    ];
  }

  function tooltip() {
    const n = activeRuns();
    return n > 0 ? `Acira: ${n === 1 ? 'a task is' : n + ' tasks are'} running` : 'Acira: waiting for a scheduled task';
  }
  function ensureTray() {
    if (tray || !electron.Tray || !electron.Menu) return;
    try {
      const image = electron.nativeImage && opts.iconFile ? electron.nativeImage.createFromPath(opts.iconFile) : undefined;
      tray = new electron.Tray(image && !image.isEmpty() ? image.resize({ width: 16, height: 16 }) : (image || ''));
      tray.setToolTip(tooltip());
      tray.setContextMenu(electron.Menu.buildFromTemplate(menuTemplate()));
      tray.on('click', () => show());
    } catch (error) { log('tray failed:', error && error.message); tray = null; }
  }
  function refreshTray() {
    if (!tray) return;
    try { tray.setToolTip(tooltip()); tray.setContextMenu(electron.Menu.buildFromTemplate(menuTemplate())); } catch { /* the tray is going away */ }
  }
  function dropTray() { try { if (tray) tray.destroy(); } catch { /* gone */ } tray = null; }

  /** The one-time plain notice: the first time Acira stays in the background (remembered by the caller). */
  function tell() {
    if (!electron.Notification || (electron.Notification.isSupported && !electron.Notification.isSupported())) return;
    try { if (opts.noticeShown && opts.noticeShown()) return; } catch { /* better twice than never */ }
    try {
      const note = new electron.Notification({
        title: 'Acira',
        body: 'Acira is still running in the background for your scheduled tasks. Quit from the tray icon.',
        silent: true,
        ...(opts.iconFile ? { icon: opts.iconFile } : {}),
      });
      note.on && note.on('click', () => show());
      note.show();
      try { if (opts.markNoticeShown) opts.markNoticeShown(); } catch { /* shown again next time at worst */ }
    } catch (error) { log('notification failed:', error && error.message); }
  }

  /** Brings the browser window to the front (a hidden one comes back and the tray icon goes). */
  function show() {
    for (const w of [...hidden]) {
      hidden.delete(w);
      try { if (!w.isDestroyed()) { if (w.isMinimized && w.isMinimized()) w.restore(); w.show(); w.focus(); } } catch { /* gone */ }
    }
    dropTray();
    for (const w of liveWindows()) {
      try { if (w.isMinimized && w.isMinimized()) w.restore(); w.show(); w.focus(); return; } catch { /* gone */ }
    }
  }

  /** macOS: the Dock was clicked. True when there was a window kept out of sight for the background work, now shown again. */
  function showHidden() {
    if (disposed || hidden.size === 0) return false;
    show();
    return true;
  }

  /** Remembers the tabs the runs hold NOW (before the stop releases them): they are the agent's, not the person's. */
  function noteAgentTabs() {
    try { for (const id of (opts.agentTabs ? opts.agentTabs() : [])) stoppedTabs.add(id); } catch (error) { log('agent tabs unreadable:', error && error.message); }
  }

  /** `why.closing` (RULED 25 Dec 2026, review round, N7): Acira is on its way out; without it the person asked for the stop ("Stop all runs" in the tray menu). */
  async function stopEverything(why) {
    try { if (opts.stopAll) await opts.stopAll(why); } catch (error) { log('stop all failed:', error && error.message); }
    refresh();
  }

  /** Acira closes or quits: stop every run, but never wait longer than the bound: whatever is still pending then is ended by the process exit. */
  async function stopWithinBound() {
    const timer = { id: null };
    const limit = new Promise((resolve) => { timer.id = (opts.setTimeoutFn || setTimeout)(() => resolve('late'), bound); });
    const result = await Promise.race([stopEverything({ closing: true }).then(() => 'stopped'), limit]);
    try { if (timer.id && typeof clearTimeout === 'function') clearTimeout(timer.id); } catch { /* fake timer */ }
    return result;
  }

  /**
   * Called first in a window's 'close' handler. Returns true when it took the close:
   *  - the person chose to stay in the background (setting on, not forced off) and a schedule is on: the window is hidden, the tray icon shows; or
   *  - a run is going: the close is held (event prevented) while the runs are stopped (3 s at most), then the same window is closed again and that second close goes through the shell's
   *    ordinary close path (-> window-all-closed -> quit).
   * Only for the LAST browser window. False: let the shell close the window as it always does.
   */
  function interceptWindowClose(event, window) {
    if (disposed || quitting || !window) return false;
    // a window the person minimized is not shown (isVisible() is false) but it is a browser window: closing the other one is not closing the last one (found in a real run: it stopped every task)
    const minimized = (w) => { try { return Boolean(w.isMinimized && w.isMinimized()); } catch { return false; } };
    const others = liveWindows().filter((w) => w !== window && !hidden.has(w) && (!w.isVisible || w.isVisible() || minimized(w)));
    if (others.length > 0) return false;
    if (backgroundOn() && schedulesOn()) {
      try { event.preventDefault(); } catch { return false; }
      try {
        hidden.add(window);
        window.hide();
        window.once && window.once('show', () => { hidden.delete(window); if (hidden.size === 0) dropTray(); });
      } catch (error) { log('hide failed:', error && error.message); hidden.delete(window); return false; }
      ensureTray();
      tell();
      log('last window closed with the background setting on and a schedule on: hidden, kept in the tray');
      return true;
    }
    if (activeRuns() === 0 && !killsPending()) return false;
    try { event.preventDefault(); } catch { return false; }
    if (closing) return true;
    closing = true;
    noteAgentTabs();
    log(activeRuns() === 0 ? 'last window closed while a stopped task is still being ended: waiting for that first' : 'last window closed with a run going: stopping it first');
    void stopWithinBound().then((how) => {
      quitting = true;
      log('the runs were stopped before the close:', how);
      // macOS: the app stays alive after its last window has closed, so once THIS window is gone the close is over and the next window is handled from the start. Elsewhere the app quits.
      const over = () => { if (!disposed) { quitting = false; closing = false; stoppedTabs.clear(); log('the window closed; the app stays: ready for the next window'); } };
      let gone = false;
      try { gone = window.isDestroyed(); if (platform === 'darwin' && !gone && typeof window.once === 'function') window.once('closed', over); } catch { gone = true; }
      if (platform === 'darwin' && gone) over();
      try { if (!window.isDestroyed()) window.close(); } catch { /* gone */ }
      // R101 Q2: a close that a page vetoed (beforeunload) leaves the window open: the flags are reset, so the next close (and a run started after the veto) is handled from the start.
      // R101 smallfix Q2: no timer. Electron reports a vetoed close by 'will-prevent-unload' on the window's webContents (the page's beforeunload asked to stay); that is the signal that resets the flags.
      // A slow close that nobody vetoed emits no such event, so it stays one close. Nothing else resets them (no timer).
      let contents = null;
      try { contents = window.webContents && typeof window.webContents.on === 'function' ? window.webContents : null; } catch { contents = null; }
      const reset = () => {
        if (disposed) return;
        let gone = true;
        try { gone = window.isDestroyed(); } catch { gone = true; }
        if (!gone) { quitting = false; closing = false; stoppedTabs.clear(); log('the close did not happen (a page asked to stay): ready for the next close'); }
      };
      if (contents) {
        const onVeto = () => { setImmediate(reset); };
        try {
          contents.on('will-prevent-unload', onVeto);
          if (typeof window.once === 'function') window.once('closed', () => { try { contents.removeListener('will-prevent-unload', onVeto); } catch { /* gone */ } });
        } catch (error) { log('close watch failed:', error && error.message); }
      }
    });
    return true;
  }

  /** Asks before an app quit when runs are going. Resolves true when the quit may go on (the runs are stopped first). */
  async function confirmQuit({ window } = {}) {
    const n = activeRuns();
    if (n === 0) {
      // SEC-R110: no task is running, but a Stop a moment ago may still be taking its programs down: the quit waits for that (the same bound as a stop)
      if (killsPending()) { log('quit with a stopped task still being ended: waiting for that first'); await stopWithinBound(); }
      quitting = true; armFallback(); return true; // an explicit quit: the window closes that follow are part of it (never hidden into the tray)
    }
    let proceed = false;
    try {
      const parent = window && !window.isDestroyed() && window.isVisible && window.isVisible() ? window : undefined;
      const options = {
        type: 'warning', title: 'A task is still running', defaultId: 0, cancelId: 0, noLink: true,
        message: n === 1 ? 'A task is still running.' : `${n} tasks are still running.`,
        detail: 'If you quit now, it stops where it is. Anything it already did stays done; nothing further is sent or changed.',
        buttons: ['Keep running', 'Stop and quit'],
      };
      const { response } = parent ? await electron.dialog.showMessageBox(parent, options) : await electron.dialog.showMessageBox(options);
      proceed = response === 1;
    } catch (error) { log('quit question failed:', error && error.message); proceed = false; }
    if (!proceed) return false;
    quitting = true; armFallback(); // from here the quit is on its way
    noteAgentTabs();
    await stopWithinBound();
    return true;
  }

  async function quitFromMenu() {
    if (!(await confirmQuit())) return;
    dropTray();
    app.quit(); // the shell's quit (before-quit tells its close guard that the window closes that follow are part of it)
  }

  /** If the quit that was started does not happen (a page asked to stay, a question was answered Cancel), the app is not left invisible: after a while the windows come back and closing is handled as before. */
  function armFallback() {
    const timer = (opts.setTimeoutFn || setTimeout)(() => {
      quitting = false; closing = false; stoppedTabs.clear();
      for (const w of [...hidden]) { hidden.delete(w); try { if (!w.isDestroyed()) w.show(); } catch { /* gone */ } }
      dropTray();
    }, 15000);
    if (timer && timer.unref) timer.unref();
  }

  /** Called by agent-main.cjs whenever a run changes state, and when the setting or a schedule changes: the sleep blocker, the tray text, and a hidden app quitting when no reason to stay is left. */
  function refresh() {
    if (disposed) return;
    blocker();
    refreshTray();
    if (!quitting && hidden.size > 0 && !(backgroundOn() && schedulesOn())) {
      log('no scheduled task needs the background any more: quitting');
      quitting = true; armFallback(); dropTray();
      app.quit();
    }
  }

  function dispose() {
    /* 14.10: the agent shut down (switched off, or the organisation turned it off) while a window was hidden in the tray: the tray went and nothing could bring the
       window back (refresh() is a no-op once disposed), so on Windows and Linux Acira ran on with no window and no tray. It is shown again first. */
    if (!disposed && hidden.size > 0) { try { show(); } catch (error) { log('showing the hidden window failed:', error && error.message); } }
    disposed = true;
    try { if (blockerId !== null && electron.powerSaveBlocker.isStarted(blockerId)) electron.powerSaveBlocker.stop(blockerId); } catch { /* gone */ }
    blockerId = null;
    dropTray();
  }

  return {
    refresh, interceptWindowClose, confirmQuit, show, showHidden, dispose, activeRuns, stoppedAgentTabs: () => stoppedTabs,
    /** R101 fix3c: the shell's own "Close Acira?" question was answered Cancel: the close / quit flags are reset, so the next close is handled from the start. The shell (main.cjs) must call this on Cancel; see FIX3C.md. */
    closeCancelled: () => { if (disposed) return false; quitting = false; closing = false; stoppedTabs.clear(); log('the shell question was answered Cancel: ready for the next close'); return true; },
    /** For tests and the support export: what the module is holding right now. */
    state: () => ({ blocking: blockerId !== null, blockerId, activeRuns: activeRuns(), hiddenWindows: hidden.size, tray: Boolean(tray), schedulesOn: schedulesOn(), backgroundOn: backgroundOn(), closing, quitting }),
    /** The tray menu as it is now, and a click on one entry: for the real-browser test, which cannot press an OS tray menu. */
    menuItems: () => menuTemplate().map(({ label, enabled, type }) => ({ label, enabled: enabled !== false, type: type || 'normal' })),
    clickMenu: (label) => { const item = menuTemplate().find((entry) => entry.label === label || (entry.label || '').startsWith(label)); if (!item || item.enabled === false || !item.click) return false; item.click(); return true; },
    iconFileFor: (root) => path.join(root, 'dist', 'app-icon.png'),
    platform,
  };
}

/**
 * Whether the app may stay in the background (R101 smallfix, 29 Nov 2026). The one decision agent-main.cjs wires into createKeepAlive. Every input is a function; anything that throws closes it.
 * Closed when: the organisation's setting is false; the managed policy fails closed; a managed policy file exists but cannot be read and says nothing about background (state invalid / not ok).
 * Otherwise the person's own setting decides.
 */
function backgroundAllowed({ managedSnapshot, managedSetting, personSetting } = {}) {
  try {
    const managed = managedSetting ? managedSetting('agent.background') : undefined;
    if (managed === false) return false;
    const snap = managedSnapshot ? managedSnapshot() : null;
    if (snap && snap.failClosed) return false;
    if (snap && managed === undefined && snap.state && snap.state !== 'ok' && snap.state !== 'none') return false;
    return Boolean(personSetting && personSetting());
  } catch { return false; }
}

module.exports = { createKeepAlive, backgroundAllowed, ACTIVE_STATES, BLOCKER_KIND, STOP_BOUND_MS };
