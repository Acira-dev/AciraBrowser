// SPDX-License-Identifier: AGPL-3.0-only
/* R101 SEC2 + SEC3: the two things the core's confidentiality labels (packages/agent-core/src/policy/labels.ts, twin.ts) need from the browser.
 *
 *  1. siteFacts({profileId, url}): what the browser holds for the page's registrable domain RIGHT NOW (the core asks right after a read): is there a cookie in that profile's cookie jar and when was the
 *     oldest one first set (SEC3, createCookieAges), did the browser show an HTTP sign-in box for that site in this session (browser-prompts.cjs ring), does the saved-login store hold a login for it
 *     (SEC3, vault-fill.cjs hasSavedLoginForSite: a boolean). A cookie set by the page's own load shows up as a cookie: the answer can only make a page LESS public in fact (a), and fact (b) (the
 *     session is one the site handed to an anonymous visitor during this run) is decided in the core from the timestamp. Anything the browser cannot say (a private / secured profile has no readable
 *     session here, the store is locked and cannot be read quietly) is left out: the core then treats the page as unproven. NOTHING but booleans and timestamps leaves this file.
 *     Known gap (reported in the SEC2 / SEC3 notes): an HTTP credential the PERSON typed earlier is cached by the network stack without any event the page's agent tab would raise; a sign-in kept in
 *     web storage (no cookie) is not visible from here.
 *     R101 SECFIX1 closes the two known gaps with yes / no answers only (never a stored value): `storage` = the profile holds stored data of ANY kind for the site besides cookies (local storage, session storage,
 *     IndexedDB, cache storage, service workers, file system: the browser's own storage-usage facts, `storageProbe`); `priorClean` = before the run first touched the site (the core asks once with `before`) the
 *     profile held no cookie and no stored data; `credentialSubmitted` = a credential form may have been submitted on the site in ANY tab of the profile since the run started (`credentialSubmits`). Each answer
 *     the browser cannot give is left out, and the core then never calls the page public.
 *  2. twinTransport(req): ONE anonymous HTTP step for the credential-less twin of a page: Electron's network stack in a private in-memory session of its own (partition 'acira-twin', no `persist:`),
 *     GET, `credentials: 'omit'`, no session cookies, redirects REPORTED and never followed (the core decides whether a hop stays on the site), the body cut at `maxBytes`, `signal` aborts it.
 *     The session is never the person's: no cookie, no storage, no cache of theirs is read or written.
 */
'use strict';

const { registrableDomain } = require('./site-identity.cjs');

const PARTITION = 'acira-twin';
/** what the desktop spends on ONE answer: past it the core gets nothing (unproven); a late answer is dropped, never reused for another document or moment (FIXLABEL). */
const ANSWER_BUDGET_MS = 800;
const COOKIE_TIMEOUT_MS = 600;
const STORAGE_TIMEOUT_MS = 600;

function hostOf(url) { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } }

/**
 * R101 SEC3: how old are the cookies a profile holds for a site, as THIS browser knows it. Electron's cookie objects carry no creation time, so the age comes from the jar's own change events
 * (cookies 'changed'), kept here and NEVER leaving this file: a cookie we saw SET is as old as that event; a cookie we never saw set (it was there before this session was watched, or came back
 * from disk) is unknown = OLD. A cookie that is overwritten keeps the age of the first one (an old session cookie that a site "refreshes" during a run does not become new), and a removal of a
 * cookie we never saw set marks the whole site OLD (something older was there). Names, values and keys stay in this closure; callers get one timestamp per site.
 */
