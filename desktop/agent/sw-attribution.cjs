'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C2 (item 2): requests made by a page's SERVICE WORKER (or another worker with no frame of its own) belong to no web contents in Electron's webRequest details
// (no webContentsId, no frame; only `initiatorOrigin` = the worker's origin), so the egress sentinel could not tell WHICH agent tab caused them. A page that uses a service worker
// has all its network traffic seen this way, and a worker can also post what the agent typed on a page long after the page's own request left.
//
// What Electron 44 exposes for these requests is the origin and nothing about the client page (webRequest has no serviceWorkerVersionID / client id; session.serviceWorkers says which
// worker is running, not which request it is making), so the exact tab cannot be named. The STRICTER rule is applied instead, deterministically, with no model and no question:
//   * every agent-held tab (a trial hold or a watched tab) whose current document or any earlier document in this run has that origin is a candidate;
//   * a candidate that holds a trial parks the request in that trial (the tab acted on most recently first), exactly like a page request would be;
//   * EVERY candidate watch judges the request with its own sentinel and classifier (what was typed, registered, carried from another site, the exfiltration shapes): a hit by any one tab
//     holds it for that tab's run; only when all of them pass does it go out. A tab that passed does not learn the destination if another tab's judgement then holds or drops the request;
//   * a worker of an origin with no agent-held tab is nobody's request: it passes untouched (the person's own tabs are never judged).
// There is no time window: like a page request, it is judged whenever the tab is agent-held; the sentinel's own fast paths (a destination the tab already talks to, a passive GET) keep
// ordinary background traffic of a page from ever being a question.

const WEB_ORIGIN = /^https?:\/\/[^/\s]+$/i;

/** The web origin a request that belongs to no tab comes from (a service worker, a shared worker), '' when it is not one (a tab request, an extension, nothing known). */
function workerOrigin(details, originOf) {
  if (!details || (Number.isInteger(details.webContentsId) && details.webContentsId > 0)) return '';
  const io = typeof details.initiatorOrigin === 'string' && details.initiatorOrigin !== 'null' ? details.initiatorOrigin : originOf(details.referrer || '');
  return WEB_ORIGIN.test(io || '') ? io : '';
}

function liveOrigin(wc) {
  try { return wc && !(typeof wc.isDestroyed === 'function' && wc.isDestroyed()) && typeof wc.getURL === 'function' ? new URL(wc.getURL()).origin : ''; } catch { return ''; }
}

/** Every agent-held tab of `origin` in this hub: {trials, watches}, the tab the agent acted on most recently first. */
function tabsOfOrigin(hub, origin) {
  const actedOf = wcId => { const w = hub.watches.get(wcId); return (w && w.actionAt) || 0; };
  const trials = [...hub.trials].filter(tr => (tr.live || tr.draining) && ((tr.origins && tr.origins.has(origin)) || liveOrigin(tr.wc) === origin)).sort((a, b) => actedOf(b.wcId) - actedOf(a.wcId));
  const watches = [...hub.watches.values()].filter(w => (w.origins && w.origins.has(origin)) || liveOrigin(w.wc) === origin).sort((a, b) => (b.actionAt || 0) - (a.actionAt || 0));
  return { trials, watches };
}

/**
 * The attribution of a worker request: {trial?, watch?, also, via:'page_less', worker:true} or null (no agent-held tab of that origin). `also` = the other watches that must judge it as well (the trial's
 * own tab is judged by the trial hold itself).
 */
function attributeWorker(hub, details, originOf) {
  const origin = workerOrigin(details, originOf);
  if (!origin) return null;
  const { trials, watches } = tabsOfOrigin(hub, origin);
  if (trials.length) { const own = new Set(trials.map(tr => tr.wcId)); return { trial: trials[0], also: watches.filter(w => !own.has(w.wcId)), via: 'page_less', worker: true }; }
  if (watches.length) return { watch: watches[0], also: watches.slice(1), via: 'page_less', worker: true };
  return null;
}

/**
 * Judges a worker request with each watch's sentinel in turn. Returns undefined when every one passes, else the first hold (a promise) / cancel. A tab that passed does not learn the
 * destination ("known") when a later tab's judgement holds or drops the request.
 */
function judgeAll(hub, watches, details, via) {
  const passed = [];
  hub.workerCall = true;
  try {
    for (const w of watches) {
      const before = new Set(w.known);
      const out = hub.sentinel(w, details, via);
      if (out !== undefined) { for (const p of passed) p.w.known = p.before; return out; }
      passed.push({ w, before });
    }
  } finally { hub.workerCall = false; }
  return undefined;
}

module.exports = { workerOrigin, liveOrigin, tabsOfOrigin, attributeWorker, judgeAll };
