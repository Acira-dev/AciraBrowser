// SPDX-License-Identifier: AGPL-3.0-only
/* GUARD FIX22b item A (RULED 11 Dec 2026 by the team): how was the tab's CURRENT main-frame document loaded: by a plain GET, or not?
 *
 * Why: the core labels a page PUBLIC only when a set of facts are all positive (packages/agent-core/src/policy/labels.ts); one of them is "the document came from a plain GET" (a POST result can show private
 * data under a public-looking address). The core knows it for the tabs the run opened; for a tab the PERSON had open it never knew, so such a page could never be proven public, whatever its twin showed.
 *
 * What is observed, with which Electron APIs, and why that is sound:
 *   - `session.webRequest` through the browser's own request pipeline (`observeRequests`, phases 'before' and 'redirect' only: nothing about headers or responses): every hop of a MAIN-FRAME load, its `method` and
 *     request `id` (the id is the same across the redirect hops of one request; the 'redirect' event also links a hop to its chain when an engine hands it another id).
 *   - `webContents` 'did-navigate' (a main-frame navigation COMMITTED, with the final address) and 'did-navigate-in-page' (a same-document navigation: pushState, replaceState, a #fragment change).
 * A request is bound to a document only at COMMIT, by address, and only once: the document on screen is "loaded by GET" when the chain that committed it began with a GET and every hop was a GET (no POST, no
 * redirect chain that began with a POST). A navigation that started and never committed (cancelled, blocked, an error page) changes nothing about the document on screen. A commit that no observed request
 * explains (a tab restored before the browser watched, history served without a request, a back / forward from a cache) is UNKNOWN, never the old answer. Same-document navigations are noted (`inPage`).
 * If any step cannot be observed, the answer is left out (undefined): the core then treats the tab exactly as before (unproven). Only booleans leave this file: no address, no method, no request id.
 */
'use strict';

const MAX_TABS = 600;

/** the address of a document without its #fragment (a fragment is never sent and never changes the document) */
function keyOf(url) {
  try { const u = new URL(String(url)); u.hash = ''; return u.href; } catch { return ''; }
}

/** @param {{max?: number}} [o] */
function createDocLoadTracker({ max = MAX_TABS } = {}) {
  /** web contents id -> the latest started main-frame request chain: {id, post, key, hop, used, unusable} */
  const pending = new Map();
  /** web contents id -> the document that committed: {get, key, inPage} */
  const committed = new Map();
  const bound = (m) => { while (m.size > max) m.delete(m.keys().next().value); };
  const mainOf = (d) => (d && typeof d === 'object' && d.resourceType === 'mainFrame' && Number.isSafeInteger(d.webContentsId) ? d : null);
  const isGet = (m) => typeof m === 'string' && m.toUpperCase() === 'GET';
  return {
    /** onBeforeRequest of a main-frame request: the first hop starts a chain, a later hop (same request id, or the one right after a redirect event) joins it */
    noteRequest(details) {
      try {
        const d = mainOf(details);
        if (!d) return;
        const rec = pending.get(d.webContentsId);
        const id = Number.isSafeInteger(d.id) ? d.id : undefined;
        const key = keyOf(d.url);
        if (rec && !rec.used && ((id !== undefined && rec.id === id) || rec.hop)) {
          rec.post = rec.post || !isGet(d.method);
          rec.key = key;
          rec.hop = false;
          if (id !== undefined && rec.id === undefined) rec.id = id;
          return;
        }
        pending.delete(d.webContentsId);
        pending.set(d.webContentsId, { id, post: id === undefined || !isGet(d.method), key, hop: false, used: false }); // no request id = the chain cannot be followed: not a GET
        bound(pending);
      } catch { /* an unreadable event: the document stays unknown */ }
    },
    /** onBeforeRedirect of a main-frame request: the next main-frame request of this tab is the next hop of the same chain */
    noteRedirect(details) {
      try {
        const d = mainOf(details);
        if (!d) return;
        const rec = pending.get(d.webContentsId);
        if (rec && !rec.used) { rec.hop = true; rec.post = rec.post || !isGet(d.method); }
      } catch { /* ignored */ }
    },
    /** 'did-start-navigation' (main frame, not a same-document one): a NEW navigation begins; the request of an earlier one that never committed must not explain this one's commit */
    noteStart(wcId) { try { pending.delete(wcId); } catch { /* ignored */ } },
    /** 'did-navigate': a main-frame document committed at `url` */
    noteCommit(wcId, url) {
      try {
        if (!Number.isSafeInteger(wcId)) return;
        const key = keyOf(url);
        const rec = pending.get(wcId);
        if (rec && !rec.used && key && rec.key === key) {
          rec.used = true;
          committed.delete(wcId);
          committed.set(wcId, { get: !rec.post, key, inPage: false });
          bound(committed);
        } else committed.delete(wcId); // no observed request explains this document: unknown
      } catch { /* ignored */ }
    },
    /** 'did-navigate-in-page' (main frame): the document on screen changed in place */
    noteInPage(wcId, _url) {
      try { const c = committed.get(wcId); if (c) c.inPage = true; } catch { /* ignored */ }
    },
    /** What is known about the document of tab `wcId` when it is at `url`: {loadedByGet, inPage} (booleans), or undefined = not observed. */
    get(wcId, url) {
      try {
        const c = committed.get(wcId);
        if (!c || !c.key || keyOf(url) !== c.key) return undefined;
        return { loadedByGet: c.get, inPage: c.inPage };
      } catch { return undefined; }
    },
    forget(wcId) { pending.delete(wcId); committed.delete(wcId); },
  };
}

