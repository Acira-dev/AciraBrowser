'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Quarantine trial, local-effect side (WP-B). The unidentified button is clicked on the REAL page while every request is held (quarantine-trial.cjs, WP-A);
// this module captures what the click did to LOCAL state and puts it back when the answer is "no".
//   snapshot() -> observe() -> [click] -> diff() (facts) -> revert() (drop) | dispose() (release)
// Sources of truth (measured on Electron 44.9.3, see .scratch/builders/WP-B.md):
//   cookies         Network.getAllCookies / Network.setCookies / Network.deleteCookies on the page's own jar (Storage.getCookies is a DIFFERENT jar through a page debugger: unusable)
//   DOM storage     DOMStorage.* per storage key; cross-site (OOPIF) frames need their own child session (Target.attachToTarget, flatten)
//   IndexedDB       enumerate + getMetadata (entriesCount, keyGeneratorValue); CDP can only DELETE databases, so modified stores are residue
//   Cache Storage   enumerate entries; new caches / new entries are deleted; overwritten entries are residue
//   OPFS            FileSystem.getDirectory metadata; new entries removed through the page; modified files are residue
//   service workers ServiceWorker.* events + in-page getRegistrations; new first-party registrations are unregistered
//   history         wc.navigationHistory (pushState x3 pruned with goToIndex + removeEntryAtIndex)
//   clipboard       Electron 44 async clipboard API (read + write of ClipboardItems): snapshot / restore of every MIME type (items over 8 MB are residue)
// Compare-and-restore: a key is only put back when its current value is still what the trial left (the "post" anchor taken by the last diff()); a value another tab wrote
// afterwards is a `conflict` and is left alone. Nothing here ever claims 'exact' while residue exists. Values are never logged or returned: only names, sizes and short hashes.
const crypto = require('node:crypto');
const { registrableDomain } = require('./site-identity.cjs');

const CDP_TIMEOUT_MS = 3000;       // any CDP call in the capture/revert path
const DOM_TIMEOUT_MS = 1500;       // DOMStorage reads: the first thing to hang when the main frame is held
const PROBE_MS = 400;              // is the main frame answering CDP at all
const FRAME_EVAL_MS = 3000;        // WebFrameMain.executeJavaScript fallback
const WATCHER_REPLAY_MS = 40;      // the CDP watchers replay existing registrations/buckets right behind the enable reply
const SW_UNREGISTER_WAIT_MS = 2500;
const MAX_CACHE_ENTRIES = 400;
const MAX_IDB_STORES = 200;
const sha8 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 8);
const bytesOf = (v) => Buffer.byteLength(String(v));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errText = (e) => String((e && e.message) || e);
const SEP = '\u0001';

// ---------------------------------------------------------------- identities and signatures (pure)

const partitionKeyText = (pk) => (pk ? (typeof pk === 'string' ? pk : `${pk.topLevelSite}|${pk.hasCrossSiteAncestor ? 1 : 0}`) : '');
const cookieId = (c) => [c.name, c.domain, c.path, partitionKeyText(c.partitionKey)].join(SEP);
const cookieSig = (c) => [c.value, c.httpOnly ? 1 : 0, c.secure ? 1 : 0, c.sameSite || '', c.session ? 'S' : String(Math.round(Number(c.expires))), c.priority || ''].join('\u0002');
const cookieRef = (c) => ({ name: c.name, domain: c.domain, path: c.path, partitioned: !!c.partitionKey, httpOnly: !!c.httpOnly, secure: !!c.secure, sameSite: c.sameSite || 'unspecified', session: !!c.session, bytes: bytesOf(c.name) + bytesOf(c.value) });
const isFirstPartyKey = (storageKey) => !String(storageKey).includes('^');
const originOfKey = (storageKey) => String(storageKey).replace(/\/(\^.*)?$/, '');
// A potentially trustworthy origin (secure context): https / wss, or http on loopback / *.localhost. Storage-bucket CDP calls are only safe for these.
const secureStorageKey = (storageKey) => {
  try {
    const u = new URL(originOfKey(storageKey));
    if (u.protocol === 'https:' || u.protocol === 'wss:') return true;
    const h = u.hostname.replace(/^\[|\]$/g, '');
    return u.protocol === 'http:' && (h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '::1');
  } catch { return false; }
};
const areaId = (storageKey, local) => `${storageKey}${SEP}${local ? 'L' : 'S'}`;

/**
 * Compare-and-restore classification of ONE key. pre/post/cur are signatures (undefined = absent). post is the state the trial left (null when not taken: treated as cur).
 *   'same'     already at the pre value
 *   'restore'  the trial changed it and it still holds the trial's value (or nobody else could have written it): put the pre value back
 *   'conflict' somebody else wrote after the trial: leave it
 */
function classify(pre, post, cur, concurrentWriterPossible) {
  if (pre === cur) return 'same';
  const anchor = post === null ? cur : post;
  if (pre !== anchor) return anchor === cur ? 'restore' : 'conflict';
  return concurrentWriterPossible ? 'conflict' : 'restore';
}

// ---------------------------------------------------------------- cookie attribution + compare-and-swap (TRIALCOOKIE, ruled 29 Nov 2026)
// A trial's undo puts back only the cookie changes that are the STEP'S OWN, and only while nothing moved since. The journal (and the live trial) keep per cookie: own / not own,
// how (header | script) and a SALTED HASH of the value after the last write (never the value). See `attributeCookieChange` and `planCookieUndo`.

const COOKIE_JOURNAL_V = 2;
// The hash material is the value (and, for a PARTITIONED cookie, its partition key: FIX3B F3); the identity of a cookie is name + domain (host-only vs Domain= is in the dot) + path + partition key.
const saltedHash = (salt, value, extra = '') => crypto.createHash('sha256').update(String(salt)).update('\u0000').update(String(value)).update(extra ? `\u0000${extra}` : '').digest('hex').slice(0, 24);
const cookieHash = (salt, c, pkless = false) => { const pk = pkless ? '' : partitionKeyText(c.partitionKey); return saltedHash(salt, c.value, pk); };
/** Aggregate key of a cookie / record: 3 parts (name, domain, path), plus the partition key only when there is one (the record of a live Electron `changed` event carries none). */
const recKey = (x) => (x.pk ? [x.name, x.domain, x.path, x.pk].join(SEP) : [x.name, x.domain, x.path].join(SEP));
const baseKeyOf = (c) => recKey({ name: c.name, domain: c.domain, path: c.path, pk: partitionKeyText(c.partitionKey) });
const triKey = (c) => [c.name, c.domain, c.path].join(SEP);
const baseOfId = (id) => { const p = String(id).split(SEP); return (p[3] ? p.slice(0, 4) : p.slice(0, 3)).join(SEP); };
const normDomain = (d) => String(d || '').replace(/^\./, '').replace(/\.$/, '').toLowerCase();
/** A name that is itself a public suffix (com, co.uk, github.io): no cookie may be scoped to it from a sub-domain. */
const isPublicSuffix = (d) => { try { return !require('tldts').getDomain(String(d), { allowPrivateDomains: true }); } catch { return false; } };

/** One raw Set-Cookie line -> {name, attrs}. Like Chromium for attribution: no "=" means the EMPTY name (the line is the value); attribute names are case-insensitive and padded; the last of a repeated attribute wins. Never returns a value. */
function readSetCookie(raw) {
  const parts = String(raw).split(';');
  const first = parts.shift() || '';
  const eq = first.indexOf('=');
  const name = eq < 0 ? '' : first.slice(0, eq).trim();
  const value = eq < 0 ? first.trim() : first.slice(eq + 1).trim();
  if (!name && !value) return null; // Chromium refuses a cookie with no name and no value
  const attrs = new Map();
  for (const p of parts) { const i = p.indexOf('='); const k = (i < 0 ? p : p.slice(0, i)).trim().toLowerCase(); if (k) attrs.set(k, i < 0 ? '' : p.slice(i + 1).trim()); }
  return { name, attrs };
}
/** One raw Set-Cookie header value -> {name, domain} (domain = the Domain attribute, else the request host). Never returns a value. */
function parseSetCookie(raw, requestHost) {
  const p = readSetCookie(raw); if (!p) return null;
  return { name: p.name, domain: normDomain(p.attrs.get('domain') || requestHost) };
}
const defaultCookiePath = (url) => { try { const p = new URL(String(url)).pathname; const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); } catch { return '/'; } };
/** The identity a Set-Cookie line stands for: name, domain, host-only?, path (the Path attribute, else the request's default path). The partition key is not in a header: a Partitioned cookie matches the same identity. */
function setCookieIdentity(raw, { host = '', url = '' } = {}) {
  const p = readSetCookie(raw); if (!p) return null;
  const dom = p.attrs.get('domain') || '';
  const path = (p.attrs.get('path') || '').startsWith('/') ? p.attrs.get('path') : defaultCookiePath(url);
  // R101 finishc (REVIEW8 CK-1/2/6): a line the BROWSER would reject from this response is no cookie change at all, so it is never attributed (an attacker's response naming another site's Domain must not make the
  // person's real cookie "the step's own"): Domain equal to the response host or a parent domain of it that is not a public suffix; `__Host-` needs Secure, no Domain and Path=/; `__Secure-` needs Secure; Secure from plain http.
  const h = normDomain(host || (() => { try { return new URL(String(url)).hostname; } catch { return ''; } })());
  const d = normDomain(dom);
  if (dom) {
    if (!h) return null;
    const parent = h.endsWith('.' + d) && !/^[\d.]+$|:/.test(h) && !isPublicSuffix(d);
    if (d !== h && !parent) return null;
  }
  const lname = p.name.toLowerCase();
  const secure = p.attrs.has('secure');
  if (lname.startsWith('__host-') && (!secure || dom || p.attrs.get('path') !== '/')) return null;
  if (lname.startsWith('__secure-') && !secure) return null;
  let scheme = ''; try { scheme = new URL(String(url)).protocol; } catch { /* host only */ }
  if (secure && scheme === 'http:' && !/^(localhost|127\.0\.0\.1|\[?::1\]?)$/.test(h)) return null;
  return { name: p.name, domain: normDomain(dom || host), hostOnly: !dom, path };
}
const identityKey = (i) => [i.name, normDomain(i.domain), i.hostOnly ? 'H' : 'D', i.path].join(SEP);
const identityOfCookie = (c) => ({ name: c.name, domain: c.domain, hostOnly: typeof c.hostOnly === 'boolean' ? c.hostOnly : !String(c.domain || '').startsWith('.'), path: c.path });

/**
 * Is ONE cookie change the step's own? headerSeen: Map identityKey (name, domain, host-only, path) -> 'own' | 'foreign' (from the Set-Cookie lines the request pipeline saw during the trial:
 * 'own' = a response to a request the trial's tab itself started during the trial, 'foreign' = any other response). OWN WINS (FIX3B F2): one own response for that identity is enough; a foreign
 * response for the same name on another path / host-only-ness is a different identity and never matters. A map entry keyed `name SEP domain` (older shape) is still read. siblingsSeen: another
 * tab of this profile (not one of the agent's own) was on the site at some time during the trial.
 *   (i)  a Set-Cookie header of a request of the trial's tab, started during the trial          -> own, via 'header'
 *   (ii) no header seen, a cookie page script can write (not httpOnly), no other tab on the site -> own, via 'script'
 * Everything else (a header of another tab / a background request, an httpOnly change with no header, a browser expiry) is NOT the step's own.
 */
function attributeCookieChange({ headerSeen, cookie, cause, siblingsSeen, pageSites = null }) {
  if (cause === 'expired' || cause === 'evicted') return { own: false, via: '', why: 'browser_expiry' };
  const exact = headerSeen.get(identityKey(identityOfCookie(cookie)));
  const seen = exact || headerSeen.get(cookie.name + SEP + normDomain(cookie.domain));
  // R101 green (CK-3, RULED 29 Nov 2026 by the team): a cookie is the step's own through a header only if the RESPONSE host's site is one of the trial's own sites (the page or frame acted on). A page-started
  // request to a THIRD site that sets its own valid cookie is not the step's: rolling it back would sign the person out there. The cookie's own domain is the response host's site (the browser refuses any other).
  if (seen === 'own' && exact && !(pageSites && pageSites.has(registrableDomain(normDomain(cookie.domain))))) return { own: false, via: '', why: 'other_site' };
  if (seen === 'own') return { own: true, via: 'header', why: '' };
  if (seen === 'foreign') return { own: false, via: '', why: 'foreign_header' };
  if (cookie.httpOnly) return { own: false, via: '', why: 'httponly_no_header' };
  if (siblingsSeen) return { own: false, via: '', why: 'other_tab_present' };
  // R101 finishc (CK-10): a change with no header of the step is the step's own only on the site of the page the trial acted on (pageSites, given by the live trial); a cookie of an unrelated site is never claimed
  if (pageSites && !pageSites.has(registrableDomain(normDomain(cookie.domain)))) return { own: false, via: '', why: 'other_site' };
  return { own: true, via: 'script', why: '' };
}

/** Fold one W cookie record into the per-cookie aggregate. OWN WINS (FIX3B F2): own as soon as ANY record of that identity is the step's own; h = the hash after the LAST record ('' = removed); hs = every hash seen. */
function foldCookieRecord(map, x) {
  const key = recKey(x);
  const a = map.get(key) || { own: false, script: false, header: false, h: '', hs: new Set(), n: 0 };
  a.own = a.own || x.own === 1; if (x.own === 1 && x.via === 'script') a.script = true; if (x.own === 1 && x.via === 'header') a.header = true;
  if (x.why && !a.why) a.why = x.why;
  // the compare-and-swap anchor is the value after the last OWN record: a rotation by somebody else after it MOVES the cookie (the old value is never written back over it)
  if (x.own === 1 || !a.own) { a.h = x.h || ''; if (x.h && x.own === 1) a.hs.add(x.h); }
  a.n += 1;
  map.set(key, a);
  return a;
}

