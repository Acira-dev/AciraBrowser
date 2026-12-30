'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Acira Cloud accounts, Electron side (stream P). Wires the cloud client in agent-core (sign-in with PKCE through the SYSTEM browser,
// session refresh, plan / credits, Stripe Checkout and billing portal) to this machine:
//   - the session tokens are encrypted with SecretBox (Electron safeStorage / DPAPI) before they touch the disk; without OS
//     encryption they live in memory only and the person signs in again next launch
//   - links are opened with shell.openExternal, but only https (or http to this computer, for the local test stack)
//   - config comes from the environment, a dev-only `.env.local`, or a config file; with none of them the app is "offline":
//     Free, bring-your-own key / local models, and every method here still answers (nothing throws at the panel)
//
// F wires it in agent-main.cjs:
//   const cloudAuth = createCloudAuth({ core: require('./agent-core.cjs'), userDataDir, secretBox, shell, onChange: pushAccount });
//   for (const [name, fn] of Object.entries(cloudAuth.ipcHandlers())) handle(name, fn);   // account.state/refresh/signIn/cancelSignIn/signOut/upgrade/portal
//   providers.list  -> stored providers + cloudAuth.providerEntries()        (the 'acira' provider while included AI is usable)
//   provider 'acira-cloud' -> const { provider, fetch } = cloudAuth.resolveProvider(); createLanguageModel(provider, { fetch })
//   run start       -> cloudAuth.entitlements().maxParallelWorkers (R), .schedules (G), .phone (V), .externalAgents (G)
//   deep link       -> cloudAuth.handleDeepLink(url) for acira://auth/callback (only when redirect:'deeplink')
const fs = require('node:fs');
const path = require('node:path');
const identityMod = require('./account-identity.cjs'); // ACCT-ID: the person's name and picture

const ENV_KEYS = ['ACIRA_CLOUD_URL', 'ACIRA_CLOUD_ANON_KEY', 'ACIRA_CLOUD_FUNCTIONS_URL', 'ACIRA_AUTH_PROVIDERS', 'ACIRA_PHONE_PAGE_URL',
  // public legal / support links (the same names the functions read; builder P2): a development run can take them from .env.local
  'ACIRA_LEGAL_TERMS_URL', 'ACIRA_LEGAL_PRIVACY_URL', 'ACIRA_LEGAL_REFUND_URL', 'ACIRA_SUPPORT_EMAIL', 'ACIRA_SUPPORT_URL',
  // the optional sign-in CAPTCHA (a packaged build reads cloud-config.json captchaProvider / captchaSiteKey / captchaPageUrl instead)
  'ACIRA_CAPTCHA_PROVIDER', 'ACIRA_CAPTCHA_SITE_KEY', 'ACIRA_CAPTCHA_PAGE_URL'];
const KNOWN_PROVIDERS = ['google', 'github', 'microsoft'];
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const REFRESH_EVERY_MS = 15 * 60_000;

/** Only the cloud keys are ever read from a file: a dev `.env.local` also holds model keys that must not be touched here. */
function readEnvFile(file, fsApi) {
  const out = {};
  let text = '';
  try { text = fsApi.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || !ENV_KEYS.includes(m[1])) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

function readJson(file, fsApi) {
  try { return JSON.parse(fsApi.readFileSync(file, 'utf8')); } catch { return null; }
}

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const pause = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait available: the next try follows at once */ } };
/** Writes beside the file and renames over it. Windows can refuse the rename for a moment while a scanner or the indexer holds the file (EPERM, EACCES, EBUSY): tried again twice, 30 ms at most. `strict`: a write that still fails is thrown
 *  (the session file: the rotating pair then keeps the renewed session in memory and writes it again at the next use); otherwise it is swallowed (the app still works for this run). */
function writeAtomic(file, value, fsApi, { strict = false } = {}) {
  let temp = null;
  try {
    fsApi.mkdirSync(path.dirname(file), { recursive: true });
    temp = `${file}.${process.pid}.tmp`;
    fsApi.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    for (let attempt = 1; ; attempt++) {
      try { fsApi.renameSync(temp, file); break; } catch (error) { if (!BUSY.has(error && error.code) || attempt >= 3) throw error; pause(attempt * 10); }
    }
  } catch (error) {
    if (temp) { try { fsApi.rmSync(temp, { force: true }); } catch { /* the next write sweeps it */ } }
    // the text of a file-system error carries the path (the person's folder names): only its code travels
    if (strict) throw Object.assign(new Error(`the session file could not be written (${error && error.code ? error.code : 'error'})`), { code: error && error.code });
  }
}

function removeFile(file, fsApi) {
  try { fsApi.rmSync(file, { force: true }); } catch { /* already gone */ }
}

/** The IPC error convention of this app: "CODE: plain words" (the panel splits it back apart). */
function ipcError(e) {
  const code = e && typeof e.code === 'string' && /^[a-z_]+$/.test(e.code) ? e.code.toUpperCase() : 'ACCOUNT_ERROR';
  const message = e && typeof e.message === 'string' && e.message ? e.message : 'Something went wrong. Try again in a moment.';
  return new Error(`${code}: ${message}`);
}

function validSession(s) {
  return s && typeof s === 'object' && typeof s.accessToken === 'string' && typeof s.refreshToken === 'string'
    && typeof s.expiresAt === 'number' && typeof s.userId === 'string';
}

const offlineSnapshot = () => ({
  account: { signedIn: false, plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0, offline: true },
  entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true, maxSchedules: 3 },
  fetchedAt: 0, reachable: false, fromCache: false,
});

/** ACCT3: the files of one profile's agent account, keyed by the profile's stable id (':' and other path-unfriendly characters are percent-encoded; the name reads back with decodeURIComponent). */
const SAFE_PROFILE_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const validProfileId = (id) => typeof id === 'string' && SAFE_PROFILE_ID.test(id) && !/^\.+$/.test(id);
const encProfile = (id) => encodeURIComponent(id).replace(/\./g, '%2E');
const sessionFileOf = (dir, id) => path.join(dir, 'cloud-session', `${encProfile(id)}.json`);
const snapshotFileOf = (dir, id) => path.join(dir, 'cloud-account', `${encProfile(id)}.json`);
const creditFileOf = (dir, id) => path.join(dir, 'cloud-session', `${encProfile(id)}.credit.json`);
/** A removed profile: every file of its agent account goes (session, allowance, Insider record, name and picture). True: none is left. An encoded id has no '.', so another profile's files never match. */
function forgetAccountFiles(dir, id, fsApi = fs) {
  if (!validProfileId(id)) return true;
  let clean = true;
  for (const folder of ['cloud-session', 'cloud-account']) {
    let names = [];
    try { names = fsApi.readdirSync(path.join(dir, folder)); } catch { continue; } // never signed in
    for (const name of names) if (name.startsWith(`${encProfile(id)}.`)) { try { fsApi.rmSync(path.join(dir, folder, name), { force: true }); } catch { clean = false; } }
  }
  return clean;
}

/**
 * @param {{
 *   core: any,                                   // require('./agent-core.cjs'): must expose createCloud (flat or under `cloud`)
 *   userDataDir: string,
 *   secretBox: { available(): boolean, encrypt(s: string): string, decrypt(s: string): string },
 *   shell: { openExternal(url: string): Promise<void> | void },
 *   env?: Record<string, string | undefined>,
 *   devEnvFile?: string,                         // repo-root .env.local (development builds only)
 *   configFile?: string,                         // packaged or user config: { url, anonKey, functionsUrl }
 *   onChange?: (state: object) => void,          // push to the panel when the account changes
 *   redirect?: 'loopback' | 'deeplink',
 *   insiderProof?: (a: { profileId: string, accountId: string, url: string }) => ({ body: string, headers: object } | null), // INS1: insider-proof.cjs; absent = no Insider request is ever made
 *   fetchImpl?: typeof fetch, now?: () => number, fsApi?: typeof fs,
 *   setInterval?: typeof setInterval, clearInterval?: typeof clearInterval,
 *   log?: { warn?: Function },
 * }} opts
 */
