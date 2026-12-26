'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// A provider's sign-in page (Google, Microsoft, GitHub) is the PERSON's own tab: an ordinary foreground tab in the window they asked from, with nothing injected into it and nothing read from it. Only its existence is watched. It writes no history (`unrecorded`): the way back carries a one-use code in its address. When the
// sign-in is over it closes by itself with no "Tab closed · Undo", and the tab they came from is shown again, unless they have gone to another one meanwhile.
const crypto = require('node:crypto');

const WATCH_MS = 400;

/** `getState()` and `dispatch(action)` are the window's; `alive()` is false once it closes; `profileId` the profile the tab opens in; `quiet(action)` marks a close nobody has to undo. */
function createProviderTab({ getState, dispatch, alive = () => true, profileId, quiet = (action) => action, uuid = () => crypto.randomUUID(), every = setInterval, clear = clearInterval }) {
  return async function openTab(address) {
    const url = new URL(address);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) throw new Error('Only a secure address opens here.');
    const has = (id) => alive() && getState().tabs.some((tab) => tab.id === id), from = getState().activeTabId, id = `tab-${uuid()}`;
    if (!alive()) throw new Error('The window is closing.');
    dispatch({ type: 'tab.new', id, url: url.toString(), background: false, unrecorded: true, browserProfileId: profileId, ...(from ? { afterId: from } : {}) });
    if (!has(id)) throw new Error('The tab did not open.');
    let gone = null, watch = null;
    const stop = () => { if (watch) clear(watch); watch = null; gone = null; };
    return {
      async close() {
        stop();
        if (!has(id)) return;
        if (getState().activeTabId === id && has(from)) dispatch({ type: 'tab.select', id: from });
        dispatch(quiet({ type: 'tab.close', id }));
      },
      async select() { if (!has(id)) throw new Error('That tab is gone.'); dispatch({ type: 'tab.select', id }); },
      /** `fn` once, when the person closes the tab (or its window). Returns the undo. */
      onClosed(fn) {
        gone = fn;
        watch = every(() => { if (has(id)) return; const tell = gone; stop(); tell?.(); }, WATCH_MS);
        watch?.unref?.();
        return stop;
      },
    };
  };
}

module.exports = { createProviderTab, WATCH_MS };