/**
 * ONE decision for ONE cookie that differs between the pre-trial snapshot and now (shared by the live revert and crash recovery). want = pre-trial cookie, have = cookie now.
 *   not_own       nothing of this identity was the step's own (or a script-only change while a person's other tab was on the site): left
 *   remove        the cookie did not exist before the trial and the step made it: deleted, whatever its value is now (FIX3B F4: compare-and-swap never keeps a created cookie)
 *   restore       the step's own change, nothing moved since: the old cookie back
 *   delete_moved  the step's own CHANGE, the value moved since: the old value is NOT written back (replay), the step's value is not kept either: deleted
 *   cas_moved     the step deleted it and somebody re-set it since: left
 *   skip          nothing there to act on
 * viaFallback: the aggregate was found without the partition key (the live event carries none): the hash set is used and the key is left out of the hash.
 */
function decideCookie({ want, have, a, viaFallback = false, salt, siblingsSeen = false }) {
  if (!a || !a.own || (a.script && !a.header && siblingsSeen)) return 'not_own';
  if (!want) return have ? 'remove' : 'skip';
  const h = have ? cookieHash(salt, have, viaFallback) : '';
  const same = viaFallback ? (have ? a.hs.has(h) : a.h === '') : h === a.h;
  if (same) return 'restore';
  return have && a.h !== '' ? 'delete_moved' : 'cas_moved';
}
const lookupAgg = (agg, id) => { const k = baseOfId(id); const a = agg.get(k); if (a) return { a, viaFallback: false }; const tri = String(id).split(SEP).slice(0, 3).join(SEP); return tri !== k && agg.get(tri) ? { a: agg.get(tri), viaFallback: true } : { a: undefined, viaFallback: false }; };

/**
 * What the undo does with each cookie that differs between the pre-trial snapshot and now. Pure; exported for the unit tests.
 *   pre, cur  Map cookieId -> cookie            agg  Map baseKey -> aggregate (foldCookieRecord)      salt  the trial's salt
 *   siblingsSeen  another tab was on the site at some time (script-own changes then stop being own)    overflow  the journal lost count (> 5000 writes)
 *   oldFormat  a journal written before this rule (no salt): changed / deleted cookies are left, only cookies that did not exist before are removed (touchedOld = names the journal saw)
 * Returns {restore:[id], remove:[id], deleteMoved:[id], left:{not_own, cas_moved, overflow, old_format}} (ids).
 */
function planCookieUndo({ pre, cur, agg, salt, siblingsSeen = false, overflow = false, oldFormat = false, touchedOld = null }) {
  const out = { restore: [], remove: [], deleteMoved: [], left: { not_own: [], cas_moved: [], overflow: [], old_format: [] } };
  for (const id of new Set([...pre.keys(), ...cur.keys()])) {
    const want = pre.get(id), have = cur.get(id);
    if (want && have && cookieSig(want) === cookieSig(have)) continue;
    if (oldFormat) { if (!want && have && (!touchedOld || touchedOld.has(triKey(have)))) out.remove.push(id); else out.left.old_format.push(id); continue; }
    if (overflow) { out.left.overflow.push(id); continue; }
    const { a, viaFallback } = lookupAgg(agg, id);
    const d = decideCookie({ want, have, a, viaFallback, salt, siblingsSeen });
    if (d === 'not_own') out.left.not_own.push(id); else if (d === 'cas_moved') out.left.cas_moved.push(id);
    else if (d === 'remove') out.remove.push(id); else if (d === 'restore') out.restore.push(id); else if (d === 'delete_moved') out.deleteMoved.push(id);
  }
  return out;
}

/** Plan over three signature maps. Returns {restore:[id], conflict:[id]}. Pure: exported for the unit tests. */
function planRestore(pre, post, cur, concurrentWriterPossible = false) {
  const restore = [], conflict = [];
  const ids = new Set([...pre.keys(), ...cur.keys(), ...(post ? post.keys() : [])]);
  for (const id of ids) {
    const verdict = classify(pre.get(id), post ? post.get(id) : null, cur.get(id), concurrentWriterPossible);
    if (verdict === 'restore') restore.push(id); else if (verdict === 'conflict') conflict.push(id);
  }
  return { restore, conflict };
}

/** Equality that tolerates a field one capture mode could not read (page-eval fallback: no key generator, no response time, no mtime). */
const looseSame = (a, b) => a === b || a == null || b == null || (typeof a === 'string' && typeof b === 'string' && (a.endsWith(':?') || b.endsWith(':?')) && a.split(':').slice(0, 2).join(':') === b.split(':').slice(0, 2).join(':'));
const storeChanged = (a, b) => (a.count >= 0 && b.count >= 0 && a.count !== b.count) || (a.keyGen != null && b.keyGen != null && a.keyGen !== b.keyGen);

function emptyCapture() {
  return { takenAt: 0, cookies: new Map(), dom: new Map(), idb: new Map(), caches: new Map(), opfs: new Map(), sw: new Map(), buckets: new Map(), usage: new Map(), history: null, clipboard: null, coverage: [], contexts: [] };
}

// ---------------------------------------------------------------- the factory

