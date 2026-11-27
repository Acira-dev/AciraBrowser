'use strict';
// Launch plan, sync: the main process's side of it. The section adapters (sections/) need one window's state, its reducer and the transfer feature's stores; main makes those per window, while the sync
// service lives once for the whole app (inside the feedback service). Each ordinary window registers what it has (`registerWindow`), the newest registered window is the one sync works on, and the
// adapters are built ONCE over a `deps` whose members look at that window at the moment they are used. A window that closes unregisters; with no window registered an adapter fails (the round says
// `failed` and tries again later). Nothing here runs unless the sync service asks for the sections, which it does only while sync is switched on.
//
// Round 4 (S2): a window may also register `emit(event)`, the way main talks to that window's interface (its browser event). The renderer bridge (renderer-bridge.cjs) uses the newest registered window's `emit` to ask the
// interface for the Favorites and the Customize layouts, which live in the interface's own storage; with no window (or one that cannot emit) the ask is "waiting" and nothing is done.
const bridge = require('./renderer-bridge.cjs');
const windows = new Map();
let list = null;

function registerWindow(windowId, deps) { windows.set(windowId, deps); }
function unregisterWindow(windowId) { windows.delete(windowId); }
const current = () => {
  const found = [...windows.values()].filter((deps) => !deps.alive || deps.alive()).at(-1);
  if (!found) throw Object.assign(new Error('No window to sync with.'), { code: 'no-window' });
  return found;
};

bridge.shared.setSender((event) => {
  const found = [...windows.values()].filter((deps) => typeof deps.emit === 'function' && (!deps.alive || deps.alive())).at(-1);
  if (!found) return false;
  found.emit(event);
  return true;
});

/** The section adapters, built once. `options`: {database: () => the app's BrowserDatabase, app: {version, platform}}. */
function sections(options) {
  if (list) return list;
  const { createSections } = require('./sections/index.cjs');
  const deps = {
    app: options.app, now: Date.now, renderer: bridge.shared,
    getState: () => current().getState(),
    // the open tabs of EVERY open ordinary window (the list of tabs this computer shows its other computers is the whole computer's, not one window's; with no window open it is empty: nothing is open)
    windowStates: () => [...windows.values()].filter((entry) => !entry.alive || entry.alive()).map((entry) => entry.getState()),
    commit: (next) => current().commit(next),
    dispatch: (action) => current().dispatch(action),
    get database() { return options.database(); },
    get stores() {
      const window = current(), stores = window.stores();
      // sync resets a shortcut that was reset on another computer: the transfer's store has no such call
      return stores && stores.shortcuts && window.shortcutReset ? { ...stores, shortcuts: { ...stores.shortcuts, reset: (id) => window.shortcutReset(id) } } : stores;
    },
    validateSettings: (patch) => current().validateSettings(patch),
    searchProvidersChoice: (choice) => current().searchProvidersChoice(choice),
    // Round 4: kinds that live outside a window (each is also behind its own constant in sync-config.cjs)
    passwords: options.passwords, protectedStorage: options.protectedStorage, signin: options.signin, identity: options.identity,
  };
  list = createSections(deps);
  return list;
}

module.exports = { registerWindow, unregisterWindow, sections, windowCount: () => windows.size, reset() { windows.clear(); list = null; } };
