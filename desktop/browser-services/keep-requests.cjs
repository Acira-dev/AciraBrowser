'use strict';
/**
 * A REQUEST OF THE MAIN PROCESS THAT IS GIVEN UP ON IS NOT CANCELLED IN THE ENGINE.
 *
 * Acira turns on Chromium's PartitionConnectionsByNetworkIsolationKey (engine-features.cjs: a Tor window's per-site circuits need it). With it, cancelling a request of the
 * main process that is still under way can stop Chromium's network service at an internal check (EXC_BREAKPOINT on its IO thread; 29 Nov and 14 Dec 2026). The service
 * comes back by itself, but a person has lost what was in the air: a page that was loading never finishes, a download freezes, and sites that sign in with a session
 * cookie are signed out.
 * 23 Dec 2026: that check is in the engine's report uploader (engine-features.cjs, REPORT_FEATURES): a cancelled request to a site that asks for error reports is
 * reported, and the report's upload crashed the service. Report uploads are now off, which closes it for every request of the main process, cancelled or not.
 * This module stays for 14.12; it can be retired later.
 *
 * Every such cancel in Electron goes through one place, ClientRequest._die: request.abort(), the time limit or signal of session.fetch / net.fetch, electron-updater's
 * own cancel, all of them end in `this._urlLoader.cancel()`. Here that one call is replaced, per request: the caller gets exactly what it got before (the promise
 * rejects, the stream errors, 'abort' is emitted), and the transfer itself is let run. What still arrives is thrown away, up to DRAIN_LIMIT; past that nothing more is
 * read, so a large download stops using the line and waits until the server or the system ends it.
 *
 * ONE CASE KEEPS THE REAL CANCEL: a redirect that is not followed. There the engine goes on to the new address unless it is cancelled, so letting it run would ask a
 * server nobody chose to ask, with the request's own headers (an Authorization line included). No answer body is in the air at that moment. Electron ends such a
 * request in three ways, all through _die: a 'manual' redirect not followed ('Redirect was cancelled'), a redirect under redirect: 'error' ("Attempted to redirect,
 * but redirect policy was 'error'"), and an abort() inside the 'redirect' event. Any error that speaks of a redirect is taken as this case: a real cancel there is
 * only what Electron does anyway.
 *
 * This leans on two private names of Electron (_die, _urlLoader). tests/keep-requests-engine.test.cjs runs the real engine and fails if an upgrade changes them;
 * without them the module says so in the log and leaves Electron as it is.
 */

const DRAIN_LIMIT = 8 * 1024 * 1024;
const REDIRECT_CANCELLED = 'Redirect was cancelled';
const REDIRECT_REFUSED = "Attempted to redirect, but redirect policy was 'error'";
const AT_REDIRECT = /redirect/i;

/** From now on this loader's cancel() only stops listening to it. */
function letRun(loader, limit) {
  if (!loader || loader.aciraLetRun) return;
  loader.aciraLetRun = true;
  loader.cancel = () => {
    let read = 0;
    loader.removeAllListeners();
    loader.on('error', () => {});
    loader.on('data', (_event, data, resume) => {
      read += data?.byteLength || 0;
      if (read <= limit) resume();
    });
  };
}

/** Patches the request class of `net` (Electron's, after `ready`). True when it is in place. */
function keepRequests(net, { limit = DRAIN_LIMIT, log = console } = {}) {
  let proto = null;
  // a request that is never ended sends nothing: it is here only to reach the class
  try { proto = Object.getPrototypeOf(net.request({ url: 'http://127.0.0.1:9/' })); } catch (error) { log.warn('Requests: the request class could not be reached:', error.message); }
  if (!proto || typeof proto._die !== 'function' || typeof proto.abort !== 'function') {
    log.warn('Requests: this Electron has no ClientRequest._die, so a given-up request is cancelled as Electron does it.');
    return false;
  }
  if (Object.hasOwn(proto, 'aciraKeepsRequests')) return true;
  const die = proto._die;
  proto._die = function (error) {
    // _followRedirectCb is set exactly while the 'redirect' event is being handled; the other two redirect cases arrive as their errors
    const message = String(error?.message || '');
    const atRedirect = Boolean(this._followRedirectCb) || message === REDIRECT_CANCELLED || message === REDIRECT_REFUSED || AT_REDIRECT.test(message);
    if (!atRedirect) letRun(this._urlLoader, limit);
    return die.call(this, error);
  };
  proto.aciraKeepsRequests = true;
  return true;
}

module.exports = { keepRequests, letRun, DRAIN_LIMIT, REDIRECT_CANCELLED, REDIRECT_REFUSED };