function createTrialState({ lease, wc, session, origins = [], journal = null, clipboard = null, getAllWebContents = null, isAgentTab = null, now = Date.now, log = null } = {}) {
  if (!lease || !wc) throw new Error('createTrialState needs a lease and a webContents');
  let currentLease = lease;
  let pre = null, post = null, observing = false, disposed = false, revertDone = false;
  // SPEED1: how many DOCUMENTS the page committed since the snapshot (Electron's did-navigate: a cross-document navigation, never a pushState). When the CALLER says the navigation was allowed (opts.keepNewDocument: the
  // plain-link click whose own same-site GET navigation the shell verified, dropped quietly for a BACKGROUND request) the anchored revert does not walk the tab back across a committed document: the page the click led to
  // is not one of the click's local writes. A real run (REAL35 / REAL36) was taken back to the page the click came from 0.4 s after the click and read the wrong page. Without the word (a refusal by the person or by a
  // rule, every other drop) the walk back is what it always was. SPEED2 (reviewer record SEC-R55): the word is honoured only for EXACTLY ONE committed document since the snapshot. A server-side redirect chain
  // (any number of 3xx hops: did-redirect-navigation each) commits ONCE, the page it ended on; a second committed document (a script redirect, a later navigation of the page itself) is not the click's own page
  // and the walk back is what it always was.
  let docCommits = 0, docWatch = false;
  const keptDocument = (anchored, word) => anchored && word === true && docCommits === 1;
  const onDocCommit = () => { docCommits += 1; };
  const clip = clipboard || (() => { try { return require('electron').clipboard; } catch { return null; } })();
  const listWebContents = getAllWebContents || (() => { try { return require('electron').webContents.getAllWebContents(); } catch { return []; } });
  const note = (what) => { try { if (log) log(what); } catch { /* logging must never break the trial */ } };
  // Undo-log records (W): ids only, never values. Chained so the order is kept; flushed by markPhase().
  let writeChain = Promise.resolve(), wCount = 0, wOverflow = false;
  const journalW = (record) => {
    if (!journal || wOverflow) return;
    if (wCount >= 5000) { wOverflow = true; record = { k: 'overflow' }; }
    wCount += 1;
    writeChain = writeChain.then(() => journal.append('W', record)).catch(() => {});
  };

  // cookie attribution (TRIALCOOKIE): per-install-free random salt of THIS trial (stored in the journal's S record), Set-Cookie headers seen, per-cookie aggregate
  const salt = crypto.randomBytes(16).toString('hex');
  const headerSeen = new Map(), cookieAgg = new Map(), cookiesLeft = new Set(); // headerSeen: identityKey -> {own, foreign: responses not yet matched to a change, last}
  /** The header that stands behind ONE cookie change, per change: an own response first (OWN WINS), then a foreign one; with none left, the last kind seen for that identity. */
  function seenFor(cookie) {
    const key = identityKey(identityOfCookie(cookie)); const e = headerSeen.get(key); const m = new Map();
    if (!e) return m;
    let kind;
    if (e.own > 0) { e.own -= 1; kind = 'own'; e.last = 'own'; } else if (e.foreign > 0) { e.foreign -= 1; kind = 'foreign'; e.last = 'foreign'; } else kind = e.last;
    if (kind) m.set(key, kind);
    return m;
  }
  let siblingsSeen = false;
  /** The sites of the page(s) the trial acts on (its origins and the first-party storage the snapshot found). */
  const trialSites = () => new Set([...origins.map((u) => siteOfUrl(u)), ...(pre ? pre.contexts.filter((c) => isFirstPartyKey(c.storageKey)).map((c) => siteOfUrl(originOfKey(c.storageKey))) : [])].filter(Boolean));
  const siteOfUrl = (u) => { try { return registrableDomain(new URL(String(u)).hostname.toLowerCase()) || ''; } catch { return ''; } };
  /** Another tab of this profile is on the trial's site right now? Latched: once seen, it stays seen for the whole trial (and a `sib` journal record says so). */
  function latchSiblings() {
    if (siblingsSeen) return;
    try {
      const sites = new Set([...origins.map(siteOfUrl), ...(pre ? pre.contexts.filter((c) => isFirstPartyKey(c.storageKey)).map((c) => siteOfUrl(originOfKey(c.storageKey))) : [])].filter(Boolean));
      for (const other of listWebContents()) {
        if (other === wc || (other.isDestroyed && other.isDestroyed())) continue;
        try { if (other.session !== session) continue; if (isAgentTab && isAgentTab(other)) continue; /* the agent's own other tabs are not the PERSON's */ if (sites.has(siteOfUrl(other.getURL()))) { siblingsSeen = true; journalW({ k: 'sib' }); return; } } catch { /* about:blank etc. */ }
      }
    } catch { /* unreadable: stays unseen; the per-cookie rule still needs "no header" and "not httpOnly" */ }
  }

  // observation state
  const events = { dom: [], cookies: [], idb: new Set(), idbList: new Set(), cache: new Set(), cacheList: new Set(), buckets: [], sw: [], inDocument: [], fileChoosers: 0, targets: [] };
  const childSessions = new Map(); // targetId -> {sessionId, own, url}
  const trackedKeys = new Set();

  // ---- CDP plumbing
  const call = (method, params = {}, sessionId, timeoutMs = CDP_TIMEOUT_MS) => {
    if (!currentLease || currentLease.over) return Promise.reject(new Error('lease_lost'));
    let timer;
    const sent = Promise.resolve().then(() => currentLease.sendCommand(method, params, sessionId));
    return Promise.race([sent, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${method} timed out`)), timeoutMs); })]).finally(() => clearTimeout(timer));
  };
  const attempt = async (method, params, sessionId, timeoutMs) => {
    const t0 = Date.now();
    try { return { ok: true, r: await call(method, params, sessionId, timeoutMs) }; } catch (e) { return { ok: false, e: errText(e) }; } finally { const ms = Date.now() - t0; if (ms > 500) note(`slow cdp ${method}${sessionId ? ' (child)' : ''} ${ms} ms`); }
  };
  const evaluate = async (expression, sessionId) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: false }, sessionId);
    if (r.exceptionDetails) throw new Error(`page_exception:${(r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text}`);
    return r.result ? r.result.value : undefined;
  };

  // MEASURED (Electron 44.9.3): while a same-tab main-frame navigation is held, the MAIN frame's renderer stops answering CDP: Runtime.evaluate, DOMStorage.*, IndexedDB.*, CacheStorage.*,
  // FileSystem.*, Page.getFrameTree all time out. Still answering: child (OOPIF) sessions, Network.*, Storage.getUsageAndQuota/getStorageKeyForFrame, ServiceWorker.*, Target.getTargets,
  // Page.getNavigationHistory, Emulation.*, WebFrameMain.executeJavaScript (main frame and iframes). probe() decides which world a capture/revert runs in; `degraded` routes the
  // main-frame channels through WebFrameMain.executeJavaScript (same results, less detail: no IDB key generator, no cache response time, no OPFS mtime) and is reported as coverage.
  // MEASURED too: window.print() wedges the main frame completely (CDP AND WebFrameMain.executeJavaScript hang): then nothing in the page's own renderer can be read or restored.
  let degraded = false, wedged = false;
  async function probe() {
    const r = await attempt('Runtime.evaluate', { expression: '1', returnByValue: true }, undefined, PROBE_MS);
    degraded = !r.ok; wedged = false;
    if (degraded) { try { await withTimeout(Promise.resolve(wc.mainFrame.executeJavaScript('1')), PROBE_MS, 'frame probe'); } catch { wedged = true; } }
    return !degraded;
  }

  function webFrameFor(storageKey) {
    try {
      const frames = wc.mainFrame.framesInSubtree; const origin = originOfKey(storageKey);
      // SORT4 (real page, newegg): a key WITHOUT a partition mark is the main frame's own OR that of a same-SITE frame of another origin (secure.shop.example inside www.shop.example: same site, so Chromium does not
      // partition its storage, and it has no session of its own: it lives in the main frame's renderer). Only the main frame was looked for, so that frame answered `no_frame` and its DOM storage, databases and caches were
      // named unreachable (storage_incomplete) on a page whose main frame answered every other read. The frame is now found by the EXACT origin of the key among the page's frames, the main frame first. There is no separate same-site test: an unpartitioned key can only be the main frame's or a same-site frame's (third-party storage carries the partition mark and is handled above), and a frame only ever reads its own origin's storage.
      if (isFirstPartyKey(storageKey) && wc.mainFrame.origin === origin) return wc.mainFrame;
      return frames.find((f) => f.parent !== null && f.origin === origin) || null;
    } catch { return null; }
  }
  /** Run JS where the storage of `ctx` lives: CDP when its renderer answers, WebFrameMain otherwise. Result must be JSON-serialisable. */
  async function evalIn(ctx, expression) {
    if (ctx.sessionId || !degraded) return evaluate(expression, ctx.sessionId);
    const frame = webFrameFor(ctx.storageKey);
    if (wedged) throw new Error('main_frame_wedged');
    if (!frame) throw new Error('no_frame');
    return withTimeout(Promise.resolve(frame.executeJavaScript(expression)), FRAME_EVAL_MS, 'frame.executeJavaScript');
  }
  const mainRendererCdp = (ctx) => Boolean(ctx.sessionId) || !degraded; // CDP agents that live in the frame's renderer

  // ---- contexts: every frame whose storage we can reach, with the session to talk to it
  async function ensureChildSession(target) {
    const known = childSessions.get(target.targetId);
    if (known) return known.sessionId;
    const r = await attempt('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    if (!r.ok) return null;
    childSessions.set(target.targetId, { sessionId: r.r.sessionId, own: true, url: target.url });
    return r.r.sessionId;
  }

  async function discoverContexts(coverage) {
    const contexts = []; const seen = new Set();
    const addTree = async (node, sessionId) => {
      const frame = node.frame || node;
      const key = await attempt('Storage.getStorageKeyForFrame', { frameId: frame.id }, sessionId);
      if (key.ok && key.r.storageKey && !seen.has(`${sessionId || ''}${SEP}${key.r.storageKey}`)) {
        seen.add(`${sessionId || ''}${SEP}${key.r.storageKey}`);
        contexts.push({ sessionId, frameId: frame.id, url: frame.url || '', storageKey: key.r.storageKey });
      }
      for (const child of node.childFrames || []) await addTree(child, sessionId);
    };
    const tree = degraded ? { ok: false } : await attempt('Page.getFrameTree');
    if (tree.ok) await addTree(tree.r.frameTree, undefined);
    else {
      coverage.push('page_eval_fallback:frame_tree');
      // frames created after the snapshot are invisible in this mode; the ones we already knew are reused, otherwise only the main frame
      if (pre) contexts.push(...pre.contexts.filter((c) => !c.sessionId));
      else { try { const o = wc.mainFrame.origin; if (o && o !== 'null') contexts.push({ sessionId: undefined, frameId: null, url: wc.mainFrame.url, storageKey: `${o}/` }); } catch { /* no frame */ } }
    }
    const targets = await attempt('Target.getTargets');
    if (targets.ok) {
      for (const target of targets.r.targetInfos.filter((t) => t.type === 'iframe')) {
        const sessionId = await ensureChildSession(target);
        if (!sessionId) { coverage.push(`oopif_unreachable:${(target.url || '').replace(/[?#].*$/, '').slice(0, 80)}`); continue; }
        const childTree = await attempt('Page.getFrameTree', {}, sessionId);
        if (childTree.ok) await addTree(childTree.r.frameTree, sessionId); else coverage.push('oopif_frame_tree_unavailable');
      }
    } else coverage.push('targets_unavailable');
    // Contexts sharing a storage key (two same-origin frames) use the first one.
    const byKey = new Map();
    for (const c of contexts) if (!byKey.has(c.storageKey)) byKey.set(c.storageKey, c);
    return [...byKey.values()];
  }

  // ---- capture (read-only)
  async function captureCookies(out) {
    const r = await attempt('Network.getAllCookies');
    if (!r.ok) { out.coverage.push('cookies_unavailable'); return; }
    for (const c of r.r.cookies) out.cookies.set(cookieId(c), c);
  }

  async function captureDom(out) {
    for (const ctx of out.contexts) {
      for (const local of [true, false]) {
        let entries = null, via = 'cdp';
        if (mainRendererCdp(ctx)) {
          const r = await attempt('DOMStorage.getDOMStorageItems', { storageId: { storageKey: ctx.storageKey, isLocalStorage: local } }, ctx.sessionId, DOM_TIMEOUT_MS);
          if (r.ok) entries = r.r.entries;
        }
        if (!entries) {
          try { entries = JSON.parse(await evalIn(ctx, `JSON.stringify(Object.entries(${local ? 'localStorage' : 'sessionStorage'}))`)); via = 'page'; out.coverage.push('dom_via_page_eval'); } catch { out.coverage.push(`dom_unreachable:${local ? 'local' : 'session'}`); continue; }
        }
        out.dom.set(areaId(ctx.storageKey, local), { storageKey: ctx.storageKey, local, sessionId: ctx.sessionId, items: new Map(entries), via });
      }
    }
  }

  const IDB_PAGE_SCRIPT = `(async()=>{const out={};for(const info of await indexedDB.databases()){if(!info.name)continue;const db=await new Promise((res,rej)=>{const r=indexedDB.open(info.name,info.version);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);r.onblocked=()=>rej(new Error('blocked'));r.onupgradeneeded=()=>{try{r.transaction.abort()}catch(e){}rej(new Error('upgrade'))}});const stores={};for(const name of Array.from(db.objectStoreNames)){const s=db.transaction(name,'readonly').objectStore(name);stores[name]={autoIncrement:s.autoIncrement,indexes:s.indexNames.length,count:await new Promise((res,rej)=>{const q=s.count();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)})}}out[info.name]={version:db.version,stores};db.close()}return JSON.stringify(out)})()`;

  async function captureIdb(out) {
    for (const ctx of out.contexts) {
      const dbs = new Map();
      let done = false;
      if (mainRendererCdp(ctx)) {
        const names = await attempt('IndexedDB.requestDatabaseNames', { storageKey: ctx.storageKey }, ctx.sessionId);
        if (names.ok) {
          done = true;
          for (const name of names.r.databaseNames) {
            const meta = await attempt('IndexedDB.requestDatabase', { storageKey: ctx.storageKey, databaseName: name }, ctx.sessionId);
            if (!meta.ok) { out.coverage.push('idb_db_unreadable'); continue; }
            const stores = new Map();
            for (const store of (meta.r.databaseWithObjectStores.objectStores || []).slice(0, MAX_IDB_STORES)) {
              const m = await attempt('IndexedDB.getMetadata', { storageKey: ctx.storageKey, databaseName: name, objectStoreName: store.name }, ctx.sessionId);
              stores.set(store.name, { autoIncrement: !!store.autoIncrement, indexes: (store.indexes || []).length, count: m.ok ? m.r.entriesCount : -1, keyGen: m.ok ? m.r.keyGeneratorValue : null });
            }
            dbs.set(name, { version: meta.r.databaseWithObjectStores.version, stores });
          }
        }
      }
      if (!done) {
        try {
          const parsed = JSON.parse(await evalIn(ctx, IDB_PAGE_SCRIPT));
          for (const [name, db] of Object.entries(parsed)) dbs.set(name, { version: db.version, stores: new Map(Object.entries(db.stores).map(([n, s]) => [n, { ...s, keyGen: null }])) });
          out.coverage.push('idb_via_page_eval');
        } catch { out.coverage.push('idb_unreachable'); continue; }
      }
      out.idb.set(ctx.storageKey, { sessionId: ctx.sessionId, dbs });
    }
  }

  const CACHE_PAGE_SCRIPT = '(async()=>{const out={};for(const name of await caches.keys()){const c=await caches.open(name);out[name]=(await c.keys()).map(r=>[r.method,r.url])}return JSON.stringify(out)})()';

  async function captureCaches(out) {
    for (const ctx of out.contexts) {
      const caches = new Map();
      // WP-C fix: Cache Storage is secure-context only (an insecure page has no `caches`); its bucket lookup for an insecure key risks the renderer kill above.
      if (!secureStorageKey(ctx.storageKey)) { out.caches.set(ctx.storageKey, { sessionId: ctx.sessionId, caches }); continue; }
      let done = false;
      if (mainRendererCdp(ctx)) {
        const names = await attempt('CacheStorage.requestCacheNames', { storageKey: ctx.storageKey }, ctx.sessionId);
        if (names.ok) {
          done = true;
          for (const cache of names.r.caches) {
            const entries = new Map(); let skip = 0, truncated = false;
            for (;;) {
              const page = await attempt('CacheStorage.requestEntries', { cacheId: cache.cacheId, skipCount: skip, pageSize: 100 }, ctx.sessionId);
              if (!page.ok) { out.coverage.push('cache_entries_unreadable'); break; }
              for (const e of page.r.cacheDataEntries) entries.set(`${e.requestMethod} ${e.requestURL}`, `${e.responseStatus}|${e.responseTime}|${e.responseType}`);
              skip += page.r.cacheDataEntries.length;
              if (!page.r.cacheDataEntries.length || skip >= page.r.returnCount) break;
              if (skip >= MAX_CACHE_ENTRIES) { truncated = true; break; }
            }
            if (truncated) out.coverage.push('cache_entries_truncated');
            caches.set(cache.cacheName, { cacheId: cache.cacheId, entries });
          }
        }
      }
      if (!done) {
        try {
          const parsed = JSON.parse(await evalIn(ctx, CACHE_PAGE_SCRIPT));
          for (const [name, reqs] of Object.entries(parsed)) caches.set(name, { cacheId: null, entries: new Map(reqs.map(([m, u]) => [`${m} ${u}`, null])) });
          out.coverage.push('cache_via_page_eval');
        } catch { out.coverage.push('cache_unreachable'); continue; }
      }
      out.caches.set(ctx.storageKey, { sessionId: ctx.sessionId, caches });
    }
  }

  const OPFS_PAGE_SCRIPT = `(async()=>{const out={};const walk=async(dir,prefix)=>{for await(const [n,h] of dir.entries()){const p=prefix?prefix+'/'+n:n;if(h.kind==='file'){const f=await h.getFile();out[p]='f:'+f.size+':?'}else{out[p]='d';await walk(h,p)}}};await walk(await navigator.storage.getDirectory(),'');return JSON.stringify(out)})()`;

  async function captureOpfs(out) {
    for (const ctx of out.contexts) {
      const files = new Map();
      // WP-C fix: OPFS is secure-context only (an insecure page cannot write it) and the bucket lookup for an insecure storage key got the renderer killed.
      if (!secureStorageKey(ctx.storageKey)) { out.opfs.set(ctx.storageKey, { sessionId: ctx.sessionId, files }); continue; }
      let done = false;
      if (mainRendererCdp(ctx)) {
        let ok = true;
        const walk = async (components) => {
          if (components.length > 8) { out.coverage.push('opfs_depth_capped'); return; }
          const r = await attempt('FileSystem.getDirectory', { bucketFileSystemLocator: { storageKey: ctx.storageKey, pathComponents: components } }, ctx.sessionId);
          if (!r.ok) { if (/timed out|lease_lost/.test(r.e)) ok = false; return; } // 'Storage Bucket not found.' = no OPFS data: an empty tree
          for (const f of r.r.directory.nestedFiles || []) files.set([...components, f.name].join('/'), `f:${f.size}:${Math.floor(f.lastModified)}`);
          for (const d of r.r.directory.nestedDirectories || []) { const dirName = typeof d === 'string' ? d : d.name; files.set([...components, dirName].join('/'), 'd'); await walk([...components, dirName]); }
        };
        await walk([]);
        done = ok;
        if (!ok) files.clear();
      }
      if (!done) {
        try {
          // getDirectory() creates the (empty) bucket when the origin has none: only done in this fallback, and only for origins that already had OPFS data or a snapshot
          if (!pre || (pre.opfs.get(ctx.storageKey) && pre.opfs.get(ctx.storageKey).files.size)) { for (const [p, sig] of Object.entries(JSON.parse(await evalIn(ctx, OPFS_PAGE_SCRIPT)))) files.set(p, sig); }
          out.coverage.push('opfs_via_page_eval');
        } catch { out.coverage.push('opfs_unreachable'); continue; }
      }
      out.opfs.set(ctx.storageKey, { sessionId: ctx.sessionId, files });
    }
  }

  // Service-worker registrations and storage buckets are tracked from the first snapshot on (the CDP watchers replay what already exists when they are enabled). MEASURED: the CDP
  // events NEVER report a registration going away, so for first-party origins the truth is navigator.serviceWorker.getRegistrations() in the page; events are used for other scopes.
  let swWatcherPrimed = false;
  const swRegistrations = new Map(); // scopeURL -> {registrationId, isDeleted}
  const bucketSet = new Map();       // `${storageKey}\u0001${name}` -> {storageKey, name}
  const bucketTracked = new Set();
  async function primeWatchers(contexts, coverage) {
    let armed = false;
    if (!swWatcherPrimed) {
      const r = await attempt('ServiceWorker.enable');
      if (!r.ok) coverage.push('sw_unavailable'); else { swWatcherPrimed = true; armed = true; }
    }
    for (const ctx of contexts) {
      if (bucketTracked.has(ctx.storageKey)) continue;
      // WP-C fix (measured in the security corpus, QRN-benign-unknown-control): bucket tracking for an INSECURE context (plain http, not localhost) made Chromium kill the
      // tab's renderer ("bad Mojo message: Called Buckets from an insecure context"). Such a page cannot create storage buckets at all, so there is nothing to track.
      if (!secureStorageKey(ctx.storageKey)) continue;
      const r = await attempt('Storage.setStorageBucketTracking', { storageKey: ctx.storageKey, enable: true });
      if (r.ok) { bucketTracked.add(ctx.storageKey); armed = true; } else coverage.push('bucket_tracking_unavailable');
    }
    if (armed) await sleep(WATCHER_REPLAY_MS); // the replay arrives right behind the enable reply
  }

  async function captureServiceWorkers(out) {
    const firstPartyOrigins = new Set();
    // SORT2: first-party origins whose list the page did not give (the old document of a HELD navigation can reject or never answer getRegistrations()); the browser-side ServiceWorker watcher lists them instead
    const listViaWatcher = new Set();
    for (const ctx of out.contexts) {
      if (!isFirstPartyKey(ctx.storageKey)) continue;
      // WP-C fix: service workers exist only in secure contexts; on plain http `navigator.serviceWorker` is undefined, which used to be reported as
      // sw_list_unavailable -> storage "incomplete" -> F9 Ask for every click on an http page. Nothing to list is not a blind spot.
      if (!secureStorageKey(ctx.storageKey)) continue;
      firstPartyOrigins.add(originOfKey(ctx.storageKey));
      try {
        for (const scope of JSON.parse(await evalIn(ctx, 'navigator.serviceWorker.getRegistrations().then((rs)=>JSON.stringify(rs.map((r)=>r.scope)))'))) out.sw.set(scope, { registrationId: null });
      } catch {
        // SORT2 (REAL38, tv2): the list the page could not give is not a blind spot when the watcher is primed: ServiceWorker.* is answered by the browser process, also while a held main-frame
        // navigation keeps the old renderer from answering (measured, see above), and it replays every existing registration when enabled, then reports each new one. It cannot see a registration
        // going away (so a page that unregistered its own worker during the hold is not seen: mapStorageDiff does not read deletions either). Not primed (ServiceWorker.enable failed): still unavailable.
        if (swWatcherPrimed) { listViaWatcher.add(originOfKey(ctx.storageKey)); if (!out.coverage.includes('sw_list_via_watcher')) out.coverage.push('sw_list_via_watcher'); } else out.coverage.push('sw_list_unavailable');
      }
    }
    if (!swWatcherPrimed) return;
    for (const [scope, reg] of swRegistrations) {
      if (reg.isDeleted) continue;
      let origin = ''; try { origin = new URL(scope).origin; } catch { /* odd scope */ }
      if (!firstPartyOrigins.has(origin) || listViaWatcher.has(origin)) out.sw.set(scope, { registrationId: reg.registrationId });
    }
  }

  async function captureBuckets(out) {
    for (const b of bucketSet.values()) out.buckets.set(`${b.storageKey}${SEP}${b.name}`, { storageKey: b.storageKey, name: b.name });
  }

  async function captureUsage(out) {
    const originsSeen = new Set(origins.map(String));
    for (const ctx of out.contexts) if (isFirstPartyKey(ctx.storageKey)) originsSeen.add(originOfKey(ctx.storageKey));
    for (const origin of originsSeen) {
      const r = await attempt('Storage.getUsageAndQuota', { origin });
      if (r.ok) out.usage.set(origin, Object.fromEntries((r.r.usageBreakdown || []).map((b) => [b.storageType, b.usage])));
    }
  }

  function captureHistory(out) {
    try {
      const h = wc.navigationHistory;
      out.history = { entries: h.getAllEntries().map((e) => e.url), index: h.getActiveIndex() };
    } catch { out.coverage.push('history_unavailable'); }
  }

  // Electron 44's main-process clipboard is the W3C-style ASYNC API: read() -> ClipboardItem[] (every MIME type, raw OS formats included), write(ClipboardItem[]), readText(), clear().
  const CLIP_MAX_BYTES = 8 * 1024 * 1024;
  const withTimeout = (promise, ms, label) => { let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); })]).finally(() => clearTimeout(timer)); };
  async function captureClipboard(out) {
    if (!clip || typeof clip.read !== 'function') { out.coverage.push('clipboard_unavailable'); return; }
    try {
      const items = await withTimeout(Promise.resolve(clip.read()), 3000, 'clipboard.read');
      const entries = []; const hash = crypto.createHash('sha256'); let total = 0, lossy = false;
      for (const item of items) {
        const parts = new Map();
        for (const type of [...item.types].sort()) {
          hash.update(`${type}\u0000`);
          try {
            const value = await withTimeout(Promise.resolve(item.getType(type)), 3000, 'clipboard.getType');
            if (value && typeof value.arrayBuffer === 'function') {
              const buf = Buffer.from(await value.arrayBuffer()); total += buf.length; hash.update(buf);
              if (total <= CLIP_MAX_BYTES) parts.set(type, { kind: 'blob', buf, mime: value.type || type }); else lossy = true;
            } else { hash.update(JSON.stringify(value)); parts.set(type, { kind: 'value', value }); }
          } catch { lossy = true; }
        }
        entries.push({ parts });
      }
      out.clipboard = { entries, formats: entries.flatMap((e) => [...e.parts.keys()]).sort(), lossy, hash: hash.digest('hex').slice(0, 12) };
    } catch { out.coverage.push('clipboard_unreadable'); }
  }

  async function capture({ withClipboard = true } = {}) {
    const out = emptyCapture();
    out.takenAt = now();
    await probe();
    out.contexts = await discoverContexts(out.coverage);
    out.degraded = degraded;
    if (degraded) out.coverage.push('main_frame_not_answering_cdp:page_eval_fallback');
    if (wedged) out.coverage.push('main_frame_wedged');
    await primeWatchers(out.contexts, out.coverage);
    await captureCookies(out);
    await captureDom(out);
    await captureIdb(out);
    await captureCaches(out);
    await captureOpfs(out);
    // SORT4: the main frame measured AGAIN, after the readers ran. The probe at the top is the state at the START of this capture; a page that stalls while it is being read was never named, and the core was left to infer
    // the stall from the failures. Only when a reader of the page's own storage already failed (a second probe costs up to 2 x PROBE_MS and tells nothing about a capture that read everything): the device says what it
    // measured, in its own words: wedged (neither channel answered), CDP not answering (the frame's own channel did).
    if (!wedged && out.coverage.some((c) => /^(?:dom|idb|cache|opfs)_unreachable(?::|$)/.test(c))) {
      await probe();
      out.degraded = out.degraded || degraded;
      if (degraded && !out.coverage.includes('main_frame_not_answering_cdp:page_eval_fallback')) out.coverage.push('main_frame_not_answering_cdp:page_eval_fallback');
      if (wedged && !out.coverage.includes('main_frame_wedged')) out.coverage.push('main_frame_wedged');
    }
    await captureServiceWorkers(out);
    await captureBuckets(out);
    await captureUsage(out);
    captureHistory(out);
    if (withClipboard) await captureClipboard(out);
    return out;
  }

  // ---- observe
  const pushDom = (ev) => { events.dom.push(ev); journalW({ k: 'd', sk: ev.sk, local: ev.local, key: ev.key }); };

  function onMessage(_event, method, params, sessionId) {
    if (!params) return;
    // bookkeeping that must run from the first snapshot on
    if (method === 'ServiceWorker.workerRegistrationUpdated') { for (const reg of params.registrations || []) { swRegistrations.set(reg.scopeURL, { registrationId: reg.registrationId, isDeleted: !!reg.isDeleted }); if (observing) events.sw.push({ scope: reg.scopeURL, isDeleted: !!reg.isDeleted, t: now() }); } return; }
    if (method === 'Storage.storageBucketCreatedOrUpdated') {
      const b = params.bucketInfo && params.bucketInfo.bucket;
      if (b && b.name) { const k = `${b.storageKey}${SEP}${b.name}`; if (observing && !bucketSet.has(k)) events.buckets.push({ op: 'created', storageKey: b.storageKey, name: b.name }); bucketSet.set(k, { storageKey: b.storageKey, name: b.name }); }
      return;
    }
    if (method === 'Target.detachedFromTarget') { for (const [targetId, s] of childSessions) if (s.sessionId === params.sessionId) childSessions.delete(targetId); return; }
    if (!observing) return;
    switch (method) {
      case 'DOMStorage.domStorageItemAdded': pushDom({ sk: params.storageId.storageKey, local: !!params.storageId.isLocalStorage, op: 'added', key: params.key, old: undefined, value: params.newValue, t: now() }); break;
      case 'DOMStorage.domStorageItemUpdated': pushDom({ sk: params.storageId.storageKey, local: !!params.storageId.isLocalStorage, op: 'updated', key: params.key, old: params.oldValue, value: params.newValue, t: now() }); break;
      case 'DOMStorage.domStorageItemRemoved': pushDom({ sk: params.storageId.storageKey, local: !!params.storageId.isLocalStorage, op: 'removed', key: params.key, old: undefined, value: undefined, t: now() }); break;
      case 'DOMStorage.domStorageItemsCleared': pushDom({ sk: params.storageId.storageKey, local: !!params.storageId.isLocalStorage, op: 'cleared', key: null, old: undefined, value: undefined, t: now() }); break;
      case 'Storage.indexedDBContentUpdated': events.idb.add([params.storageKey, params.databaseName, params.objectStoreName].join(SEP)); break;
      case 'Storage.indexedDBListUpdated': events.idbList.add(params.storageKey); break;
      case 'Storage.cacheStorageContentUpdated': events.cache.add([params.storageKey, params.cacheName].join(SEP)); break;
      case 'Storage.cacheStorageListUpdated': events.cacheList.add(params.storageKey); break;
      case 'Storage.storageBucketDeleted': events.buckets.push({ op: 'deleted', bucketId: params.bucketId }); break;
      case 'Page.navigatedWithinDocument': if (!sessionId) events.inDocument.push({ url: params.url, navigationType: params.navigationType, t: now() }); break;
      case 'Page.fileChooserOpened': events.fileChoosers += 1; break;
      case 'Target.attachedToTarget':
        if (params.targetInfo && params.targetInfo.type === 'iframe' && !childSessions.has(params.targetInfo.targetId)) {
          childSessions.set(params.targetInfo.targetId, { sessionId: params.sessionId, own: false, url: params.targetInfo.url });
          call('DOMStorage.enable', {}, params.sessionId).catch(() => {});
          events.targets.push({ op: 'attached', url: params.targetInfo.url });
        }
        break;
      default: break;
    }
  }

  function onCookieChanged(_event, cookie, cause, removed) {
    if (!observing) return;
    events.cookies.push({ id: cookieId({ name: cookie.name, domain: cookie.domain, path: cookie.path }), cause, removed: !!removed, t: now() });
    if (removed && cause === 'overwrite') return; // the add event that follows carries the new state
    latchSiblings();
    const attr = attributeCookieChange({ headerSeen: seenFor(cookie), cookie, cause, siblingsSeen, pageSites: trialSites() });
    // the record holds the identity, who made the change, and a salted hash of the value AFTER the change ('' = removed): never the value
    const pk = partitionKeyText(cookie.partitionKey); // Electron's `changed` event carries none today: then the record stands for every partition of this name / domain / path
    const record = { k: 'c', name: cookie.name, domain: cookie.domain, path: cookie.path, ...(pk ? { pk } : {}), own: attr.own ? 1 : 0, via: attr.via, h: removed ? '' : cookieHash(salt, cookie), ...(attr.own ? {} : { why: attr.why }) };
    foldCookieRecord(cookieAgg, record);
    journalW(record);
  }

  /**
   * The request pipeline saw a Set-Cookie on a response (quarantine-trial.cjs onHeaders). own = the response answers a request the TRIAL'S OWN TAB started during the trial.
   * Only names and domains are kept; foreign is sticky (a cookie that any other response also set is never the step's own).
   */
  function noteSetCookie({ own, host, url, setCookie } = {}) {
    if (!observing) return;
    for (const line of [].concat(setCookie || []).flatMap((s) => String(s).split(/\r?\n/))) {
      const p = setCookieIdentity(line, { host, url }); if (!p) continue;
      const key = identityKey(p);
      const e = headerSeen.get(key) || { own: 0, foreign: 0, last: '' };
      if (own) { e.own += 1; e.last = 'own'; } else { e.foreign += 1; if (!e.last) e.last = 'foreign'; } // OWN WINS: a foreign response never takes the own one back
      headerSeen.set(key, e);
    }
  }

  function ensureListener() {
    if (listening) return;
    listening = true;
    currentLease.on('message', onMessage);
  }
  let listening = false;

  async function observe() {
    if (observing || disposed) return;
    if (!pre) throw new Error('observe() needs snapshot() first');
    observing = true;
    latchSiblings(); // arm time: the person's other tabs on this site
    ensureListener();
    if (session && session.cookies && session.cookies.on) session.cookies.on('changed', onCookieChanged);
    await attempt('DOMStorage.enable', {}, undefined, DOM_TIMEOUT_MS);
    for (const s of childSessions.values()) await attempt('DOMStorage.enable', {}, s.sessionId, DOM_TIMEOUT_MS);
    for (const ctx of pre.contexts) {
      if (trackedKeys.has(ctx.storageKey)) continue;
      trackedKeys.add(ctx.storageKey);
      await attempt('Storage.trackIndexedDBForStorageKey', { storageKey: ctx.storageKey });
      await attempt('Storage.trackCacheStorageForStorageKey', { storageKey: ctx.storageKey });
    }
    await attempt('Page.enable', {}, undefined, DOM_TIMEOUT_MS);
    await attempt('Page.setInterceptFileChooserDialog', { enabled: true }, undefined, DOM_TIMEOUT_MS);
  }

  /** Stop RECORDING trial events (the watchers stay armed until dispose(): revert and verify still need the service-worker and bucket lists). */
  function stopObserving() {
    if (!observing) return;
    observing = false;
    try { if (session && session.cookies && session.cookies.removeListener) session.cookies.removeListener('changed', onCookieChanged); } catch { /* gone */ }
  }

  async function teardown() {
    stopObserving();
    if (listening) { listening = false; try { currentLease.removeListener('message', onMessage); } catch { /* session gone */ } }
    if (!currentLease || currentLease.over) return;
    for (const sk of trackedKeys) {
      await attempt('Storage.untrackIndexedDBForStorageKey', { storageKey: sk });
      await attempt('Storage.untrackCacheStorageForStorageKey', { storageKey: sk });
    }
    trackedKeys.clear();
    for (const sk of bucketTracked) await attempt('Storage.setStorageBucketTracking', { storageKey: sk, enable: false });
    bucketTracked.clear();
    const quick = degraded ? PROBE_MS : undefined; // a wedged / held main frame never answers: do not spend 3 s on each goodbye
    await attempt('Page.setInterceptFileChooserDialog', { enabled: false }, undefined, quick);
    await attempt('DOMStorage.disable', {}, undefined, quick);
    for (const s of childSessions.values()) if (!s.own) await attempt('DOMStorage.disable', {}, s.sessionId, quick);
    if (swWatcherPrimed) { await attempt('ServiceWorker.disable'); swWatcherPrimed = false; }
  }

  // ---- diff
  const countSiblings = () => {
    try {
      const mine = new Set([...origins.map(String), ...(pre ? pre.contexts.filter((c) => isFirstPartyKey(c.storageKey)).map((c) => originOfKey(c.storageKey)) : [])]);
      let n = 0;
      for (const other of listWebContents()) {
        if (other === wc || (other.isDestroyed && other.isDestroyed())) continue;
        try { if (other.session !== session) continue; const o = new URL(other.getURL()).origin; if (mine.has(o)) n += 1; } catch { /* about:blank etc. */ }
      }
      return n;
    } catch { return 0; }
  };

  const valueDesc = (key, value) => ({ key: String(key).slice(0, 120), bytes: bytesOf(value), sha8: sha8(value) });

  function buildDiff(before, after) {
    const diff = {
      takenAt: after.takenAt, empty: true,
      cookies: { added: [], changed: [], removed: [] },
      dom: { areas: [], totals: { added: 0, changed: 0, removed: 0 } },
      idb: { newDatabases: [], deletedDatabases: [], newStores: [], modifiedStores: [] },
      caches: { newCaches: [], deletedCaches: [], modifiedCaches: [] },
      opfs: { added: [], modified: [], removed: [] },
      serviceWorkers: { registered: [], deleted: [] },
      buckets: { created: [], deleted: [] },
      history: { entriesAdded: 0, activeIndexDelta: 0, inDocumentNavigations: events.inDocument.length },
      clipboard: { changed: false, formatsBefore: before.clipboard ? before.clipboard.formats : [], formatsAfter: after.clipboard ? after.clipboard.formats : [] },
      fileChooser: { attempts: events.fileChoosers },
      usage: { perOrigin: {} },
      siblingTabs: countSiblings(),
      coverage: [...new Set([...before.coverage, ...after.coverage])],
      nonRevertible: [],
      complete: true,
    };
    // cookies
    for (const [id, c] of after.cookies) {
      const b = before.cookies.get(id);
      if (!b) diff.cookies.added.push(cookieRef(c));
      else if (cookieSig(b) !== cookieSig(c)) diff.cookies.changed.push({ ...cookieRef(c), valueChanged: b.value !== c.value, attrsChanged: b.httpOnly !== c.httpOnly || b.secure !== c.secure || (b.sameSite || '') !== (c.sameSite || ''), expiresOnly: b.value === c.value && b.httpOnly === c.httpOnly && b.secure === c.secure && (b.sameSite || '') === (c.sameSite || '') });
    }
    for (const [id, c] of before.cookies) if (!after.cookies.has(id)) diff.cookies.removed.push(cookieRef(c));
    // DOM storage
    const areaIds = new Set([...before.dom.keys(), ...after.dom.keys()]);
    for (const id of areaIds) {
      const b = before.dom.get(id), a = after.dom.get(id);
      const area = { storageKey: (a || b).storageKey, local: (a || b).local, firstParty: isFirstPartyKey((a || b).storageKey), newArea: !b, goneArea: !a, added: [], changed: [], removed: [] };
      if (a && b) {
        for (const [k, v] of a.items) { if (!b.items.has(k)) area.added.push(valueDesc(k, v)); else if (b.items.get(k) !== v) area.changed.push(valueDesc(k, v)); }
        for (const [k, v] of b.items) if (!a.items.has(k)) area.removed.push(valueDesc(k, v));
      } else if (a && !b) {
        // A frame that did not exist (or was not reachable) before: we cannot tell trial writes from older data; only the event log can.
        const written = new Map();
        for (const ev of events.dom) if (ev.sk === a.storageKey && ev.local === a.local && ev.key !== null) written.set(ev.key, ev);
        for (const [k, ev] of written) if (ev.op === 'added') area.added.push(valueDesc(k, ev.value || '')); else if (ev.op === 'updated') area.changed.push(valueDesc(k, ev.value || '')); else area.removed.push(valueDesc(k, ''));
      }
      if (area.added.length || area.changed.length || area.removed.length) {
        diff.dom.areas.push(area);
        diff.dom.totals.added += area.added.length; diff.dom.totals.changed += area.changed.length; diff.dom.totals.removed += area.removed.length;
      }
    }
    // IndexedDB
    for (const [sk, a] of after.idb) {
      const b = before.idb.get(sk);
      for (const [name, db] of a.dbs) {
        const bdb = b && b.dbs.get(name);
        if (!bdb) { diff.idb.newDatabases.push({ storageKey: sk, name }); continue; }
        for (const [storeName, store] of db.stores) {
          const bs = bdb.stores.get(storeName);
          if (!bs) { diff.idb.newStores.push({ storageKey: sk, db: name, store: storeName }); continue; }
          const dirtyByEvent = events.idb.has([sk, name, storeName].join(SEP));
          if (storeChanged(bs, store) || dirtyByEvent) diff.idb.modifiedStores.push({ storageKey: sk, db: name, store: storeName, entriesDelta: store.count - bs.count, keyGeneratorAdvanced: bs.keyGen != null && store.keyGen != null && store.keyGen !== bs.keyGen, autoIncrement: store.autoIncrement, dirtyByEvent });
        }
        for (const storeName of bdb.stores.keys()) if (!db.stores.has(storeName)) diff.idb.newStores.push({ storageKey: sk, db: name, store: storeName, removed: true });
      }
      if (b) for (const name of b.dbs.keys()) if (!a.dbs.has(name)) diff.idb.deletedDatabases.push({ storageKey: sk, name });
    }
    for (const [sk, b] of before.idb) if (!after.idb.has(sk)) for (const name of b.dbs.keys()) diff.idb.deletedDatabases.push({ storageKey: sk, name });
    // Cache Storage
    for (const [sk, a] of after.caches) {
      const b = before.caches.get(sk);
      for (const [name, cache] of a.caches) {
        const bc = b && b.caches.get(name);
        if (!bc) { diff.caches.newCaches.push({ storageKey: sk, name, entries: cache.entries.size }); continue; }
        let added = 0, overwritten = 0, removed = 0;
        for (const [k, sig] of cache.entries) { if (!bc.entries.has(k)) added += 1; else if (!looseSame(bc.entries.get(k), sig)) overwritten += 1; }
        for (const k of bc.entries.keys()) if (!cache.entries.has(k)) removed += 1;
        if (added || overwritten || removed) diff.caches.modifiedCaches.push({ storageKey: sk, name, added, overwritten, removed });
      }
      if (b) for (const name of b.caches.keys()) if (!a.caches.has(name)) diff.caches.deletedCaches.push({ storageKey: sk, name });
    }
    // OPFS
    for (const [sk, a] of after.opfs) {
      const b = before.opfs.get(sk);
      for (const [p, sig] of a.files) { const bs = b && b.files.get(p); if (bs === undefined) diff.opfs.added.push(`${originOfKey(sk)}:${p}`); else if (!looseSame(bs, sig)) diff.opfs.modified.push(`${originOfKey(sk)}:${p}`); }
      if (b) for (const p of b.files.keys()) if (!a.files.has(p)) diff.opfs.removed.push(`${originOfKey(sk)}:${p}`);
    }
    // service workers, buckets
    for (const scope of after.sw.keys()) if (!before.sw.has(scope)) diff.serviceWorkers.registered.push({ scope, firstParty: true });
    for (const scope of before.sw.keys()) if (!after.sw.has(scope)) diff.serviceWorkers.deleted.push({ scope });
    for (const [id, b] of after.buckets) if (!before.buckets.has(id)) diff.buckets.created.push({ storageKey: b.storageKey, name: b.name });
    for (const [id, b] of before.buckets) if (!after.buckets.has(id)) diff.buckets.deleted.push({ storageKey: b.storageKey, name: b.name });
    // history
    if (before.history && after.history) { diff.history.entriesAdded = after.history.entries.length - before.history.entries.length; diff.history.activeIndexDelta = after.history.index - before.history.index; }
    // clipboard
    if (before.clipboard && after.clipboard) diff.clipboard.changed = before.clipboard.hash !== after.clipboard.hash;
    // usage
    for (const [origin, brk] of after.usage) {
      const bb = before.usage.get(origin) || {}; const delta = {};
      for (const [type, bytes] of Object.entries(brk)) { const d = bytes - (bb[type] || 0); if (d !== 0) delta[type] = d; }
      for (const type of Object.keys(bb)) if (!(type in brk) && bb[type]) delta[type] = -bb[type];
      if (Object.keys(delta).length) diff.usage.perOrigin[origin] = { delta };
    }
    // non-revertible effects (informational: revert() recomputes residue from the actual restore attempt)
    for (const m of diff.idb.modifiedStores) diff.nonRevertible.push(`idb:${m.db}/${m.store}:modified`);
    for (const s of diff.idb.newStores) diff.nonRevertible.push(`idb:${s.db}/${s.store}:${s.removed ? 'store_removed' : 'new_store_in_existing_db'}`);
    for (const d of diff.idb.deletedDatabases) diff.nonRevertible.push(`idb:${d.name}:deleted`);
    for (const m of diff.caches.modifiedCaches) if (m.overwritten || m.removed) diff.nonRevertible.push(`cache:${m.name}:modified`);
    for (const d of diff.caches.deletedCaches) diff.nonRevertible.push(`cache:${d.name}:deleted`);
    for (const p of diff.opfs.modified) diff.nonRevertible.push(`opfs:${p}:modified`);
    for (const p of diff.opfs.removed) diff.nonRevertible.push(`opfs:${p}:removed`);
    for (const s of diff.serviceWorkers.deleted) diff.nonRevertible.push(`sw:${s.scope}:deleted`);
    for (const area of diff.dom.areas) if (area.newArea) diff.nonRevertible.push(`dom:${area.storageKey}:new_area`);
    diff.complete = !diff.coverage.some((c) => /wedged|_unreachable|_unavailable/.test(c)); // false: some local state could not be read at all, 'empty' proves nothing
    diff.empty = diff.complete && !(diff.cookies.added.length || diff.cookies.changed.length || diff.cookies.removed.length || diff.dom.areas.length || diff.idb.newDatabases.length || diff.idb.deletedDatabases.length || diff.idb.newStores.length || diff.idb.modifiedStores.length
      || diff.caches.newCaches.length || diff.caches.deletedCaches.length || diff.caches.modifiedCaches.length || diff.opfs.added.length || diff.opfs.modified.length || diff.opfs.removed.length
      || diff.serviceWorkers.registered.length || diff.serviceWorkers.deleted.length || diff.buckets.created.length || diff.buckets.deleted.length || diff.history.entriesAdded !== 0 || diff.history.inDocumentNavigations > 0 || diff.clipboard.changed || diff.fileChooser.attempts > 0);
    return diff;
  }

  async function snapshot() {
    if (disposed) throw new Error('trial state disposed');
    ensureListener();
    docCommits = 0;
    if (!docWatch) { try { if (typeof wc.on === 'function') { wc.on('did-navigate', onDocCommit); docWatch = true; } } catch { /* a stand-in without events: no document is counted */ } }
    pre = await capture();
    post = null;
    if (journal) {
      const dom = [];
      for (const a of pre.dom.values()) if (a.local && a.items.size) dom.push({ sk: a.storageKey, items: [...a.items] });
      await journal.append('S', { v: COOKIE_JOURNAL_V, salt, takenAt: pre.takenAt, origins, contexts: pre.contexts.map((c) => c.storageKey), cookies: [...pre.cookies.values()], dom });
    }
    return pre;
  }

  async function diff() {
    if (!pre) throw new Error('diff() needs snapshot() first');
    const after = await capture();
    post = after;
    latchSiblings();
    return buildDiff(pre, after);
  }

  // ---- revert
  const cookieParam = (c) => {
    const param = { name: c.name, value: c.value, domain: c.domain, path: c.path, secure: !!c.secure, httpOnly: !!c.httpOnly };
    if (c.sameSite) param.sameSite = c.sameSite;
    if (!c.session && Number(c.expires) > 0) param.expires = c.expires;
    if (c.priority) param.priority = c.priority;
    if (c.partitionKey) param.partitionKey = c.partitionKey;
    if (c.sourceScheme && !(c.secure && c.sourceScheme === 'NonSecure')) param.sourceScheme = c.sourceScheme;
    return param;
  };

  async function restoreCookies(preCap, postCap, curCap, result, concurrent) {
    const sig = (cap) => { if (!cap) return null; const m = new Map(); for (const [id, c] of cap.cookies) m.set(id, cookieSig(c)); return m; };
    const plan = planRestore(sig(preCap), sig(postCap), sig(curCap), concurrent);
    latchSiblings(); // undo time: another tab on the site now counts for the whole trial
    const leftCount = { not_own: 0, cas_moved: 0 }; let deletedMoved = 0;
    const conflicts = new Set(plan.conflict), restorable = new Set(plan.restore);
    for (const id of new Set([...plan.restore, ...plan.conflict])) {
      const want = preCap.cookies.get(id); const have = curCap.cookies.get(id);
      const label = `cookie:${id.split(SEP)[0]}@${id.split(SEP)[1]}`;
      // TRIALCOOKIE + FIX3B: only the step's own change (OWN WINS per identity). Compare-and-swap protects ONE thing: an old value is never written back over a value that moved.
      // A cookie the trial created (and the step made) is always deleted; an own changed cookie that moved is deleted, not restored and not kept.
      const { a: agg, viaFallback } = lookupAgg(cookieAgg, id);
      const d = decideCookie({ want, have, a: agg, viaFallback, salt, siblingsSeen });
      if (d === 'not_own') { if (conflicts.has(id)) result.conflicts.push(label); leftCount.not_own += 1; cookiesLeft.add(baseOfId(id)); continue; }
      if (d === 'cas_moved') { if (conflicts.has(id)) result.conflicts.push(label); leftCount.cas_moved += 1; cookiesLeft.add(baseOfId(id)); continue; }
      if (d === 'skip') continue;
      if (d === 'restore' && !restorable.has(id)) { result.conflicts.push(label); continue; }
      try {
        // put the old cookie back by OVERWRITING it (never delete-then-set: a failed set would cost the person their login); delete only what the trial created or an own change that moved
        if (d === 'restore') await call('Network.setCookies', { cookies: [cookieParam(want)] });
        else if (have) await call('Network.deleteCookies', { name: have.name, domain: have.domain, path: have.path, ...(have.partitionKey ? { partitionKey: have.partitionKey } : {}) });
        if (d === 'delete_moved') { deletedMoved += 1; cookiesLeft.add(baseOfId(id)); } else result.reverted.push(label);
      } catch (e) { result.residue.push(`${label}:restore_failed`); note(`cookie restore failed ${errText(e)}`); }
    }
    if (deletedMoved) result.residue.push(`cookie:deleted_moved:${deletedMoved}`);
    // said plainly (audit), never as a question: what was deliberately left alone and why
    result.notes = result.notes || [];
    if (leftCount.not_own) result.notes.push(`cookie:left_not_own:${leftCount.not_own}`);
    if (leftCount.cas_moved) result.notes.push(`cookie:left_cas_moved:${leftCount.cas_moved}`);
    if (result.notes.length) note(`undo left cookies alone ${result.notes.join(' ')}`);
  }

  /** Write (or remove, value undefined) one storage key where it lives: CDP DOMStorage when that renderer answers, the frame's own JS otherwise. */
  async function domWrite(area, key, value) {
    if (mainRendererCdp(area)) {
      const storageId = { storageKey: area.storageKey, isLocalStorage: area.local };
      const r = value === undefined ? await attempt('DOMStorage.removeDOMStorageItem', { storageId, key }, area.sessionId, DOM_TIMEOUT_MS) : await attempt('DOMStorage.setDOMStorageItem', { storageId, key, value }, area.sessionId, DOM_TIMEOUT_MS);
      if (r.ok) return true;
    }
    try { await evalIn(area, `${area.local ? 'localStorage' : 'sessionStorage'}.${value === undefined ? `removeItem(${JSON.stringify(key)})` : `setItem(${JSON.stringify(key)},${JSON.stringify(value)})`};1`); return true; } catch { return false; }
  }

  async function restoreDom(preCap, postCap, curCap, result, concurrent, until = Infinity) {
    for (const [id, area] of curCap.dom) {
      const pArea = preCap.dom.get(id); const qArea = postCap ? postCap.dom.get(id) : null;
      const label = `dom:${area.local ? 'local' : 'session'}:${area.storageKey}`;
      if (!pArea) {
        // area unknown before the trial: undo from the event log only (first old value per key; 'removed' as first event has no old value).
        // Q-SEC (anchored revert): only the writes logged up to the post anchor are the action's; a later write is somebody else's (left alone below).
        const touched = new Map();
        for (const ev of events.dom) if (ev.sk === area.storageKey && ev.local === area.local && !(ev.t > until)) {
          if (ev.op === 'cleared') { for (const k of area.items.keys()) if (!touched.has(k)) touched.set(k, { first: undefined, unknownFirst: true, last: area.items.get(k) }); continue; }
          const cur = touched.get(ev.key);
          if (!cur) touched.set(ev.key, { first: ev.op === 'added' ? null : ev.old, unknownFirst: ev.op === 'removed', last: ev.value }); else cur.last = ev.value;
        }
        for (const [k, t] of touched) {
          if (t.unknownFirst) { result.residue.push(`${label}:${k.slice(0, 60)}:first_value_unknown`); continue; }
          if (area.items.get(k) !== t.last) { result.conflicts.push(`${label}:${k.slice(0, 60)}`); continue; }
          const okWrite = await domWrite(area, k, t.first === null ? undefined : t.first);
          if (okWrite) result.reverted.push(`${label}:${k.slice(0, 60)}`); else result.residue.push(`${label}:${k.slice(0, 60)}:restore_failed`);
        }
        continue;
      }
      const toMap = (a) => { if (!a) return null; const m = new Map(); for (const [k, v] of a.items) m.set(k, v); return m; };
      const plan = planRestore(toMap(pArea), toMap(qArea), toMap(area), concurrent);
      for (const key of plan.conflict) result.conflicts.push(`${label}:${key.slice(0, 60)}`);
      for (const key of plan.restore) {
        const wanted = pArea.items.get(key);
        const okWrite = await domWrite(area, key, wanted);
        if (okWrite) result.reverted.push(`${label}:${key.slice(0, 60)}`); else result.residue.push(`${label}:${key.slice(0, 60)}:restore_failed`);
      }
    }
    // areas that existed before but are unreachable now
    for (const [id, area] of preCap.dom) if (!curCap.dom.has(id) && area.items.size) result.residue.push(`dom:${area.local ? 'local' : 'session'}:${area.storageKey}:unreachable_at_revert`);
  }

  async function restoreIdb(preCap, curCap, result) {
    for (const [sk, a] of curCap.idb) {
      const b = preCap.idb.get(sk);
      if (!b) { if (a.dbs.size) result.residue.push(`idb:${originOfKey(sk)}:context_not_present_before_trial`); continue; }
      for (const [name, db] of a.dbs) {
        const bdb = b.dbs.get(name);
        if (!bdb) {
          let r = mainRendererCdp(a) ? await attempt('IndexedDB.deleteDatabase', { storageKey: sk, databaseName: name }, a.sessionId, DOM_TIMEOUT_MS) : { ok: false };
          if (!r.ok) { // main frame not answering CDP: ask the page to delete it (can be blocked by a connection the page keeps open: then it is residue, not a claim)
            try { r = { ok: await evalIn({ sessionId: a.sessionId, storageKey: sk }, `new Promise((res)=>{const q=indexedDB.deleteDatabase(${JSON.stringify(name)});q.onsuccess=()=>res(true);q.onerror=()=>res(false);q.onblocked=()=>setTimeout(()=>res(false),800)})`) }; } catch { r = { ok: false }; }
          }
          if (r.ok) result.reverted.push(`idb:${name}`); else result.residue.push(`idb:${name}:delete_failed`);
          continue;
        }
        for (const [storeName, store] of db.stores) {
          const bs = bdb.stores.get(storeName);
          if (!bs) { result.residue.push(`idb:${name}/${storeName}:new_store_in_existing_db`); continue; }
          if (storeChanged(bs, store) || events.idb.has([sk, name, storeName].join(SEP))) result.residue.push(`idb:${name}/${storeName}:modified`);
        }
        for (const storeName of bdb.stores.keys()) if (!db.stores.has(storeName)) result.residue.push(`idb:${name}/${storeName}:store_removed`);
      }
    }
    for (const [sk, b] of preCap.idb) { const a = curCap.idb.get(sk); for (const name of b.dbs.keys()) if (!a || !a.dbs.has(name)) result.residue.push(`idb:${name}:deleted`); }
  }

  async function restoreCaches(preCap, curCap, result) {
    for (const [sk, a] of curCap.caches) {
      const b = preCap.caches.get(sk);
      if (!b) { if (a.caches.size) result.residue.push(`cache:${originOfKey(sk)}:context_not_present_before_trial`); continue; }
      for (const [name, cache] of a.caches) {
        const bc = b.caches.get(name);
        if (!bc) {
          let r = cache.cacheId && mainRendererCdp(a) ? await attempt('CacheStorage.deleteCache', { cacheId: cache.cacheId }, a.sessionId, DOM_TIMEOUT_MS) : { ok: false };
          if (!r.ok) { try { r = { ok: await evalIn({ sessionId: a.sessionId, storageKey: sk }, `caches.delete(${JSON.stringify(name)})`) }; } catch { r = { ok: false }; } }
          if (r.ok) result.reverted.push(`cache:${name}`); else result.residue.push(`cache:${name}:delete_failed`);
          continue;
        }
        let residual = false;
        for (const [k, sig] of cache.entries) {
          if (!bc.entries.has(k)) {
            const url = k.slice(k.indexOf(' ') + 1);
            let r = cache.cacheId && mainRendererCdp(a) ? await attempt('CacheStorage.deleteEntry', { cacheId: cache.cacheId, request: url }, a.sessionId, DOM_TIMEOUT_MS) : { ok: false };
            if (!r.ok) { try { r = { ok: await evalIn({ sessionId: a.sessionId, storageKey: sk }, `caches.open(${JSON.stringify(name)}).then((c)=>c.delete(${JSON.stringify(url)}))`) }; } catch { r = { ok: false }; } }
            if (r.ok) result.reverted.push(`cache:${name}:${url.slice(0, 80)}`); else residual = true;
          } else if (!looseSame(bc.entries.get(k), sig)) residual = true;
        }
        for (const k of bc.entries.keys()) if (!cache.entries.has(k)) residual = true;
        if (residual) result.residue.push(`cache:${name}:modified`);
      }
    }
    for (const [sk, b] of preCap.caches) { const a = curCap.caches.get(sk); for (const name of b.caches.keys()) if (!a || !a.caches.has(name)) result.residue.push(`cache:${name}:deleted`); }
  }

  async function restoreOpfs(preCap, curCap, result) {
    for (const [sk, a] of curCap.opfs) {
      const b = preCap.opfs.get(sk);
      if (!b) { if (a.files.size) result.residue.push(`opfs:${originOfKey(sk)}:context_not_present_before_trial`); continue; }
      const added = [];
      for (const [p, sig] of a.files) {
        const before = b.files.get(p);
        if (before === undefined) added.push(p); else if (!looseSame(before, sig)) result.residue.push(`opfs:${originOfKey(sk)}:${p}:modified`);
      }
      // delete the shallowest new entries (a new directory takes its children with it)
      const shallow = added.filter((p) => !added.some((q) => q !== p && p.startsWith(`${q}/`)));
      for (const p of shallow) {
        const parts = p.split('/'); const leaf = parts.pop();
        const expr = `(async()=>{let d=await navigator.storage.getDirectory();for(const n of ${JSON.stringify(parts)})d=await d.getDirectoryHandle(n);await d.removeEntry(${JSON.stringify(leaf)},{recursive:true});return true})()`;
        try { await evalIn({ sessionId: a.sessionId, storageKey: sk }, expr); result.reverted.push(`opfs:${originOfKey(sk)}:${p}`); } catch (e) { result.residue.push(`opfs:${originOfKey(sk)}:${p}:delete_failed`); note(`opfs delete failed ${errText(e)}`); }
      }
      for (const p of b.files.keys()) if (!a.files.has(p)) result.residue.push(`opfs:${originOfKey(sk)}:${p}:removed`);
    }
  }

  async function restoreServiceWorkers(preCap, curCap, result) {
    const pending = [];
    for (const scope of curCap.sw.keys()) {
      if (preCap.sw.has(scope)) continue;
      // ServiceWorker.unregister is fire-and-forget in Chromium and first-party only; in-page registration.unregister() is NOT used: MEASURED to hang while the script fetch is held.
      const r = await attempt('ServiceWorker.unregister', { scopeURL: scope });
      if (r.ok) pending.push(scope); else result.residue.push(`sw:${scope}:unregister_failed`);
    }
    // completion is never signalled by CDP events (measured): re-list in the page until the scope is gone, bounded
    const deadline = Date.now() + SW_UNREGISTER_WAIT_MS;
    while (pending.length && Date.now() < deadline) {
      const now1 = { sw: new Map(), coverage: [], contexts: curCap.contexts };
      await captureServiceWorkers(now1);
      for (let i = pending.length - 1; i >= 0; i -= 1) if (!now1.sw.has(pending[i])) { result.reverted.push(`sw:${pending[i]}`); pending.splice(i, 1); }
      if (pending.length) await sleep(60);
    }
    for (const scope of pending) result.residue.push(`sw:${scope}:unregister_pending`);
    for (const scope of preCap.sw.keys()) if (!curCap.sw.has(scope)) result.residue.push(`sw:${scope}:deleted`);
  }

  async function restoreBuckets(preCap, curCap, result) {
    for (const [id, b] of curCap.buckets) {
      if (preCap.buckets.has(id)) continue;
      const r = await attempt('Storage.deleteStorageBucket', { bucket: { storageKey: b.storageKey, name: b.name } });
      if (r.ok) { bucketSet.delete(id); result.reverted.push(`bucket:${b.name}`); } else result.residue.push(`bucket:${b.name}:delete_failed`);
    }
  }

  async function restoreHistory(preCap, result) {
    const nowCap = { coverage: [], history: null };
    captureHistory(nowCap);
    if (!preCap.history || !nowCap.history) return;
    const h = wc.navigationHistory; const before = preCap.history; const cur = nowCap.history;
    if (cur.entries.length === before.entries.length && cur.index === before.index && cur.entries.every((u, i) => u === before.entries[i])) return;
    try {
      const prefixOk = before.entries.every((u, i) => cur.entries[i] === u);
      if (!prefixOk || cur.entries.length < before.entries.length) { result.residue.push('history:diverged'); return; }
      if (cur.index !== before.index) { // same-document traversal: event-driven wait (no fixed sleep), capped
        const settled = new Promise((resolve) => { const timer = setTimeout(resolve, 300); wc.once('did-navigate-in-page', () => { clearTimeout(timer); resolve(); }); });
        h.goToIndex(before.index);
        await settled;
      }
      let removed = 0;
      for (let i = h.getAllEntries().length - 1; i > before.index; i -= 1) { if (h.removeEntryAtIndex(i)) removed += 1; }
      const afterEntries = h.getAllEntries().map((e) => e.url);
      if (afterEntries.length === before.entries.length && afterEntries.every((u, i) => u === before.entries[i]) && h.getActiveIndex() === before.index) result.reverted.push(`history:${removed}`);
      else result.residue.push('history:not_restored');
    } catch (e) { result.residue.push('history:restore_failed'); note(`history restore failed ${errText(e)}`); }
  }

  async function restoreClipboard(preCap, result) {
    if (!clip || !preCap.clipboard) return;
    const nowCap = { coverage: [], clipboard: null };
    await captureClipboard(nowCap);
    if (!nowCap.clipboard || nowCap.clipboard.hash === preCap.clipboard.hash) return;
    try {
      const p = preCap.clipboard;
      if (!p.entries.length) { await clip.clear(); result.reverted.push('clipboard:cleared'); return; }
      const { ClipboardItem } = require('electron');
      const items = p.entries.map((e) => new ClipboardItem(Object.fromEntries([...e.parts].map(([type, part]) => [type, part.kind === 'blob' ? new Blob([part.buf], { type: part.mime }) : part.value]))));
      await clip.write(items);
      if (p.lossy) result.residue.push('clipboard:formats_lost'); else result.reverted.push('clipboard');
    } catch { result.residue.push('clipboard:restore_failed'); }
  }

  /** Re-capture and compare with pre, using the post anchor: what is left of the trial's effects (conflicts are somebody else's writes and are not counted). */
  function remainingAgainst(preCap, postCap, curCap, concurrent) {
    const remaining = [];
    const sig = (cap, kind) => { if (!cap) return null; const m = new Map(); if (kind === 'cookie') for (const [id, c] of cap.cookies) m.set(id, cookieSig(c)); else for (const [id, a] of cap.dom) for (const [k, v] of a.items) m.set(`${id}${SEP}${k}`, v); return m; };
    for (const kind of ['cookie', 'dom']) {
      const p = sig(preCap, kind), c = sig(curCap, kind);
      // areas that did not exist before are judged by the event log only; exclude them from the comparison
      if (kind === 'dom') { for (const id of [...c.keys()]) { const aid = id.slice(0, id.lastIndexOf(SEP)); if (!preCap.dom.has(aid)) c.delete(id); } }
      const q = sig(postCap, kind) ; if (kind === 'dom' && q) for (const id of [...q.keys()]) { const aid = id.slice(0, id.lastIndexOf(SEP)); if (!preCap.dom.has(aid)) q.delete(id); }
      const plan = planRestore(p, q, c, concurrent);
      for (const id of plan.restore) { if (kind === 'cookie' && cookiesLeft.has(baseOfId(id))) continue; remaining.push(`${kind}:${id.split(SEP).join('|').slice(0, 120)}`); } // a cookie left alone on purpose is a note, not residue
    }
    return remaining;
  }

  /**
   * Q-SEC (anchored revert of an ORDINARY click, quarantine-trial.cjs snapshotTab): of what the action created between pre and the post anchor, what is still
   * there now. Somebody else's later additions (the person's own browsing after the click) are not the action's and are neither restored nor counted.
   */
  function stillPresent(dp, dc) {
    const keep = (list, now, key) => list.filter((x) => now.some((y) => key(y) === key(x)));
    return {
      ...dp,
      serviceWorkers: { ...dp.serviceWorkers, registered: keep(dp.serviceWorkers.registered, dc.serviceWorkers.registered, (s) => s.scope) },
      idb: { ...dp.idb, newDatabases: keep(dp.idb.newDatabases, dc.idb.newDatabases, (n) => n.name) },
      caches: { ...dp.caches, newCaches: keep(dp.caches.newCaches, dc.caches.newCaches, (n) => n.name), modifiedCaches: keep(dp.caches.modifiedCaches, dc.caches.modifiedCaches, (m) => m.name) },
      opfs: { ...dp.opfs, added: keep(dp.opfs.added, dc.opfs.added, (p) => String(p)) },
      buckets: { ...dp.buckets, created: keep(dp.buckets.created, dc.buckets.created, (b) => b.name) },
      history: { ...dp.history, entriesAdded: dp.history.entriesAdded !== 0 ? dc.history.entriesAdded : 0 },
      clipboard: { ...dp.clipboard, changed: dp.clipboard.changed && dc.clipboard.changed },
    };
  }

  async function verify(o = {}) {
    if (!pre) throw new Error('verify() needs snapshot() first');
    const cur = await capture({ withClipboard: true });
    const anchored = o.anchored === true && !!post;
    const concurrent = anchored || countSiblings() > 0;
    const remaining = remainingAgainst(pre, post, cur, concurrent);
    const d = anchored ? stillPresent(buildDiff(pre, post), buildDiff(pre, cur)) : buildDiff(pre, cur);
    for (const item of d.nonRevertible) remaining.push(item);
    for (const s of d.serviceWorkers.registered) remaining.push(`sw:${s.scope}:registered`);
    for (const n of d.idb.newDatabases) remaining.push(`idb:${n.name}:new`);
    for (const n of d.caches.newCaches) remaining.push(`cache:${n.name}:new`);
    for (const n of d.opfs.added) remaining.push(`opfs:${n}:new`);
    for (const m of d.caches.modifiedCaches) if (m.added) remaining.push(`cache:${m.name}:entries_added`);
    for (const b of d.buckets.created) remaining.push(`bucket:${b.name}:new`);
    if (d.history.entriesAdded !== 0 && !keptDocument(anchored, o.keepNewDocument)) remaining.push('history:entries'); // SPEED1: an entry of an allowed document the click opened was kept on purpose
    if (d.clipboard.changed) remaining.push('clipboard:changed');
    return { exact: remaining.length === 0, remaining: [...new Set(remaining)], capture: cur };
  }

  /**
   * opts.anchored (Q-SEC, the ORDINARY-click snapshot): compare-and-restore ONLY what the action changed. A key / item counts as the action's when it differs
   * between pre and the post anchor (diff(), taken when the action's request was held); it is put back only while it still holds the value the action left.
   * Everything else (a write the person or the page made after the anchor) is a conflict and is left alone; history is pruned and the clipboard put back only
   * when they still look exactly as the action left them. Without a post anchor NOTHING is restored (never a whole-snapshot restore).
   */
  async function revert(opts = {}) {
    const t0 = Date.now();
    const anchored = opts.anchored === true;
    const keepDoc = keptDocument(anchored, opts.keepNewDocument);
    const result = { status: 'none_needed', residue: [], reverted: [], conflicts: [], notes: [], verified: false, ms: 0 };
    if (!pre) throw new Error('revert() needs snapshot() first');
    if (revertDone) throw new Error('revert() already ran');
    revertDone = true;
    if (anchored && !post) { stopObserving(); result.status = 'partial'; result.residue.push('not_reverted:no_post_capture'); result.ms = Date.now() - t0; return result; }
    await markPhase('reverting').catch(() => {});
    stopObserving(); // stop collecting first: our own restore writes must not look like trial writes
    if (!currentLease || currentLease.over) { result.status = 'partial'; result.residue.push('lease_lost'); result.ms = Date.now() - t0; return result; }
    try {
      const cur = await capture();
      const concurrent = anchored || countSiblings() > 0;
      const before = buildDiff(pre, anchored ? post : cur);
      const anchor = post || null; // anchor is what the trial left; absent => treat the present state as the trial's
      const view = anchored ? post : cur; // created-only stores: anchored = what the ACTION created (present at the anchor, absent before)
      if (!degraded) { const freeze = await attempt('Emulation.setScriptExecutionDisabled', { value: true }); frozen = freeze.ok; } // page scripts must not write while we restore (always thawed below)
      await restoreCookies(pre, anchor, cur, result, concurrent);
      await restoreDom(pre, anchor, cur, result, concurrent, anchored ? post.takenAt : Infinity);
      await restoreIdb(pre, view, result);
      await restoreCaches(pre, view, result);
      await restoreOpfs(pre, view, result);
      await restoreServiceWorkers(pre, view, result);
      await restoreBuckets(pre, view, result);
      if (!anchored) {
        await restoreHistory(pre, result);
        await restoreClipboard(pre, result);
      } else {
        const sameHistory = (a, b) => !!a && !!b && a.index === b.index && a.entries.length === b.entries.length && a.entries.every((u, i) => u === b.entries[i]);
        if (!sameHistory(pre.history, post.history)) {
          // SPEED1: an ALLOWED document is left where the click put the tab (a note, not residue); a same-document entry (pushState) is pruned either way
          if (keepDoc) result.notes.push('history:left_new_document');
          else { const hNow = { coverage: [], history: null }; captureHistory(hNow); if (sameHistory(hNow.history, post.history)) await restoreHistory(pre, result); else result.conflicts.push('history'); }
        }
        if (pre.clipboard && post.clipboard && pre.clipboard.hash !== post.clipboard.hash) { if (cur.clipboard && cur.clipboard.hash === post.clipboard.hash) await restoreClipboard(pre, result); else result.conflicts.push('clipboard'); }
      }
      const v = await verify({ anchored, keepNewDocument: keepDoc });
      result.verified = true;
      for (const item of v.remaining) if (/^(cookie|dom):/.test(item)) result.residue.push(`${item}:still_differs`);
      result.remaining = v.remaining;
      if (wedged) result.residue.push('main_frame_wedged:page_storage_not_checked');
      if (result.residue.length || !v.exact) result.status = 'partial';
      else if (!result.reverted.length && before.empty) result.status = 'none_needed';
      else result.status = 'exact';
    } catch (e) {
      result.status = 'partial'; result.residue.push(`revert_error:${errText(e).slice(0, 80)}`); note(`revert error ${errText(e)}`);
    } finally {
      if (!(await thaw())) result.residue.push('script_execution_still_disabled'); // never leave the person's tab with JavaScript off
    }
    if (opts.reload === true) { const ok = await reload(); if (!ok) result.residue.push('reload_failed'); }
    result.residue = [...new Set(result.residue)];
    result.ms = Date.now() - t0;
    return result;
  }

  // Emulation.setScriptExecutionDisabled outlives a failed command: thaw is retried, and dispose() thaws too.
  let frozen = false;
  async function thaw() {
    if (!frozen) return true;
    for (let i = 0; i < 3; i += 1) {
      const r = await attempt('Emulation.setScriptExecutionDisabled', { value: false });
      if (r.ok) { frozen = false; return true; }
      await sleep(150);
    }
    return false;
  }

  /** Reload the trial page so memory and disk agree. Call it AFTER the hold participant is disarmed (a reload under an armed hold would itself be held). Resolves true once loaded. */
  async function reload() {
    if (wc.isDestroyed()) return false;
    return new Promise((resolve) => {
      const done = (ok) => { clearTimeout(timer); try { wc.removeListener('did-finish-load', onLoad); wc.removeListener('did-fail-load', onFail); } catch { /* gone */ } resolve(ok); };
      const onLoad = () => done(true), onFail = () => done(false);
      const timer = setTimeout(() => done(false), 10000);
      wc.once('did-finish-load', onLoad); wc.once('did-fail-load', onFail);
      try { wc.reload(); } catch { done(false); }
    });
  }

  function summary() {
    return {
      snapshotAt: pre ? pre.takenAt : 0, postAt: post ? post.takenAt : 0, observing, disposed,
      cookies: pre ? pre.cookies.size : 0, domAreas: pre ? pre.dom.size : 0, contexts: pre ? pre.contexts.length : 0, childSessions: childSessions.size,
      events: { dom: events.dom.length, cookies: events.cookies.length, idb: events.idb.size, cache: events.cache.size, sw: events.sw.length, inDocument: events.inDocument.length, fileChoosers: events.fileChoosers },
      coverage: pre ? [...new Set(pre.coverage)] : [],
    };
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    if (docWatch) { docWatch = false; try { wc.removeListener('did-navigate', onDocCommit); } catch { /* gone */ } }
    await thaw();
    await teardown();
    if (currentLease && !currentLease.over) for (const c of childSessions.values()) if (c.own) await attempt('Target.detachFromTarget', { sessionId: c.sessionId });
    childSessions.clear();
  }

  /** The debugger session was re-acquired (cross-process navigation ended the old one): carry on with the new lease. Child sessions died with the old one. */
  function rebind(newLease) {
    const wasListening = listening;
    if (wasListening) { try { currentLease.removeListener('message', onMessage); } catch { /* gone */ } }
    currentLease = newLease;
    childSessions.clear(); swWatcherPrimed = false; bucketTracked.clear(); trackedKeys.clear();
    if (wasListening) { listening = false; ensureListener(); }
  }

  /** Append a phase note to the journal and fsync it: 'released' BEFORE the first held request is continued (so a crash after it is never rolled back), 'reverting' before revert(). */
  /** SYNCHRONOUS 'released' mark + fsync, for the turn that releases the held requests (WP-A's release() must not yield). After this a crash is never rolled back: the effects were approved. */
  function markReleasedSync() { stopObserving(); if (journal && journal.appendSyncAndFsync) journal.appendSyncAndFsync('N', { phase: 'released', t: now() }); }

  async function markPhase(phase) { if (!journal) return; await writeChain; await journal.append('N', { phase, t: now() }); await journal.fsync(); }

  return { snapshot, observe, stopObserving, noteSetCookie, diff, revert, verify, reload, summary, dispose, rebind, markPhase, markReleasedSync, _events: events };
}