function createCookieAges({ now = Date.now, maxKeys = 6000 } = {}) {
  const sessions = new WeakMap();
  function stateOf(ses) {
    let st = sessions.get(ses);
    if (st) return st;
    st = { keys: new Map(), oldSites: new Set(), gens: new Map() };
    sessions.set(ses, st);
    if (ses && ses.cookies && typeof ses.cookies.on === 'function') {
      ses.cookies.on('changed', (_event, cookie, cause, removed) => {
        try {
          const site = registrableDomain(String((cookie && cookie.domain) || '').replace(/^\./, '').replace(/^\[|\]$/g, ''));
          if (!site) return;
          st.gens.set(site, (st.gens.get(site) || 0) + 1); // LABELFACTS2: ANY change of a cookie of the site (set, overwrite, removal) = the earlier answer about it is stale
          const key = `${cookie.domain}|${cookie.path}|${cookie.name}`;
          const known = st.keys.get(key);
          if (removed) {
            if (!known) st.oldSites.add(site); // an older cookie existed that this browser never saw set
            else if (cause !== 'overwrite') st.keys.delete(key); // really gone: a later cookie of that name is a new one (an overwrite keeps the first age)
            return;
          }
          if (!known) {
            if (st.keys.size >= maxKeys) st.keys.delete(st.keys.keys().next().value); // forgotten = unknown = old, the strict side
            st.keys.set(key, { first: now(), site });
          }
        } catch { /* a malformed event: ignored */ }
      });
    }
    return st;
  }
  return {
    /** How many cookie changes the jar has reported for `site` so far (an answer taken at generation N is stale at any other). */
    gen(ses, site) { try { return ses ? (stateOf(ses).gens.get(site) || 0) : -1; } catch { return -1; } },
    /** Start watching a session (idempotent). Cookies set before this call are unknown = old. */
    watch(ses) { try { if (ses) stateOf(ses); } catch { /* not watchable: every cookie then reads as unknown */ } },
    /** The earliest time (ms) a cookie now in the jar for `site` was first set; 0 = at least one is older than anything watched (unknown = old); undefined = no cookie. `list` is cookies.get({domain: site}). */
    firstSetAt(ses, site, list) {
      if (!Array.isArray(list) || list.length === 0) return undefined;
      const st = stateOf(ses);
      if (st.oldSites.has(site)) return 0;
      let first = Infinity;
      for (const c of list) {
        const known = st.keys.get(`${c.domain}|${c.path}|${c.name}`);
        if (!known) return 0;
        if (known.first < first) first = known.first;
      }
      return first === Infinity ? 0 : first;
    },
  };
}


/**
 * R101 SECFIX1: "does the profile hold stored data of ANY kind for this origin besides cookies?", yes / no, from the browser's own storage-usage facts (CDP Storage.getUsageAndQuota: the usage per storage type:
 * local storage, IndexedDB, cache storage, service workers, file system, WebSQL, ...). The usage NUMBERS are only compared with 0 inside this function; no key, value or name is ever read. GPU shader cache is not
 * site data and is ignored. `send(method, params)` is a CDP command sender (the production one is a short observe-only lease on a tab of the profile); undefined = the browser could not say.
 */
function createStorageProbe({ send, timeoutMs = STORAGE_TIMEOUT_MS } = {}) {
  return async function storageProbe(_profileId, origin, tabId) {
    if (typeof send !== 'function') return undefined;
    try {
      const r = await Promise.race([send('Storage.getUsageAndQuota', { origin }, tabId, _profileId), new Promise((resolve) => setTimeout(() => resolve(undefined), timeoutMs))]);
      if (!r || !Array.isArray(r.usageBreakdown)) return undefined;
      return r.usageBreakdown.some((b) => b && typeof b.usage === 'number' && b.usage > 0 && b.storageType !== 'shader_cache');
    } catch { return undefined; }
  };
}

/**
 * R101 LABELFACTS2: the storage question needs a page of the profile's session to ask through. A fresh session has no tab the agent may lease at the first touch of a run (only the New Tab page, which is the
 * browser's own), so the answer was "unknown" (never public). This opens a PRIVATE, empty, never-shown page on the same session (no navigation, nothing loaded, no agent lease, none of the person's pages), sends
 * ONE read-only browser-level command (the storage-usage counts) and closes it again. Returns undefined when it cannot (then unknown, as before).
 * @param {{electron: any, ses: any}} o
 */
async function sendViaSessionPage({ electron, ses } = {}, method, params) {
  let view = null;
  try {
    if (!ses || !electron || typeof electron.WebContentsView !== 'function') return undefined;
    view = new electron.WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const wc = view.webContents;
    wc.debugger.attach('1.3');
    return await wc.debugger.sendCommand(method, params);
  } catch { return undefined; } finally {
    try { if (view && !view.webContents.isDestroyed()) { try { view.webContents.debugger.detach(); } catch { /* not attached */ } view.webContents.close(); } } catch { /* gone */ }
  }
}

