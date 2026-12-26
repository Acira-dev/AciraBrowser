'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Signing in to an EXISTING Acira account with Google, Microsoft or GitHub from the browser itself (the agent has its own, packages/agent-core/src/cloud/signin.ts, which is not loaded while the agent is off). The same method:
//   1. a fresh PKCE pair; the verifier stays in this process and is used once;
//   2. a listener on 127.0.0.1 (a free port, GET of one path only, the Host header checked against a rebound name, only a page a person's tab goes to: a picture, a script or a fetch of another page is not one, ten minutes). A code that
//      cannot be changed for a session ends nothing: whoever sent it, the person's own return is still waited for (a few of them at most);
//   3. the service's own authorize page opens in an ordinary tab of the person's window (`openTab`, main's): nothing is injected into it or read from it;
//   4. the page comes back with a one-use code; the code and the verifier are changed for a session. A code minted for another verifier cannot be changed, so a forged return signs nobody in.
// The tab closes by itself when the attempt is over. Closing the tab, Cancel, saying no at the provider and the time limit all end it with nothing kept.
// An address the service does not know: public sign-up is on because the account is shared with the agent, so the SERVICE makes an account for it on the spot. That account holds nothing; the account service says so (stage 'empty') before
// anything is asked or kept. Should the service refuse instead (signup_disabled), the attempt ends as `no_account`.
const crypto = require('node:crypto');
const http = require('node:http');

const CALLBACK_PATH = '/acira-auth/callback', LIMIT_MS = 10 * 60 * 1000, MAX_CODES = 8;
/** The product's name for a provider -> the sign-in service's (the only place the two differ), and the scope Microsoft needs to give the address. */
const PROVIDERS = Object.freeze({ google: { wire: 'google' }, microsoft: { wire: 'azure', scopes: 'email' }, github: { wire: 'github' } });

const HEADERS = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer' };
const PAGE = (title, text) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;margin:20vh auto;max-width:26rem;padding:0 1rem;text-align:center}h1{font-size:1.25rem;font-weight:600}</style></head><body><h1>${title}</h1><p>${text}</p></body></html>`;

/** {verifier, challenge}: 48 random bytes and their S256 challenge, never used for a second attempt. */
function pkcePair(random = crypto.randomBytes) {
  const verifier = Buffer.from(random(48)).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

/** The listener: {redirectTo, close()}; `answer({code} | {error, errorCode})` is called for each return until close(). */
function listen(answer) {
  return new Promise((resolve, reject) => {
    let done = false, codes = 0;
    const server = http.createServer((req, res) => {
      const port = server.address()?.port, host = String(req.headers.host || '');
      let url = null;
      try { url = new URL(req.url || '/', `http://127.0.0.1:${port}`); } catch { /* not an address */ }
      if (req.method !== 'GET' || !url || url.pathname !== CALLBACK_PATH || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
      // Our own tab always comes back as a navigation. The browser says so in this header, which no page can set or leave out; what another page loads as a picture, a script or a fetch is told apart by it.
      const mode = req.headers['sec-fetch-mode'];
      if (mode !== undefined && mode !== 'navigate') { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
      const code = url.searchParams.get('code'), error = url.searchParams.get('error');
      if (!code && !error) { res.writeHead(400, HEADERS).end(PAGE('Sign-in did not finish', 'Go back to Acira and try again.')); return; }
      res.writeHead(200, HEADERS).end(PAGE(error ? 'Sign-in did not finish' : 'One moment', 'You can go back to Acira.'));
      if (done || codes >= MAX_CODES) return;
      if (code && !error) codes += 1; else done = true;
      answer(code && !error ? { code: code.slice(0, 2000) } : { error: String(error || 'failed').slice(0, 100), errorCode: String(url.searchParams.get('error_code') || '').slice(0, 100) });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject); server.on('error', () => { /* the attempt ends by its own clock */ });
      server.unref?.();
      resolve({ redirectTo: `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`, close() { done = true; try { server.close(); server.closeAllConnections?.(); } catch { /* closed */ } } });
    });
  });
}

/**
 * One attempt. `openTab(address)` -> {close(), select(), onClosed(fn) -> undo}; `end(result)` (it may be async: the tab closes after it) is called exactly once, unless the attempt is cancelled by its owner (`cancel()`, which says nothing back):
 *   {ok:true, session, person} | {ok:false, error: 'cancelled' (the person closed the tab or said no) | 'timeout' | 'no_account' | 'offline' | 'failed'}
 */
async function startProviderSignIn({ provider, client, session, openTab, end, random = crypto.randomBytes, setTimer = setTimeout, clearTimer = clearTimeout, limitMs = LIMIT_MS }) {
  const known = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;
  if (!known) throw new Error('Unknown provider.');
  const pair = pkcePair(random);
  let over = false, tab = null, undo = null, listener = null, refused = 0;
  const closeTab = () => { const open = tab; tab = null; if (open) void Promise.resolve().then(() => open.close()).catch(() => { /* already closed */ }); };
  /** The clock, the listener and the watch on the tab go; the tab itself only when the next step is known (`end` may take a moment to ask what the account holds), so the person comes back to that step and never to an old one. */
  const quiet = () => { clearTimer(timer); try { undo?.(); } catch { /* the window went */ } undo = null; listener?.close(); };
  const clear = () => { quiet(); closeTab(); };
  const finish = (result) => { if (over) return; over = true; quiet(); void Promise.resolve().then(() => end(result)).catch(() => { /* the owner's own */ }).then(closeTab); };
  const timer = setTimer(() => finish({ ok: false, error: 'timeout' }), limitMs);
  timer?.unref?.();
  const back = async (said) => {
    if (over) return;
    if (said.error) { finish({ ok: false, error: said.errorCode === 'signup_disabled' ? 'no_account' : said.error === 'access_denied' ? 'cancelled' : 'failed' }); return; }
    const made = await client.exchangeCode(said.code, pair.verifier, session);
    // Cancelled while the code was being changed: the session it brought is ended on the service and never kept.
    if (over) { if (made.ok) { try { await client.signOut(made.session.accessToken, session); } catch { /* best effort */ } } return; }
    // a code that is not for this attempt's verifier: somebody else's, or made up. The person's own return is still waited for (their tab, Cancel and the clock are as before)
    if (!made.ok && made.error !== 'offline') { if (++refused >= MAX_CODES) finish({ ok: false, error: 'failed' }); return; }
    finish(made.ok ? { ok: true, session: made.session, person: made.person } : { ok: false, error: 'offline' });
  };
  try {
    listener = await listen((said) => { void back(said).catch(() => finish({ ok: false, error: 'failed' })); });
    if (over) { listener.close(); return { cancel() {}, async focus() { return false; } }; }
    const opened = await openTab(client.authorizeUrl({ provider: known.wire, scopes: known.scopes, redirectTo: listener.redirectTo, challenge: pair.challenge }));
    if (over) void Promise.resolve().then(() => opened.close()).catch(() => { /* gone */ });
    else { tab = opened; undo = opened.onClosed?.(() => { tab = null; finish({ ok: false, error: 'cancelled' }); }) || null; }
  } catch (error) { over = true; clear(); throw error; }
  return {
    cancel() { over = true; clear(); },
    async focus() { if (over || !tab) return false; try { await tab.select(); return true; } catch { return false; } },
  };
}

module.exports = { startProviderSignIn, pkcePair, listen, PROVIDERS, CALLBACK_PATH, LIMIT_MS };