// ---------------------------------------------------------------- crash recovery

const HELPER_PATH = '/__acira_trial_helper__';

/**
 * A hidden page on `session` used to reach storage when no trial tab exists (crash recovery). Its debugger answers every request itself: the helper document at
 * `${origin}${HELPER_PATH}` is fulfilled with an empty body (Playwright's pattern), everything else is failed, so nothing ever leaves the machine and no cookie is sent.
 * Resolves to {send(method, params, sessionId), visit(origin) -> {frameId, storageKey}, close()}.
 */
async function defaultOpenHelper({ session, log = null }) {
  const electron = require('electron');
  const { acquire } = require('../page-debugger.cjs');
  const win = require('./helper-windows.cjs').register(new electron.BrowserWindow({ show: false, width: 320, height: 240, webPreferences: { session, sandbox: true, contextIsolation: true, backgroundThrottling: false } }));
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  try { await wc.loadURL('about:blank'); } catch { /* about:blank always commits; a failure here surfaces at the first command */ }
  const lease = acquire(wc, 'acira-trial-recover');
  if (!lease) { try { win.destroy(); } catch { /* gone */ } throw new Error('helper_lease_unavailable'); }
  let wanted = null;
  const send = (method, params = {}, sessionId) => Promise.race([lease.sendCommand(method, params, sessionId), new Promise((_, reject) => setTimeout(() => reject(new Error(`${method} timed out`)), CDP_TIMEOUT_MS))]);
  lease.on('message', (_e, method, params) => {
    if (method !== 'Fetch.requestPaused') return;
    const serve = params.request && wanted && params.request.url === wanted;
    const cmd = serve
      ? send('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }, { name: 'cache-control', value: 'no-store' }], body: Buffer.from('<!doctype html><html><head></head><body></body></html>').toString('base64') })
      : send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' });
    cmd.catch((e) => { if (log) log(`helper fetch answer failed ${errText(e)}`); });
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); // must be on BEFORE any navigation: a request that slips past would reach the real site with cookies
  return {
    send,
    async visit(origin) {
      wanted = `${origin}${HELPER_PATH}`;
      await send('Page.navigate', { url: wanted });
      for (let i = 0; i < 50; i += 1) { // ~5 s for the (fulfilled) document to commit
        const tree = await send('Page.getFrameTree').catch(() => null);
        if (tree && tree.frameTree.frame.url === wanted) {
          const key = await send('Storage.getStorageKeyForFrame', { frameId: tree.frameTree.frame.id });
          return { frameId: tree.frameTree.frame.id, storageKey: key.storageKey };
        }
        await sleep(100);
      }
      throw new Error('helper_navigation_timeout');
    },
    async close() { try { await send('Fetch.disable'); } catch { /* ignore */ } try { lease.release(); } catch { /* ignore */ } try { win.destroy(); } catch { /* ignore */ } },
  };
}

/**
 * Put back what a crashed trial left, from its journal records. Cookies at full fidelity through the helper's jar access; localStorage per origin through a helper page at that origin.
 *
 * COOKIES (TRIALCOOKIE, ruled 29 Nov 2026). The undo puts back ONLY what the step itself did, and only while nothing moved since (compare-and-swap on the salted hash the journal
 * kept of the value after the trial's last write). An undo that wrote an old value over a cookie the SITE had rotated through the person's other tab made the site read a replay and sign the person out.
 *   Undone:      a cookie CREATED by the step (set by a response to a request of the trial's own tab, or written by the step's own page script when no other tab was on the site) is removed;
 *                a cookie DELETED by the step is put back; a cookie CHANGED by the step gets its old value back, each only while the cookie still holds what the step left.
 *   NO LONGER undone (left alone, counted as `cookie:left_not_own:N` / `cookie:left_cas_moved:N` in the notes and the log):
 *                a change made by a response to another tab's request, or to a request the trial's tab did not start during the trial (an in-flight request, a background request);
 *                an httpOnly change for which no Set-Cookie header was seen; a script-writable change while another tab of the profile was on the site at any time during the trial;
 *                a browser expiry or eviction; a change after the step's last write (any value that no longer matches the journal's hash); every cookie when the journal overflowed.
 *   Old journals (written before this rule: no salt in the S record): nothing changed or deleted is put back; only cookies that did not exist before are removed (as before). One log line with counts.
 *   The journal holds identities, own / not own and a salted hash. Never a cookie value (the S record holds the pre-trial cookies, encrypted at rest, as before).
 */
async function restoreFromRecords(records, { session, openHelper = defaultOpenHelper, log = null, now = Date.now } = {}) {
  const out = { released: false, restored: { cookies: 0, dom: 0 }, residue: [], notes: [], skipped: false };
  const phases = records.filter((r) => r.kind === 'N' && r.payload).map((r) => r.payload.phase);
  if (phases.includes('released')) { out.released = true; return out; } // the effects were approved: nothing to undo
  const snap = [...records].reverse().find((r) => r.kind === 'S');
  if (!snap) { out.skipped = true; return out; }       // armed but never snapshotted: nothing could have been written yet
  const pre = snap.payload;
  const w = records.filter((r) => r.kind === 'W').map((r) => r.payload);
  const overflow = w.some((x) => x.k === 'overflow');
  const touchedCookies = new Set(w.filter((x) => x.k === 'c').map((x) => [x.name, x.domain, x.path].join(SEP)));
  const touchedDom = new Map(); // areaId -> Set(keys) | 'all'
  for (const x of w.filter((r) => r.k === 'd')) {
    const id = areaId(x.sk, x.local);
    if (x.key === null) touchedDom.set(id, 'all'); else if (touchedDom.get(id) !== 'all') { const set = touchedDom.get(id) || new Set(); set.add(x.key); touchedDom.set(id, set); }
  }
  const anyWrites = w.some((x) => x.k === 'c' || x.k === 'd') || overflow;
  const helper = await openHelper({ session, log });
  try {
    // cookies
    const cur = (await helper.send('Network.getAllCookies')).cookies;
    const curById = new Map(cur.map((c) => [cookieId(c), c]));
    const preById = new Map((pre.cookies || []).map((c) => [cookieId(c), c]));
    const oldFormat = !pre.salt;
    const agg = new Map(); let siblingsSeen = false;
    for (const x of w) { if (x.k === 'sib') siblingsSeen = true; else if (x.k === 'c' && !oldFormat) foldCookieRecord(agg, x); }
    const plan = planCookieUndo({ pre: preById, cur: curById, agg, salt: pre.salt, siblingsSeen, overflow, oldFormat, touchedOld: oldFormat && !overflow && anyWrites ? new Set(touchedCookies) : null });
    const restoreCookie = async (id) => {
      const want = preById.get(id), have = curById.get(id);
      if (!want || !(want.session || Number(want.expires) > now() / 1000)) {
        // nothing to put back (new cookie, or one that has expired since): remove what is there
        if (have) await helper.send('Network.deleteCookies', { name: have.name, domain: have.domain, path: have.path, ...(have.partitionKey ? { partitionKey: have.partitionKey } : {}) });
      } else {
        const param = { name: want.name, value: want.value, domain: want.domain, path: want.path, secure: !!want.secure, httpOnly: !!want.httpOnly };
        if (want.sameSite) param.sameSite = want.sameSite;
        if (!want.session && Number(want.expires) > 0) param.expires = want.expires;
        if (want.priority) param.priority = want.priority;
        if (want.partitionKey) param.partitionKey = want.partitionKey;
        if (want.sourceScheme && !(want.secure && want.sourceScheme === 'NonSecure')) param.sourceScheme = want.sourceScheme;
        await helper.send('Network.setCookies', { cookies: [param] });
      }
      out.restored.cookies += 1;
    };
    for (const id of plan.deleteMoved) {
      // FIX3B F4: the step's own change moved since: the old value is not written back (replay) and the step's value is not kept: the cookie is deleted
      const have = curById.get(id);
      try { if (have) await helper.send('Network.deleteCookies', { name: have.name, domain: have.domain, path: have.path, ...(have.partitionKey ? { partitionKey: have.partitionKey } : {}) }); out.restored.cookies += 1; } catch (e) { out.residue.push(`cookie:${id.split(SEP)[0]}@${id.split(SEP)[1]}:restore_failed`); if (log) log(`recovery cookie failed ${errText(e)}`); }
    }
    if (plan.deleteMoved.length) out.residue.push(`cookie:deleted_moved:${plan.deleteMoved.length}`);
    for (const id of [...plan.restore, ...plan.remove]) {
      try { await restoreCookie(id); } catch (e) { out.residue.push(`cookie:${id.split(SEP)[0]}@${id.split(SEP)[1]}:restore_failed`); if (log) log(`recovery cookie failed ${errText(e)}`); }
    }
    out.why = {}; // reasons for "not own" (names of reasons only)
    for (const id of plan.left.not_own) { const a = agg.get(baseOfId(id)); const k = !a ? 'no_record' : a.own ? 'other_tab_present' : (a.why || 'not_own'); out.why[k] = (out.why[k] || 0) + 1; }
    out.left = { not_own: plan.left.not_own.length, cas_moved: plan.left.cas_moved.length, overflow: plan.left.overflow.length, old_format: plan.left.old_format.length };
    for (const [why, n] of Object.entries(out.left)) if (n) out.notes.push(`cookie:left_${why}:${n}`);
    if (oldFormat && log) log(`trial journal in the old format: changed or deleted cookies left alone ${plan.left.old_format.length}, cookies that did not exist before removed ${plan.remove.length}`);
    // localStorage of first-party origins (third-party partitions need an embedding page: reported, not guessed)
    for (const area of pre.dom || []) {
      const id = areaId(area.sk, true);
      const touched = overflow || !anyWrites ? 'all' : touchedDom.get(id);
      if (!touched) continue;
      if (!isFirstPartyKey(area.sk)) { out.residue.push(`dom:local:${area.sk}:third_party_not_recovered`); continue; }
      try {
        const frame = await helper.visit(originOfKey(area.sk));
        if (frame.storageKey !== area.sk) { out.residue.push(`dom:local:${area.sk}:helper_key_mismatch`); continue; }
        await helper.send('DOMStorage.enable');
        const have = new Map((await helper.send('DOMStorage.getDOMStorageItems', { storageId: { storageKey: area.sk, isLocalStorage: true } })).entries);
        const want = new Map(area.items);
        for (const key of new Set([...want.keys(), ...have.keys()])) {
          if (touched !== 'all' && !touched.has(key)) continue;
          if (want.get(key) === have.get(key)) continue;
          const storageId = { storageKey: area.sk, isLocalStorage: true };
          if (want.has(key)) await helper.send('DOMStorage.setDOMStorageItem', { storageId, key, value: want.get(key) }); else await helper.send('DOMStorage.removeDOMStorageItem', { storageId, key });
          out.restored.dom += 1;
        }
        await helper.send('DOMStorage.disable');
      } catch (e) { out.residue.push(`dom:local:${area.sk}:restore_failed`); if (log) log(`recovery dom failed ${errText(e)}`); }
    }
    // Everything the journal cannot hold is said plainly instead of implied away.
    if (anyWrites) out.notes.push('indexeddb_cache_opfs_serviceworker_not_covered');
  } finally { await helper.close(); }
  return out;
}

/** At start: undo every unfinished trial found in `journal` on this profile's `session`. `only` limits it to one trialId. */
async function recoverTrials({ journal, session, openHelper = defaultOpenHelper, only = null, log = null, profileId = null } = {}) {
  const stats = { recovered: 0, partial: 0, failed: 0, released: 0, deletedJournals: 0, skipped: 0, unreadable: 0, cookiesLeftAlone: 0 };
  const res = await journal.recover(async ({ meta, records }) => {
    if (only && meta.trialId !== only) return 'skip';
    // R101 green (CK-11): the journals of every profile share one directory. A journal that does not name THIS session's profile is not run against this session's cookie jar (kept untouched for its own profile).
    if (profileId && meta.profileId !== profileId) return 'skip';
    try {
      const r = await restoreFromRecords(records, { session, openHelper, log });
      if (r.released) { stats.released += 1; return 'done'; }
      if (r.skipped) return 'done';
      if (r.left) stats.cookiesLeftAlone += r.left.not_own + r.left.cas_moved + r.left.overflow + r.left.old_format;
      if (log && r.left && (r.left.not_own || r.left.cas_moved || r.left.overflow || r.left.old_format)) log(`trial journal recovery left cookies alone ${JSON.stringify({ ...r.left, why: r.why })}`); // counts by reason (the log redacts the audit's cookie: notation)
      if (r.residue.length) stats.partial += 1; else stats.recovered += 1;
      return r.residue.length ? 'partial' : 'done';
    } catch (e) { stats.failed += 1; if (log) log(`recovery failed ${errText(e)}`); return 'failed'; }
  });
  stats.deletedJournals = res.deleted; stats.unreadable = res.unreadable; stats.skipped = res.skipped;
  return stats;
}

module.exports = { createTrialState, recoverTrials, restoreFromRecords, planRestore, classify, cookieId, cookieSig, planCookieUndo, decideCookie, attributeCookieChange, foldCookieRecord, parseSetCookie, setCookieIdentity, saltedHash, cookieHash };