/**
 * R101 SECFIX1: "may a credential form have been submitted on this site in ANY tab of the profile since the run started, by anyone?". The browser has no per-form event it may use without reading values, so the answer is the
 * conservative one it CAN give: the site is open in another tab of the same profile (now, or at an earlier answer of this run): the person could have signed in there. Alone on the site = false; the host cannot list its tabs =
 * left out (unknown). Booleans only; tab addresses are compared inside this function and never leave.
 */
function createCredentialSubmits({ listTabs, onTabAddress, isAgentTab } = {}) {
  /**
   * Agent review round 2 (19 Dec 2026, review F1): a tab the AGENT opened for a run that is still going, and that the person never took over, is not "a second tab" of the site. Research that opens two pages of one
   * public site (two Wikipedia articles, a Reddit thread and its comments) made every later page of it unproven: a sign-in cannot happen in the agent's own tab without the core knowing it (a saved login filled, a
   * credential typed: signedInThisRun), and the person acts in it only through a take-over, which makes it count again (agent-main.cjs). A person's own tab next to it is still a second tab (and LABELTAB).
   */
  const agentTab = (tabId) => { try { return typeof isAgentTab === 'function' && isAgentTab(tabId) === true; } catch { return false; } };
  const seen = new Set();
  /** FIXLABEL (F3): a second tab on a site is an EVENT, sticky: every address a tab committed is noted (site -> the tab ids seen on it); two tabs on one site, ever, since this browser watched = a sign-in may have happened there, also when the tab is closed before the next read. */
  const tabsOfSite = new Map();
  const multiAt = new Map(); // site -> sequence number of the last moment a second tab was seen on it
  const runStart = new Map(); // run + profile + site -> sequence number at the run's first answer (earlier second tabs are not this run's)
  /** LABELTAB: `profileId|site` -> sequence number of the last main-frame commit of a tab the PERSON opened (person-tabs.cjs). Only a site and a profile are kept: no path, query, title or tab id. */
  const personAt = new Map();
  let seq = 0;
  let personOverflowAt = 0; // FIX3A (R5): sequence number of the last eviction from `personAt`
  const MAX_SITES = 2000;
  const note = (tabId, url, pageOpened = false) => {
    try {
      const site = registrableDomain(hostOf(url));
      if (!site || tabId === undefined || tabId === null || tabId === '') return;
      if (!pageOpened && agentTab(tabId)) return;
      let ids = tabsOfSite.get(site);
      if (!ids) { if (tabsOfSite.size >= MAX_SITES) { const old = tabsOfSite.keys().next().value; tabsOfSite.delete(old); multiAt.set(old, ++seq); /* forgotten = unknown = the strict side */ } ids = new Set(); tabsOfSite.set(site, ids); }
      const before = ids.size;
      ids.add(String(tabId));
      if (ids.size > before && ids.size > 1) multiAt.set(site, ++seq);
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-label] tab-event site=${site} tabsSeen=${ids.size} second=${ids.size > 1}`); // QA only: a count and a boolean
    } catch { /* ignored event */ }
  };
  try { if (typeof onTabAddress === 'function') onTabAddress((e) => { if (e) note(e.tabId, e.url); }); } catch { /* no event feed: the snapshots below still apply */ }
  const credentialSubmits = async function credentialSubmits(profileId, site, runId) {
    if (typeof listTabs !== 'function') return undefined;
    try {
      const tabs = await listTabs();
      if (!Array.isArray(tabs)) return undefined;
      const key = `${runId || ''}|${profileId}|${site}`;
      const here = tabs.filter((t) => t && t.profileId === profileId && registrableDomain(hostOf(t.url)) === site);
      // GUARD FIX26 (item 1): the tabs listed at the run's FIRST answer were open BEFORE the run started: they are noted first and the start mark is taken after them, so a tab this browser had not yet seen (the person's own
      // tab, opened between two tasks while an earlier tab of the site was closed) is not counted as "a second tab appeared during the run" (real app, E2E7a A4w: every later task on a site was flagged, the twin proof never ran).
      // Unchanged and still strict: two tabs of the site open at once, a tab that appears at any LATER answer of the run, a person's tab committed after the start, the bounded record's overflow.
      const firstAnswer = !runStart.has(key);
      for (const t of here) note(t.tabId, t.url, Boolean(t.openerTabId));
      if (firstAnswer) { if (runStart.size >= 4000) runStart.delete(runStart.keys().next().value); runStart.set(key, seq); }
      // FIX3A (R5): once the bounded person record had to forget a site (eviction), a site it does not hold may have had a person tab: the strict answer
      const others = here.filter((t) => t.openerTabId || !agentTab(t.tabId)).length; // the agent's own tabs of the site count as ONE tab together; a tab a page opened (it has an opener) never is one (RT17)
      const openNow = others + (others < here.length ? 1 : 0);
      if (openNow > 1 || (multiAt.get(site) || 0) > runStart.get(key) || (personAt.get(`${profileId}|${site}`) || 0) > runStart.get(key) || (personOverflowAt > runStart.get(key) && !personAt.has(`${profileId}|${site}`))) seen.add(key);
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-label] second-tab site=${site} openNow=${here.length} flag=${seen.has(key)}`); // QA only: counts and a boolean
      return seen.has(key);
    } catch { return undefined; }
  };
  /** LABELTAB: a tab of the person's own committed a main-frame navigation on `site` in `profileId` (a registrable site, already reduced by the caller). Sticky for the run: it stays when the tab closes. */
  credentialSubmits.notePerson = (profileId, site) => {
    try {
      if (typeof profileId !== 'string' || !profileId || typeof site !== 'string' || !site) return;
      const k = `${profileId}|${site}`;
      if (!personAt.has(k) && personAt.size >= MAX_SITES) { const old = personAt.keys().next().value; personAt.delete(old); personOverflowAt = ++seq; /* forgotten = unknown: FIX3A the record is in overflow, every site it does not hold answers "another tab may be on it" */ }
      personAt.set(k, ++seq);
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-label] tab-event site=${site} tabsSeen=${(tabsOfSite.get(site) ? tabsOfSite.get(site).size : 0) + 1} second=true person=true`); // QA only: a count and a boolean (a person tab is by definition a tab beside the agent's)
    } catch { /* ignored */ }
  };
  return credentialSubmits;
}

/**
 * The browser's answers about a page's site, BOOLEANS and TIMESTAMPS only (never a cookie name or value, never the name of a login):
 *   cookies          the profile's jar holds at least one cookie for the registrable domain right now (read right AFTER the read: a cookie the load itself set counts);
 *   firstCookieAt    ms epoch of the oldest of those cookies as this browser saw it set; 0 = some cookie is older than what is watched (unknown = old); absent when there is none;
 *   httpAuth         an HTTP sign-in box was shown for the site in this session (browser-prompts ring);
 *   storedCredential the saved-login store holds a login for the site (any subdomain); absent = cannot be said.
 * @param {{host?: any, electron?: any, authEvents?: () => Array<{kind: string, url: string}>, hasStoredLogin?: (profileId: string, site: string, origin: string) => Promise<boolean|undefined>|boolean|undefined, now?: () => number, log?: Function}} o
 */
function createSiteFacts({ host, electron, authEvents, hasStoredLogin, storageProbe, credentialSubmits, clientCertSeen, now = Date.now, log = () => {} } = {}) {
  const ages = createCookieAges({ now });
  /** SECFIX1: per run + profile + site, what the profile held BEFORE the run first touched the site (first answer wins; a boolean, it leaves this closure only as `priorClean`) */
  const priors = new Map();
  const MAX_PRIORS = 2000;
  try { if (electron && electron.app && typeof electron.app.on === 'function') electron.app.on('session-created', (ses) => ages.watch(ses)); } catch { /* watched lazily instead */ }
  async function computeFacts({ runId, tabId, profileId, url, before, beforeOpen } = {}) {
    let u;
    try { u = new URL(url); } catch { return undefined; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    const site = registrableDomain(u.hostname);
    if (!site) return undefined;
    const ses = host && typeof host.profileSession === 'function' ? host.profileSession(profileId) : null;
    if (!ses || !ses.cookies || typeof ses.cookies.get !== 'function') return undefined;
    if (beforeOpen === true) return sessionBeforeOpen({ ses, profileId, tabId, site, u });
    let list;
    let storage;
    // LABELFACTS2: the jar and the storage probe are independent: asked side by side (they used to run one after the other)
    const [jar, stored] = await Promise.all([
      Promise.race([ses.cookies.get({ domain: site }), new Promise(resolve => setTimeout(() => resolve(undefined), COOKIE_TIMEOUT_MS))]).catch((error) => { try { log('siteFacts cookies', error && error.message); } catch { /* log only */ } return undefined; }),
      (async () => { try { return typeof storageProbe === 'function' ? await storageProbe(profileId, u.origin, tabId) : undefined; } catch { return undefined; } })(),
    ]);
    if (!Array.isArray(jar)) return undefined;
    list = jar;
    const out = { cookies: list.length > 0 };
    // SECFIX1: stored data of any kind besides cookies; yes / no, or left out when the browser cannot say
    if (typeof stored === 'boolean') { storage = stored; out.storage = stored; }
    const pkey = `${runId || ''}|${profileId}|${site}`;
    if (before === true) {
      // the answer BEFORE the run's first touch: kept, and answered later as priorClean; nothing else is returned
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-label] desk-before site=${site} cookies=${list.length} storage=${storage === undefined ? 'unknown' : storage} kept=${priors.has(pkey)}`); // QA only: counts and a boolean
      if (!priors.has(pkey)) { if (priors.size >= MAX_PRIORS) priors.delete(priors.keys().next().value); priors.set(pkey, list.length === 0 && storage === false); }
      ages.watch(ses);
      try { if (typeof credentialSubmits === 'function') await credentialSubmits(profileId, site, runId); } catch { /* FIXLABEL: only notes the tab list at the run's start */ }
      return undefined;
    }
    if (priors.has(pkey)) out.priorClean = priors.get(pkey);
    try { const c = typeof credentialSubmits === 'function' ? await credentialSubmits(profileId, site, runId) : undefined; if (typeof c === 'boolean') out.credentialSubmitted = c; } catch { /* unknown: left out */ }
    try { const first = ages.firstSetAt(ses, site, list); if (typeof first === 'number') out.firstCookieAt = first; } catch { /* unknown: left out */ }
    // R101 ENGINE5a (S8): `httpAuth` = HTTP authentication of ANY kind (a sign-in box this session, a credential the network stack cached from an earlier session and sent as an Authorization header, a negotiate / NTLM /
    // proxy challenge: the host observed the document's request and the site's requests, host.documentFacts().authSeen) or a client certificate (`clientCert`, from the browser's certificate request event). It is
    // `false` ONLY when both were positively observed; a host that cannot observe leaves it out (never a yes: the core then never calls the page public). `clientCert` is always present (true / false / undefined).
    let promptedHttp = false;
    try {
      const events = typeof authEvents === 'function' ? authEvents() : [];
      promptedHttp = events.some(e => e && e.kind === 'http_auth' && registrableDomain(hostOf(e.url)) === site);
    } catch { /* unknown: left out */ }
    let certSeen;
    try { const c = typeof clientCertSeen === 'function' ? clientCertSeen(site) : undefined; if (typeof c === 'boolean') certSeen = c; } catch { /* unknown */ }
    out.clientCert = certSeen;
    let authSeen;
    let authKind;
    try {
      const doc0 = host && typeof host.documentFacts === 'function' ? host.documentFacts(tabId, url) : undefined;
      if (doc0 && typeof doc0.authSeen === 'boolean') authSeen = doc0.authSeen;
      if (doc0 && typeof doc0.authKind === 'string' && /^auth_[a-z0-9_]{1,20}$/.test(doc0.authKind)) authKind = doc0.authKind;
    } catch { /* unknown */ }
    if (promptedHttp || authSeen === true) out.httpAuth = true;
    // RES30: which signal set it, a kind only (the sign-in box first: auth_box; else the observer's: auth_hdr_doc / auth_hdr_sub / auth_401_doc), for the view proof's codes
    if (promptedHttp) out.httpAuthKind = 'auth_box';
    else if (authSeen === true && authKind) out.httpAuthKind = authKind;
    else if (authSeen === false && certSeen === false) out.httpAuth = false;
    // else: not observed = left out
    try {
      const stored = typeof hasStoredLogin === 'function' ? await hasStoredLogin(profileId, site, u.origin) : undefined;
      if (typeof stored === 'boolean') out.storedCredential = stored;
    } catch { /* unknown: left out */ }
    // R101 ENGINE3 (reviewer S1 / S2): did the browser connect to a private address for this document, did its load chain go through another site: yes / no from the host, left out when unknown
    try {
      const doc = host && typeof host.documentFacts === 'function' ? host.documentFacts(tabId, url) : undefined;
      if (doc && typeof doc.remotePrivate === 'boolean') out.remotePrivate = doc.remotePrivate;
      if (doc && typeof doc.crossSiteRedirect === 'boolean') out.crossSiteRedirect = doc.crossSiteRedirect;
      if (doc && typeof doc.crossSiteLandingAt === 'number' && doc.crossSiteLandingAt > 0) out.crossSiteLandingAt = doc.crossSiteLandingAt; // H2-SAMETAB-01
      // ruled (19 Dec): the other-site hops of this document's chain and of the site's last landing, as addresses (strings only, at most 8 of 2048 characters): the core decides whether they were only link wrappers
      const hopsOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.length <= 2048).slice(0, 8) : undefined);
      if (doc && hopsOf(doc.crossSiteVia)) out.crossSiteVia = hopsOf(doc.crossSiteVia);
      if (doc && hopsOf(doc.crossSiteLandingVia)) out.crossSiteLandingVia = hopsOf(doc.crossSiteLandingVia);
      // GUARD FIX22b (RULED 11 Dec 2026): how the tab's current document was loaded, yes / no only, left out when the load was not observed (the core then keeps the tab unproven)
      if (doc && typeof doc.loadedByGet === 'boolean') out.loadedByGet = doc.loadedByGet;
      if (doc && typeof doc.inPage === 'boolean') out.inPage = doc.inPage;
    } catch { /* unknown: left out */ }
    ages.watch(ses); // a session first seen here (no session-created event reached us): every cookie it already holds stays unknown = old
    return out;
  }
  /**
   * The answer the core gets: ALWAYS the fresh one for THIS document (FIXLABEL: the "kept answer" reuse of the previous document of the site is gone; a stale answer about another host, tab or moment
   * could carry httpAuth / remotePrivate / storage:false onto a page it was never true for). When taking it runs past the core's own cap (dispatcher.ts SITE_FACTS_CAP_MS) the core gets nothing: unproven.
   */
  /**
   * RES3: does the person hold ANY session for this site, asked BEFORE the run opens a page of it (nothing is loaded, nothing is recorded: not the run's `priorClean`, no cookie watch). Booleans only; a field is present ONLY
   * when the browser positively said it, so the core can tell "none" (every field present and false) from "cannot say" (any field missing = it asks as before):
   *   cookies           the profile's jar holds a cookie for the registrable site (parent / sibling hosts count: `cookies.get({domain})`);
   *   storage           stored data of ANY kind (local storage, IndexedDB, cache storage, service workers, file system, WebSQL) for the site's origins: the page's own origin, the bare site and its `www.` host,
   *                     from the browser's storage-usage facts (CDP Storage.getUsageAndQuota through a private empty page of the profile's session); another sub-domain's storage cannot be listed (its cookies still count);
   *   httpAuth          an HTTP sign-in box was shown for the site in this process (the auth cache lives in memory, so this is the whole history of it);
   *   clientCert        the browser's certificate request event fired for the site;
   *   storedCredential  the saved-login store holds a login for the site.
   */
  async function sessionBeforeOpen({ ses, profileId, tabId, site, u }) {
    const origins = [...new Set([u.origin, `https://${site}`, `https://www.${site}`])];
    const [jar, probes, stored] = await Promise.all([
      Promise.race([ses.cookies.get({ domain: site }), new Promise(resolve => setTimeout(() => resolve(undefined), COOKIE_TIMEOUT_MS))]).catch(() => undefined),
      Promise.all(origins.map(async (o) => { try { return typeof storageProbe === 'function' ? await storageProbe(profileId, o, tabId) : undefined; } catch { return undefined; } })),
      (async () => { try { return typeof hasStoredLogin === 'function' ? await hasStoredLogin(profileId, site, u.origin) : undefined; } catch { return undefined; } })(),
    ]);
    if (!Array.isArray(jar)) return undefined;
    const out = { cookies: jar.length > 0 };
    if (probes.some((p) => p === true)) out.storage = true;
    else if (probes.every((p) => p === false)) out.storage = false;
    if (typeof stored === 'boolean') out.storedCredential = stored;
    try {
      if (typeof authEvents === 'function') out.httpAuth = authEvents().some(e => e && e.kind === 'http_auth' && registrableDomain(hostOf(e.url)) === site);
    } catch { /* unknown: left out */ }
    try { const c = typeof clientCertSeen === 'function' ? clientCertSeen(site) : undefined; if (typeof c === 'boolean') out.clientCert = c; } catch { /* unknown */ }
    return out;
  }
  return async function siteFacts(args = {}) {
    const fresh = computeFacts(args);
    if (args.before === true) return fresh;
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(undefined), ANSWER_BUDGET_MS); });
    try { return await Promise.race([fresh, late]); } finally { clearTimeout(timer); fresh.catch(() => undefined); }
  };
}