function createUnit(opts, profileId) {
  const fsApi = opts.fsApi || fs;
  const dir = path.join(opts.userDataDir, 'acira-agent');
  // ACCT3: this unit is the agent's account of ONE browser profile (profileId; null = the anonymous unit that only reads the configuration and keeps nothing): its own session, snapshot and Insider record
  const sessionFile = profileId ? sessionFileOf(dir, profileId) : null;
  const snapshotFile = profileId ? snapshotFileOf(dir, profileId) : null;
  let forgotten = false; // its profile was removed (forget): an answer that was still on its way writes nothing back
  const writeFile = (...args) => { if (!forgotten) writeAtomic(...args); };
  const secretBox = opts.secretBox;
  const log = opts.log || {};
  const createCloud = opts.core && (opts.core.createCloud || (opts.core.cloud && opts.core.cloud.createCloud));

  const fromFile = opts.devEnvFile ? readEnvFile(opts.devEnvFile, fsApi) : {};
  const baseEnv = opts.env || process.env;
  const env = {};
  for (const key of ENV_KEYS) { const v = baseEnv[key] || fromFile[key]; if (v) env[key] = v; }
  // The release's own public config (desktop/agent/cloud-config.json inside app.asar, see public-config.cjs): used only when every value in it is a public one. A file that holds anything secret-looking, a
  // setting that is not on the list or an address that is not https is NOT trusted at all: the app then shows the honest "accounts are not set up" state instead of using part of it.
  const fileLoad = opts.configFile ? require('./public-config.cjs').load(opts.configFile, { fsApi }) : { config: null, reason: 'absent' };
  if (fileLoad.reason === 'untrusted' && typeof log.warn === 'function') log.warn('the release config was not used:', (fileLoad.problems || []).join(' | ').slice(0, 300));
  const fileConfig = fileLoad.config;
  // The optional sign-in CAPTCHA (cloud-config.json captchaProvider / captchaSiteKey / captchaPageUrl): the panel says a short check opens in the browser first.
  const captchaOn = [['ACIRA_CAPTCHA_PROVIDER', 'captchaProvider'], ['ACIRA_CAPTCHA_SITE_KEY', 'captchaSiteKey'], ['ACIRA_CAPTCHA_PAGE_URL', 'captchaPageUrl']].every(([envKey, fileKey]) => Boolean(env[envKey] || (fileConfig && fileConfig[fileKey])));
  const authProviders = String(env.ACIRA_AUTH_PROVIDERS || (fileConfig && Array.isArray(fileConfig.authProviders) ? fileConfig.authProviders.join(',') : '')).split(',').map(s => s.trim().toLowerCase()).filter(p => KNOWN_PROVIDERS.includes(p));

  // ---- session store: encrypted on disk when the OS can encrypt, memory only otherwise ----
  let memorySession = null;
  const sessionStore = {
    load() {
      if (memorySession) return memorySession;
      if (!sessionFile) return null;
      const raw = readJson(sessionFile, fsApi);
      if (!raw || raw.v !== 1 || typeof raw.cipher !== 'string') return null;
      try {
        const s = JSON.parse(secretBox.decrypt(raw.cipher));
        if (validSession(s)) { memorySession = s; return s; }
      } catch { /* undecryptable (another Windows user, reinstalled OS): sign in again */ }
      if (sessionFile) removeFile(sessionFile, fsApi);
      return null;
    },
    save(s) {
      memorySession = s;
      if (sessionFile && secretBox.available()) writeFile(sessionFile, { v: 1, cipher: secretBox.encrypt(JSON.stringify(s)) }, fsApi, { strict: true }); // a failure reaches the rotating pair, which keeps the pair and writes it again
    },
    clear() { memorySession = null; if (sessionFile) removeFile(sessionFile, fsApi); },
  };
  const snapshotCache = {
    load() { if (!snapshotFile) return null; const raw = readJson(snapshotFile, fsApi); return raw && raw.v === 1 && raw.snapshot && typeof raw.snapshot === 'object' ? raw.snapshot : null; },
    save(snapshot) { if (snapshotFile) writeFile(snapshotFile, { v: 1, snapshot }, fsApi); },
    clear() { if (snapshotFile) removeFile(snapshotFile, fsApi); },
  };

  // ---- the system browser: https, or http to this computer (the local test stack and stripe-mock) ----
  // ---- INS6: a provider's sign-in page opens in an ordinary FOREGROUND TAB of the person's own Acira window (opts.signInTab = the browser host's personTabs: no agent claim or lease, nothing injected or
  // recorded, never shown to a model). It closes by itself when the sign-in ends, focus goes back to the tab the panel is in, and closing it (or Cancel, or the 10-minute limit) ends the attempt.
  const tabs = opts.signInTab && typeof opts.signInTab.open === 'function' ? opts.signInTab : null;
  const AUTHORIZE_PATH = /\/auth\/v1\/authorize$/;
  const TAB_WATCH_MS = Number.isFinite(opts.tabWatchMs) ? opts.tabWatchMs : 400;
  // ---- GH1: the safety net. A provider can send the person to its own home page after sign-in instead of back to the authorize step (a sign-in page that lost its return target, a device or code check on the way).
  // While a sign-in the person started is pending, its tab sits idle on the provider's own origin, the address no longer carries the flow (it has no mention of OUR auth host, which every OAuth page of this flow
  // does, also inside an encoded return target) and the flow's own page was seen before: the very same authorize address is loaded in that same tab, ONCE. The address is the exact string opened at the start (same
  // state, same PKCE challenge, nothing taken from the page). The flow's verifier never leaves the sign-in controller and the host only answers a tab's address and "loading". Another origin, another tab, a person
  // who moved on, or an attempt that is over never triggers it. If the provider still does not send the person back, the sign-in card says what to do (signInHint) instead of staying silent.
  // GH2: and only when the page is finished with the person: no visible code / password / confirm field (signin-probe.cjs, read in the tab, three facts), no typing, clicking or scrolling for the settle time, the
  // document loaded and still. A page that still waits for them never starts a timer; the sentence then appears after HINT_AFTER_MS on one page, whatever the page shows.
  const FLOW_LIFETIME_MS = 10 * 60_000;
  const RESUME_SETTLE_MS = Number.isFinite(opts.resumeSettleMs) ? opts.resumeSettleMs : 25_000; // GH3: a page with no field gets a long, quiet wait (a security-key step shows no field and gets no input)
  const clock = () => (typeof opts.now === 'function' ? opts.now() : Date.now());
  // GH2: the net acts only when the page is finished with the person. The probe (signin-probe.cjs, run in the tab by the host) says whether the page still shows something to fill or press and how long the person has
  // been quiet in it. A host that cannot probe never resumes (it still tells the person what to do after HINT_AFTER_MS). A page that keeps a fake field visible can only keep the net from acting.
  const HINT_AFTER_MS = Number.isFinite(opts.hintAfterMs) ? opts.hintAfterMs : 60_000;
  const canWatch = Boolean(tabs && typeof tabs.state === 'function' && typeof tabs.navigate === 'function');
  const canProbe = canWatch && typeof tabs.probe === 'function';
  const webAddress = (v) => { try { const u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:' ? u : null; } catch { return null; } };
  /** True when the address (decoded up to three times: a return target is encoded inside the address, sometimes twice) names the host of this flow's authorize address. */
  function carriesFlow(address, host) {
    let text = String(address);
    const needle = String(host).toLowerCase();
    for (let i = 0; i < 4; i++) {
      if (text.toLowerCase().includes(needle)) return true;
      let next;
      try { next = decodeURIComponent(text); } catch { return false; }
      if (next === text) return false;
      text = next;
    }
    return false;
  }
  let nextVia = 'tab';
  let tab = null;
  let openSeq = 0; // 14.10: two sign-ins in a row (a double click, two windows): only the latest one's tab stays
  function pushState() { try { if (profileId && typeof opts.onChange === 'function') opts.onChange(state(), profileId); } catch { /* the panel may be closed */ } }
  async function closeSignInTab({ focus = true } = {}) {
    const t = tab;
    if (!t) return;
    tab = null;
    clearInterval(t.watch);
    if (t.off) { try { t.off(); } catch { /* gone */ } }
    try { await tabs.close(t.tabId); } catch { /* already closed */ }
    if (focus && t.prev) { try { await tabs.select(t.prev); } catch { /* the tab is gone */ } }
    pushState();
  }
  async function openInTab(url) {
    const my = ++openSeq;
    await closeSignInTab({ focus: false });
    let prev;
    try { prev = await tabs.current(); } catch { prev = undefined; }
    const { tabId } = await tabs.open({ url, ...(prev ? { afterTabId: prev } : {}) });
    if (my !== openSeq) { try { await tabs.close(tabId); } catch { /* already closed */ } return; } // a newer sign-in began while this tab opened: it would stay open on a finished attempt
    const start = webAddress(url);
    const t = { tabId, prev, off: null, watch: null, hint: null, flow: { url, host: start ? start.host : '', origin: start ? start.origin : '', startedAt: clock(), providerOrigin: null, freeSince: 0, movedOn: false, sawFlow: false, idleUrl: null, idleSince: 0, resumed: false, checking: false } };
    tab = t;
    t.off = tabs.onClosed(tabId, () => {
      if (tab !== t) return;
      tab = null;
      clearInterval(t.watch);
      if (cloud && cloud.signInPending()) cloud.cancelSignIn({ tabClosed: true }); // the person closed the sign-in tab: the attempt is over, listener stopped, state discarded (PAY15: unless the provider has already answered: then it is finished)
      pushState();
    });
    t.watch = setInterval(() => {
      if (tab !== t) { clearInterval(t.watch); return; } // a tab this module no longer follows: its watch ends
      if (!cloud) return;
      if (!cloud.signInPending()) { void closeSignInTab(); return; }
      void watchFlow(t).catch(() => undefined);
    }, TAB_WATCH_MS);
    if (t.watch.unref) t.watch.unref();
  }
  /** One look at the sign-in tab (GH1). Never throws into the timer; never runs two looks at once. */
  async function watchFlow(t) {
    const f = t.flow;
    if (!canWatch || f.checking || !f.host) return;
    f.checking = true;
    try {
      const s = await tabs.state(t.tabId);
      if (tab !== t || !s || typeof s.url !== 'string') return;
      const at = clock();
      if (s.loading) { f.idleUrl = null; f.idleSince = 0; f.freeSince = 0; return; }
      if (s.url !== f.idleUrl) { f.idleUrl = s.url; f.idleSince = at; f.freeSince = 0; } // a new page: evaluated afresh
      const where = webAddress(s.url);
      if (!where) return;
      // The start address' own host (the auth service, the return page of a loopback) and this computer are ours, not the provider's.
      if (where.host === f.host || LOOPBACK.has(where.hostname)) return;
      if (f.providerOrigin === null) f.providerOrigin = where.origin; // the first page that is not ours is the provider's own
      if (where.origin !== f.providerOrigin) { f.movedOn = true; return } // another origin never triggers anything, and a visit there ends the safety net for this attempt (the person went elsewhere)
      if (f.movedOn) return;
      if (carriesFlow(s.url, f.host)) { f.sawFlow = true; if (t.hint) { t.hint = null; pushState(); } return; }
      if (at - f.startedAt > FLOW_LIFETIME_MS) return;
      // GH2: is the page finished with the person? A page that still waits for them (a code, a device check, a field to fill) never starts a timer against them: the wait counts only while the page does not.
      const seen = canProbe ? await tabs.probe(t.tabId).catch(() => null) : null;
      if (tab !== t) return;
      if (seen && seen.ready && !seen.needsPerson) { if (!f.freeSince) f.freeSince = at; } else f.freeSince = 0;
      const finished = Boolean(seen && f.freeSince && at - f.freeSince >= RESUME_SETTLE_MS && at - f.idleSince >= RESUME_SETTLE_MS && seen.quietMs >= RESUME_SETTLE_MS);
      const longWait = at - f.idleSince >= HINT_AFTER_MS; // no return for a long time, whatever the page shows (also when a page hides a fake field)
      if (!(finished && !f.resumed && f.sawFlow)) {
        // No resume now: the one resume is spent and the page is finished, or nothing has come back for a long time: say what to do, once.
        if (((f.resumed && finished) || longWait) && !t.hint) { t.hint = 'press_continue'; pushState(); }
        return;
      }
      // The person has not moved on: read the tab again right before acting (same address, still idle, still finished, still quiet).
      const again = await tabs.state(t.tabId);
      const check = await tabs.probe(t.tabId).catch(() => null);
      if (tab !== t || !again || again.loading || again.url !== s.url || !check || !check.ready || check.needsPerson || check.quietMs < RESUME_SETTLE_MS || !cloud.signInPending()) return;
      f.resumed = true;
      f.sawFlow = false;
      f.idleUrl = null;
      f.idleSince = 0;
      f.freeSince = 0;
      await tabs.navigate(t.tabId, f.url);
    } finally {
      f.checking = false;
    }
  }
  async function focusSignInTab() {
    if (!tab) return false;
    try { await tabs.select(tab.tabId); return true; } catch { return false; }
  }

  // PAY3: Stripe's payment pages open in an ordinary tab of the person, like a sign-in page (no claim, no lease, nothing injected). Only the tab's address and whether it still exists are watched.
  const PAYMENT_HOSTS = new Set(['checkout.stripe.com', 'billing.stripe.com']);
  let payTab = null;
  function forgetPayTab() {
    const t = payTab;
    if (!t) return;
    payTab = null;
    clearInterval(t.watch);
    if (t.off) { try { t.off(); } catch { /* gone */ } }
  }
  const paymentReturned = (how) => { if (cloud && typeof cloud.paymentReturned === 'function') void Promise.resolve(cloud.paymentReturned(how)).catch(() => undefined); };
  async function openPayTab(url) {
    forgetPayTab();
    let prev;
    try { prev = await tabs.current(); } catch { prev = undefined; }
    const { tabId } = await tabs.open({ url, ...(prev ? { afterTabId: prev } : {}) });
    const t = { tabId, off: null, watch: null };
    payTab = t;
    t.off = tabs.onClosed(tabId, () => {
      if (payTab !== t) return;
      forgetPayTab();
      paymentReturned('tab');
    });
    if (typeof tabs.state !== 'function') return;
    t.watch = setInterval(() => {
      void Promise.resolve(tabs.state(t.tabId)).then((st) => {
        if (payTab !== t || !st || st.loading || !cloud || typeof cloud.isBillingReturn !== 'function') return;
        const how = cloud.isBillingReturn(st.url);
        if (!how) return;
        forgetPayTab(); // the tab stays: its page says it can be closed
        paymentReturned(how);
      }).catch(() => undefined);
    }, TAB_WATCH_MS);
    if (t.watch.unref) t.watch.unref();
  }

  function openExternal(url) {
    let u;
    try { u = new URL(url); } catch { throw Object.assign(new Error('That link is not valid.'), { code: 'invalid_url' }); }
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname)))) {
      throw Object.assign(new Error('Acira only opens secure links.'), { code: 'invalid_url' });
    }
    if (nextVia === 'tab' && tabs && AUTHORIZE_PATH.test(u.pathname)) {
      return openInTab(u.toString()).catch(() => opts.shell.openExternal(u.toString())); // no window to open a tab in: the system browser, as before
    }
    if (tabs && u.protocol === 'https:' && PAYMENT_HOSTS.has(u.hostname)) {
      return openPayTab(u.toString()).catch(() => opts.shell.openExternal(u.toString()));
    }
    return opts.shell.openExternal(u.toString());
  }

  // 15.1: a session LENT by the browser (account-link.cjs LENT: an account with no Acira password has one session, and the browser keeps it). Two calls to the sign-in service are answered here for it, and nothing of them is sent: a new token
  // comes from the browser, and a sign-out ends nothing on the service (the browser ends its own session, and is told of the person's sign-out below).
  const linkOfBrowser = (() => { try { return require('../account/account-link.cjs'); } catch { return null; } })();
  const said = (status, body) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const lentFetch = async (address, init) => {
    const url = String(address), post = init && init.method === 'POST', held = post && linkOfBrowser && profileId ? sessionStore.load() : null;
    if (held && held.refreshToken === linkOfBrowser.LENT) {
      if (/\/auth\/v1\/token\?grant_type=refresh_token$/.test(url) && typeof init.body === 'string' && init.body.includes(linkOfBrowser.LENT)) {
        const got = await linkOfBrowser.lend(profileId, held.userId);
        if (got.ok) return said(200, { access_token: got.accessToken, refresh_token: linkOfBrowser.LENT, token_type: 'bearer', expires_in: Math.max(1, Math.floor((got.expiresAt - (opts.now || Date.now)()) / 1000)), user: { id: got.userId, email: got.email } });
        if (got.error === 'gone') return said(400, { code: 400, error_code: 'refresh_token_not_found', msg: 'The browser is signed out of this account.' });
        throw new TypeError('fetch failed'); // nothing is known: the sign-in stays and is tried again
      }
      if (/\/auth\/v1\/logout(\?|$)/.test(url) && new Headers(init.headers).get('authorization') === `Bearer ${held.accessToken}`) return said(204, null);
    }
    return (opts.fetchImpl || fetch)(address, init);
  };

  let cloud = null;
  if (typeof createCloud === 'function') {
    try {
      cloud = createCloud({
        env, fileConfig, store: sessionStore, snapshotCache, openExternal, fetch: lentFetch,
        ...(opts.now ? { now: opts.now } : {}),
        ...(opts.redirect ? { redirect: opts.redirect } : {}),
      });
    } catch (e) {
      // e.g. a config that points at the browser's metrics project: refuse it and run offline.
      if (typeof log.warn === 'function') log.warn('acira cloud disabled:', e && e.message);
      cloud = null;
    }
  }
  const configured = Boolean(cloud && cloud.configured);

  // 14.10, ONE sign-in with the browser's Account page (desktop/account/account-link.cjs, the same instance through agent-shared.cjs): the browser hands this profile a session of the same account when
  // it signs in, and asks it to sign out when it does; this unit tells the browser when the person signs in or out here. With browser accounts off nothing registers on the other side and nothing changes.
  let linkedUser = null, linkedEmail = null, fromBrowser = false, byPerson = false, adopting = false, unlinkAccount = () => {}, unwatchSession = () => {};
  const accountLink = profileId && cloud && cloud.session ? (() => { try { return require('../account/account-link.cjs'); } catch { return null; } })() : null;
  if (accountLink) {
    unlinkAccount = accountLink.setAgent(profileId, {
      // A unit made just now is still reading its stored session; a read that ends after the hand-over would put "none" back over it. So: wait for that read, set, and check it stayed.
      adoptSession: async (s) => {
        await cloud.session.current();
        adopting = true;   // Beta 15: a session the browser HANDS over is never refused below (it is the browser's own account)
        try { for (let i = 0; i < 3; i++) { await cloud.session.setSession(s); const now = await cloud.session.current(); if (now && now.accessToken === s.accessToken) break; } } finally { adopting = false; }
        void cloud.account.refresh({ force: true }).catch(() => undefined);
      },
      signOut: async () => { fromBrowser = true; try { await cloud.signOut(); } finally { fromBrowser = false; } },
      // Beta 15: `plan` = the paid plan's name on this account (null for none), so the browser can name it before anything switches
      account: () => (linkedUser ? { signedIn: true, email: linkedEmail, userId: linkedUser, plan: (() => { try { const a = cloud.account.snapshot().account; return a && a.plan && a.plan !== 'free' && ['active', 'trialing', 'past_due'].includes(a.status) ? String(a.plan) : null; } catch { return null; } })(), planKnown: (() => { try { const snap = cloud.account.snapshot(); return Boolean(snap && (snap.fetchedAt > 0 || snap.fromCache)); } catch { return false; } })() } : { signedIn: false, email: null, userId: null, plan: null, planKnown: false }),
    });
    unwatchSession = cloud.session.onChange((s) => {
      const was = linkedUser;
      linkedUser = s && typeof s.userId === 'string' ? s.userId : null; linkedEmail = s && typeof s.email === 'string' ? s.email : null;
      // ONE session means the PERSON's sign-out here is the browser's too. A session that ended any other way (the service ended this side's own chain, a renewal refused, the second-step rule) is this side's loss only: the
      // browser's own sign-in has its own chain and stays; it is only told that the agent's account changed. Before, any end signed the browser out, and its account file went with it (17 Dec).
      // Beta 15, ONE ACCOUNT A PROFILE: a sign-in made HERE (not handed over by the browser) to another account than the one the browser's Account page holds on this profile is refused: this side signs
      // out of it again (the browser is not touched) and the panel shows the browser's sentence (accountLink.agentRefusal). A pair that was already two accounts before this rule is never touched here.
      if (linkedUser && linkedUser !== was && !adopting) {
        const mine = typeof accountLink.browserAccount === 'function' ? accountLink.browserAccount(profileId) : null;
        if (mine && mine.userId && mine.userId !== linkedUser) {
          void (async () => { fromBrowser = true; try { await cloud.signOut(); } catch { /* best effort */ } finally { fromBrowser = false; } if (typeof accountLink.agentRefused === 'function') accountLink.agentRefused(profileId, { email: mine.email }); })();
          return;
        }
      }
      if (!linkedUser && was && !fromBrowser && byPerson) accountLink.agentSignedOut(profileId, { userId: was }); else accountLink.agentChanged(profileId);
    });
    void Promise.resolve(cloud.session.current()).then((s) => { if (s && typeof s.userId === 'string') { linkedUser = s.userId; linkedEmail = typeof s.email === 'string' ? s.email : null; accountLink.agentChanged(profileId); } }).catch(() => undefined);
  }

  // ACCT-ID PHASE 2: the name and picture of THIS profile's signed-in account (a file next to its session; another account's leftovers are never shown)
  const identity = profileId ? identityMod.createIdentityStore({ file: identityMod.identityFileOf(dir, encProfile(profileId)), fsApi, write: writeFile, remove: removeFile }) : null;
  function withIdentity(snap) {
    const a = snap && snap.account;
    if (!identity || !a || !a.signedIn || typeof a.userId !== 'string') return snap;
    const i = identity.read(a.userId);
    return i ? { ...snap, account: { ...a, ...(i.name ? { name: i.name } : {}), ...(i.picture ? { picture: i.picture } : {}) } } : snap;
  }
  // MAIL1: the person's OWN address, in full, for the panel's own account surfaces ONLY. The device already holds it in its own sign-in session (cloud.session.current().email); the server only ever sends the masked form.
  // It is added by `overlay` for a call that came from the panel itself (never `state()`, never the core's own snapshot, never an external agent's call), so the model, the decision server, the logs, the run
  // records, the audit, the exports and the reports never see it.
  let ownEmail = null; // { userId, email }
  const EMAIL_OK = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
  async function learnEmail() {
    if (!cloud || !cloud.session || typeof cloud.session.current !== 'function') return;
    const a = cloud.account.snapshot().account;
    if (!a || !a.signedIn || typeof a.userId !== 'string') { ownEmail = null; return; }
    if (ownEmail && ownEmail.userId === a.userId) return;
    try {
      const sess = await cloud.session.current();
      const now = cloud.account.snapshot().account;
      if (sess && typeof sess.email === 'string' && sess.email.length <= 320 && EMAIL_OK.test(sess.email) && now && now.signedIn && now.userId === a.userId) { ownEmail = { userId: a.userId, email: sess.email }; pushState(); }
    } catch { /* the masked form stays */ }
  }
  function withOwnEmail(snap) {
    const a = snap && snap.account;
    return ownEmail && a && a.signedIn && a.userId === ownEmail.userId ? { ...snap, account: { ...a, email: ownEmail.email } } : snap;
  }
  function withInsiderLink(snap) {
    const a = snap && snap.account;
    return pendingLink && a && a.signedIn && a.userId === pendingLink ? { ...snap, account: { ...a, insiderLink: 'ask' } } : snap;
  }
  function state() {
    if (!cloud) return { ...offlineSnapshot(), signInPending: false, authProviders: [] };
    return { ...withInsiderLink(withIdentity(cloud.account.snapshot())), signInPending: cloud.signInPending(), signInEnd: typeof cloud.signInOutcome === 'function' ? cloud.signInOutcome() : null, signInTab: Boolean(tab), signInHint: tab && tab.hint ? tab.hint : null, authProviders: configured ? authProviders : [], captcha: configured && captchaOn };
  }

  // ---- INS1: the Insider allowance. Once a while (the service lets a grant lapse after a week) a signed-in person whose BROWSER PROFILE is an Insider shows the browser's certificate to Acira Cloud and the
  // account then counts its tasks at the Insider allowance. Which profile: the one the account signed in from (recorded at sign-in, never guessed later). A profile with no key or certificate, or an
  // answer that is not "granted", changes nothing: the account stays Free. Nothing here runs without `insiderProof` (the packaged app passes it; a build without the browser's insider modules does not).
  const insiderProof = typeof opts.insiderProof === 'function' ? opts.insiderProof : null;
  const nowMs = opts.now || Date.now;
  const creditFile = profileId ? creditFileOf(dir, profileId) : null;
  const RENEW_AFTER_MS = 2 * 86_400_000, RETRY_AFTER_MS = 6 * 3_600_000, ERROR_RETRY_MS = 30 * 60_000, SAFE_PROFILE = /^[A-Za-z0-9_.:-]{1,120}$/;
  let creditBusy = false, creditNextTryAt = 0;
  let sawSignedIn = false; // this run has seen the account signed in (a later signed-out snapshot is then a real sign-out)
  let pendingLink = null; // the account the panel is to ask about (ACCT-ID PHASE 4); previewedFor: asked the server once for this account in this run
  let previewedFor = null;
  const readCredit = () => {
    if (!creditFile) return null;
    const raw = readJson(creditFile, fsApi);
    if (!raw || raw.v !== 1 || typeof raw.profileId !== 'string' || !SAFE_PROFILE.test(raw.profileId)) return null;
    return { profileId: raw.profileId, userId: typeof raw.userId === 'string' ? raw.userId : null, okAt: Number.isFinite(raw.okAt) ? raw.okAt : 0, linked: typeof raw.linked === 'string' ? raw.linked : null, declined: typeof raw.declined === 'string' ? raw.declined : null };
  };
  const writeCredit = (c) => writeFile(creditFile, { v: 1, profileId: c.profileId, userId: c.userId, okAt: c.okAt, ...(c.linked ? { linked: c.linked } : {}), ...(c.declined ? { declined: c.declined } : {}) }, fsApi);
  /** The profile the account signs in from (called by agent-main when the panel asks to sign in). A later sign-in from another profile replaces it. */
  function noteSignInProfile(which = profileId) {
    if (!insiderProof || !creditFile || typeof which !== 'string' || !SAFE_PROFILE.test(which)) return;
    const was = readCredit();
    if (was && was.profileId === which) return;
    writeFile(creditFile, { v: 1, profileId: which, userId: null, okAt: 0 }, fsApi);
    creditNextTryAt = 0;
    pendingLink = null; previewedFor = null;
  }
  async function renewInsider() {
    if (!insiderProof || !cloud || !configured || creditBusy) return;
    const t = nowMs();
    if (t < creditNextTryAt) return;
    const acct = cloud.account.snapshot().account;
    if (!acct || !acct.signedIn || typeof acct.userId !== 'string') return;
    let credit = readCredit();
    if (!credit) return; // signed in before this was recorded: the next sign-in records it (the grant is for the profile the account signs in from)
    if (credit.userId === acct.userId && t - credit.okAt < RENEW_AFTER_MS) return;
    const base = cloud.config && typeof cloud.config.functionsUrl === 'string' ? cloud.config.functionsUrl.replace(/\/+$/, '') : '';
    if (!base) return;
    // ACCT-ID PHASE 4: NOTHING of this device is bound to an account silently. An account that this device already linked (the person pressed "Link", or an older build bound it: the marker names it) renews as before.
    // Any other account first ASKS the server (a preview: read-only, nothing is bound): 'yours' = it already holds this key (an older build bound it): renew and remember; 'available' = nobody does: the panel asks the person
    // once (this unit's `insiderLink` = 'ask'); anything else = nothing to link, no question, no request. Only the person's "Link" (account.insiderLink) lets the bind below run for a new account.
    if (credit.linked !== acct.userId && credit.userId !== acct.userId) {
      if (credit.declined === acct.userId || previewedFor === acct.userId) return;
      creditBusy = true;
      try {
        const url = `${base}/insider-credit`;
        const asked = insiderProof({ profileId: credit.profileId, accountId: acct.userId, url, preview: true });
        if (!asked) { creditNextTryAt = t + RETRY_AFTER_MS; return; }
        const res = await cloud.account.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...asked.headers }, body: asked.body });
        let answer = null;
        try { answer = await res.json(); } catch { /* not JSON: not an answer */ }
        const verdict = res.ok && answer && typeof answer.result === 'string' ? answer.result : null;
        if (verdict === 'yours') { credit = { ...credit, linked: acct.userId }; writeCredit(credit); }
        else if (verdict === 'available') { previewedFor = acct.userId; pendingLink = acct.userId; notify(); return; }
        else if (verdict === 'key_in_use' || verdict === 'not_insider') { previewedFor = acct.userId; return; }
        else { creditNextTryAt = nowMs() + (res.ok ? RETRY_AFTER_MS : ERROR_RETRY_MS); return; } // cannot say: nothing is bound, asked again later
      } catch { creditNextTryAt = nowMs() + ERROR_RETRY_MS; return; } finally { creditBusy = false; }
    }
    creditBusy = true;
    try {
      const url = `${base}/insider-credit`;
      const made = insiderProof({ profileId: credit.profileId, accountId: acct.userId, url });
      if (!made) { creditNextTryAt = t + RETRY_AFTER_MS; return; }
      const res = await cloud.account.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...made.headers }, body: made.body });
      let answer = null;
      try { answer = await res.json(); } catch { /* not JSON: not an answer */ }
      if (res.ok && answer && answer.result === 'granted') {
        writeCredit({ ...credit, userId: acct.userId, okAt: nowMs(), linked: acct.userId });
        pendingLink = null;
        creditNextTryAt = 0;
        await cloud.account.refresh({ force: true }).catch(() => undefined); // the plan numbers change now
      } else {
        creditNextTryAt = nowMs() + (res.ok ? RETRY_AFTER_MS : ERROR_RETRY_MS);
      }
    } catch {
      creditNextTryAt = nowMs() + ERROR_RETRY_MS;
    } finally {
      creditBusy = false;
    }
  }

  // ACCT-ID PHASE 2: once per account, read the provider's name and avatar from the account service, keep the name, fetch the picture ONCE (account-identity.cjs: https, size-capped, image-only, re-encoded),
  // and fill the BROWSER profile's picture and display e-mail where the profile has none (opts.fillProfile; never a name, never anything the person chose). Any failure = initials.
  let identityBusy = false;
  async function learnIdentity() {
    if (!identity || !cloud || !configured || identityBusy) return;
    const acct = cloud.account.snapshot().account;
    if (!acct || !acct.signedIn || typeof acct.userId !== 'string') return;
    if (identity.read(acct.userId)) return;
    identityBusy = true;
    try {
      const base = cloud.config && typeof cloud.config.supabaseUrl === 'string' ? cloud.config.supabaseUrl.replace(/\/+$/, '') : '';
      if (!base || !cloud.session || typeof cloud.session.getAccessToken !== 'function') return;
      const token = await cloud.session.getAccessToken();
      const res = await (opts.fetchImpl || fetch)(`${base}/auth/v1/user`, { headers: { authorization: `Bearer ${token}`, apikey: cloud.config.anonKey || '' } });
      if (!res.ok) return;
      const found = identityMod.fromUserRecord(await res.json());
      const picture = found.avatarUrl && typeof opts.imageEncoder === 'function' ? await identityMod.fetchAvatar(found.avatarUrl, { ...(opts.avatarFetch ? { fetchImpl: opts.avatarFetch, resolveHost: opts.avatarResolve } : {}), encode: opts.imageEncoder }) /* ACCT-ID3 H2: by default the address-checking fetch of account-identity.cjs, never the global fetch */ : null;
      // the account may have changed while we were away: keep nothing for another one
      const now = cloud.account.snapshot().account;
      if (!now || !now.signedIn || now.userId !== acct.userId) return;
      identity.save({ userId: acct.userId, name: found.name, picture: picture || '' });
      let email;
      try { const sess = typeof cloud.session.current === 'function' ? await cloud.session.current() : null; email = sess && typeof sess.email === 'string' ? sess.email : undefined; } catch { /* no e-mail to show */ }
      if (typeof opts.fillProfile === 'function') {
        try {
          const done = opts.fillProfile(profileId, { picture: picture || undefined, email, name: found.name || undefined });
          // ACCT-ID7: remember exactly what was written, to take back only that at sign-out
          if (done && done.set && Object.keys(done.set).length) identity.save({ userId: acct.userId, name: found.name, picture: picture || '', filled: done.set });
        } catch { /* the browser profile is left as it is */ }
      }
      pushState();
    } catch { /* initials */ } finally { identityBusy = false; }
  }

  /** The person's answer to the first-link question: 'link' binds this account (the only way a NEW account gets the device's insider key), 'later' (close) binds nothing and is not asked again until the next sign-in. */
  async function insiderLinkAction(action) {
    const acct = cloud ? cloud.account.snapshot().account : null;
    if (!acct || !acct.signedIn || typeof acct.userId !== 'string' || pendingLink !== acct.userId) return { ok: false, reason: 'nothing_to_link' };
    const credit = readCredit();
    if (!credit) return { ok: false, reason: 'nothing_to_link' };
    if (action === 'later') { writeCredit({ ...credit, declined: acct.userId }); pendingLink = null; notify(); return { ok: true }; }
    if (action !== 'link') return { ok: false, reason: 'invalid' };
    writeCredit({ ...credit, linked: acct.userId, declined: null });
    pendingLink = null; creditNextTryAt = 0;
    await renewInsider();
    const after = readCredit();
    const done = Boolean(after && after.userId === acct.userId);
    if (!done) { writeCredit({ ...(after || credit), linked: null }); pendingLink = acct.userId; } // the question stays, now with "Try again" (nothing is bound) // not bound (the key went to another account in the meantime, or the server could not be reached): nothing stays marked
    notify();
    return done ? { ok: true } : { ok: false, reason: 'not_linked' };
  }

  let unsubscribe = () => {};
  let timer = null;
  const notify = () => { if (opts.onChange && profileId) { try { opts.onChange(state(), profileId); } catch { /* the panel may be closed */ } } };

  /** ACCT-ID: however the sign-out happened (the panel's own sign-out goes through the composed core, not through this unit): the stored name and picture go, the question is forgotten and "not now" is forgiven, so the next sign-in is asked afresh. A link that was made stays. */
  function notifySignedOut() {
    try {
      const snap = cloud && cloud.account.snapshot();
      const a = snap && snap.account;
      if (a && a.signedIn) { sawSignedIn = true; return; }
      // start-up: the account service has not settled yet (a cached, unconfirmed "signed out" before the session is read): forget NOTHING. Only a real sign-out (this run saw the account signed in) or an answer
      // the service itself gave (not cached, reachable) counts.
      if (!sawSignedIn && !(snap && snap.fromCache === false && snap.reachable === true)) return;
      sawSignedIn = false;
      pendingLink = null; previewedFor = null;
      if (identity) {
        // ACCT-ID7: the profile fields the sign-in filled go again, if they still are what was written
        try { const filled = typeof identity.filled === 'function' ? identity.filled() : null; if (filled && typeof opts.clearProfile === 'function') opts.clearProfile(profileId, filled); } catch { /* the profile is left as it is */ }
        identity.clear();
      }
      const credit = readCredit();
      if (credit && credit.declined) writeCredit({ ...credit, declined: null });
    } catch { /* nothing to forget */ }
  }

  function start() {
    if (!cloud) return;
    unsubscribe = cloud.account.onChange(() => { notifySignedOut(); notify(); void renewInsider().catch(() => undefined); void learnIdentity().catch(() => undefined); void learnEmail().catch(() => undefined); });
    void cloud.account.refresh({ force: true }).catch(() => undefined);
    const every = opts.setInterval || setInterval;
    timer = every(() => { void cloud.account.refresh({ force: true }).catch(() => undefined); }, REFRESH_EVERY_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  const guard = (fn) => async (...args) => {
    try { return await fn(...args); } catch (e) { throw ipcError(e); }
  };

  // INS5: the account's key derivation is the BROWSER'S OWN (desktop/account/account-crypto.cjs, shared through desktop/agent-shared.cjs), so one e-mail + password is one account in the browser and here. The
  // password is turned into the derived sign-in key (authKey) here, once, and dropped: the core, the logs, the audit and the renderer never get it. `load` is a literal-require function (the release bundler follows literals).
  const accountCrypto = opts.accountCrypto || (() => { try { return require('../account/account-crypto.cjs'); } catch { return null; } });
  async function authKeyOf(email, password, { checkRule = false } = {}) {
    const crypto = typeof accountCrypto === 'function' ? accountCrypto() : accountCrypto;
    if (!crypto) throw Object.assign(new Error('Accounts are not available in this build.'), { code: 'offline_mode' });
    const mail = crypto.normalizeEmail(email);
    if (typeof password !== 'string' || !password) throw Object.assign(new Error('Type your password.'), { code: 'wrong_credentials' });
    if (checkRule && crypto.passwordProblem(password, mail)) throw Object.assign(new Error('Pick a password that is at least 10 characters and not easy to guess.'), { code: 'weak_password' });
    const derived = await crypto.deriveKeys(password, mail);
    try { return derived.authKey; } finally { derived.wrapKey.fill(0); }
  }

  async function parseSignIn(p) {
    // `consent`: the person ticked "I agree to the Terms and Privacy Policy" (recorded server side once the session exists)
    if (p && p.kind === 'email' && typeof p.email === 'string') return { kind: 'email', email: p.email.slice(0, 320), ...(p.consent === true ? { consent: true } : {}) };
    if (p && p.kind === 'oauth' && authProviders.includes(p.provider)) {
      nextVia = p.via === 'system' || !tabs ? 'system' : 'tab';
      return { kind: 'oauth', provider: p.provider, ...(p.consent === true ? { consent: true } : {}) };
    }
    if (p && (p.kind === 'password' || p.kind === 'create') && typeof p.email === 'string') {
      const email = p.email.slice(0, 320);
      const authKey = await authKeyOf(email, p.password, { checkRule: p.kind === 'create' });
      return { kind: p.kind, email, authKey, ...(p.consent === true ? { consent: true } : {}) };
    }
    if (p && (p.kind === 'forgot' || p.kind === 'resend') && typeof p.email === 'string') return { kind: p.kind, email: p.email.slice(0, 320) };
    throw Object.assign(new Error('That sign-in method is not available.'), { code: 'auth_failed' });
  }

  function requireCloud() {
    if (!cloud || !configured) throw Object.assign(new Error('Acira Cloud is not set up in this build. Everything else works with your own API key or a local model.'), { code: 'offline_mode' });
    return cloud;
  }

  return {
    configured,
    /** INS5: the panel's sign-in payload with the password already turned into the derived key (the composed core only gets the key). Throws "CODE: words". */
    prepareSignIn: guard(async (p) => {
      await closeSignInTab({ focus: false });
      return parseSignIn(p);
    }),
    /** INS7 (H1): wraps the composed core's invoke: a panel's `account.signIn` is prepared (the password becomes the derived key) BEFORE the core sees it; one path for every build. */
    wrapInvoke(inner) {
      return async (name, payload, ctx) => {
        if (name === 'account.signIn' && ctx && (ctx.via === 'panel' || ctx.via === 'test')) payload = await this.prepareSignIn(payload);
        return inner(name, payload, ctx);
      };
    },
    /** INS6: bring the sign-in tab to the front ("Back to that tab"). */
    focusSignInTab,
    /** PAY5: "Open the tab": the payment tab that is already open comes to the front; false = there is none. */
    async focusCheckout() {
      if (!payTab) return false;
      try { await tabs.select(payTab.tabId); return true; } catch { return false; }
    },
    /** PAY5: "Cancel" on the waiting line. The tab stays the person's: nothing is closed. */
    cancelCheckout() { if (cloud && typeof cloud.cancelPayment === 'function') cloud.cancelPayment(); },
    /** INS6: does this browser profile hold an Insider certificate (for the one allowance line)? */
    insiderHeld(profileId) { try { return Boolean(insiderProof && typeof insiderProof.holds === 'function' && insiderProof.holds(profileId)); } catch { return false; } },
    /** INS5: the derived sign-in key of a password (the browser's own derivation); used by account.verifyCode for a new password. */
    authKeyOf,
    /** The core's Cloud (or null offline): agent-main hands the SAME instance to createAgentApp({cloud}) so the provider service and account.* use this session. (added by F) */
    cloud,
    start,
    state,
    /** ACCT-ID: the name, picture and the first-link question laid over an account snapshot (the composed core's own `account.state` does not know them). */
    overlay: (snap, o) => withInsiderLink(withIdentity(o && o.panel === true ? withOwnEmail(snap) : snap)), // MAIL1: the full address only for the panel's own call
    /** ACCT-ID PHASE 4: the person's answer to the first-link question: 'link' | 'later'. */
    insiderLink: insiderLinkAction,
    /** Runs what the PERSON asked for here (sign out is done by `account.signOut`; the panel's delete of the account runs through this): the session it ends is the browser's too (one sign-in). */
    async person(job) { byPerson = true; try { return await job(); } finally { byPerson = false; } },
    /** The handlers F registers under 'acira-agent:<name>'. All answer; failures are "CODE: plain words" errors. */
    ipcHandlers() {
      return {
        'account.state': guard(async () => state()),
        'account.refresh': guard(async (p) => { if (cloud) await cloud.account.refresh({ force: Boolean(p && p.force) }); return state(); }),
        'account.signIn': guard(async (p) => { await closeSignInTab({ focus: false }); await requireCloud().signIn(await parseSignIn(p)); return { ok: true }; }),
        'account.cancelSignIn': guard(async () => { if (cloud) cloud.cancelSignIn(); await closeSignInTab(); return { ok: true }; }),
        'account.signOut': guard(async () => { forgetPayTab(); byPerson = true; try { if (cloud) await cloud.signOut(); } finally { byPerson = false; } if (creditFile) removeFile(creditFile, fsApi); if (identity) identity.clear(); ownEmail = null; pendingLink = null; previewedFor = null; return { ok: true }; }),
        'account.insiderLink': guard(async (p) => insiderLinkAction(p && p.action)),
        'account.upgrade': guard(async (p) => {
          const plan = p && p.plan !== undefined ? p.plan : 'pro';
          if (plan !== 'plus' && plan !== 'pro' && plan !== 'team') throw Object.assign(new Error('Choose Plus, Pro or Team.'), { code: 'invalid_plan' });
          await requireCloud().upgrade(plan); return { ok: true };
        }),
        'account.portal': guard(async (p) => { await requireCloud().manageBilling(p && p.flow === 'update_card' ? 'update_card' : undefined); return { ok: true }; }), // PAY11: "Update card" opens the card form
      };
    },
    /** Entries to append to providers.list (empty unless included AI is usable right now). */
    providerEntries() {
      const info = cloud ? cloud.aciraProviderInfo() : null;
      return info ? [info] : [];
    },
    /** {provider, fetch} for the 'acira-cloud' provider, or throws a typed CloudError (message is plain words). */
    resolveProvider(model) {
      if (!cloud) throw Object.assign(new Error('Acira Cloud is not set up in this build.'), { code: 'offline_mode' });
      return cloud.aciraProvider(model);
    },
    /** The fetch that signs calls to Acira Cloud and leaves everything else alone: safe to hand to every provider. */
    fetch: cloud ? cloud.account.fetch : null,
    entitlements() { return cloud ? cloud.account.entitlements() : offlineSnapshot().entitlements; },
    handleDeepLink(url) { return cloud ? cloud.handleDeepLink(url) : false; },
    /** INS1: the browser profile the account signs in from (agent-main passes the asking panel's profile when it asks to sign in); the Insider proof only ever uses that profile's key. */
    noteSignInProfile,
    /** INS1: show the Insider certificate now if one is due (tests; the app does it by itself after sign-in and on every refresh). */
    renewInsider,
    /** The legal, support and source-code addresses of this release (Settings > About): {terms, privacy, refund, support, supportEmail, source}, each null until the founder fills it in. */
    aboutLinks() { return require('./public-config.cjs').aboutLinks(fileConfig); },
    /**
     * For V's phone relay: createPhoneServer({ cloud: () => cloudAuth.phoneRelayConfig() }). Null when Acira Cloud is not configured.
     * pageUrl is the https URL of the hosted phone page (ACIRA_PHONE_PAGE_URL, or phonePageUrl in cloud-config.json) when there is one.
     */
    phoneRelayConfig() {
      if (!cloud || !cloud.config) return null;
      const raw = String(env.ACIRA_PHONE_PAGE_URL || (fileConfig && fileConfig.phonePageUrl) || '').trim();
      let pageUrl;
      try { const u = new URL(raw); if (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname))) pageUrl = u.toString(); } catch { /* no hosted page */ }
      return { url: cloud.config.supabaseUrl, anonKey: cloud.config.anonKey, functionsUrl: cloud.config.functionsUrl, ...(pageUrl ? { pageUrl } : {}) };
    },
    /** The browser profile was removed: this account lets go, and never writes a file again. */
    // (security review SJ-1, 25 Dec) a sign-in the provider has already answered is CANCELLED here, not only left: dispose() only leaves it (PAY15), so a profile removed between the provider's answer and its account
    // would have kept that session in memory and never ended it on the server. Cancel ends it on the server and stores nothing.
    forget() { forgotten = true; try { if (cloud) cloud.cancelSignIn(); } catch { /* nothing waiting */ } this.dispose(); },
    dispose() {
      unsubscribe(); unwatchSession(); unlinkAccount();
      void closeSignInTab({ focus: false });
      forgetPayTab();
      if (timer) (opts.clearInterval || clearInterval)(timer);
      if (cloud) cloud.dispose();
    },
  };
}


