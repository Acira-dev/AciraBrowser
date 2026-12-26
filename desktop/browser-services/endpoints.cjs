'use strict';
// The signed address list (public launch plan, Part 13 and FULL-PLAN-2 Part 3): where each of Acira's services is.
//
//   get(service)       the address in use RIGHT NOW. Always answers at once: the built-in list (endpoints-defaults.gen.cjs, made from packaging/endpoints.services.json) until a signed
//                      file has been accepted, then the accepted file's entry. Nothing ever waits for a fetch.
//   FETCH              one small file, https://update.acirabrowser.com/endpoints.json (beside the update feed), 5 s after start and then on the update check's rhythm, through the
//                      update check's own session and route (main.cjs). A plain GET: no cookie, no identifier, no query string, no redirect, 20 s, 16 KB at most.
//   ACCEPTED ONLY IF   version is 1, the signature verifies against a key in endpoints-keys.cjs (canonical JSON, Ed25519, like the billboard), generatedAt is newer than the last
//                      accepted file and no more than 7 days in the future. Otherwise the whole file is ignored.
//   EACH ENTRY         is checked on its own (https, no user / password / port / query / fragment, a 20-character `.supabase.co` reference or an `.acirabrowser.com` host,
//                      /functions/v1/ on supabase.co). A bad or missing entry falls back to ITS OWN built-in address; the others still apply.
//   KEPT               the last accepted file stays in the user data folder and is used again at the next start. A failed fetch never deletes it.
//   TEST PROFILE       (ACIRA_BROWSER_TEST_DATA) never fetches and never reads a saved file: get() answers only with the ACIRA_* variable that QA names for that service.
//   REFRESH ON FAILURE a call that fails with a connection error, a 404 or a 410 asks for the list once (never more than once in 10 minutes); when that service's address changed the call is
//                      tried once more on the new address (withRefresh below, the helper every client uses).
// With no public key shipped (endpoints-keys.cjs is empty until the founders make the key pairs) nothing fetched could be trusted, so nothing is fetched at all and the built-in list is used.
// Never in the list: the update feed, the Insider update feed, any key, the address of this file. Those stay built in.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { writeFileAtomic } = require('../atomic-file.cjs');
const { DEFAULTS } = require('./endpoints-defaults.gen.cjs');
const { PRODUCTION_KEYS } = require('./endpoints-keys.cjs');

const FILE_NAME = 'endpoints.json', CACHE_FILE = 'endpoints.json';
const MAX_BYTES = 16 * 1024, FETCH_TIMEOUT = 20 * 1000, FUTURE_SLACK = 7 * 24 * 60 * 60 * 1000;
const FIRST_LOOK = 5 * 1000, EVERY = 2 * 60 * 60 * 1000, JITTER = 10 * 60 * 1000, FAILURE_GAP = 10 * 60 * 1000;
const SERVICES = Object.freeze(Object.keys(DEFAULTS));
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const REFERENCE_HOST = /^[a-z0-9]{20}\.supabase\.co$/, PRODUCT_HOST = /^(?:[a-z0-9-]+\.)+acirabrowser\.com$/;
const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;
/** The variable a test profile reads for each service (a test profile uses these and nothing else). */
const TEST_VARIABLES = Object.freeze({
  insider: 'ACIRA_INSIDER_ENDPOINT', feedbackReport: 'ACIRA_FEEDBACK_REPORT_ENDPOINT', feedbackContributor: 'ACIRA_FEEDBACK_CONTRIBUTOR_ENDPOINT', feedbackDelete: 'ACIRA_FEEDBACK_DELETE_ENDPOINT',
  usage: 'ACIRA_METRICS_ENDPOINT', siteReport: 'ACIRA_SITE_REPORT_ENDPOINT', siteAllowlist: 'ACIRA_SITE_ALLOWLIST_ENDPOINT', transferRelay: 'ACIRA_TRANSFER_ENDPOINT',
  account: 'ACIRA_ACCOUNT_ENDPOINT', sync: 'ACIRA_SYNC_ENDPOINT',
});