/** @param {any} net Electron `net` @param {any} session a private in-memory session (fromPartition('acira-twin')) */
function electronTwinTransport(net, session) {
  // R101 ENGINE3 (reviewer S5c, DNS rebinding): the address the twin's request actually CONNECTED to, from the twin's own private session (no other code listens there); a private answer fails the twin
  const connected = new Map();
  try {
    if (session && session.webRequest && typeof session.webRequest.onResponseStarted === 'function') {
      session.webRequest.onResponseStarted({ urls: ['http://*/*', 'https://*/*'] }, (details) => {
        try { if (details && typeof details.ip === 'string' && details.ip) { connected.set(details.url, details.ip); if (connected.size > 200) connected.delete(connected.keys().next().value); } } catch { /* bookkeeping only */ }
      });
    }
  } catch { /* no hook: the core's resolver pre-check still applies */ }
  // R101 TWIN2: the twin is the same request a top-level page load of this browser makes, only anonymous: the product's own user agent (the application-wide fallback), and the DEFAULT NAVIGATION HEADERS a
  // browser sends for a typed address (Accept, Accept-Language, Upgrade-Insecure-Requests, the Sec-Fetch-* set with Site none, the client hints of this engine). A bare request without them is answered 403 / 429 by shops that serve
  // the page to a browser. Added in the twin's own private session only; nothing of the person (no cookie, no credential, no referrer) is ever added, and any that a layer below put there is removed.
  try {
    if (session && session.webRequest && typeof session.webRequest.onBeforeSendHeaders === 'function') {
      const major = String((process.versions && process.versions.chrome) || '').split('.')[0] || '130';
      const platform = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
      const nav = {
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
        'Accept-Language': 'en-US,en;q=0.9',
        'Upgrade-Insecure-Requests': '1',
        'sec-ch-ua': `"Chromium";v="${major}", "Not-A.Brand";v="24"`,
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': `"${platform}"`,
        'Sec-Fetch-Site': 'none',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-User': '?1',
        'Sec-Fetch-Dest': 'document',
      };
      session.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        try {
          const headers = {};
          for (const [k, v] of Object.entries((details && details.requestHeaders) || {})) if (!/^(?:cookie2?|authorization|proxy-authorization|referer|origin)$/i.test(k) && !/^(?:accept|accept-language|sec-.*|upgrade-insecure-requests)$/i.test(k)) headers[k] = v;
          callback({ requestHeaders: { ...headers, ...nav } });
        } catch { callback({}); }
      });
    }
  } catch { /* no hook: the twin goes out with the core's own two headers, as before */ }
  // R101 LABELTWIN: like the document facts (browser-host.cjs testPublicSuffixes): in a QA / test run only, the `*-fx.test` fixture hosts (mapped to 127.0.0.1 by the test harness) are judged as the public-looking names they stand for
  const testPublic = (url) => { try { let app; try { app = require('electron').app; } catch { /* no Electron (a test double) */ } if (app && app.isPackaged === true) return false; /* TWIN2: `electron` was never in scope here (a ReferenceError turned every test host into a private answer once the response address is known) */ /* FIX3A: a test-only switch never counts in a packaged build */ const env = process.env; if (env.ACIRA_QA_RUN !== '1' && env.ACIRA_AGENT_TEST !== '1') return false; const h = new URL(url).hostname.toLowerCase().replace(/\.$/, ''); return String(env.ACIRA_TEST_PUBLIC_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 4).some((s) => h.endsWith(s)); } catch { return false; } };
  const privateAt = (url) => { const ip = connected.get(url); connected.delete(url); if (!ip) return undefined; if (testPublic(url)) return undefined; try { return Boolean(require('./quarantine-probe.cjs').isPrivateIp(ip)); } catch { return true; } };
  return function transport(req) {
    return new Promise((resolve) => {
      let done = false;
      let request;
      const chunks = [];
      let bytes = 0;
      const finish = (value) => { if (done) return; done = true; try { request && request.abort(); } catch { /* already closed */ } resolve(value); };
      try {
        request = net.request({ method: 'GET', url: req.url, redirect: 'manual', credentials: 'omit', useSessionCookies: false, ...(session ? { session } : {}) });
        for (const [name, value] of Object.entries(req.headers || {})) { try { request.setHeader(name, value); } catch { /* ignored header */ } }
      } catch { return resolve(undefined); }
      request.on('redirect', (status, _method, location) => { const rp = privateAt(req.url); finish({ status, location, ...(typeof rp === 'boolean' ? { remotePrivate: rp } : {}) }); });
      request.on('response', (response) => {
        const header = (name) => { const v = response.headers && (response.headers[name] || response.headers[name.toLowerCase()]); return Array.isArray(v) ? v[0] : v; };
        const status = response.statusCode;
        const contentType = header('content-type');
        if (privateAt(req.url) === true) return finish({ status, remotePrivate: true });
        if (status >= 300 && status < 400) return finish({ status, location: header('location') });
        response.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > req.maxBytes) return finish({ status, contentType, text: Buffer.concat(chunks).toString('utf8') }); // cut at the cap: what was read so far
          chunks.push(chunk);
        });
        response.on('end', () => finish({ status, contentType, text: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', () => finish(undefined));
      });
      request.on('error', () => finish(undefined));
      if (req.signal) { if (req.signal.aborted) return finish(undefined); req.signal.addEventListener('abort', () => finish(undefined), { once: true }); }
      try { request.end(); } catch { finish(undefined); }
    });
  };
}

