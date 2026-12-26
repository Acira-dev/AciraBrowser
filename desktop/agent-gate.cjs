// SPDX-License-Identifier: AGPL-3.0-only
/* The ONE door between the browser and Acira's agent.
 *
 * The agent is off until the person turns it on. While it is off, nothing under desktop/agent/ is loaded in the main process: this file reads one small
 * choice file with node:fs and hands the browser a stand-in that does nothing, so Acira behaves as it does without the agent (no agent code in memory, no
 * timers, no listeners, no files, no network). Turning it on loads the real panel then and there, for every open window, with no restart.
 *
 * The choice is the file desktop/agent/agent-switch.cjs writes: <userData>/agent-switch.json {"enabled":true|false}. Only an explicit true is "on".
 * Every call from the browser into the agent goes through here; tests/agent-gate.test.cjs fails if main.cjs requires anything under agent/ itself. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const CHOICE_FILE = 'agent-switch.json';
/* Everything of the agent is reached through ONE file (agent/modules.cjs): a packaged app has it as a bundle of its own that is read only when the agent is turned on, and main.cjs carries none of it. */
const AGENT_SHARED_KEY = Symbol.for('acira.agent.shared');
/* Registering the panel's address scheme must happen before the app is ready, so it is stated here. It only names the scheme: nothing serves it until the
 * agent is loaded. agent/panel.cjs exports the same value (a test keeps them equal). */
const scheme = {scheme: 'acira-agent', privileges: {standard: true, secure: true, supportFetchAPI: true, corsEnabled: true}};

