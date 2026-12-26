// SPDX-License-Identifier: AGPL-3.0-only
/* Magic links: the redirect follower of the TRUSTED layer. A mail provider's click-tracking link (sendgrid.net, mandrillapp.com, ...) redirects to the real address; the vault must know
 * where it ENDS before it opens anything, and the destination site must be the site that asked. Rules (each one tested in tests/agent-shell/link-resolver.test.cjs):
 *   - only a host the caller says is click-tracking infrastructure is ever requested; the first address that is NOT such a host is returned WITHOUT being requested (a request to the real
 *     link would use up its one-time token: it is opened once, by the vault, in the person's tab);
 *   - no cookies, no stored credentials, no referrer, nothing sent to a third party that a click would not send; a private in-memory session of its own;
 *   - at most `maxHops` hops and `totalMs` in all; anything that is not a plain 3xx with a Location (an error, a page, a loop, a non-http address) = "cannot tell" (undefined);
 *   - the answer is the final ADDRESS only, never a body, a header or a cookie.
 * `hop(url, signal)` is the one network step: `{status, location}` or undefined. `electronHop(net, session)` is the production one (Electron's network stack, redirect: 'manual'). */
'use strict';

const MAX_HOPS = 5;
const TOTAL_MS = 6000;

/** @param {{hop: (url: string, signal: AbortSignal) => Promise<{status: number, location?: string}|undefined>, isInfra: (host: string) => boolean, maxHops?: number, totalMs?: number}} o */
function createRedirectResolver({hop, isInfra, maxHops = MAX_HOPS, totalMs = TOTAL_MS}) {
  return async function resolve(startUrl, outer) {
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), totalMs);
    const onOuter = () => control.abort();
    if (outer) { if (outer.aborted) control.abort(); else outer.addEventListener('abort', onOuter, {once: true}); }
    try {
      const gone = new Promise(resolveGone => control.signal.addEventListener('abort', () => resolveGone(undefined), {once: true}));
      let current;
      try { current = new URL(startUrl); } catch { return undefined; }
      const seen = new Set();
      for (let i = 0; i <= maxHops; i++) {
        if (control.signal.aborted) return undefined;
        if (current.protocol !== 'https:' && current.protocol !== 'http:') return undefined;
        // the first address that is not tracking infrastructure is the end: it is NOT requested
        if (!isInfra(current.hostname)) return current.href;
        if (i === maxHops || seen.has(current.href)) return undefined;
        seen.add(current.href);
        let step;
        try { step = await Promise.race([hop(current.href, control.signal), gone]); } catch { return undefined; }
        if (!step || !(step.status >= 300 && step.status < 400) || typeof step.location !== 'string' || !step.location) return undefined;
        try { current = new URL(step.location, current.href); } catch { return undefined; }
      }
      return undefined;
    } finally {
      clearTimeout(timer);
      if (outer) outer.removeEventListener('abort', onOuter);
    }
  };
}

/** Electron's network stack in a private in-memory session: GET, no cookies, no credentials, redirects reported and NOT followed, the connection dropped after the headers. */
function electronHop(net, session) {
  return function hop(url, signal) {
    return new Promise((resolve) => {
      let done = false;
      let request;
      const finish = value => { if (done) return; done = true; try { request && request.abort(); } catch { /* already closed */ } resolve(value); };
      try {
        request = net.request({method: 'GET', url, redirect: 'manual', credentials: 'omit', useSessionCookies: false, ...(session ? {session} : {})});
      } catch { return resolve(undefined); }
      request.on('redirect', (status, _method, location) => finish({status, location}));
      request.on('response', response => {
        const header = response.headers && (response.headers.location || response.headers.Location);
        finish({status: response.statusCode, location: Array.isArray(header) ? header[0] : header});
      });
      request.on('error', () => finish(undefined));
      if (signal) { if (signal.aborted) return finish(undefined); signal.addEventListener('abort', () => finish(undefined), {once: true}); }
      try { request.end(); } catch { finish(undefined); }
    });
  };
}

module.exports = {createRedirectResolver, electronHop, MAX_HOPS, TOTAL_MS};