/** The production transport: a private in-memory session of its own, or undefined when Electron's network stack is not there (tests, a CLI): then there is no twin and an unproven page stays private. */
function createTwinTransport(electron) {
  try {
    if (!electron || !electron.net || !electron.session || typeof electron.session.fromPartition !== 'function') return undefined;
    return electronTwinTransport(electron.net, electron.session.fromPartition(PARTITION));
  } catch { return undefined; }
}

/**
 * Agent review round 2 (review F1, RT17, five chats): is this tab the AGENT's own for the second-tab rule? Only a tab an agent run created through its OWN open tool (`toolOpenedAt`: never a pop-up, a target=_blank
 * tab or any tab a page opened, even when a run adopted it), of a run that is still going (any run: five chats on one site are not sign-in signals for each other), or opened a moment ago and not claimed yet, and
 * that the person never took over. Anything unknown is NOT the agent's (it counts, the strict side).
 */
function agentTabRule({ toolOpenedAt, claimRunId, runLive, takenOver, now = () => Date.now(), preClaimMs = 60_000 } = {}) {
  return function isAgentTab(id) {
    try {
      const k = String(id);
      if (typeof toolOpenedAt !== 'function' || (typeof takenOver === 'function' && takenOver(k))) return false;
      const at = toolOpenedAt(k);
      if (typeof at !== 'number') return false;
      const run = typeof claimRunId === 'function' ? claimRunId(k) : undefined;
      return run ? (typeof runLive === 'function' && runLive(run) === true) : now() - at < preClaimMs;
    } catch { return false; }
  };
}

/** The registrable site of an address ('' when none): for the take-over mark in agent-main.cjs. */
const siteOfUrl = (url) => { try { return registrableDomain(hostOf(url)) || ''; } catch { return ''; } };

module.exports = { createSiteFacts, createCookieAges, createStorageProbe, createCredentialSubmits, electronTwinTransport, createTwinTransport, sendViaSessionPage, siteOfUrl, agentTabRule, PARTITION };