/**
 * Wires a tracker to Electron: every session (found now through the tabs that exist, and every one created later) gets a light request observer; every web contents (existing and created later) reports its main-frame
 * commits, same-document navigations and its end. `onSession(ses)` lets the host hang its other per-session observers on the same early moment. Never throws; a missing API just means nothing is observed (unknown).
 * GUARD FIX26 (item 2): `onContents(wc)` is told once for every web contents (the ones that exist now and each one created later), so the host can attach its OTHER passive observers (the facts of a document: HTTP
 * authentication, connected address, redirect chain) to the session of every tab from the start, not only once an agent task claims a tab. A session no web contents uses (the private twin session) gets nothing.
 * @param {{electron: any, observeRequests?: Function, tracker: ReturnType<typeof createDocLoadTracker>, onSession?: (ses: any) => void, onContents?: (wc: any) => void, log?: (...a: any[]) => void}} o
 */
function watchDocLoads({ electron, observeRequests, tracker, onSession, onContents, log = () => {} } = {}) {
  const sessions = new WeakSet();
  const contents = new WeakSet();
  const watchSession = (ses) => {
    try {
      if (!ses || typeof ses !== 'object' || sessions.has(ses)) return;
      sessions.add(ses);
      try { if (typeof onSession === 'function') onSession(ses); } catch (error) { log('doc-load onSession', error && error.message); }
      if (typeof observeRequests === 'function') {
        observeRequests(ses, {
          phases: ['before', 'redirect'],
          notify(phase, details) {
            if (phase === 'before') tracker.noteRequest(details);
            else if (phase === 'redirect') tracker.noteRedirect(details);
          },
        });
      }
    } catch (error) { log('doc-load session', error && error.message); }
  };
  const watchContents = (wc) => {
    try {
      if (!wc || typeof wc.on !== 'function' || contents.has(wc)) return;
      contents.add(wc);
      watchSession(wc.session);
      try { if (typeof onContents === 'function') onContents(wc); } catch (error) { log('doc-load onContents', error && error.message); }
      const id = wc.id;
      wc.on('did-start-navigation', (event, _url, inPlace, isMainFrame) => {
        // Electron raises this with a details object on the event (isMainFrame / isSameDocument / isInPlace) or, in older versions, as arguments; a start that cannot be read as "a sub-frame or a same-document one" forgets the request (unknown)
        const main = event && event.isMainFrame !== undefined ? event.isMainFrame : isMainFrame;
        const same = event && event.isSameDocument !== undefined ? event.isSameDocument : event && event.isInPlace !== undefined ? event.isInPlace : inPlace;
        if (main === false || same === true) return;
        tracker.noteStart(id);
      });
      wc.on('did-navigate', (event, url) => { if (event && event.isMainFrame === false) return; tracker.noteCommit(id, url); });
      wc.on('did-navigate-in-page', (event, url, isMainFrame) => { if ((event && event.isMainFrame === false) || isMainFrame === false) return; tracker.noteInPage(id, url); });
      wc.on('destroyed', () => tracker.forget(id));
    } catch (error) { log('doc-load contents', error && error.message); }
  };
  try {
    const app = electron && electron.app;
    if (app && typeof app.on === 'function') {
      app.on('session-created', (ses) => watchSession(ses));
      app.on('web-contents-created', (_event, wc) => watchContents(wc));
    }
  } catch (error) { log('doc-load app events', error && error.message); }
  try {
    const all = electron && electron.webContents && typeof electron.webContents.getAllWebContents === 'function' ? electron.webContents.getAllWebContents() : [];
    for (const wc of all) watchContents(wc);
  } catch (error) { log('doc-load existing', error && error.message); }
  return { watchSession, watchContents };
}

module.exports = { createDocLoadTracker, watchDocLoads, keyOf };
