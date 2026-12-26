'use strict';
/* The first hop of an update request that carries the pass holder's identity (Acira-Key, Acira-Sig, ...), read WITHOUT fetch.
 *
 * Why: the Insider function answers a file request with a 302 to a short-lived storage link, and the identity must go to the Insider origin and no further. That needs the redirect
 * read by hand, and Electron's own fetch (session.fetch / net.fetch) cannot do it: it builds a ClientRequest that listens for no "redirect" event, so with redirect:'manual' the
 * promise REJECTS with "Redirect was cancelled" (Electron 45.2.1), it never answers the 3xx. ClientRequest itself can: with redirect:'manual' it emits "redirect" (status, method, new
 * address, headers) and, unless followRedirect() is called inside that event, ends the request with the cancelled-redirect error. This takes the new address from the event, lets the
 * request die (it is wanted), and answers {redirect:{status, location}}; any other answer is turned into a fetch Response (status, headers, a web stream of the body) so the
 * caller streams it as it streams a fetch's. The same session as the updater's fetch (its proxy and certificate rules), no custom protocol handlers, and never a second try without
 * the manual policy: an error that is not the cancelled redirect is the caller's error.
 *
 * Injected (net, session, Response, Headers, toWeb) so the bench drives it with a stand-in for Electron's net; main wires the real ones (app-updater.cjs updaterFirstHop). */
const { Readable } = require('node:stream');

const NO_BODY = new Set([101, 204, 205, 304]);

function createFirstHop({ net, session, ResponseClass = globalThis.Response, HeadersClass = globalThis.Headers, toWeb = (stream) => Readable.toWeb(stream) }) {
  return function firstHop(url, init = {}) {
    return new Promise((resolve, reject) => {
      let settled = false, request = null;
      // the abort listener stays while a response streams (an abort must stop the body, as it does for fetch); it goes when the hop ends in a redirect or an error
      const finish = (how, value, streaming = false) => { if (settled) return; settled = true; if (!streaming) init.signal?.removeEventListener?.('abort', onAbort); how(value); };
      const aborted = () => Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
      function onAbort() { try { request?.abort(); } catch { /* already over */ } finish(reject, aborted()); }
      try {
        if (init.signal?.aborted) return reject(aborted());
        const headers = {};
        for (const [name, value] of Object.entries(init.headers || {})) if (value !== undefined && value !== null) headers[name] = String(value);
        request = net.request({ url: String(url), method: 'GET', headers, session, redirect: 'manual', bypassCustomProtocolHandlers: true });
        init.signal?.addEventListener?.('abort', onAbort, { once: true });
        request.on('redirect', (status, _method, location) => { // followRedirect() is NOT called: the request ends by itself
          finish(resolve, { redirect: { status: Number(status), location: String(location || '') } });
          try { request.abort(); } catch { /* already over */ }
        });
        request.on('response', (message) => {
          try {
            const answer = new HeadersClass();
            for (const [name, value] of Object.entries(message.headers || {})) for (const one of Array.isArray(value) ? value : [value]) if (one !== undefined) answer.append(name, String(one));
            const body = NO_BODY.has(message.statusCode) ? null : toWeb(message);
            finish(resolve, { response: new ResponseClass(body, { status: message.statusCode, statusText: message.statusMessage || '', headers: answer }) }, true);
          } catch (error) { finish(reject, error); }
        });
        request.on('error', (error) => finish(reject, error)); // after a redirect was read this is the cancelled-redirect error: settled already, so ignored
        request.end();
      } catch (error) { finish(reject, error); }
    });
  };
}

module.exports = { createFirstHop };