/** @param {{electron?: object, load?: () => object, readFile?: (file: string) => string, liveSwitch?: () => boolean, watchSwitch?: (listener: Function) => void}} [options] */
function createAgentGate(options = {}) {
  const electron = options.electron || require('electron');
  const modules = () => require('./agent/modules.cjs');
  /* the browser's modules the agent shares (agent-shared.cjs) are given before any of its code is read */
  const share = () => { globalThis[AGENT_SHARED_KEY] = require('./agent-shared.cjs'); };
  const load = options.load || (() => {
    share();
    /* and the folder of the agent's own messages */
    try { require('./tm.cjs').agentMessages(path.join(__dirname, 'agent', 'messages')); } catch { /* messages are optional: a source run has them in the catalogs */ }
    return modules().panel;
  });
  const readFile = options.readFile || (file => fs.readFileSync(file, 'utf8'));
  let real = null;             // agent/panel.cjs, once loaded
  const windows = new Set();   // one entry per browser window: what createPanel was given, and the real panel once there is one
  let switchListener = null;
  const keepsData = () => fs.existsSync(path.join(electron.app.getPath('userData'), 'acira-agent')); // the agent's folder: made at its first start, kept when it is switched off
  const switchWatchers = new Set(); // told when the agent is switched on or off
  let choice = null; // {file, on}: the choice as read from disk while nothing is loaded (it is asked on key presses)

  const chosenOn = () => {
    const file = path.join(electron.app.getPath('userData'), CHOICE_FILE);
    if (choice && choice.file === file) return choice.on;
    let on = false;
    try { on = JSON.parse(readFile(file)).enabled === true; } catch { on = false; }
    choice = {file, on};
    return on;
  };

  /* once loaded, the loaded switch answers: it also knows an organisation's "no" */
  const theSwitch = () => modules().agentSwitch.sharedSwitch(electron.app.getPath('userData'));
  const liveSwitch = options.liveSwitch || (() => { try { return theSwitch().enabled() === true; } catch { return false; } });
  const watchSwitch = options.watchSwitch || (listener => { try { theSwitch().onChange(listener); } catch { /* without a switch there is nothing to watch */ } });

  /* The chrome's preload asks "is the agent on?" while a window loads. Until the real panel answers, this does. */
  const answerSwitch = () => {
    if (switchListener || real || !electron.ipcMain || typeof electron.ipcMain.on !== 'function') return;
    switchListener = event => { event.returnValue = false; };
    electron.ipcMain.on('acira:agent-switch-get', switchListener);
  };

  const start = () => {
    if (real) return real;
    if (switchListener) { electron.ipcMain.removeListener?.('acira:agent-switch-get', switchListener); switchListener = null; }
    real = load();
    watchSwitch(() => { for (const watcher of [...switchWatchers]) { try { watcher(); } catch { /* a watcher never blocks the switch */ } } });
    for (const entry of windows) if (!entry.panel) entry.panel = real.createPanel(entry.options);
    return real;
  };

  /* What the browser asks of a window's panel while the agent is not loaded: every answer is "there is no agent". */
  const idle = {
    agentEnabled: () => false,
    trim: bounds => bounds,
    followPage: () => {},
    views: () => [],
    floatChanged: () => {},
    glidingView: () => false,
    place: () => {},
    toggle: () => undefined,
    captureTarget: () => null,
    chatAction: () => ({ok: false, error: 'unavailable'}),
    continueStrip: () => null,
    handBack: () => false,
    killSwitch: () => undefined,
    look: () => null,
    openComposer: () => ({ok: false, error: 'unavailable'}),
    pagesFromChrome: () => undefined,
    revealRun: () => false,
    settingsSlot: () => undefined,
    setupAction: () => ({ok: false, error: 'unavailable'}),
    stopAll: () => undefined,
    stopTab: () => undefined,
    takeOver: () => false
  };

  function createPanel(panelOptions) {
    const entry = {options: panelOptions, panel: null};
    windows.add(entry);
    answerSwitch();
    if (!real && chosenOn()) start();
    else if (real) entry.panel = real.createPanel(panelOptions);
    return new Proxy({}, {
      get(_target, name) {
        /* the window has closed: its panel lets go of its timers and listeners (whether or not its view was ever opened), and a later "on" builds nothing for it */
        if (name === 'dispose') return () => { windows.delete(entry); entry.panel?.dispose?.(); };
        if (name === 'setSwitch') {
          return request => {
            if (!entry.panel) {
              if (!(request && request.enabled === true)) return {ok: true, enabled: false};
              start();
            }
            return entry.panel.setSwitch(request);
          };
        }
        /* pageRadius is optional: main.cjs asks whether it exists before using it */
        const owner = entry.panel || idle;
        const value = owner[name];
        return typeof value === 'function' ? value.bind(owner) : value;
      }
    });
  }

  return {
    scheme,
    createPanel,
    loaded: () => real !== null,
    /** Is the agent on right now? Before it is loaded: the person's choice, read from disk once. After: the loaded switch's answer. */
    on: () => (real ? liveSwitch() : chosenOn()),
    /** Told each time the agent is switched on or off. Registering loads nothing. */
    onSwitch: watcher => { switchWatchers.add(watcher); return () => switchWatchers.delete(watcher); },
    /** agent/agent-main.cjs's running core, or null. Never loads anything: with no agent there is no core. */
    core: () => (real ? modules().agentMain.peek() : null),
    /** The agent has been used on this computer (whatever its switch says now). */
    keepsData,
    /** A browser profile is being removed: its tasks stop. With no agent loaded there are none, and nothing is loaded for it. */
    stopProfile: id => { if (real) modules().agentMain.peek()?.stopProfile(id); },
    /** Erases everything the agent keeps for a removed profile. Resolves true when nothing is left. The agent is not started for it: while it is off, only its store's file is read, and nothing at all when it was never used. */
    eraseProfile: async id => {
      if (!keepsData()) return true;
      if (real) return modules().agentMain.eraseProfile(electron, id);
      share();
      return modules().profileErase.eraseProfile({electron, profileId: id});
    },
    interceptWindowClose: (...args) => (real && typeof real.interceptWindowClose === 'function' ? real.interceptWindowClose(...args) : false),
    showKeptWindows: () => Boolean(real && typeof real.showKeptWindows === 'function' && real.showKeptWindows()),
    confirmQuit: (...args) => (real && typeof real.confirmQuit === 'function' ? real.confirmQuit(...args) : Promise.resolve(true)),
    activeRuns: () => (real && typeof real.activeRuns === 'function' ? real.activeRuns() : 0),
    stoppedAgentTabs: () => (real && typeof real.stoppedAgentTabs === 'function' ? real.stoppedAgentTabs() : new Set())
  };
}

let shared = null;
const gate = () => (shared || (shared = createAgentGate()));

module.exports = {
  createAgentGate, scheme, CHOICE_FILE,
  createPanel: options => gate().createPanel(options),
  loaded: () => gate().loaded(),
  on: () => gate().on(),
  onSwitch: watcher => gate().onSwitch(watcher),
  core: () => gate().core(),
  keepsData: () => gate().keepsData(),
  stopProfile: id => gate().stopProfile(id),
  eraseProfile: id => gate().eraseProfile(id),
  interceptWindowClose: (...args) => gate().interceptWindowClose(...args),
  showKeptWindows: () => gate().showKeptWindows(),
  confirmQuit: (...args) => gate().confirmQuit(...args),
  activeRuns: () => gate().activeRuns(),
  stoppedAgentTabs: () => gate().stoppedAgentTabs()
};