/** https only (plain http only for a local test server), no credentials, no query string, no fragment: the same rule as metrics.cjs checkedEndpoint (copied so this file loads alone, with no cycle). '' when not acceptable. */
function checkedEndpoint(value, { allowLocal = false } = {}) {
  if (!value) return '';
  let url;
  try { url = new URL(value); } catch { return ''; }
  const local = allowLocal && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.search || url.hash) return '';
  return url.href;
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const instant = (value) => (typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null);

/** An Ed25519 public key (32 raw bytes, base64) as a Node key object; throws on anything else. */
function publicKeyOf(raw) {
  const bytes = Buffer.from(String(raw ?? ''), 'base64');
  if (bytes.length !== 32) throw new Error('An Ed25519 public key is 32 bytes.');
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, bytes]), format: 'der', type: 'spki' });
}

/** JSON with recursively sorted keys and no whitespace: the form the signature covers (the same function as billboard.cjs and scripts/sign-endpoints.mjs). */
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

/** One entry of the list: the address when it passes the rules (https, no user / password / port / query / fragment; a 20-character `.supabase.co` reference with /functions/v1/ or an
 * `.acirabrowser.com` host), else ''. The path keeps its trailing slash (the Insider entry has one). */
function checkedEntry(value) {
  if (typeof value !== 'string' || value.length > 300 || !/^https:\/\//.test(value)) return '';
  let url; try { url = new URL(value); } catch { return ''; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || value.includes('?') || value.includes('#')) return '';
  const host = url.hostname;
  if (REFERENCE_HOST.test(host)) { if (!url.pathname.startsWith('/functions/v1/')) return ''; } else if (!PRODUCT_HOST.test(host)) return '';
  return url.href;
}

/**
 * Checks a fetched (or saved) file. text: the file as received; keys: [{id, key}]; afterAt: the generatedAt of the last accepted file (ms); now: the clock.
 * {ok:true, generatedAt, keyId, services} (services: every service name -> its address, a bad or missing entry already replaced by its own built-in address; `fromFile`: the names the file supplied)
 * or {ok:false, reason}: 'too-large' | 'malformed' | 'no-key' | 'bad-signature' | 'bad-date' | 'stale'.
 */
function verifyFile(text, { keys = PRODUCTION_KEYS, afterAt = 0, now = Date.now(), defaults = DEFAULTS } = {}) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) return { ok: false, reason: 'too-large' };
  let file;
  try { file = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text); } catch { return { ok: false, reason: 'malformed' }; }
  if (!isObject(file) || file.version !== 1 || typeof file.signature !== 'string' || !isObject(file.services) || instant(file.generatedAt) === null) return { ok: false, reason: 'malformed' };
  if (!keys || !keys.length) return { ok: false, reason: 'no-key' };
  const { signature, ...rest } = file, message = Buffer.from(canonical(rest), 'utf8'), bytes = Buffer.from(signature, 'base64');
  const good = keys.some((entry) => { try { return crypto.verify(null, message, publicKeyOf(entry.key), bytes); } catch { return false; } });
  if (!good) return { ok: false, reason: 'bad-signature' };
  const generatedAt = instant(file.generatedAt);
  if (generatedAt > now + FUTURE_SLACK) return { ok: false, reason: 'bad-date' };
  if (generatedAt <= afterAt) return { ok: false, reason: 'stale' };
  const services = {}, fromFile = [];
  for (const name of Object.keys(defaults)) {
    const entry = checkedEntry(file.services[name]);
    if (entry) { services[name] = entry; fromFile.push(name); } else services[name] = defaults[name];
  }
  return { ok: true, generatedAt, keyId: typeof file.keyId === 'string' ? file.keyId.slice(0, 64) : '', services, fromFile };
}

