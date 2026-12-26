// SPDX-License-Identifier: AGPL-3.0-only
/* Mail codes: the Gmail web reader. One implementation of the reader interface that mail-code.cjs asks for:
 *
 *   reader.open({profileId, signal}) -> session {readNewest({senderDomains, sinceMs, signal}) -> {ok:true, mails:[MailFact]} | {ok:false, reason}, close()}
 *   (open() throws {reason:'not_signed_in' | 'unavailable'})
 *
 * It reuses the person's OWN signed-in Gmail in THIS profile's session: one hidden window (never a tab, never shown, never driven by the model, no debugger lease), opened for the one
 * request and destroyed at its end. It searches for the page's own sender domains with a time bound (`from:(site.com) after:<epoch seconds>`), reads the LIST rows (sender address,
 * subject) of at most three results, opens only rows whose sender address belongs to those domains, and reads from each opened message just: the sender address, a bounded text, and the
 * host names of its links. Nothing else of the mailbox is read, kept or logged, and what is read stays in this process: it goes to the matcher and is dropped.
 *
 * HOW ROBUST THIS IS (honest): the selectors are Gmail's own markup (tr.zA rows, span[email], .bog subject, div.a3s message body, .gD[email] sender). Gmail's class names are minified and have
 * been stable for years, but Google may change them without notice; when they change the reader finds no rows, reports "no new code" and the person types the code (a safe failure, never a
 * wrong fill). It cannot work when the profile is not signed in to Gmail (Google shows its sign-in page: reported as not_signed_in), with Google Workspace accounts that block it, with
 * Gmail's "basic HTML" view, or when Gmail asks a question (a "choose an account" page, an offline banner). Timing: loading Gmail takes about 5 to 15 seconds, then one search per poll.
 * The `after:` operator gives the freshness (to the second); the displayed time is only minutes, so it is never used to judge freshness. */
'use strict';

const GMAIL_BASE = 'https://mail.google.com';
const MAX_MESSAGES = 3;
const BODY_CHARS = 4000;

const READY_FN = `(() => ({host: location.host, path: location.pathname, main: !!document.querySelector('div[role="main"]'), signin: !!document.querySelector('input[type="password"], #identifierId, form[action*="signin"]')}))()`;

const LIST_FN = `(() => {
  const main = document.querySelector('div[role="main"]');
  if (!main) return {rows: [], ready: false, hash: location.hash};
  const rows = Array.from(main.querySelectorAll('tr.zA')).slice(0, 6).map((r, i) => {
    const s = r.querySelector('span[email]');
    const subject = r.querySelector('.bog');
    const snippet = r.querySelector('.y2');
    return {i, from: s ? String(s.getAttribute('email') || '') : '', subject: subject ? String(subject.textContent || '').slice(0, 200) : '', snippet: snippet ? String(snippet.textContent || '').slice(0, 200) : ''};
  });
  const empty = /no messages matched|nothing matched|didn.?t match any|no conversations/i.test(main.innerText || '') ? true : false;
  return {rows, ready: rows.length > 0 || empty, hash: location.hash};
})()`;

const openFn = index => `(() => {
  const main = document.querySelector('div[role="main"]');
  const row = main && main.querySelectorAll('tr.zA')[${Number(index) | 0}];
  if (!row) return false;
  const cell = row.querySelector('td.a4W') || row.querySelector('.bog') || row;
  for (const type of ['mousedown', 'mouseup', 'click']) cell.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, view: window}));
  return true;
})()`;

const BODY_FN = `(() => {
  const bodies = Array.from(document.querySelectorAll('div.a3s'));
  if (!bodies.length) return null;
  const last = bodies[bodies.length - 1];
  const hosts = [];
  const urls = [];
  for (const a of last.querySelectorAll('a[href]')) {
    try { const u = new URL(a.href, location.href); if (u.protocol === 'https:' || u.protocol === 'http:') { hosts.push(u.hostname.toLowerCase()); if (urls.length < 40) urls.push(u.href.slice(0, 2048)); } } catch (e) { /* not a link */ }
    if (hosts.length >= 40) break;
  }
  const senders = Array.from(document.querySelectorAll('.gD[email]'));
  return {text: String(last.innerText || '').slice(0, ${BODY_CHARS}), hosts, urls, sender: senders.length ? String(senders[senders.length - 1].getAttribute('email') || '') : ''};
})()`;