/**
 * ACCT3 (founder, live build: "when I sign into the agentic part of the browser, it signs me into the whole browser"): the agent's sign-in belongs to the BROWSER PROFILE it was made in. This is the registry of
 * those accounts: one unit (the old single-account object, same methods) per profile, each with its own encrypted session file under `acira-agent/cloud-session/<profile>.json`, its own snapshot cache and
 * its own Insider record. A profile that asks for nothing has no unit; code that knows no profile gets the anonymous unit (configuration only, signed out, nothing kept). The device (install) identity is not
 * here and does not change: every profile's account links the same install on its own.
 *
 * Migration, once: an app-wide `cloud-session.json` from the older build is adopted by the profile that is active at the first start of this build (`activeProfile()`), moved (never copied) into that
 * profile's place, and removed from the app-wide place; the same for the snapshot cache; the Insider record goes with it only when it names that same profile.
 */
function createCloudAuth(opts) {
  const fsApi = opts.fsApi || fs;
  const dir = path.join(opts.userDataDir, 'acira-agent');
  const units = new Map();
  let anon = null;
  let started = false;
  let adoption = null;
  const unitOpts = { ...opts };
  const anonymous = () => (anon ||= createUnit(unitOpts, null));
  function profile(id) {
    if (!validProfileId(id)) throw Object.assign(new Error('Open the agent from a browser window to sign in.'), { code: 'no_profile' });
    let u = units.get(id);
    if (!u) {
      u = createUnit(unitOpts, id);
      units.set(id, u);
      if (started) u.start();
    }
    return u;
  }
  const hasSession = (id) => { try { return fsApi.existsSync(sessionFileOf(dir, id)); } catch { return false; } };
  /** profile ids that have a stored session (their units start at launch so their allowance and their sign-out are tracked) */
  function storedProfiles() {
    try {
      return fsApi.readdirSync(path.join(dir, 'cloud-session')).filter((f) => f.endsWith('.json') && !f.endsWith('.credit.json'))
        .map((f) => { try { return decodeURIComponent(f.slice(0, -5)); } catch { return ''; } }).filter(validProfileId);
    } catch { return []; }
  }
  /** Moves the app-wide session of the older build into `profileId` (once). Returns true when something was adopted. */
  function adoptLegacy(profileId) {
    const legacy = path.join(dir, 'cloud-session.json');
    if (!validProfileId(profileId) || !fsApi.existsSync(legacy)) return false;
    const target = sessionFileOf(dir, profileId);
    try {
      if (fsApi.existsSync(target)) { removeFile(legacy, fsApi); } else { fsApi.mkdirSync(path.dirname(target), { recursive: true }); fsApi.renameSync(legacy, target); }
      const snap = path.join(dir, 'cloud-account.json');
      if (fsApi.existsSync(snap)) { const to = snapshotFileOf(dir, profileId); if (fsApi.existsSync(to)) removeFile(snap, fsApi); else { fsApi.mkdirSync(path.dirname(to), { recursive: true }); fsApi.renameSync(snap, to); } }
      const credit = path.join(dir, 'insider-credit.json');
      if (fsApi.existsSync(credit)) {
        const raw = readJson(credit, fsApi);
        if (raw && raw.v === 1 && raw.profileId === profileId) { const to = creditFileOf(dir, profileId); if (fsApi.existsSync(to)) removeFile(credit, fsApi); else fsApi.renameSync(credit, to); } else removeFile(credit, fsApi);
      }
      return true;
    } catch (e) { if (opts.log && typeof opts.log.warn === 'function') opts.log.warn('the earlier sign-in could not be moved:', e && e.message); return false; }
  }
  // 14.10: the browser's Account page may sign in a profile whose agent panel was never opened: the link makes that profile's unit then (it registers itself, see createUnit)
  const unlinkFactory = (() => { try { return require('../account/account-link.cjs').setAgentFactory((id) => { if (validProfileId(id)) profile(id); }); } catch { return () => {}; } })();
  const api = {
    get configured() { return anonymous().configured; },
    /** what the core's composition needs: one Cloud per profile, and the signed-out one */
    cloudFor: { make: (id) => { const c = profile(id).cloud; if (!c) throw new Error('Acira Cloud is not set up in this build.'); return c; }, anonymous: () => { const c = anonymous().cloud; if (!c) throw new Error('Acira Cloud is not set up in this build.'); return c; } },
    /** true when this build can make Clouds at all (the core is bundled and a config exists or not: an unconfigured Cloud still answers offline) */
    hasCloud: () => Boolean(anonymous().cloud),
    profile,
    has: (id) => units.has(id),
    profiles: () => [...units.keys()],
    storedProfiles,
    hasSession,
    /** A browser profile was removed: its account lets go and its files go. True: none is left. */
    forgetProfile(id) { const u = units.get(id); units.delete(id); try { u?.forget(); } catch { /* already disposed */ } return forgetAccountFiles(dir, id, fsApi); },
    adoptLegacy,
    /** called once the browser host is up: adopts the older app-wide session into the active profile (once), then starts the profiles that hold a session and every unit made later */
    start() {
      started = true;
      const go = async () => {
        let active;
        try { active = typeof opts.activeProfile === 'function' ? await Promise.race([opts.activeProfile(), new Promise((r) => { const h = setTimeout(() => r(undefined), 5000); if (h.unref) h.unref(); })]) : undefined; } catch { active = undefined; }
        if (typeof active === 'string' && fsApi.existsSync(path.join(dir, 'cloud-session.json'))) adoptLegacy(active);
        for (const id of storedProfiles()) profile(id);
        for (const u of units.values()) u.start();
      };
      adoption = go().catch((e) => { if (opts.log && typeof opts.log.warn === 'function') opts.log.warn('accounts did not start:', e && e.message); });
      return adoption;
    },
    ready: () => adoption || Promise.resolve(),
    /** the panel of a profile: its account state (signed out for a profile that holds none; never another profile's) */
    state(id) { return validProfileId(id) ? profile(id).state() : anonymous().state(); },
    /** PAY7: the same, for an answer that goes to the panel itself (MAIL1: its own full e-mail, as account.state gives it). */
    panelState(id) { if (!validProfileId(id)) return anonymous().state(); const u = profile(id); return u.overlay(u.state(), { panel: true }); },
    /** INS5/INS7: wraps the composed core's invoke: a panel's `account.signIn` is prepared (the password becomes the derived key) BEFORE the core sees it, by the unit of the asking profile */
    wrapInvoke(inner) {
      return async (name, payload, ctx) => {
        await adoption; // the older app-wide sign-in is adopted before the first call of this run reads a profile's account
        if (name === 'account.signIn' && ctx && (ctx.via === 'panel' || ctx.via === 'test')) {
          if (!validProfileId(ctx.profileId)) throw new Error('NO_PROFILE: Open the agent from a browser window to sign in.');
          payload = await profile(ctx.profileId).prepareSignIn(payload);
        }
        const out = await inner(name, payload, ctx);
        // ACCT-ID: this profile's account snapshot carries the name, the picture and the first-link question
        if ((name === 'account.state' || name === 'account.refresh') && ctx && validProfileId(ctx.profileId) && out && typeof out === 'object') return profile(ctx.profileId).overlay(out, { panel: ctx.via === 'panel' || ctx.via === 'test' });
        return out;
      };
    },
    prepareSignIn: (p, id) => profile(id).prepareSignIn(p),
    focusSignInTab: (id) => (validProfileId(id) ? profile(id).focusSignInTab() : Promise.resolve(false)),
    focusCheckout: (id) => (validProfileId(id) ? profile(id).focusCheckout() : Promise.resolve(false)),
    cancelCheckout: (id) => { if (validProfileId(id)) profile(id).cancelCheckout(); },
    insiderHeld: (id) => anonymous().insiderHeld(id),
    authKeyOf: (...a) => anonymous().authKeyOf(...a),
    noteSignInProfile(id) { if (validProfileId(id)) profile(id).noteSignInProfile(id); },
    renewInsider: (id) => profile(id).renewInsider(),
    insiderLink: (id, action) => (validProfileId(id) ? profile(id).insiderLink(action) : Promise.resolve({ ok: false, reason: 'nothing_to_link' })),
    aboutLinks: () => anonymous().aboutLinks(),
    phoneRelayConfig: () => anonymous().phoneRelayConfig(),
    /** the stand-in account handlers of a build whose core could not be composed: one profile's */
    ipcHandlers: (id) => profile(id).ipcHandlers(),
    providerEntries: () => [],
    resolveProvider() { throw Object.assign(new Error('Sign in from a browser window to use Acira Cloud.'), { code: 'offline_mode' }); },
    entitlements: (id) => (validProfileId(id) ? profile(id).entitlements() : anonymous().entitlements()),
    /** the OAuth redirect: the unit that is waiting for it takes it */
    handleDeepLink(url) { for (const u of units.values()) { if (u.handleDeepLink(url)) return true; } return false; },
    dispose() { unlinkFactory(); for (const u of units.values()) { try { u.dispose(); } catch { /* already disposed */ } } units.clear(); if (anon) { try { anon.dispose(); } catch { /* already disposed */ } anon = null; } },
  };
  return api;
}

module.exports = { createCloudAuth, createProfileAccount: createUnit, readEnvFile, sessionFileOf, snapshotFileOf, creditFileOf, forgetAccountFiles };