/** What a failed call looks like: a connection error (a thrown error with no HTTP status, or status 0), a 404 or a 410. `result` may be a status number, an object with `status`, or {failure:'offline'}. */
function isAddressFailure(result, error) {
  const bad = (status) => status === 0 || status === 404 || status === 410;
  if (error) { const status = error.status ?? error.statusCode; return status === undefined || status === null ? true : bad(Number(status)); }
  if (typeof result === 'number') return bad(result);
  if (result && typeof result === 'object') { if (result.failure === 'offline') return true; if (Number.isFinite(result.status)) return bad(result.status); }
  return false;
}

/**
 * options: directory (where the last accepted file lives); keys ([{id, key}], default endpoints-keys.cjs); url (where the file is; '' = nothing is fetched); fetchText(url) -> Promise<string>;
 * env (default process.env: a test profile never fetches); now; io (fs); defaults; first / every / jitter / failureGap (ms, for tests); schedule / cancel; onChange().
 */
function createEndpoints({ directory = '', keys = PRODUCTION_KEYS, url = '', fetchText = null, env = process.env, now = Date.now, io = fs, defaults = DEFAULTS, first = FIRST_LOOK, every = EVERY, jitter = JITTER, failureGap = FAILURE_GAP,
  random = Math.random, schedule = setTimeout, cancel = clearTimeout, onChange = () => {} } = {}) {
  const test = Boolean(env.ACIRA_BROWSER_TEST_DATA);
  const file = directory ? path.join(directory, CACHE_FILE) : '';
  let current = { ...defaults }, issued = 0, keyId = '', fromFile = [], lastTry = 0, lastError = null, refreshing = null, timer = null, started = false, loaded = false;
  const enabled = () => !test && Boolean(url) && typeof fetchText === 'function' && Array.isArray(keys) && keys.length > 0;

  /** The saved file, checked again against today's keys (a key that was dropped, or a damaged copy, is simply not used). Once. */
  function load() {
    if (loaded) return; loaded = true;
    if (test || !file || !keys.length) return;
    try {
      const saved = JSON.parse(io.readFileSync(file, 'utf8'));
      const result = verifyFile(saved && saved.text, { keys, afterAt: 0, now: now(), defaults });
      if (result.ok) { current = result.services; issued = result.generatedAt; keyId = result.keyId; fromFile = result.fromFile; }
    } catch { /* none yet, or unreadable: the built-in list */ }
  }
  load();

  const addressOf = (service) => (Object.hasOwn(current, service) ? current[service] : '');
  /** The address in use for `service`. A test profile: only the variable QA names for it (plain http on this computer allowed), '' when none. */
  function get(service, environment = env) {
    if (!Object.hasOwn(defaults, service)) return '';
    if (environment.ACIRA_BROWSER_TEST_DATA) { const raw = environment[TEST_VARIABLES[service]]; return raw ? checkedEndpoint(raw, { allowLocal: true }) : ''; }
    return addressOf(service);
  }

  /** Fetches, checks and keeps the file. A failed fetch or an unacceptable file changes nothing (the last good copy stays). Resolves status(). */
  async function refresh() {
    if (!enabled()) return status();
    if (!refreshing) refreshing = (async () => {
      lastTry = now();
      try {
        const text = await fetchText(url);
        const result = verifyFile(text, { keys, afterAt: issued, now: now(), defaults });
        if (!result.ok) { lastError = result.reason; return; }
        const moved = Object.keys(current).some((name) => current[name] !== result.services[name]);
        current = result.services; issued = result.generatedAt; keyId = result.keyId; fromFile = result.fromFile; lastError = null;
        try { io.mkdirSync(directory, { recursive: true }); writeFileAtomic(file, JSON.stringify({ fetchedAt: now(), text }), { fileSystem: io }); } catch { /* kept in memory */ }
        if (moved) { try { onChange(); } catch { /* a listener must not break the fetch */ } }
      } catch (error) { lastError = String(error?.message || error).slice(0, 120); }
    })().finally(() => { refreshing = null; });
    await refreshing;
    return status();
  }

  /**
   * A call to `service` on `used` failed (connection error, 404 or 410). Returns the address to try once more, or '' (nothing changed, or no fetch is allowed now).
   * When the list already moved on since `used`, that address is returned without a fetch; otherwise the list is fetched once, but never more than once in `failureGap` (10 minutes).
   */
  async function addressAfterFailure(service, used) {
    if (!enabled() || !Object.hasOwn(defaults, service)) return '';
    if (addressOf(service) !== used) return addressOf(service);
    if (refreshing) { await refreshing; return addressOf(service) !== used ? addressOf(service) : ''; }
    if (lastTry && now() - lastTry < failureGap) return '';
    await refresh();
    return addressOf(service) !== used ? addressOf(service) : '';
  }

  /** Runs `call(address)`; when it fails like an address problem and the list says the service moved, runs it once more on the new address. Never throws more than `call` itself would. */
  async function withRefresh(service, call, { address = () => get(service), failed = isAddressFailure } = {}) {
    const used = address();
    let result, error = null;
    try { result = await call(used); } catch (caught) { error = caught; }
    if (failed(result, error)) {
      let next = ''; try { next = await addressAfterFailure(service, used); } catch { next = ''; }
      if (next && next !== used) return call(next);
    }
    if (error) throw error;
    return result;
  }

  /** Starts the schedule: a first look `first` (5 s) after this call, then on the update check's rhythm (every 2 h plus up to 10 minutes of jitter). No key, no timer. */
  function start() {
    if (started || !enabled()) return; started = true;
    const arm = (delay) => { timer = schedule(() => { void refresh().finally(() => { if (started) arm(every + Math.floor(random() * Math.min(jitter, every * 0.2))); }); }, delay); timer?.unref?.(); };
    arm(first);
  }
  function stop() { started = false; if (timer) cancel(timer); timer = null; }

  function status() { return { enabled: enabled(), issuedAt: issued || null, keyId, fromFile: [...fromFile], lastError, lastTry: lastTry || null, services: { ...current } }; }
  return { get, refresh, start, stop, status, addressAfterFailure, withRefresh };
}