const fail = reason => Object.assign(new Error('mail reader: ' + reason), {reason});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, ms, step = 400) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() >= end) return null;
    await sleep(step);
  }
}

/** Gmail rewrites the spaces of a search typed into the address bar hash to "+" ("#search/from:(a.com)+after:123"): compare with them put back. Real Gmail, 24 Nov 2026. */
function hashMatchesQuery(hash, query) {
  let h = String(hash || '').replace(/\+/g, ' ');
  try { h = decodeURIComponent(h); } catch { /* keep the raw text */ }
  return h.includes(query);
}

/** True when `address` ("a@mail.example.com") belongs to one of `domains` (the domain itself or a sub-domain of it). */
function addressInDomains(address, domains) {
  const at = String(address || '').lastIndexOf('@');
  if (at < 0) return false;
  const host = address.slice(at + 1).toLowerCase();
  return domains.some(d => host === d || host.endsWith('.' + d));
}

/**
 * @param {{
 *   openPage: (profileId: string, url: string) => Promise<{evaluate(src: string): Promise<any>, url(): string, close(): void}>,
 *   baseUrl?: string, log?: (...args: unknown[]) => void, loadMs?: number, listMs?: number, bodyMs?: number
 * }} options
 */
function createGmailReader({openPage, baseUrl = GMAIL_BASE, log = () => {}, loadMs = 25000, listMs = 12000, bodyMs = 10000}) {
  const baseHost = new URL(baseUrl).host;
  return {
    id: 'gmail',
    async open({profileId}) {
      let page;
      try { page = await openPage(profileId, `${baseUrl}/mail/u/0/#inbox`); } catch (error) { throw fail(error && error.reason === 'not_signed_in' ? 'not_signed_in' : 'unavailable'); }
      let state;
      try {
        state = await until(async () => { const s = await page.evaluate(READY_FN).catch(() => null); return s && (s.main || s.signin || s.host !== baseHost) ? s : null; }, loadMs, 500);
      } catch { state = null; }
      if (!state) { page.close(); throw fail('unavailable'); }
      if (state.host !== baseHost || state.signin) { page.close(); throw fail('not_signed_in'); }
      let closed = false;
      let searchedOnce = false; // across the polls of this session
      const session = {
        async readNewest({senderDomains, sinceMs, wantLinks}) {
          const domains = (senderDomains || []).map(d => String(d).toLowerCase()).filter(d => /^[a-z0-9.-]+$/.test(d)).slice(0, 12);
          if (!domains.length) return {ok: true, mails: []};
          const query = `from:(${domains.join(' OR ')}) after:${Math.floor(Math.max(0, sinceMs) / 1000)}`;
          const hash = '#search/' + encodeURIComponent(query);
          // Setting the hash it already has does nothing: Gmail would keep showing the result list of the PREVIOUS poll, so a mail that arrived in between would never appear. Going
          // through the inbox first makes Gmail run the search again every time (found by review of the poll loop, 24 Nov 2026).
          const search = async () => {
            if (searchedOnce) { await page.evaluate(`(() => { location.hash = ${JSON.stringify('#inbox')}; return true; })()`); await sleep(700); }
            searchedOnce = true;
            await page.evaluate(`(() => { location.hash = ${JSON.stringify(hash)}; return true; })()`);
            await sleep(900);
            return until(async () => { const l = await page.evaluate(LIST_FN).catch(() => null); return l && l.ready && hashMatchesQuery(l.hash, query) ? l : null; }, listMs, 500);
          };
          const list = await search();
          if (!list) return {ok: true, mails: []};
          // only rows from the page's own sender domains are ever opened
          const wanted = list.rows.filter(r => addressInDomains(r.from, domains)).slice(0, MAX_MESSAGES);
          const mails = [];
          for (const [n, row] of wanted.entries()) {
            if (n > 0) { const again = await search(); if (!again) break; }
            const index = (await page.evaluate(LIST_FN).catch(() => ({rows: []}))).rows.findIndex(r => r.from === row.from && r.subject === row.subject);
            if (index < 0) continue;
            await page.evaluate(openFn(index));
            const body = await until(async () => page.evaluate(BODY_FN).catch(() => null), bodyMs, 500);
            if (!body) continue;
            const from = addressInDomains(body.sender, domains) ? body.sender : row.from;
            const fact = {from, afterRequest: true, subject: row.subject, text: String(body.text || ''), linkHosts: Array.isArray(body.hosts) ? body.hosts.slice(0, 40) : []};
            // MAGIC LINKS (VAULT3): the full link addresses leave the reader ONLY when the sign-in LINK service asks for them (wantLinks); the code service never gets one
            if (wantLinks === true) fact.links = Array.isArray(body.urls) ? body.urls.slice(0, 40) : [];
            mails.push(fact);
          }
          return {ok: true, mails};
        },
        async close() { if (closed) return; closed = true; try { page.close(); } catch { /* gone */ } },
      };
      return session;
    },
  };
}

