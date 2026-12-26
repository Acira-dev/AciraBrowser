// SPDX-License-Identifier: AGPL-3.0-only
/* R101 LABELTAB: the site-label facts (site-labels.cjs, FIXLABEL F3) must SEE a tab the PERSON opens on a site while a run is active. The browser's tab-address event (browser-host.cjs onTabAddress) is
 * attached only to tabs the agent claims, so a person tab that signs in and closes between two reads was never seen (KL-39, journey LBL-3).
 *
 * This watcher listens, from the agent's own files, to the main-frame commits of EVERY web contents of the app ('web-contents-created' + the ones that already exist) and reports ONE thing to `note`:
 * (profileId, site) = "the person had a tab of their own on this site in this profile". Nothing else is read from the page: no path, no query, no title, no content; nothing is stored here, logged or sent.
 *
 * Attached ONCE (when the agent is on) but INERT unless `runActive()`: a run can start while tabs are already open, so the listener must already be on them; with no run it returns before reading anything
 * (the url is not even parsed). It keeps no reference to a web contents (a WeakSet of the ones it has hooked; the handler closes over nothing but the emitter's own `wc`, read once, synchronously).
 * Skipped: tabs the agent holds (their events come through onTabAddress), the agent's own holding page, anything that is not http(s) (acira://, chrome-error://, about:blank, devtools://, file:), and helper windows
 * (helper-windows.cjs registry). With the agent switched off (`enabled()` false) nothing is attached and nothing runs.
 */
'use strict';

const { registrableDomain } = require('./site-identity.cjs');

/**
 * @param {{electron: any, enabled: () => boolean, runActive: () => boolean, profileOfSession: (ses: any) => Promise<string|undefined>|string|undefined, isClaimed?: (wc: any) => boolean, isInert?: (url: string) => boolean, isHelper?: (wc: any) => boolean, note: (profileId: string, site: string) => void}} o
 */
function createPersonTabWatcher({ electron, enabled, runActive, profileOfSession, isClaimed, isInert, isHelper, note } = {}) {
  const hooked = new WeakSet();
  let started = false;
  let stopped = false;
  const created = (_e, wc) => on(wc);
  const on = (wc) => {
    try {
      if (!wc || hooked.has(wc) || typeof wc.on !== 'function') return;
      hooked.add(wc);
      wc.on('did-navigate', (event, url) => {
        try {
          if (stopped || (event && event.isMainFrame === false)) return; // the agent was shut down: its watcher is gone (a new start hooks again)
          if (!enabled() || !runActive()) return; // no run: nothing is read, nothing is kept
          const text = String(url || '');
          if (!/^https?:\/\//i.test(text)) return; // acira://, chrome-error://, about:blank, devtools://, file: ...
          if (typeof isInert === 'function' && isInert(text)) return; // the agent's own holding page
          if (typeof isClaimed === 'function' && isClaimed(wc)) return; // a tab the agent holds: its events come through onTabAddress
          if (typeof isHelper === 'function' && isHelper(wc)) return;
          let host = '';
          try { host = new URL(text).hostname; } catch { return; }
          const site = registrableDomain(host.toLowerCase());
          if (!site) return;
          const ses = wc.session; // read now: the tab may be gone when the profile lookup answers
          Promise.resolve(profileOfSession(ses)).then((profileId) => { if (typeof profileId === 'string' && profileId) note(profileId, site); }).catch(() => undefined);
        } catch { /* an event this watcher cannot read is ignored */ }
      });
    } catch { /* not hookable */ }
  };
  return {
    /** Hook every web contents (now and later). No-op when the agent is off or already started. Returns whether a listener was attached. */
    start() {
      if (started || stopped) return false;
      try { if (!enabled()) return false; } catch { return false; }
      if (!electron || !electron.app || typeof electron.app.on !== 'function') return false;
      started = true;
      try { electron.app.on('web-contents-created', created); } catch { /* no feed */ }
      try { if (electron.webContents && typeof electron.webContents.getAllWebContents === 'function') for (const wc of electron.webContents.getAllWebContents()) on(wc); } catch { /* none yet */ }
      return true;
    },
    /** The agent was shut down: the app listener goes and every hooked page's handler stops at once (they no longer reach this agent's host or runs). */
    stop() {
      stopped = true;
      try { if (started && electron && electron.app && typeof electron.app.removeListener === 'function') electron.app.removeListener('web-contents-created', created); } catch { /* gone */ }
    },
    started: () => started,
  };
}

module.exports = { createPersonTabWatcher };