// ───────────────────────────────────────────────── the real fetch and the address

/** Where the file is: beside the update feed (update.acirabrowser.com). A test profile never fetches, so it has no address. */
function endpointsFileURL(env = process.env, { feedFolder = () => require('./release-feed.cjs').feedFolderURL() } = {}) {
  if (env.ACIRA_BROWSER_TEST_DATA) return '';
  const folder = feedFolder();
  return folder ? checkedEndpoint(folder + FILE_NAME) : '';
}

/** The real GET over an Electron session's fetch (the update check's own session and route): no cookies, no Referer, no cache, no redirect, 20 s, 16 KB at most. */
function sessionFetchText(session) {
  return async (url) => {
    const response = await session.fetch(url, { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    if (response.status !== 200) throw Object.assign(new Error('The address list answered HTTP ' + response.status + '.'), { status: response.status });
    if (Number(response.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('The address list is too large.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_BYTES) throw new Error('The address list is too large.');
    return bytes.toString('utf8');
  };
}

// ───────────────────────────────────────────────── the one list this process uses

let shared = null;
/** The process's one list. Until main.cjs calls setup() it is the built-in list (and a test profile's variables): what every module sees before anything is fetched. */
const instance = () => shared || (shared = createEndpoints({}));
/** main.cjs: the real list, with the saved copy, the keys, the file's address and the update check's own fetch. Returns it. */
function setup(options) { if (shared) shared.stop(); shared = createEndpoints(options); return shared; }
/** Forgets the shared list (tests). */
function reset() { if (shared) shared.stop(); shared = null; }

const get = (service, env) => instance().get(service, env);
const withRefresh = (service, call, options) => instance().withRefresh(service, call, options);

module.exports = { get, withRefresh, setup, reset, instance, createEndpoints, verifyFile, checkedEntry, canonical, publicKeyOf, isAddressFailure, endpointsFileURL, sessionFetchText,
  DEFAULTS, SERVICES, TEST_VARIABLES, FILE_NAME, MAX_BYTES, FUTURE_SLACK, FAILURE_GAP, FETCH_TIMEOUT };