/**
 * The hidden window the Gmail reader reads in: the profile's own session (its cookies are the person's sign-in), no tab, no agent lease, only the webmail's own host reachable
 * (and Google's sign-in page, so a signed-out profile is recognised). Destroyed by close().
 * @param {{electron: any, profileSession: (profileId: string) => any, allowHosts?: string[]}} o
 */
function createHiddenPageFactory({electron, profileSession, allowHosts = ['mail.google.com', 'accounts.google.com']}) {
  return async function openPage(profileId, url) {
    const session = profileSession(profileId);
    if (!session || !electron || !electron.BrowserWindow) throw fail('unavailable');
    const win = require('./helper-windows.cjs').register(new electron.BrowserWindow({show: false, width: 1180, height: 820, skipTaskbar: true, webPreferences: {session, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false}}));
    const wc = win.webContents;
    const hostOk = target => { try { const u = new URL(target); return (u.protocol === 'https:' || u.protocol === 'http:') && allowHosts.includes(u.host); } catch { return false; } };
    try { wc.setAudioMuted(true); } catch { /* ignore */ }
    wc.setWindowOpenHandler(() => ({action: 'deny'}));
    wc.on('will-navigate', (event, target) => { if (!hostOk(target)) event.preventDefault(); });
    wc.on('will-redirect', (event, target) => { if (!hostOk(target)) event.preventDefault(); });
    const close = () => { try { if (!win.isDestroyed()) win.destroy(); } catch { /* gone */ } };
    try {
      await Promise.race([wc.loadURL(url), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 30000))]);
    } catch (error) {
      // a redirect to Google's sign-in cancels the first load with ERR_ABORTED: the page is still there to be recognised
      if (!hostOk(wc.getURL() || '')) { close(); throw fail('unavailable'); }
    }
    return {evaluate: src => wc.executeJavaScript(src, true), url: () => wc.getURL(), close};
  };
}

/** Test only: the base address of the fixture webmail, honoured ONLY in a disposable test profile (ACIRA_BROWSER_TEST_DATA) and only for an http *.test / localhost host. Never in a real profile. */
function fixtureBaseFrom(env) {
  const raw = env && env.ACIRA_MAIL_FIXTURE_BASE;
  if (!raw || !env.ACIRA_BROWSER_TEST_DATA) return null;
  try { const u = new URL(raw); return u.protocol === 'http:' && /(?:.test|.localhost|^localhost)$/.test(u.hostname) ? u.origin : null; } catch { return null; }
}

module.exports = {fixtureBaseFrom, createGmailReader, createHiddenPageFactory, addressInDomains, hashMatchesQuery, GMAIL_BASE, LIST_FN, BODY_FN, READY_FN};
