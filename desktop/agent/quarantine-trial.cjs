'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Quarantine trial, shell side (WP-A): hold every HTTP(S) / WebSocket-handshake request an unidentified click causes, decide once, release or drop.
//
// The hold lives in the shell's own RequestPipeline (request-pipeline.cjs owns the single session.webRequest listener and accepts async useBefore
// participants). It is NEVER a direct webRequest.on* call and NEVER CDP Fetch: a parked Electron callback lives in main-process memory, so DevTools
// opening, a debugger detach or a renderer crash cannot release it (measured in the spike: 0 server hits across all of them).
//
//   createTrialHost(options) -> trial
//     trial.bind(api)                       called by browser-host.cjs with the tab/claim/pipeline lookups it owns
//     trial.feasible(tabId)                 {ok, gaps}                       (TrialHost, packages/agent-core/src/contracts.ts)
//     trial.begin(tabId, {runId, epoch, trialId, signal, ttlMs}) -> TrialHandle
//     trial.abortRun(runId, reason)         SYNCHRONOUS: every armed/held trial of the run -> 'dropping', held requests cancelled in the same turn
//     trial.watchTab / unwatchTab           always-on egress sentinel for a tab an agent run owns (SC-38); the same participant, no trial needed
//     trial.sentinel                        {setResolver, setClassifier, setMode, events, stats}
//     trial.gate                            {download, permission, externalProtocol, allowDownload, onDownloadBlocked}: deny-and-record hooks the owner modules call
//
// State machine per trial (one compare-and-swap, every entry point goes through it):
//   armed -> held -> releasing -> released
//   armed|held -> dropping -> dropped
// release() is synchronous and throws unless 'held'. dropSync() is synchronous too: it flips the state and cancels every parked callback in the same turn,
// so a racing allow finds the compare-and-swap lost and Stop always wins; only the storage revert (WP-B trial-state) is asynchronous.
const crypto = require('node:crypto');
const pageLife = require('./page-life.cjs');
const adoptedWindows = new WeakMap(); // R101 GOPEN: a window the run adopted -> the page that opened it
const ownRequests = require('./own-requests.cjs'); // SEARCH3: the browser's announced icon fetches; loading it installs the one handle the browser's hooks read (globalThis[Symbol.for('acira.agent.ownRequests')])
const swAttribution = require('./sw-attribution.cjs'); // W-GAPS-C2: a page's service worker is judged by the agent-held tab(s) of its origin
const { observeRequests, pipelineOf } = require('../request-pipeline.cjs');

const GATE = Symbol.for('acira.agent-egress-gate-v1');
const WEB = /^(?:https?|wss?):/i;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// R101 W-GAPS-A: the permissions an agent-held tab is never given (the person's saved allows do not apply to the agent's clicks); the plain kind a notice names comes from withheldKind().
const AGENT_WITHHELD = new Set(['geolocation', 'clipboard-sanitized-write', 'media', 'camera', 'microphone', 'display-capture', 'notifications', 'clipboard-read', 'midi', 'midiSysex', 'idle-detection', 'sensors', 'accelerometer', 'gyroscope', 'magnetometer', 'ambient-light-sensor', 'window-management', 'local-fonts']);
function withheldKind(permission, details) {
  if (permission === 'geolocation') return 'location';
  if (permission === 'media' || permission === 'camera' || permission === 'microphone') {
    const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    const video = permission === 'camera' || types.includes('video'), audio = permission === 'microphone' || types.includes('audio');
    return video && audio ? 'camera_microphone' : audio ? 'microphone' : 'camera';
  }
  if (permission === 'display-capture') return 'screen';
  if (permission === 'notifications') return 'notifications';
  if (permission === 'clipboard-sanitized-write') return 'clipboard_write';
  if (permission === 'clipboard-read') return 'clipboard';
  if (/^midi/.test(permission)) return 'midi';
  if (permission === 'idle-detection' || permission === 'window-management' || permission === 'local-fonts') return 'device_info';
  return 'sensors';
}
// R101 W-GAPS-A (gap N1): what a third party that was only SEEN loading may do without being classified again, and how a loaded destination is remembered.
/** How long after the agent's last input (or navigation) on a tab a download still counts as started by the agent (a countdown page starts the file a few seconds after the click). */
const AGENT_START_MS = 30000;
/** R101 SEC-L2a (item 2): a sub-frame data: / blob: navigation this soon after the agent's own input on the tab counts as caused by it. */
const FRAME_ACTING_MS = 8000;
const STATIC_TYPES = new Set(['image', 'stylesheet', 'script', 'font', 'media']);
/** The shape of a path: runs of digits and long tokens collapse, so "/lib/v1.2/app.js" is one shape however often it loads and "/e/<typed value>" is a new shape each time. */
function pathShapeOf(url) { try { return new URL(url).pathname.replace(/[A-Za-z0-9_-]{16,}|\d+/g, '#').slice(0, 120); } catch { return ''; } }
/**
 * R101 CARD3 (cause 2, probation that never ends): the SHAPE of a request the person said yes to: method + the destination's registrable site + the path shape (digits and long tokens collapsed) + the shape of its
 * body (the sorted key names of a JSON object / a form, nothing of the values). The same shape again in the same run is the same endpoint doing the same thing: it is not a new question. A different endpoint,
 * a different body shape or a later run (a new watch) is.
 */
function bodyShapeOf(up) {
  try {
    if (!up || !up.present) return 'none';
    const buf = up.headBuf;
    if (!buf || !buf.length) return 'opaque';
    const text = Buffer.from(buf).toString('utf8'), t = text.trimStart();
    if (t[0] === '{' || t[0] === '[') {
      try { const j = JSON.parse(text); return 'json:' + (Array.isArray(j) ? 'array' : Object.keys(j).sort().slice(0, 24).join(',')); } catch { return 'json-cut'; }
    }
    if (/^[\w%.[\]+-]+=/.test(t)) return 'form:' + [...new Set(t.slice(0, 2048).split('&').map(p => p.split('=')[0]))].sort().slice(0, 24).join(',');
    return up.opaque ? 'opaque' : 'text';
  } catch { return 'opaque'; }
}
function shapeKeyOf(host, method, url, up) { return String(method || 'GET').toUpperCase() + ' ' + host.siteOf(url) + ' ' + pathShapeOf(url) + ' ' + bodyShapeOf(up); }
function rememberLoaded(watch, site, url) {
  if (!site) return;
  if (!watch.loaded) watch.loaded = new Map();
  let shapes = watch.loaded.get(site);
  if (!shapes) { if (watch.loaded.size >= 200) return; shapes = new Set(); watch.loaded.set(site, shapes); }
  if (shapes.size < 64) shapes.add(pathShapeOf(url));
}
const EXTENSION_ACTING_MS = 60000; // W-GAPS-C 5.5: an extension request is judged against a tab's run for this long after the agent last acted on that tab
const PASSIVE_TYPES = new Set(['image', 'stylesheet', 'script', 'font', 'media', 'subFrame', 'object', 'other', 'xhr']);
const REPORTING_HEADERS = ['reporting-endpoints', 'report-to', 'nel'];
const DEFAULTS = {
  ttlMs: 15000,            // initial hold TTL; extendHold() raises it up to maxHoldMs
  maxHoldMs: 90000,        // never above 110 s: the clearance TTL is 120 s
  sentinelTtlMs: 110000,   // a sentinel hold that nobody answers is dropped after this
  snapshotAnchorMs: 6000,  // Q-SEC: a sentinel hold this soon after the agent's ordinary click anchors that click's storage snapshot (later holds restore nothing)
  navHoldMs: 110000,       // a page-initiated navigation waiting for the gate
  loadGraceMs: 1200,       // after a page finished loading, late third-party loads still count as page load
  probationMs: 30000,
  bodyHeadBytes: 65536,
  bodyReadBytes: 65536,
  channelCallMs: 1200,     // one CDP call of the claim-time channel query (a hung main frame answers nothing)
  channelQueryMs: 5000,    // one Runtime.queryObjects heap walk
  channelBudgetMs: 12000,  // the whole claim-time channel query (off the click path, cached per document); past it the answer is 'unknown'
  channelWaitMs: 2500,     // facts() waits this long for a walk still in flight (the hold is active meanwhile, nothing leaks)
  channelRetryMs: 800,     // a walk that timed out is repeated once after this long, with the limits below times channelRetryScale
  channelRetryScale: 2,
  diffTimeoutMs: 1500,     // trial-state diff() while a main-frame navigation is held (CDP Runtime/DOM hang then) or the main frame is wedged (window.print())
  revertTimeoutMs: 10000,  // a revert that has not answered by then is reported partial ('revert_timeout') and its journal is kept for recoverTrials
  disposeTimeoutMs: 3000,
  dnsHeader: true,         // X-DNS-Prefetch-Control: off on the documents of agent tabs
};

// ---- sites ---------------------------------------------------------------------------------------------------------------------------------
// R101 W-GAPS-A (gap N2): a site is what the public-suffix list says (ICANN and PRIVATE suffixes), decided in ONE module shared with the core (site-identity.cjs). The hand-made
// 30-entry suffix list that used to be here merged every "*.co.il", "*.com.eg", "*.com.ar", "*.gov.in", "*.s3.amazonaws.com", "*.r2.dev" and "*.ngrok-free.app" host into one site.
const { siteOfHost, hostnameOf } = require('./site-identity.cjs');
const defaultSiteOf = url => siteOfHost(hostnameOf(url));
const originOf = value => { try { const u = new URL(value); return /^(?:https?|wss?):$/.test(u.protocol) ? u.origin : ''; } catch { return ''; } };
const noHash = url => { try { const u = new URL(url); u.hash = ''; return u.href; } catch { return String(url); } };
const endpointKey = (method, url) => { try { const u = new URL(url); return String(method).toUpperCase() + ' ' + u.origin + u.pathname; } catch { return String(method).toUpperCase() + ' ' + url; } };
// R101 ENGINE8c: the key of the PERSON'S NO (watch.blocked / the run's personNo). The same place written another way must find the same record: host case and default port (u.origin already does both),
// percent-encoded unreserved letters and %2F, dot segments, empty segments (//), one trailing slash. METHOD stays in the key. The QUERY and the fragment stay OUT of the key (as they always were: a retry may
// change its nonce / revision). Two different paths (/sync, /sync2; /a/b, /a) stay different. Path CASE is not folded. endpointKey above is kept as is for the RELEASE side (probation endpoints, audit rows):
// widening what counts as "released" would loosen; widening what counts as "refused" only holds more.
const noKey = (method, url) => {
  const m = String(method).toUpperCase();
  try {
    const u = new URL(url), out = [];
    for (const seg of u.pathname.replace(/%([0-9a-fA-F]{2})/g, (all, h) => { const c = String.fromCharCode(parseInt(h, 16)); return /[A-Za-z0-9\-._~/]/.test(c) ? c : '%' + h.toUpperCase(); }).split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { out.pop(); continue; }
      out.push(seg);
    }
    return m + ' ' + u.origin + '/' + out.join('/');
  } catch { return m + ' ' + url; }
};

// ---- R101 SYNCFIX: why this file cancelled a request, and what that says about its ENDPOINT --------------------------------------------------------
// The P3 record (watch.blocked) makes every later request to an endpoint (METHOD + origin + path) vanish BEFORE it is classified, until the run ends. That is right when the cancel was a decision
// on facts about the data or the destination ('facts': the engine / classifier held it because of a secret, private or foreign text, a refused destination) or the person answered no ('person').
// It is wrong when the cancel says nothing about the endpoint ('none': a trial window that timed out or was undone, a request swept at the end of a hold, a resolver drop with no verdict): a web
// application that retries its own background calls (a document editor's sync) then lost all of them for the rest of the task after ONE cancel. 'unknown' (a reason this file does not know) is kept as before.
const TRIAL_TIMEOUT_REASONS = new Set(['ttl', 'hold_expired', 'arm_timeout', 'tool_timeout']);
const TRIAL_FACTS_REASONS = new Set(['blocked', 'envelope_mismatch']);
const TRIAL_PERSON_REASONS = new Set(['denied']);
const TRIAL_UNDONE_REASONS = new Set(['stopped_before_click', 'refused', 'not_dispatched', 'press_refused', 'tool_threw', 'facts_unavailable', 'stopped', 'host_abort', 'not_held', 'approval_stale', 'clearance_stale', 'ledger', 'host_refused', 'signal', 'stop', 'dispose', 'tab_closed', 'renderer_crashed', 'devtools_opened', 'debugger_detached', 'network_blocked', 'page_going']);
/** {who, kind} of a held request of a TRIAL that is cancelled because the trial was dropped with `reason` (core reasons: quarantine/trial.ts dropAndMap; host reasons: dropSync callers). */
function whyOfTrialDrop(reason) {
  const r = String(reason || '');
  if (TRIAL_TIMEOUT_REASONS.has(r)) return { who: 'trial_timeout', kind: 'none' };
  if (TRIAL_FACTS_REASONS.has(r)) return { who: 'facts_drop', kind: 'facts' };
  if (TRIAL_PERSON_REASONS.has(r)) return { who: 'person_no', kind: 'person' };
  if (TRIAL_UNDONE_REASONS.has(r)) return { who: 'trial_hold', kind: 'none' };
  return { who: 'trial_hold', kind: 'unknown' };
}
/** {who, kind} of a sentinel hold that was dropped: `reason` is the hold's reason, `why` how it ended ('resolver' = the resolver answered 'drop'; 'unanswered' = it answered "no verdict"; 'ttl' / 'resolver_error' / 'abort:*' / 'unwatch'). */
function whyOfResolverDrop(reason, why) {
  const r = String(reason || '');
  if (why === 'resolver') {
    if (/^qblock:/.test(r) || r === 'effect_late_block') return { who: 'facts_drop', kind: 'facts' }; // the engine / the classifier decided on facts, nobody was asked
    return { who: 'person_no', kind: 'person' };                                                      // the person was asked and said no
  }
  if (why === 'facts_request') return { who: 'facts_drop', kind: 'request' };                          // R101 ENGINE7a: the core dropped THIS request on its own facts: no record, the next one is decided afresh
  return { who: 'resolver_drop', kind: 'none' };
}
const labelOf = value => String(value == null || value === '' ? '-' : value).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64) || '-';
/** QA only (ACIRA_QA_RUN=1): ONE line per cancel, never a path, a query or a body. */
function cancelLine(who, siteOf, info, pageSite) {
  let site = ''; try { site = siteOf(info.url); } catch { site = ''; }
  return '[acira-cancel] who=' + labelOf(who) + ' site=' + labelOf(site) + ' page=' + labelOf(pageSite) + ' type=' + labelOf(info.resourceType || 'other') + ' method=' + labelOf(String(info.method || 'GET').toUpperCase());
}

// ---- request description --------------------------------------------------------------------------------------------------------------------
/** Bytes, digest and an opaque marker of an upload body, from Electron's details.uploadData ({bytes} | {file} | {blobUUID}). */
function describeUpload(details, o) {
  const ups = Array.isArray(details.uploadData) ? details.uploadData : [];
  const hash = crypto.createHash('sha256');
  const parts = [], chunks = [];
  let bytes = 0, opaque = false, blobs = [];
  // Blob and file parts cannot be read at the hold point: they contribute a stable reference marker, so the digest still differs per body.
  for (const u of ups) {
    if (u && u.bytes) { bytes += u.bytes.length; hash.update(u.bytes); chunks.push(u.bytes); parts.push('bytes'); }
    else if (u && u.blobUUID) { opaque = true; blobs.push(u.blobUUID); parts.push('blob'); hash.update('\0blob:' + u.blobUUID); }
    else if (u && u.file) { opaque = true; parts.push('file'); hash.update('\0file:' + u.file); }
    else { opaque = true; parts.push('blob'); }
  }
  const headBuf = chunks.length ? Buffer.concat(chunks).subarray(0, o.bodyHeadBytes) : null;
  return { present: ups.length > 0, bytes, sha256: ups.length ? hash.digest('hex') : '', opaque, parts, blobs, headBuf, truncated: Boolean(headBuf && bytes > headBuf.length) };
}
function describe(details, via, armedAt, now, o) {
  const up = describeUpload(details, o);
  return {
    id: String(details.id), url: details.url, method: String(details.method || 'GET').toUpperCase(), resourceType: String(details.resourceType || 'other'),
    atMs: Math.max(0, now() - armedAt), arrivedAt: now(), attribution: via, webContentsId: Number.isInteger(details.webContentsId) && details.webContentsId > 0 ? details.webContentsId : undefined,
    initiatorOrigin: typeof details.initiatorOrigin === 'string' ? details.initiatorOrigin : undefined, referrer: typeof details.referrer === 'string' && details.referrer ? details.referrer : undefined,
    up,
  };
}
const toBody = (up, text) => up.present ? { bytes: up.bytes, sha256: up.sha256, ...(text !== undefined ? { text } : {}), ...(up.truncated ? { truncated: true } : {}), opaque: up.opaque, parts: up.parts } : undefined;

// ---- executable downloads ------------------------------------------------------------------------------------------------------------------
// The extension list of browser-services/download-engine.cjs `dangerous` (kept in step by test) plus .dll/.msp/.jse/.pyz and Unix packages.
// R101 land3 (the team decision): a file the AGENT started is held for the person's OK, from any site, when it is an installer / executable, a script, an archive (.zip .7z .rar .tar .gz ...),
// a disk image or a macro-capable document (.docm .xlsm .pptm ...), or a page / picture that carries script or a handler (R101 P3: .html .htm .xhtml .svg .mht, shortcuts .url .webloc .website). Every other type the agent started goes on without a question; one nobody on Acira's side started is dropped (gate.download).
const EXEC_EXT = /\.(?:exe|msi|msix|appx|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|scr|cpl|reg|lnk|url|sh|desktop|app|pkg|dmg|mpkg|command|tool|terminal|workflow|action|scpt|scptd|applescript|jar|hta|msc|pif|scf|wsh|chm|inf|application|appref-ms|library-ms|settingcontent-ms|searchconnector-ms|iso|img|vhd|vhdx|msp|appxbundle|msixbundle|ws|wsc|sct|diagcab|xll|jnlp|dll|ocx|sys|drv|apk|deb|rpm|run|bin|pyz|pyc|zip|7z|rar|tar|gz|tgz|bz2|xz|cab|docm|dotm|xlsm|xltm|xlam|pptm|potm|ppam|sldm|html|htm|xhtml|xht|shtml|svg|svgz|mht|mhtml|webloc|website|fileloc|inetloc|search-ms|slk|iqy|one)$/i;
const EXEC_MIME = /^(?:application\/(?:x-msdownload|x-msdos-program|x-dosexec|vnd\.microsoft\.portable-executable|x-msi|x-ms-installer|x-sh|x-csh|x-bat|x-powershell|x-javascript-exe|java-archive|x-java-archive|hta|x-apple-diskimage|x-iso9660-image|x-executable|x-elf|x-mach-binary|x-ms-shortcut|vnd\.android\.package-archive|x-debian-package|x-rpm|x-ms-application|x-msdownload)|text\/x-(?:shellscript|msdos-batch|powershell)|text\/html|application\/xhtml\+xml|image\/svg\+xml)(?:;|$)/i;
function filenameFromDisposition(disposition) {
  const text = String(disposition || '');
  const star = text.match(/filename\*\s*=\s*([^;]+)/i);
  if (star) { const raw = star[1].trim().replace(/^[^']*'[^']*'/, ''); try { return decodeURIComponent(raw.replace(/^"|"$/g, '')); } catch { return raw; } }
  const plain = text.match(/filename\s*=\s*("([^"]*)"|[^;]+)/i);
  return plain ? (plain[2] !== undefined ? plain[2] : plain[1]).trim() : '';
}
/** Windows ignores trailing dots and spaces; so does this: "setup.exe. " is an executable. */
const cleanName = name => String(name || '').replace(/[\s.​-‏‪-‮]+$/g, '').split(/[\\/]/).pop();
function classifyDownload({ url, filename, mime, disposition }) {
  const names = [cleanName(filename), cleanName(filenameFromDisposition(disposition))];
  try { names.push(cleanName(decodeURIComponent(new URL(url).pathname))); } catch { /* not a URL */ }
  const byName = names.some(n => n && EXEC_EXT.test(n));
  const byMime = EXEC_MIME.test(String(mime || '').trim());
  return { executable: byName || byMime, byName, byMime, filename: names.find(Boolean) || '' };
}

/** R101 CARD22 (QA builds only, ACIRA_QA_RUN=1): one line per CANCELLED network request naming the component that cancelled it (who = trial_hold | p3_drop | resolver_drop | sentinel | other), with the registrable domain (last two labels) and the resource type only. */
function qaCancel(who, url, type, why) {
  if (process.env.ACIRA_QA_RUN !== '1') return;
  try { const host = new URL(String(url)).hostname.split('.').slice(-2).join('.'); console.log(`[acira-cancel] who=${who} host=${host} type=${type || 'other'}${why ? ` why=${String(why).replace(/[^a-z0-9_:.-]/gi, '').slice(0, 30)}` : ''}`); } catch { /* QA line only */ }
}
/** A promise that gives up after ms (rejects with {code:'timeout'}); the underlying work is not cancelled. */
function boundedP(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(label + ' timed out after ' + ms + ' ms'), { code: 'timeout' })), ms); timer.unref?.(); });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

// ---- WP-B's StorageDiff -> the contract's TrialStorageDiff (packages/agent-core/src/contracts.ts) -----------------------------------------------
const originOfKey = key => { const text = String(key || ''); const at = text.indexOf('^'); return at >= 0 ? text.slice(0, at) : text; };
/** Passes a diff that already has the contract's shape; maps trial-state.cjs `diff()` otherwise. Values never travel: only sizes (and the key names the engine needs). */
function mapStorageDiff(d) {
  const empty = { cookies: [], domStorage: [], indexedDb: [], cacheStorage: [], opfs: [], serviceWorkers: [], historyEntriesAdded: 0 };
  if (!d || typeof d !== 'object') return empty;
  if (Array.isArray(d.cookies) && Array.isArray(d.domStorage)) return { ...empty, ...d };
  const out = { ...empty };
  const c = d.cookies || {};
  for (const x of c.added || []) out.cookies.push({ domain: x.domain, name: x.name, path: x.path, op: 'set', partitioned: Boolean(x.partitioned), valueBytes: x.bytes || 0 });
  for (const x of c.changed || []) out.cookies.push({ domain: x.domain, name: x.name, path: x.path, op: 'overwrite', partitioned: Boolean(x.partitioned), valueBytes: x.bytes || 0 });
  for (const x of c.removed || []) out.cookies.push({ domain: x.domain, name: x.name, path: x.path, op: 'delete', partitioned: Boolean(x.partitioned), valueBytes: x.bytes || 0 });
  for (const area of (d.dom && d.dom.areas) || []) {
    const origin = originOfKey(area.storageKey), kind = area.local ? 'local' : 'session';
    for (const x of area.added || []) out.domStorage.push({ origin, kind, key: x.key, op: 'set', valueBytes: x.bytes || 0 });
    for (const x of area.changed || []) out.domStorage.push({ origin, kind, key: x.key, op: 'update', valueBytes: x.bytes || 0 });
    for (const x of area.removed || []) out.domStorage.push({ origin, kind, key: x.key, op: 'remove', valueBytes: x.bytes || 0 });
  }
  const idb = d.idb || {};
  for (const x of idb.newDatabases || []) out.indexedDb.push({ origin: originOfKey(x.storageKey), database: x.name, created: true });
  for (const x of idb.newStores || []) out.indexedDb.push({ origin: originOfKey(x.storageKey), database: x.db, objectStore: x.store, created: true });
  for (const x of idb.modifiedStores || []) out.indexedDb.push({ origin: originOfKey(x.storageKey), database: x.db, objectStore: x.store, created: false });
  const caches = d.caches || {};
  for (const x of caches.newCaches || []) out.cacheStorage.push({ origin: originOfKey(x.storageKey), cacheName: x.name, created: true });
  for (const x of caches.modifiedCaches || []) out.cacheStorage.push({ origin: originOfKey(x.storageKey), cacheName: x.name, created: false });
  const opfs = d.opfs || {};
  for (const x of opfs.added || []) out.opfs.push({ origin: String(x).split(':').slice(0, 3).join(':'), created: true });
  for (const x of opfs.modified || []) out.opfs.push({ origin: String(x).split(':').slice(0, 3).join(':'), created: false });
  for (const x of (d.serviceWorkers && d.serviceWorkers.registered) || []) out.serviceWorkers.push({ scopeUrl: x.scope || x.scopeUrl, ...(x.scriptUrl ? { scriptUrl: x.scriptUrl } : {}), op: 'register', firstParty: x.firstParty !== false });
  out.historyEntriesAdded = (d.history && d.history.entriesAdded) || 0;
  const usage = (d.usage && d.usage.perOrigin) || {};
  let delta = 0, any = false;
  for (const o of Object.values(usage)) for (const v of Object.values((o && o.delta) || {})) { delta += Number(v) || 0; any = true; }
  if (any) out.usageDeltaBytes = delta;
  return out;
}

// ---- the trial ------------------------------------------------------------------------------------------------------------------------------
function urlPathOf(u) { try { return new URL(u).pathname; } catch { return ''; } }
class Trial {
  constructor(host, hub, ctx) {
    this.host = host; this.hub = hub; Object.assign(this, ctx);
    this.state = 'armed'; this.ledger = new Map(); this.seq = 0;
    this.attempts = []; this.aborts = new Set(); this.timers = new Set(); this.offs = [];
    this.armedAt = host.now(); this.clickAt = 0; this.lastHoldAt = 0; this.settledAt = 0; this.quiet = false;
    this.dropPromise = null; this.aborted = null; this.unmatched = 0; this.pageLessHeld = 0; this.siblingsHeld = 0; this.siblingWindow = true;
    this.deadline = this.armedAt + Math.min(host.opts.maxHoldMs, ctx.ttlMs || host.opts.ttlMs);
    this.maxDeadline = this.armedAt + host.opts.maxHoldMs;
    this.siblingWindowUsed = false; this.unattributedAtArm = 0; this.settlers = new Set();
    this.handle = this.makeHandle();
  }
  get live() { return this.state === 'armed' || this.state === 'held'; }
  /** Between the synchronous cancel of a drop and the end of the storage revert (the revert reloads the page, so navigations and reads must still pass). */
  get draining() { return this.state === 'dropping'; }
  /** Called from the pipeline participant: park the request, record it. Returns the promise the pipeline waits on. */
  park(details, via) {
    const rec = describe(details, via, this.armedAt, this.host.now, this.host.opts);
    rec.key = rec.id + ':' + (++this.seq);
    rec.preTrial = false;
    rec.state = 'held'; rec.trial = this;
    this.ledger.set(rec.key, rec);
    this.lastHoldAt = this.host.now();
    if (via === 'page_less') this.pageLessHeld++;
    if (via === 'sibling') this.siblingsHeld++;
    if (via === 'tab' && typeof details.initiatorOrigin === 'string' && details.initiatorOrigin !== 'null') this.origins.add(details.initiatorOrigin);
    this.hub.notifyHeld(this, rec);
    return new Promise(resolve => { rec.resolve = resolve; });
  }
  heldEntries() { return [...this.ledger.values()].filter(r => r.state === 'held'); }
  /** After the window: siblings' harmless reads go out, everything else stays with the trial. */
  endSiblingWindow() {
    if (!this.siblingWindow) return;
    this.siblingWindow = false;
    for (const r of this.heldEntries()) {
      if (r.attribution !== 'sibling') continue;
      if (SAFE_METHODS.has(r.method) && !r.up.present) { r.state = 'released'; r.siblingAutoReleased = true; r.resolve({}); }
    }
  }
  /** SYNCHRONOUS compare-and-swap to 'dropping' + cancel of every parked callback, in this turn. Returns false when it lost the race (already releasing/released/dropping). */
  dropSync(reason, { explicit = false } = {}) {
    if (!this.live) return false;
    this.state = 'dropping'; this.dropReason = reason;
    const held = this.heldEntries();
    // E6: a held main-frame navigation is stopped BEFORE its callback is cancelled, so the old document stays (no error page, no history entry).
    if (held.some(r => r.resourceType === 'mainFrame' || r.resourceType === 'subFrame')) { try { if (!this.wc.isDestroyed()) this.wc.stop(); } catch { /* gone */ } }
    for (const r of held) { r.state = 'cancelled'; try { r.resolve({ cancel: true }); } catch { /* single shot */ } }
    const why = whyOfTrialDrop(reason);
    for (const r of held) this.hub.noteBlocked(this, r, why);
    this.cleanupTimers();
    for (const wake of [...this.settlers]) { try { wake(); } catch { /* ignore */ } } // settle() resolves (never rejects) when the trial is aborted meanwhile
    if (!explicit) { this.aborted = reason; for (const fn of [...this.aborts]) { try { fn(reason); } catch (error) { this.host.log('trial abort handler failed', error && error.message); } } }
    this.dropPromise = this.finishDrop(reason, held.length);
    return true;
  }
  async finishDrop(reason, cancelled) {
    let revert = 'none_needed', residue = [], ran = true;
    try {
      if (this.tState && typeof this.tState.revert === 'function') {
        // reload:true because the hold is disarmed (state 'dropping': navigations and reads pass the drain rule); bounded, because a wedged main frame (window.print()) answers nothing
        // A frame already known to be wedged cannot be reloaded (the reload would just wait out its 10 s cap): the revert then reports main_frame_wedged residue and says partial.
        const wedged = Array.isArray(this.stateGaps) && this.stateGaps.includes('main_frame_wedged');
        const out = await boundedP(this.tState.revert({ reload: !wedged }), this.host.opts.revertTimeoutMs, 'revert');
        revert = out && out.status ? out.status : 'partial'; residue = Array.isArray(out && out.residue) ? out.residue : [];
      }
    } catch (error) { ran = false; revert = 'partial'; residue = [error && error.code === 'timeout' ? 'revert_timeout' : 'revert_failed']; this.host.log('trial revert failed', error && error.message); }
    this.state = 'dropped';
    await this.finish({ removeJournal: ran }); // a revert that threw leaves the journal for recoverTrials at the next start
    return { cancelled, revert, residue };
  }
  cleanupTimers() { for (const t of this.timers) clearTimeout(t); this.timers.clear(); }
  async finish({ removeJournal = true } = {}) {
    this.cleanupTimers();
    for (const off of this.offs.splice(0)) { try { off(); } catch { /* gone */ } }
    this.hub.removeTrial(this);
    try { if (this.tState && typeof this.tState.dispose === 'function') await boundedP(this.tState.dispose(), this.host.opts.disposeTimeoutMs, 'dispose'); } catch { /* ignore */ }
    try { if (this.lease) this.lease.release(); } catch { /* gone */ }
    try { if (this.journalHandle && typeof this.journalHandle.close === 'function') await this.journalHandle.close({ remove: removeJournal }); } catch { /* ignore */ }
  }
  extend(ms) {
    if (this.state !== 'held' || !Number.isFinite(ms) || ms <= 0) return false;
    const now = this.host.now();
    if (now >= this.maxDeadline) return false;
    this.deadline = Math.min(this.maxDeadline, Math.max(this.deadline, now + ms)); this.armTtl();
    return true;
  }
  armTtl() {
    if (this.ttlTimer) { clearTimeout(this.ttlTimer); this.timers.delete(this.ttlTimer); }
    const t = setTimeout(() => this.dropSync('ttl'), Math.max(0, this.deadline - this.host.now())); t.unref?.();
    this.ttlTimer = t; this.timers.add(t);
  }
  coverage() {
    const gaps = [];
    const detached = this.aborted === 'debugger_detached' || this.aborted === 'devtools_opened';
    if (this.aborted) gaps.push('aborted_' + this.aborted);
    if (this.hub.unattributed > this.unattributedAtArm) gaps.push('page_less_unattributed');
    const ch = this.hub.channelSummary(this.tabId);
    const http = (this.aborted && this.aborted !== 'ttl') || this.hub.pipeline.networkStatus().blocked ? 'partial' : 'full';
    // What no Electron hook can hold or see (measured in the spike, E10/E16): said every time, so the engine never auto-allows over a blind spot it did not read.
    gaps.push('open_socket_frames_unholdable', 'webtransport_unobservable', 'rtc_datachannel_unobservable', 'reporting_nel_preconfigured', 'preconnect_unverified');
    // Measured: only Blink's dnsPrefetchingEnabled=false (main.cjs appends it for every renderer) stops <link rel=dns-prefetch> lookups; the response header alone does not.
    if (!this.host.dnsPrefetchOff()) gaps.push('dns_prefetch_not_holdable');
    if (ch === 'unknown') { const pre = this.hub.watchOfTab(this.tabId); const why = pre && pre.preexisting && pre.preexisting.reasons ? pre.preexisting.reasons.slice(0, 3).join('+') : (pre && !pre.preexisting ? 'pending' : 'no_watch'); gaps.push('channels_unresolved:' + String(why).replace(/[^A-Za-z0-9_:.+-]/g, '').slice(0, 60)); }
    if (this.diffTimedOut) gaps.push('storage_diff_timed_out');
    if (this.stateGaps) for (const g of this.stateGaps) if (!gaps.includes(g)) gaps.push(g);
    if (this.hub.host.opts.dnsHeader === false) gaps.push('dns_prefetch_header_off');
    return { http, preexisting_channels: ch, siblings: this.siblingsHeld > 0 || this.siblingWindowUsed ? 'held' : 'none', page_less: this.pageLessHeld > 0 ? 'by_origin' : 'attributed', rtc_blocked: this.rtcBlocked, detached, gaps };
  }
  makeHandle() {
    const trial = this, host = this.host;
    return {
      trialId: trial.trialId,
      state: () => trial.state,
      mark: kind => { if (kind === 'click' && !trial.clickAt) trial.clickAt = host.now(); },
      settle({ quietMs = 500, minMs = 800, capMs = 3000 } = {}) {
        trial.siblingWindowUsed = true;
        return new Promise(resolve => {
          const started = host.now(); let timer = null, done = false;
          const wake = () => finish(false);
          trial.settlers.add(wake);
          const finish = quiet => {
            if (done) return; done = true; trial.settlers.delete(wake);
            if (timer) { clearTimeout(timer); trial.timers.delete(timer); }
            trial.quiet = quiet; trial.settledAt = host.now(); trial.windowMs = trial.settledAt - trial.armedAt;
            trial.endSiblingWindow();
            if (trial.state === 'armed') { trial.state = 'held'; trial.armTtl(); }
            resolve();
          };
          const tick = () => {
            if (!trial.live) { finish(false); return; }
            const now = host.now(), last = Math.max(trial.lastHoldAt, trial.armedAt);
            const sinceArm = now - trial.armedAt, quiet = now - last >= quietMs && sinceArm >= minMs;
            if (quiet) { finish(true); return; }
            if (now - started >= capMs) { finish(false); return; }
            const wait = Math.max(10, Math.min(quietMs - (now - last), minMs - sinceArm, capMs - (now - started)) + 2);
            timer = setTimeout(tick, wait); trial.timers.add(timer); timer.unref?.();
          };
          tick();
        });
      },
      async facts() { return trial.buildFacts(); },
      release(envelope) { return trial.release(envelope); },
      drop(reason) {
        if (trial.dropPromise) return trial.dropPromise;
        if (!trial.live) return Promise.reject(Object.assign(new Error('trial already ' + trial.state), { code: 'trial_' + trial.state }));
        trial.dropSync(String(reason || 'drop'), { explicit: true });
        return trial.dropPromise;
      },
      extendHold: ms => trial.extend(ms),
      onAbort(fn) { trial.aborts.add(fn); return () => trial.aborts.delete(fn); },
      // WP-C (latency): synchronous, no CDP. The runner stops waiting for the click tool the moment a navigation is parked (its CDP waits hang behind it).
      heldSummary() {
        let held = 0, navigation = false;
        for (const r of trial.ledger.values()) if (r.state === 'held') { held++; if (r.resourceType === 'mainFrame' || r.resourceType === 'subFrame') navigation = true; }
        return { held, navigation };
      },
      // WP-C (latency): the event-driven end of an approved click whose main-frame navigation was released: the new document committed
      // (did-navigate / did-fail-load) and reached DOMContentLoaded (dom-ready) or stopped loading, then `quietMs` without a new main-frame
      // navigation starting. Call it in the SAME turn as release() so no event is missed. capMs is only a safety net, never the normal end.
      settleAfterRelease({ quietMs = 150, capMs = 8000 } = {}) {
        const wc = trial.wc;
        const navReleased = [...trial.ledger.values()].some(r => r.state === 'released' && r.resourceType === 'mainFrame');
        if (!navReleased || !wc || wc.isDestroyed()) return Promise.resolve({ navigated: false, loaded: false });
        return new Promise(resolve => {
          let committed = false, loaded = false, failed = false, quietTimer = null, done = false;
          const off = [];
          const on = (ev, fn) => { wc.on(ev, fn); off.push(() => { try { wc.removeListener(ev, fn); } catch { /* destroyed */ } }); };
          const finish = () => {
            if (done) return; done = true;
            clearTimeout(cap); if (quietTimer) clearTimeout(quietTimer);
            for (const f of off) f();
            let url; try { url = wc.isDestroyed() ? undefined : wc.getURL(); } catch { /* gone */ }
            resolve({ navigated: committed && !failed, loaded, ...(failed ? { failed: true } : {}), ...(url ? { url } : {}) });
          };
          const arm = () => { if (quietTimer) clearTimeout(quietTimer); quietTimer = setTimeout(finish, quietMs); };
          on('did-navigate', () => { committed = true; });
          on('did-fail-load', (_e, _code, _desc, _url, isMainFrame) => { if (isMainFrame !== false) { failed = true; committed = true; loaded = true; arm(); } });
          on('dom-ready', () => { if (committed) { loaded = true; arm(); } });
          on('did-stop-loading', () => { if (committed) { loaded = true; arm(); } });
          on('did-start-navigation', (_e, _url, inPlace, isMainFrame) => { if (isMainFrame && !inPlace && quietTimer) { clearTimeout(quietTimer); quietTimer = null; loaded = false; } });
          on('destroyed', finish);
          const cap = setTimeout(finish, capMs); cap.unref?.();
        });
      },
    };
  }
  release(envelope) {
    if (this.state !== 'held') throw Object.assign(new Error('trial is ' + this.state + ', not held'), { code: 'trial_not_held', state: this.state });
    const wanted = Array.isArray(envelope && envelope.requests) ? envelope.requests : null;
    // From here to the last resolve() nothing yields: no other code can flip the state in between.
    this.state = 'releasing';
    // WP-B: the journal learns "released" in this same synchronous turn, BEFORE the first callback is resolved (1.4 ms measured). A crash after the approval must not roll approved effects back.
    try { if (this.tState && typeof this.tState.markReleasedSync === 'function') this.tState.markReleasedSync(); } catch (error) { this.releaseMarkFailed = true; this.host.log('journal release mark failed', error && error.message); }
    const used = new Set();
    let released = 0, gone = 0, unmatched = 0;
    const entries = [...this.ledger.values()];
    const sites = new Set(Array.isArray(envelope && envelope.destSites) ? envelope.destSites : []);
    for (const r of entries) {
      if (r.state === 'gone') { gone++; continue; }
      if (r.state !== 'held') continue;
      let match = true;
      if (wanted) {
        const at = wanted.findIndex((w, i) => !used.has(i) && String(w.method).toUpperCase() === r.method && w.url === r.url && (w.bodySha256 || '') === (r.up.present ? r.up.sha256 : ''));
        if (at >= 0) used.add(at); else match = false;
      }
      if (match) { r.state = 'released'; released++; sites.add(this.host.siteOf(r.url)); r.resolve({}); }
      else { r.state = 'cancelled'; unmatched++; r.resolve({ cancel: true }); this.hub.noteBlocked(this, r, { who: 'trial_hold', kind: 'none' }); } // swept at the end of the hold: nobody judged THIS request
    }
    if (unmatched) { try { if (!this.wc.isDestroyed() && entries.some(r => r.state === 'cancelled' && (r.resourceType === 'mainFrame' || r.resourceType === 'subFrame'))) this.wc.stop(); } catch { /* gone */ } }
    this.state = 'released';
    this.unmatched = unmatched;
    this.cleanupTimers();
    this.hub.afterRelease(this, sites, entries.filter(r => r.state === 'released'));
    // Local state: nothing to revert after an allowed trial; the journal is closed and the handlers detached.
    Promise.resolve().then(() => this.finish()).catch(() => {});
    return { released, gone, ...(unmatched ? { unmatched } : {}) };
  }
  async buildFacts() {
    // A claim-time channel query still running (an attached tab claimed a moment ago) is given a short while to finish: the answer decides whether an inert click can be allowed.
    const watch = this.hub.watchOfTab(this.tabId);
    if (watch && !watch.docLoadSeen && watch.resolving && (watch.resolveRunning || !watch.preexisting)) { try { await boundedP(watch.resolving, this.host.opts.channelWaitMs, 'channel resolve'); } catch { /* unknown stays unknown */ } }
    const requests = [];
    for (const r of this.ledger.values()) {
      let text;
      if (r.up.headBuf) { try { text = r.up.headBuf.toString('utf8'); } catch { /* binary */ } }
      let opaque = r.up.opaque;
      // Blob bodies (new Blob / FormData with files) are readable from the session after the hold: best effort, for the normaliser only.
      if (r.up.blobs.length && r.up.blobText === undefined) {
        try {
          const parts = [];
          for (const id of r.up.blobs) parts.push(await this.session.getBlobData(id));
          const all = Buffer.concat(parts);
          r.up.bytes += all.length; r.up.blobText = all.subarray(0, this.host.opts.bodyReadBytes).toString('utf8');
          opaque = r.up.parts.includes('file'); r.up.opaque = opaque;
        } catch { r.up.blobText = ''; /* blob gone: stays opaque */ }
      }
      requests.push({
        id: r.id, url: r.url, method: r.method, resourceType: r.resourceType, atMs: r.atMs, attribution: r.attribution,
        ...(r.webContentsId ? { webContentsId: r.webContentsId } : {}), ...(r.initiatorOrigin ? { initiatorOrigin: r.initiatorOrigin } : {}), ...(r.referrer ? { referrer: r.referrer } : {}),
        ...(r.preTrial ? { preTrial: true } : {}),
        state: r.state === 'gone' ? 'aborted_by_page' : r.state, ...(r.up.present ? { body: toBody({ ...r.up, opaque }, r.up.blobText !== undefined && text === undefined ? r.up.blobText : text) } : {}),
      });
    }
    let storage = { cookies: [], domStorage: [], indexedDb: [], cacheStorage: [], opfs: [], serviceWorkers: [], historyEntriesAdded: 0 };
    // Spike E6b: while a main-frame navigation is held, CDP Runtime/DOM/DOMStorage hang on the old document, so the storage diff is bounded; a timeout is reported as a coverage gap.
    try {
      if (this.tState && typeof this.tState.diff === 'function') {
        let timer; const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), this.host.opts.diffTimeoutMs); timer.unref?.(); });
        const diff = await Promise.race([Promise.resolve(this.tState.diff()), timeout]); clearTimeout(timer);
        if (diff) {
          storage = mapStorageDiff(diff);
          if (diff.fileChooser && diff.fileChooser.attempts > 0) this.attempts.push({ kind: 'file_chooser', at: this.host.now(), denied: true });
          if (diff.clipboard && diff.clipboard.changed) this.attempts.push({ kind: 'clipboard_write', at: this.host.now(), denied: false });
          // WP-B coverage ids become gaps ('state_<id>'; a wedged main frame is named plainly, `main_frame_wedged`); complete:false means some local state could not be read at
          // all, so 'empty' proves nothing: named as storage_incomplete + state_storage_unavailable (the id WP-D's F9 already matches).
          const gapsOf = Array.isArray(diff.coverage) ? diff.coverage.map(g => (/wedged/.test(String(g)) ? 'main_frame_wedged' : 'state_' + String(g))) : [];
          if (diff.complete === false) gapsOf.push('storage_incomplete', 'state_storage_unavailable');
          this.stateGaps = [...new Set(gapsOf)];
        } else this.diffTimedOut = true;
      }
      // The write-ahead journal is flushed before anyone can decide: a release (synchronous) never races an unflushed undo log.
      if (this.journalHandle && typeof this.journalHandle.fsync === 'function') await this.journalHandle.fsync();
    } catch (error) { this.host.log('trial storage diff failed', error && error.message); this.diffTimedOut = true; }
    let pageUrlAfter; try { pageUrlAfter = this.wc.isDestroyed() ? undefined : this.wc.getURL(); } catch { /* gone */ }
    const pending = this.heldEntries().length;
    const channels = this.hub.channelList(this.tabId, this.armedAt);
    return {
      trialId: this.trialId, tabId: this.tabId, armedAt: this.armedAt, pageUrl: this.pageUrl, ...(pageUrlAfter ? { pageUrlAfter } : {}), frameOrigins: [...this.frameOrigins],
      coverage: this.coverage(), window: { quiet_reached: this.quiet, elapsed_ms: (this.settledAt || this.host.now()) - this.armedAt, pending_at_end: pending, dialog: false },
      requests, storage, side: this.attempts.map(a => ({ ...a, atMs: a.at - this.armedAt })).map(({ at, ...rest }) => rest),
      ...(channels.length ? { channels } : {}),
    };
  }
}

// ---- per-session hub: ONE pipeline participant that serves every trial and every watched tab of the session -----------------------------------
class Hub {
  constructor(host, pipeline, session) {
    this.host = host; this.pipeline = pipeline; this.session = session;
    this.trials = new Set(); this.trialsByWc = new Map(); this.watches = new Map(); // wcId -> watch
    this.sentinelHolds = new Set(); this.navPending = new Map(); this.popupPending = new Map();
    this.unattributed = 0; this.famCache = new Map(); this.rtcSeen = new WeakSet();
    this.disposers = [];
    this.participant = details => this.onBefore(details);
    this.disposers.push(pipeline.useBefore(this.participant));
    this.disposers.push(pipeline.useHeaders(details => this.onHeaders(details)));
    this.observer = observeRequests(session, { phases: ['error', 'redirect'], notify: (phase, details) => { if (phase === 'redirect') this.onRedirect(details); else this.onError(details); } });
    this.disposers.push(() => this.observer.dispose());
  }
  get idle() { return !this.trials.size && !this.watches.size && !this.sentinelHolds.size && !this.navPending.size; }
  maybeDispose() { if (this.idle) this.host.disposeHub(this); }
  dispose() { for (const d of this.disposers.splice(0)) { try { d(); } catch { /* gone */ } } }

  // -- trial bookkeeping --
  addTrial(trial) { this.trials.add(trial); this.trialsByWc.set(trial.wcId, trial); trial.unattributedAtArm = this.unattributed; }
  removeTrial(trial) { this.trials.delete(trial); if (this.trialsByWc.get(trial.wcId) === trial) this.trialsByWc.delete(trial.wcId); this.maybeDispose(); }
  notifyHeld() { /* the settle loop polls lastHoldAt */ }
  /**
   * P3: what a block cancelled is dropped without asking if the page retries it for the rest of the run (navigations have their own gate).
   * R101 SYNCFIX: `why` ({who, kind}, see whyOfTrialDrop) says whether the cancel was a decision about the endpoint. A cancel that says nothing about it (kind 'none') is not remembered for a
   * request to the page's OWN site(s): the page's retry is classified afresh. To any other site the record is made as before (no new question can come from a retry).
   */
  noteBlocked(trial, rec, why) {
    const w = this.watches.get(trial.wcId);
    this.noteCancel(why.who, rec, { runId: trial.runId, tabId: trial.tabId }, w ? w.site : trial.site);
    if (w && rec.method && rec.resourceType !== 'mainFrame' && rec.resourceType !== 'subFrame') this.recordBlock(w, rec.method, rec.url, why);
  }
  recordBlock(watch, method, url, why) {
    if (!watch || !method) return;
    let site = ''; try { site = this.host.siteOf(url); } catch { site = ''; }
    const ownSite = Boolean(site) && (site === watch.site || watch.known.has(site));
    if (why.kind === 'none' && ownSite) return;
    if (why.kind === 'request') return; // R101 ENGINE7a: a per-request facts drop is never a record (see noteSentinelDrop)
    const brec = { at: this.host.now(), inputAt: watch.actionAt || 0, who: why.who, kind: why.kind === 'none' ? 'unknown' : why.kind };
    watch.blocked.set(noKey(method, url), brec);
    if (brec.kind === 'person' && watch.runId && typeof this.host.personNo === 'function') this.host.personNo(watch.runId).set(noKey(method, url), brec); // R101 ENGINE8c: the person's no holds for the RUN (every tab), not only this tab
  }
  /** R101 SYNCFIX: what every cancel of this file leaves behind: the QA line (ACIRA_QA_RUN=1 only) and the run's ONE row for that endpoint, with a count (the audit ring). Never throws. */
  noteCancel(who, info, ids, pageSite) {
    try {
      const host = this.host;
      if (process.env.ACIRA_QA_RUN === '1') console.log(cancelLine(who, host.siteOf, info, pageSite));
      host.dropRow(who, info, ids || {});
    } catch { /* bookkeeping only: a cancel never fails because of it */ }
  }
  afterRelease(trial, sites, released) {
    const w = this.watches.get(trial.wcId); if (!w) return;
    for (const s of sites) w.known.add(s);
    for (const r of released) { w.blocked.delete(noKey(r.method, r.url)); if (w.runId && typeof this.host.personNo === 'function') this.host.personNo(w.runId).delete(noKey(r.method, r.url)); } // a person let this endpoint out: an earlier block of it no longer applies
    try { if (!w.releasedShapes) w.releasedShapes = new Set(); for (const r of released) w.releasedShapes.add(shapeKeyOf(this.host, r.method, r.url, r.up)); } catch { /* bookkeeping only */ }
    w.probation = { until: this.host.now() + this.host.opts.probationMs, endpoints: new Set(released.map(r => endpointKey(r.method, r.url))), sites };
  }
  onError(details) {
    if (!details) return;
    // id AND url: ids of different request kinds (WebSocket handshakes, URL loaders) are not promised to share one counter.
    for (const trial of this.trials) for (const r of trial.ledger.values()) if (r.id === String(details.id) && r.state === 'held' && r.url === details.url) { r.state = 'gone'; }
  }

  // -- attribution --
  contentsOf(details) {
    const id = Number.isInteger(details.webContentsId) ? details.webContentsId : 0;
    if (!id) return null;
    return details.webContents || this.host.electron().webContents.fromId(id) || null;
  }
  rootOf(wc) {
    const cached = this.famCache.get(wc.id), now = this.host.now();
    if (cached && now - cached.at < 400) return cached.root;
    let root = null;
    try { const claim = this.host.api.claimOfContents(adoptedWindows.get(wc) || wc); root = claim ? claim.wc : null; } catch { root = null; }
    this.famCache.set(wc.id, { root, at: now }); if (this.famCache.size > 256) this.famCache.clear();
    return root;
  }
  attribute(details) {
    const wcId = Number.isInteger(details.webContentsId) && details.webContentsId > 0 ? details.webContentsId : 0;
    if (wcId) {
      const direct = this.trialsByWc.get(wcId); if (direct && (direct.live || direct.draining)) return { trial: direct, via: 'tab' };
      const watch = this.watches.get(wcId); if (watch && !this.liveTrialFor(watch)) return { watch, via: 'tab' };
      const wc = this.contentsOf(details); if (!wc) return null;
      const root = this.rootOf(wc);
      if (root) {
        // A popup of an agent tab gets the same WebRTC policy as the tab, before its first script runs (its first request is this one).
        if (!this.rtcSeen.has(wc)) { this.rtcSeen.add(wc); ensureRtcPolicy(wc); }
        const tr = this.trialsByWc.get(root.id); if (tr && (tr.live || tr.draining)) return { trial: tr, via: 'popup' };
        const w = this.watches.get(root.id); if (w) return { watch: w, via: 'popup' };
      }
      for (const tr of this.trials) {
        if (!tr.live || !tr.siblingWindow || wc.session !== tr.session || wc === tr.wc) continue;
        if (!this.host.api.tabIdOfContents(wc)) continue;
        if (this.host.siteOf(wc.getURL()) === tr.site) return { trial: tr, via: 'sibling' };
      }
      return null;
    }
    const worker = swAttribution.attributeWorker(this, details, originOf); // a service worker has no tab in webRequest: every agent-held tab of its origin is a candidate (sw-attribution.cjs)
    if (worker) return worker;
    const io = typeof details.initiatorOrigin === 'string' && details.initiatorOrigin !== 'null' ? details.initiatorOrigin : originOf(details.referrer || '');
    if (io) {
      for (const tr of this.trials) if ((tr.live || tr.draining) && tr.origins.has(io)) return { trial: tr, via: 'page_less' };
      for (const w of this.watches.values()) if (w.origins.has(io)) return { watch: w, via: 'page_less' };
    }
    // SEARCH3: the browser's OWN fetch of a tab icon (own-requests.cjs: the fetching code announced the exact address and the tab whose page declared it; the request names no web contents, no initiator of any kind
    // (an opaque "null" is one) and no referrer) is judged as a request FROM that page (attributeOwn). A request nobody announced, or one that cannot be placed, stays nobody's and counts as a gap, exactly as before.
    if (!(details.webContentsId > 0) && details.method === 'GET' && details.resourceType === 'other' && !details.referrer && !(typeof details.initiatorOrigin === 'string' && details.initiatorOrigin !== '')) {
      let claim = null; try { claim = ownRequests.claimOf(details.url); } catch { /* counted */ }
      if (claim) { const att = this.attributeOwn(details, claim); if (att) return att; }
    }
    this.unattributed++;
    // SEARCH3 (QA trace only, test runs): which page-less request no agent-held tab could claim (method, kind, host, whether it names an initiator); never an address path or a body
    if (process.env.ACIRA_QA_RUN === '1') { try { console.log('[acira-effects] unattributed ' + details.method + ' ' + details.resourceType + ' host=' + new URL(details.url).hostname + ' init=' + (typeof details.initiatorOrigin === 'string' ? details.initiatorOrigin.replace(/^https?:\/\//, '') : '-') + ' wc=' + (details.webContentsId || 0) + ' claim=' + (() => { try { const c = ownRequests.claimOf(details.url); return c ? c.map((x) => x.tab).join('+') : '-'; } catch { return 'x'; } })() + ' held=' + [...this.watches.keys()].join('+') + ' t=' + Date.now()); } catch { /* trace only */ } }
    return null;
  }
  /**
   * SEARCH3: the placement of an announced browser fetch (own-requests.cjs `claim` = the declaring tabs' web contents ids, 0 = unknown). Judged as a request FROM the declaring tab's page (an icon on another site is
   * a cross-site request of that page), and by every other live trial / watched tab holding the address's origin as well (the stricter verdict wins). A declaring tab that is positively LIVE, on the origin its page had at the announcement, and not held by
   * the agent is a person's tab: `{pass}`, nothing of the agent's to judge (the ONLY pass). A declaring tab that is gone, destroyed, unreadable or no longer on that origin: null (a gap). An unknown declaring tab is placed only when EVERY agent-held tab is on the address's own origin. Anything else: null (a gap, as before).
   */
  attributeOwn(details, claim) {
    const origin = originOf(details.url);
    if (!origin) return null;
    const trials = new Set(), watches = new Set();
    let declared = false, unknown = false, sameOrigin = false, person = false;
    for (const c of claim) {
      const wcId = c.tab;
      if (!(wcId > 0)) { if (c.origin && c.origin === origin) sameOrigin = true; else unknown = true; continue; } // no tab id: the declaring page's own origin, when the browser said it, is the address's origin
      const a = this.attribute({ ...details, webContentsId: wcId }); // the declaring tab's page: the ordinary tab attribution (its trial, its watch, a popup of a held tab)
      // The page that declared the icon must still be the page that is there: judged by the tab's origin AT THE ANNOUNCEMENT. A tab that navigated to another origin since (the address may now be its own origin, "same-origin")
      // is not that page any more, and a tab that is gone (a popup that closed itself) cannot be asked at all: either way the request is nobody's and counts as a gap (null), exactly as before the registry existed.
      let wc = null; try { wc = (a && (a.trial || a.watch) && a.via === 'tab' ? (a.trial || a.watch).wc : null) || this.contentsOf({ webContentsId: wcId }); } catch { wc = null; }
      const now = swAttribution.liveOrigin(wc); // '' = gone, destroyed or unreadable
      if (!now || (c.origin && now !== c.origin)) return null;
      if (!a) { if (!c.origin) return null; person = true; continue; } // a LIVE tab on the declaring page's announced origin that the agent does not hold: a person's tab, nothing of the agent's to judge (the only pass; with no announced origin there is nothing to compare: a gap)
      declared = true;
      if (a.trial) trials.add(a.trial); else if (a.watch) watches.add(a.watch);
    }
    if (!declared && !unknown && !sameOrigin) return person ? { pass: true, via: 'tab' } : null;
    const same = swAttribution.tabsOfOrigin(this, origin);
    if (unknown) {
      const held = new Set(this.watches.keys());
      for (const tr of this.trials) if (tr.live || tr.draining) held.add(tr.wcId);
      const ids = new Set([...same.trials.map(tr => tr.wcId), ...same.watches.map(w => w.wcId)]);
      if (!held.size || [...held].some(id => !ids.has(id))) return null; // the page that declared it may be on any of the held tabs: cannot be placed
    }
    for (const tr of same.trials) trials.add(tr);
    for (const w of same.watches) watches.add(w);
    if (!trials.size && !watches.size) return null;
    return { ownSet: { trials: [...trials], watches: [...watches] }, via: declared ? 'tab' : 'page_less', own: true };
  }
  /** Judges a placed browser fetch (attributeOwn): the tabs without a live trial by their sentinel, every live trial parks it; any cancel wins. */
  decideOwn(attr, details) {
    const { trials, watches } = attr.ownSet, live = trials.filter(tr => !tr.draining), judges = watches.filter(w => !live.some(tr => tr.wcId === w.wcId));
    for (const tr of trials) if (tr.draining) { const w = this.watches.get(tr.wcId); if (w && !judges.includes(w)) judges.push(w); } // a drop reverts storage: a body-less read still goes through the tab's sentinel
    if (judges.length) { const out = swAttribution.judgeAll(this, judges, details, attr.via); if (out !== undefined) return out; }
    if (!live.length) return undefined;
    // the page chooses its icon addresses: a parked icon request is judged with the rest of the trial's ledger but never moves the trial's quiet clock (lastHoldAt), so a page that keeps naming icons cannot hold a trial open beyond its own time bound
    const parkQuiet = tr => { const before = tr.lastHoldAt, parked = tr.park(details, attr.via); if (typeof before === 'number') tr.lastHoldAt = before; return parked; };
    if (live.length === 1) return parkQuiet(live[0]);
    return Promise.all(live.map(parkQuiet)).then(all => (all.some(r => r && r.cancel) ? { cancel: true } : (all.find(r => r) || {})));
  }
  /** A redirect of a request: when it is an announced fetch of the browser (own-requests.cjs), its next address on the same origin is announced as well. */
  onRedirect(details) {
    if (!details || typeof details.redirectURL !== 'string') return;
    try {
      const announced = ownRequests.isOwnRequest(details.url), recorded = ownRequests.noteHop(details.url, details.redirectURL);
      if (process.env.ACIRA_QA_RUN === '1' && (announced || recorded)) console.log('[acira-effects] own-redirect announced=' + announced + ' recorded=' + recorded + ' from=' + new URL(details.url).origin + ' to=' + new URL(details.redirectURL).origin); // QA trace: origins only
    } catch { /* no registry: the hop counts as before */ }
  }
  liveTrialFor(watch) { const tr = this.trialsByWc.get(watch.wcId); return tr && tr.live ? tr : null; }

  // -- the participant (hot path) --
  onBefore(details) {
    if (!details || !WEB.test(details.url)) return undefined;
    if (!this.trials.size && !this.watches.size && !this.navPending.size && !this.popupPending.size) return undefined;
    const t0 = this.host.measure ? process.hrtime.bigint() : 0n;
    let out;
    try { out = this.decide(details); } catch (error) { this.host.log('trial participant failed', error && error.message); qaCancel('other', details.url, details.resourceType); out = { cancel: true }; }
    if (this.host.measure && (out === undefined)) { this.host.stats.passNs += Number(process.hrtime.bigint() - t0); this.host.stats.pass++; }
    return out;
  }
  decide(details) {
    // 1. A navigation the page started that is waiting for the gate (browser-host listenNavigation / popups): park until it answers.
    if ((details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') && this.navPending.size) {
      const wcId = Number.isInteger(details.webContentsId) ? details.webContentsId : 0;
      const key = wcId + '|' + noHash(details.url), pend = this.navPending.get(key);
      if (pend) {
        if (pend.onMethod && details.resourceType === 'mainFrame') { try { pend.onMethod(String(details.method || '')); } catch { /* the hold never depends on it */ } pend.onMethod = null; } // FIX28 (R8-02): the navigation's own main-frame request tells its method, once
        // WP-C fix (measured in trial-core-e2e-harness: a form POST left while the trial asked): a navigation started while a trial is armed on
        // this tab is part of that trial's observation. The trial governs it (parked, in facts(), released or dropped with the rest); the
        // navigation gate's own "yes" (the runtime sees the trial's in-flight op as the agent's action) must never release it on its own.
        const a = this.attribute(details);
        if (a && a.trial && !a.trial.draining) { this.navPending.delete(key); return a.trial.park(details, a.via); }
        return this.waitNav(pend, key, details);
      }
    }
    if (details.resourceType === 'mainFrame' && this.popupPending.size) {
      const pend = this.popupPending.get(noHash(details.url));
      if (pend && this.host.now() - pend.at < 8000) { this.popupPending.delete(noHash(details.url)); return this.waitNav(pend, null, details); }
    }
    const attr = this.attribute(details);
    if (!attr) return this.extensionEgress(details);
    if (attr.pass) return undefined; // a person's tab's own icon fetch: nothing of the agent's
    if (attr.ownSet) return this.decideOwn(attr, details); // SEARCH3: the browser's own fetch of an icon the agent-held page declared
    if (attr.worker && attr.also.length && attr.trial) { const other = swAttribution.judgeAll(this, attr.also, details, attr.via); if (other !== undefined) return other; } // the other tabs of that origin judge it before the trial parks it
    if (attr.trial) {
      if (!attr.trial.draining) return attr.trial.park(details, attr.via);
      // A drop is reverting storage: nothing that WRITES may leave from the old document (a late timer, a retry); navigations and plain reads pass, because the revert reloads the page.
      const method = String(details.method || 'GET').toUpperCase(), type = String(details.resourceType || 'other');
      if (type !== 'mainFrame' && type !== 'subFrame' && (!SAFE_METHODS.has(method) || (Array.isArray(details.uploadData) && details.uploadData.length > 0) || type === 'webSocket' || type === 'ping' || /^wss?:/i.test(details.url))) {
        attr.trial.lateCancelled = (attr.trial.lateCancelled || 0) + 1; this.noteBlocked(attr.trial, { method, url: details.url, resourceType: type }, { who: 'trial_revert', kind: 'none' });
        return { cancel: true };
      }
      const w = this.watches.get(attr.trial.wcId);
      return w ? this.sentinel(w, details, attr.via) : undefined;
    }
    if (attr.worker) return swAttribution.judgeAll(this, [attr.watch, ...attr.also], details, attr.via);
    return this.sentinel(attr.watch, details, attr.via);
  }
  /**
   * W-GAPS-C (5.5 / N9): a request from an EXTENSION (its service worker, background or offscreen page, or a content script's own fetch under the extension's origin) belongs to no tab, so it was never attributed and never looked at:
   * an extension could read what the agent typed on a page and post it from its background. Electron has no per-tab switch for extension content scripts (they are injected by Chromium's extension system for every tab of the
   * session), so the person's extensions keep working as they do; what is closed here is the exit. While an agent run has acted on a tab in the last EXTENSION_ACTING_MS, an extension-initiated request is judged
   * with the SAME classifier as that tab's own requests (a registered secret, a card number, text carried from another site, an exfiltration shape): a hit is held and goes to the resolver like any held request
   * of the tab; anything else passes untouched (an extension's ordinary sync and update traffic is never a question). Never during a run's silence, never for a tab the agent does not own.
   */
  isExtensionRequest(details) {
    const io = typeof details.initiatorOrigin === 'string' ? details.initiatorOrigin : '';
    if (/^chrome-extension:/i.test(io) || /^chrome-extension:/i.test(String(details.referrer || ''))) return true;
    const wc = this.contentsOf(details);
    if (!wc) return false;
    try { return /^chrome-extension:/i.test(wc.getURL()) || (typeof wc.getType === 'function' && ['backgroundPage', 'offscreen'].includes(wc.getType())); } catch { return false; }
  }
  extensionEgress(details) {
    const host = this.host;
    if (!this.watches.size || !this.isExtensionRequest(details)) return undefined;
    const now = host.now(), classify = host.classifier;
    if (typeof classify !== 'function') return undefined;
    const hasBody = Array.isArray(details.uploadData) && details.uploadData.length > 0;
    const type = String(details.resourceType || 'other'), method = String(details.method || 'GET').toUpperCase();
    // nothing that only reads a short address with no body can carry the typed text out; the classifier below also looks at addresses, so those over 120 characters are still judged
    if (!hasBody && SAFE_METHODS.has(method) && type !== 'webSocket' && details.url.length < 120) return undefined;
    for (const watch of this.watches.values()) {
      if (!(now - (watch.actionAt || 0) < EXTENSION_ACTING_MS)) continue;
      let reason = null, rec = null;
      try {
        rec = describe(details, 'page_less', watch.armedAt, host.now, host.opts);
        rec.tabId = watch.tabId; rec.runId = watch.runId; rec.site = host.siteOf(details.url); rec.known = false; rec.pageSite = watch.site; rec.extension = true;
        const r = classify({ ...publicView(rec), runId: watch.runId, tabId: watch.tabId, bodyHead: rec.up.headBuf });
        if (r && r.hold) reason = r.reason || 'classifier';
      } catch { reason = 'classifier_error'; }
      if (!reason || !rec) continue;
      host.sentinelEvent({ kind: 'extension_egress', reason, url: details.url, method, tabId: watch.tabId, runId: watch.runId });
      if (!(host.sentinelMode === 'enforce' && typeof host.resolver === 'function')) return undefined; // audit only: the event above is the record, and the extension's site is never "known" to the tab
      return this.sentinelHold(watch, details, rec, reason); // the same reason words as a page request: a "qblock:" rule is dropped by the resolver, any other goes to the person
    }
    return undefined;
  }
  waitNav(pend, key, details) {
    const wcId = Number.isInteger(details.webContentsId) ? details.webContentsId : 0;
    if (pend.verdict !== null) return pend.verdict === 'allow' ? (key && this.navPending.delete(key), undefined) : this.cancelNav(wcId, details, pend, key);
    return pend.promise.then(() => { if (pend.verdict === 'allow') { if (key) this.navPending.delete(key); return {}; } return this.cancelNav(wcId, details, pend, key); });
  }
  cancelNav(wcId, details, pend, key) {
    if (key) this.navPending.delete(key);
    try { const wc = this.host.electron().webContents.fromId(wcId); if (wc && !wc.isDestroyed()) wc.stop(); } catch { /* gone */ }
    if (pend.closePopup) { try { this.host.api.closeContents(this.host.electron().webContents.fromId(wcId)); } catch { /* gone */ } }
    qaCancel('other', details.url, details.resourceType || 'mainFrame', 'navigation_denied'); this.host.sentinelEvent({ kind: 'navigation_denied', url: details.url, tabId: pend.tabId, runId: pend.runId });
    return { cancel: true };
  }
  /** Page-initiated navigation waiting for the gate: decision is a promise of allow(true)/deny(false). */
  holdNavigation(wc, url, tabId, runId, decision, { popup = false, onMethod = null } = {}) {
    const key = noHash(url);
    const pend = { url, tabId, runId, at: this.host.now(), verdict: null, closePopup: popup, promise: null, onMethod };
    pend.promise = Promise.resolve(decision).then(v => { pend.verdict = v === false ? 'deny' : 'allow'; }, () => { pend.verdict = 'deny'; });
    if (popup) this.popupPending.set(key, pend); else this.navPending.set(wc.id + '|' + key, pend);
    const t = setTimeout(() => { if (popup) { if (this.popupPending.get(key) === pend) this.popupPending.delete(key); } else if (this.navPending.get(wc.id + '|' + key) === pend) this.navPending.delete(wc.id + '|' + key); if (pend.verdict === null) pend.verdict = 'deny'; this.maybeDispose(); }, this.host.opts.navHoldMs);
    t.unref?.();
    return pend;
  }

  // -- the sentinel (always on for a tab an agent run owns) --
  sentinel(watch, details, via) {
    const host = this.host, url = details.url, method = String(details.method || 'GET').toUpperCase();
    const site = host.siteOf(url), type = String(details.resourceType || 'other');
    const ws = type === 'webSocket' || /^wss?:/i.test(url);
    if (type === 'mainFrame') { watch.navReqAt = host.now(); try { const chain = watch.navChain || (watch.navChain = []); chain.push(url); if (chain.length > 12) chain.shift(); if ((method !== 'GET' && method !== 'HEAD') || (Array.isArray(details.uploadData) && details.uploadData.length > 0)) watch.navChainBody = true; } catch { /* bookkeeping only */ } if (via === 'tab' || via === 'popup') { watch.site = site; watch.known.add(site); } } // the new document counts as "seen from its first request" only once it COMMITS (did-navigate): a held navigation that is dropped leaves the old document, and its sockets, in place
    // P3: a request matching an envelope that was blocked earlier in this run is dropped without asking again (retry loops).
    // R101 SYNCFIX: a record made on FACTS for a request to the page's own registrable domain expires when the agent has put nothing into the tab since the record was made: the request is then
    // judged afresh like any other (clean: it passes and the record is gone; held again: dropped and the record renewed). Records of the person's "no" and of any other site stay for the run.
    let lifted = null;
    const runNo = watch.runId && typeof this.host.personNo === 'function' ? this.host.personNo(watch.runId) : null;
    if (watch.blocked.size || (runNo && runNo.size)) {
      const key = noKey(method, url), brec = watch.blocked.get(key) || (runNo && runNo.get(key));
      if (brec) {
        if (brec.kind === 'facts' && site && site === watch.site && !((watch.actionAt || 0) > brec.inputAt)) { watch.blocked.delete(key); lifted = brec; }
        else { this.noteCancel('sticky_drop', { method, url, resourceType: type }, { runId: watch.runId, tabId: watch.tabId }, watch.site); return { cancel: true }; }
      }
    }
    const hasBody = Array.isArray(details.uploadData) && details.uploadData.length > 0;
    if (ws) watch.sockets.push({ url, site, at: host.now(), sameSite: site === watch.site || watch.known.has(site), kind: 'websocket' });
    // R101 W-GAPS-A (gap N1): "known" is the page's OWN site(s) and the destinations the page committed to or that were released by an answer. A third party that was merely SEEN loading
    // something (one image, one script) is only `loaded`: it never skips the classifier except for the very same passive load again (a static type, GET, no query, a path shape seen
    // before). A body, a query, a new path shape or a non-static type to it is classified like any cross-site request, so a typed value or a registered secret riding in a short GET
    // to a tracker the page loaded earlier is seen. (The classifier only blocks on taint and exfil shapes: clean tracker traffic is not asked about.)
    const own = site === watch.site || watch.known.has(site);
    if (!watch.loaded) watch.loaded = new Map();
    const loadedShapes = own ? null : watch.loaded.get(site) || null;
    const known = own || Boolean(loadedShapes);
    const classify = host.classifier;
    // Fast path: the page's own site, no body, no classifier hit: untouched, no allocation. A destination seen loading takes it only for the same passive load again.
    // SEC-L2a2 (5a): a body-less GET to the page's own site whose address says it stores something (save, autosave, update, sync ...) within 20 s of the agent's input is judged, not waved through: a debounced autosave arrives after the guard's window
    const lateActs = method === 'GET' && watch.actionAt > 0 && host.now() - watch.actionAt < 20000 && /(?:^|[^a-z])(?:auto-?save|save|update|store|persist|sync|commit|publish|submit)(?:$|[^a-z])/.test(urlPathOf(url).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());
    const quiet = !lateActs && !hasBody && !ws && details.url.length < 512 && !(watch.probation && watch.probation.until > host.now() && !SAFE_METHODS.has(method));
    if (quiet && (own || (loadedShapes && STATIC_TYPES.has(type) && SAFE_METHODS.has(method) && url.indexOf('?') < 0 && url.length < 256 && loadedShapes.has(pathShapeOf(url))))) return undefined;
    const probation = watch.probation && watch.probation.until > host.now() ? watch.probation : null;
    let reason = null;
    const rec = describe(details, via, watch.armedAt, host.now, host.opts);
    rec.tabId = watch.tabId; rec.runId = watch.runId; rec.site = site; rec.known = known; rec.pageSite = watch.site; rec.docSeq = watch.docSeq; rec.navUrls = watch.navUrls; rec.docBody = watch.docBody;
    if (lifted) rec.lifted = lifted;
    let passed = false; // R101 CARD: the core says this is the page's own request to its own site right after a search typed / an item added to the basket: no probation hold
    let browserReport = false; // R101 CARD12: see below
    let ownPass = false; // R101 CARD2: the core judged it clean by every fact and the page's own script sent it for that search / basket action (another site of the same company): no "unseen cross-site" hold either
    if (classify) { try { const r = classify({ ...publicView(rec), runId: watch.runId, tabId: watch.tabId, bodyHead: rec.up.headBuf }); if (r && r.hold) reason = r.reason || 'classifier'; else if (r && r.pass === true) { passed = true; if (r.own === true) ownPass = true; if (r.report === true) browserReport = true; } } catch { reason = 'classifier_error'; } }
    // R101 CARD12: the browser's own CSP violation report (network-layer resource type cspReport, judged clean and read in full by the core): not the agent's egress and not a request of the page. It is
    // written to the sentinel record and returns BEFORE anything is remembered: its host is not marked seen / loaded and no probation endpoint is released, so a later request to the same host is judged as before.
    if (browserReport && !reason) { host.sentinelEvent({ kind: 'browser_report', url, method, resourceType: type, tabId: watch.tabId, runId: watch.runId, site, bytes: rec.up ? rec.up.bytes : 0 }); return undefined; }
    if (!reason && !known && !ownPass) {
      if (type === 'mainFrame') { watch.known.add(site); return undefined; } // covered by listenNavigation's navigation hold
      const unsafe = !SAFE_METHODS.has(method) || hasBody || ws;
      let wc = null; try { wc = watch.wc; } catch { /* gone */ }
      // Page-load grace: a real load in progress, or a load that just finished with no agent action since (an action makes everything after it the action's business).
      const loading = (wc && !wc.isDestroyed() && wc.isLoading()) || (host.now() - watch.loadEndedAt < host.opts.loadGraceMs && !(watch.actionAt > watch.loadEndedAt));
      // SEC-REAL-1 r4 (W-UX: every Wikipedia thumbnail after a search was a "Blocked: this action tried to send data" card): a passive GET the page
      // itself makes (image, style, font, media, script, a body-less fetch), with a short address that the classifier above did not flag (no
      // secret, no tainted text, no exfil shape), is the page loading, not the agent sending: let through, whenever it happens. A beacon that
      // carries data is still caught by the classifier, and every unsafe method, body or socket still holds.
      if (!unsafe && PASSIVE_TYPES.has(type) && details.url.length < 512) { void loading; rememberLoaded(watch, site, url); return undefined; }
      reason = unsafe ? 'unseen_cross_site_unsafe' : 'unseen_cross_site';
    }
    // R101 CARD3: the person already said yes to this very shape (endpoint + body shape) in this run: not a new endpoint
    if (!reason && probation && !passed && !SAFE_METHODS.has(method) && !probation.endpoints.has(endpointKey(method, url)) && !(watch.releasedShapes && watch.releasedShapes.has(shapeKeyOf(host, method, url, rec.up)))) reason = 'probation_new_endpoint';
    if (!reason) { if (own) watch.known.add(site); else rememberLoaded(watch, site, url); return undefined; }
    return this.sentinelHold(watch, details, rec, reason);
  }
  sentinelHold(watch, details, rec, reason) {
    const host = this.host;
    host.sentinelEvent({ kind: 'held', reason, url: details.url, method: rec.method, resourceType: rec.resourceType, tabId: watch.tabId, runId: watch.runId, site: rec.site, ...(this.workerCall ? { worker: true } : {}) });
    const enforce = host.sentinelMode === 'enforce' && typeof host.resolver === 'function';
    if (!enforce) { rememberLoaded(watch, rec.site, details.url); host.stats.auditOnly++; return undefined; }
    // Q-SEC: the moment a request of the agent's last ordinary click is held is the post anchor of that click's storage snapshot (see snapshotTab)
    try { if (host.onSentinelHold) host.onSentinelHold(watch.tabId); } catch (error) { host.log('snapshot anchor failed', error && error.message); }
    const hold = { rec, watch, reason, state: 'held', at: host.now() };
    this.sentinelHolds.add(hold);
    return new Promise(resolve => {
      let done = false;
      const finish = (verdict, why) => {
        if (done) return; done = true; hold.state = verdict === 'release' ? 'released' : 'cancelled';
        clearTimeout(timer); this.sentinelHolds.delete(hold);
        host.sentinelEvent({ kind: verdict === 'release' ? 'resolver_release' : 'resolver_drop', why, url: details.url, tabId: watch.tabId, runId: watch.runId });
        if (verdict === 'release') { watch.known.add(rec.site); try { (watch.releasedShapes || (watch.releasedShapes = new Set())).add(shapeKeyOf(host, rec.method, rec.url, rec.up)); } catch { /* bookkeeping only */ } resolve({}); }
        else { this.noteSentinelDrop(watch, rec, whyOfResolverDrop(reason, why)); resolve({ cancel: true }); }
        this.maybeDispose();
      };
      hold.finish = finish;
      const timer = setTimeout(() => finish('drop', 'ttl'), host.opts.sentinelTtlMs); timer.unref?.();
      let answer;
      try { answer = Promise.resolve(host.resolver({ ...publicView(rec), runId: watch.runId, tabId: watch.tabId, reason, site: rec.site, pageSite: watch.site, bodyHead: rec.up.headBuf })); } catch { answer = Promise.resolve('drop'); }
      // 'drop_unanswered' (R101 SYNCFIX): the question was never answered (timed out, the task ended, the approval went stale): a drop, but not a "no" about this endpoint
      // 'drop_facts' (R101 ENGINE7a): the core dropped THIS request on its own facts, nobody was asked: a decision about this request only, never the person's "no" (only that exact answer; anything else keeps the meaning above)
      answer.then(v => { const release = v === true || v === 'release' || (v && v.release === true); finish(release ? 'release' : 'drop', release ? 'resolver' : v === 'drop_unanswered' ? 'unanswered' : v === 'drop_facts' ? 'facts_request' : 'resolver'); }, () => finish('drop', 'resolver_error'));
    });
  }
  /** A sentinel hold was dropped: the QA line and the endpoint's row, and (when the drop says something about the endpoint, or the request goes to another site) the P3 record. A facts record that was being re-judged is renewed. */
  noteSentinelDrop(watch, rec, why) {
    this.noteCancel(why.who, rec, { runId: watch.runId, tabId: watch.tabId }, watch.site);
    // R101 ENGINE7a: a drop the core decided on this request's own facts ('request') leaves no record (the next request is decided on its own facts); a facts record that was being re-judged is still renewed (stricter wins)
    if (why.kind === 'request') { if (rec.lifted) this.recordBlock(watch, rec.method, rec.url, { who: rec.lifted.who, kind: rec.lifted.kind }); return; }
    this.recordBlock(watch, rec.method, rec.url, why.kind === 'none' && rec.lifted ? { who: rec.lifted.who, kind: rec.lifted.kind } : why);
  }
  abortRun(runId, reason) {
    for (const hold of [...this.sentinelHolds]) if (hold.watch.runId === runId) hold.finish('drop', 'abort:' + reason);
  }
  dropWatchHolds(watch, reason) { for (const hold of [...this.sentinelHolds]) if (hold.watch === watch) hold.finish('drop', reason); }

  /**
   * TRIALCOOKIE: tell every live trial of this session that a response carried Set-Cookie, and whether it answers a request THE TRIAL'S OWN TAB started during the trial
   * (a request in this trial's ledger: parked after arming, by the tab or its popup). Anything else (another tab, an in-flight request from before arming, a service worker, a
   * response without a tab) is foreign: the cookie it sets is never the step's own. Names and domains only; no value is read.
   */
  noteSetCookies(details, headers) {
    let lines = null;
    for (const [name, value] of Object.entries(headers)) if (name.toLowerCase() === 'set-cookie') { lines = Array.isArray(value) ? value : [value]; break; }
    if (!lines || !lines.length) return;
    let host = ''; try { host = new URL(details.url).hostname; } catch { /* no url */ }
    const wcId = Number.isInteger(details.webContentsId) ? details.webContentsId : 0;
    const wc = wcId ? this.contentsOf(details) : null;
    for (const tr of this.trials) {
      if (!tr.live || !tr.tState || typeof tr.tState.noteSetCookie !== 'function') continue;
      if (wc && wc.session !== tr.session) continue; // another profile's jar
      let own = false;
      if (wc) {
        const mine = wc === tr.wc || this.rootOf(wc) === tr.wc;
        if (mine) for (const r of tr.ledger.values()) if (r.id === String(details.id) && (!r.webContentsId || r.webContentsId === wcId)) { own = true; break; }
      }
      tr.tState.noteSetCookie({ own, host, url: details.url, setCookie: lines });
    }
  }

  // -- response headers: Reporting API / NEL are the one egress the browser sends by itself later --
  onHeaders(details) {
    if (!this.watches.size && !this.trials.size) return undefined;
    const headers = details && details.responseHeaders; if (!headers) return undefined;
    if (this.trials.size) { try { this.noteSetCookies(details, headers); } catch (error) { this.host.log('trial cookie attribution failed', error && error.message); } }
    const doc = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
    let hit = false; for (const name of Object.keys(headers)) if (REPORTING_HEADERS.includes(name.toLowerCase())) { hit = true; break; }
    // Documents of an agent tab also say "no DNS prefetch": Chromium resolves <link rel=dns-prefetch> hosts outside every hook (spike E16), which would leak a name even under a hold.
    const dns = doc && this.host.opts.dnsHeader !== false;
    // R101 P3 (V35): the documents of an agent tab may not write the clipboard through the asynchronous API (Permissions-Policy: clipboard-write=(); ours is the last member, so it wins).
    const clip = details.resourceType === 'mainFrame' && this.host.opts.clipboardPolicy !== false;
    if (!hit && !dns && !clip) return undefined;
    const wcId = Number.isInteger(details.webContentsId) ? details.webContentsId : 0;
    let owned = wcId && (this.watches.has(wcId) || this.trialsByWc.has(wcId));
    if (!owned && wcId) { const wc = this.contentsOf(details); const root = wc && this.rootOf(wc); owned = Boolean(root && (this.watches.has(root.id) || this.trialsByWc.has(root.id))); }
    if (!owned) return undefined;
    let pp = ''; if (clip) for (const [name, value] of Object.entries(headers)) if (name.toLowerCase() === 'permissions-policy') pp = (Array.isArray(value) ? value : [value]).join(', ');
    const next = {}; for (const [name, value] of Object.entries(headers)) if (!(hit && REPORTING_HEADERS.includes(name.toLowerCase())) && !(dns && name.toLowerCase() === 'x-dns-prefetch-control') && !(clip && name.toLowerCase() === 'permissions-policy')) next[name] = value;
    if (dns) next['X-DNS-Prefetch-Control'] = ['off'];
    if (clip) next['Permissions-Policy'] = [pp ? pp + ', clipboard-write=()' : 'clipboard-write=()'];
    if (hit) this.host.stats.reportingStripped++;
    if (dns) this.host.stats.dnsHeaderSet++;
    return { responseHeaders: next };
  }

  // -- coverage helpers --
  watchOfTab(tabId) { for (const w of this.watches.values()) if (w.tabId === tabId) return w; return null; }
  /** Sockets seen on the tab: since the claim (handshakes through the pipeline) and, for a page that was already open when it was claimed, what the claim-time heap query found. */
  channelList(tabId, armedAt) {
    const w = this.watchOfTab(tabId); if (!w) return [];
    const out = w.sockets.map(s => ({ url: s.url, kind: s.kind, openedBeforeTrial: s.at < armedAt }));
    if (!w.docLoadSeen && w.preexisting && w.preexisting.state === 'resolved') for (const s of w.preexisting.sockets) out.push({ url: s.url, kind: s.kind, openedBeforeTrial: true });
    return out;
  }
  /**
   * none | same_site | cross_site | unknown, per registrable domain. A page that loaded AFTER the claim has been watched from its first request, so what the sentinel saw is
   * complete. A page that was already open when it was claimed is resolved by the claim-time query (WebSocket / RTCPeerConnection objects in every reachable realm, workers,
   * cross-site frames); `unknown` only when that query failed, timed out, or left a realm unreachable. EventSource is listed but not counted: it has no client-to-server
   * data path after its first request, which the pipeline already saw.
   */
  channelSummary(tabId) {
    const w = this.watchOfTab(tabId);
    if (!w) return 'unknown';
    let sockets = w.sockets, rtc = 0;
    if (!w.docLoadSeen) {
      const pre = w.preexisting;
      if (!pre || pre.state !== 'resolved' || pre.unknown) return 'unknown';
      sockets = [...sockets, ...pre.sockets]; rtc = pre.rtc;
    }
    if (rtc > 0) return 'cross_site'; // a live peer connection talks to an unknown remote; its UDP is blocked for new ones, an established one is not
    const counted = sockets.filter(s => s.kind !== 'sse');
    if (!counted.length) return 'none';
    return counted.some(s => !s.sameSite) ? 'cross_site' : 'same_site';
  }
}
const publicView = rec => ({ id: rec.id, url: rec.url, method: rec.method, resourceType: rec.resourceType, initiatorOrigin: rec.initiatorOrigin, attribution: rec.attribution, upload: { present: rec.up.present, bytes: rec.up.bytes, sha256: rec.up.sha256, opaque: rec.up.opaque }, hasBody: rec.up.present, site: rec.site, known: rec.known, docSeq: rec.docSeq, navUrls: rec.navUrls, docBody: rec.docBody });

// ---- the host ------------------------------------------------------------------------------------------------------------------------------
function createTrialHost(options = {}) {
  const opts = { ...DEFAULTS, ...(options.defaults || {}) };
  const now = options.now || Date.now, log = options.log || (() => {});
  const siteOf = options.siteOf || defaultSiteOf;
  const electronRef = () => options.electron || require('electron');
  const hubs = new Map();           // pipeline -> Hub
  const trialsByTab = new Map();    // tabId -> Trial
  const watchByTab = new Map();     // tabId -> watch
  const events = [];                // sentinel event ring (tests, audit)
  const personNos = new Map();      // R101 ENGINE8c: runId -> Map(noKey -> record) of the PERSON'S answers 'no' (kind 'person' only); per run, so every tab of the run is held by it
  const dropRows = new Map();       // R101 SYNCFIX: run + endpoint -> its ONE 'endpoint_dropped' row in the ring (a count, not a row per retry)
  let downloadJudge = null; // R101 DLGATE: the core's one decision for a download at the download event (set through gate.setDownloadJudge)
  const agentDownloads = [], askedDownloads = [], askPasses = [], declinedDownloads = []; // DL7: files the person declined (Deny / time-out / Stop) in this run: the same file is never saved silently by any later call.
  // DL2: DL2: addresses the agent's own tool is starting; open file-event questions; one-time passes of an answered question
  const downloadHandlers = new Set(), allowedDownloads = [], permissionHandlers = new Set(), flaggedHandlers = new Set(), clipboardHandlers = new Set(), flaggedByTab = new Map();
  const hrefOf = u => { try { return new URL(String(u)).href; } catch { return String(u || ''); } };
  const firstUrlOf = (item, fallback) => { try { const c = typeof item.getURLChain === 'function' ? item.getURLChain() : []; if (c && c.length) return hrefOf(c[0]); } catch { /* none */ } return hrefOf(fallback); };
  const sizeClassOf = n => (!(n > 0) ? 'u' : n < 1048576 ? 's' : n < 20971520 ? 'm' : n < 209715200 ? 'l' : 'x');
  const kindOf = (cls, mime) => `${cls || ''}|${String(mime || '').split(';')[0].trim().toLowerCase()}`;
  const hostOf = u => { try { return new URL(String(u)).host.toLowerCase(); } catch { return ''; } };
  const dropDownloadState = match => { for (let i = declinedDownloads.length - 1; i >= 0; i--) if (match(declinedDownloads[i])) declinedDownloads.splice(i, 1); for (const list of [agentDownloads, askedDownloads, askPasses]) for (let i = list.length - 1; i >= 0; i--) if (match(list[i])) { if (list === askedDownloads) { try { list[i].resolve('stopped'); } catch { /* settled */ } } list.splice(i, 1); } };
  // R101 P3 (V35): the clipboard the person had before an agent burst of input is put back when the page copied during it (agent/clipboard-guard.cjs); never reports the text.
  const clipboardGuard = require('./clipboard-guard.cjs').createClipboardGuard({
    now, log: (...a) => log(...a),
    hostOf: wc => { try { return new URL(wc.getURL()).hostname; } catch { return ''; } },
    onRestored: ({ tabId, restored, host: site }) => {
      const w = watchByTab.get(tabId), owner = w && ownerOf(w.wc);
      stats.clipboardRestored = (stats.clipboardRestored || 0) + 1;
      host.sentinelEvent({ kind: 'clipboard_restored', tabId, runId: owner && owner.runId, host: site, restored });
      for (const fn of [...clipboardHandlers]) { try { fn({ tabId, runId: owner && owner.runId, host: site, restored }); } catch (error) { log('clipboard handler failed', error && error.message); } }
    },
  });
  const stats = { channelResolveMs: [], pass: 0, passNs: 0, auditOnly: 0, reportingStripped: 0, dnsHeaderSet: 0, downloadsBlocked: 0, permissionsDenied: 0, protocolsDenied: 0 };
  const recovered = new Map();
  const host = {
    opts, now, log, siteOf, stats, api: null, measure: options.measure !== false, sentinelMode: options.sentinelMode || 'enforce', resolver: options.resolver || null, classifier: options.classifier || null,
    electron: electronRef,
    dnsPrefetchOff() { try { return /dnsPrefetchingEnabled=false/.test(String(electronRef().app.commandLine.getSwitchValue('blink-settings'))); } catch { return false; } },
    sentinelEvent(e) { events.push({ at: now(), ...e }); if (events.length > 500) events.shift(); },
    /** One row per distinct dropped endpoint of a run (kind 'endpoint_dropped': METHOD + origin + path, never a query or a body), with how often it was dropped, when, and for which reasons (who -> count). */
    personNo(runId) { const id = String(runId || ''); let m = personNos.get(id); if (!m) { m = new Map(); personNos.set(id, m); if (personNos.size > 256) personNos.delete(personNos.keys().next().value); } return m; },
    dropRow(who, info, ids) {
      const method = String(info.method || 'GET').toUpperCase(), endpoint = endpointKey(method, info.url), key = String(ids.runId || '') + '|' + endpoint;
      let row = dropRows.get(key);
      if (!row) {
        row = { at: now(), kind: 'endpoint_dropped', endpoint, method, site: siteOf(info.url), resourceType: String(info.resourceType || 'other'), tabId: ids.tabId, runId: ids.runId, count: 0, lastAt: 0, who: {} };
        dropRows.set(key, row); events.push(row); if (events.length > 500) events.shift();
        if (dropRows.size > 256) dropRows.delete(dropRows.keys().next().value);
      }
      row.count++; row.lastAt = now(); row.who[who] = (row.who[who] || 0) + 1;
    },
    disposeHub(hub) { if (hubs.get(hub.pipeline) === hub && hub.idle) { hubs.delete(hub.pipeline); hub.dispose(); } },
  };
  // Q-SEC: ordinary-click storage snapshots by tab (snapshotTab) and their post anchor, taken when a request of the click is first held
  const snapsByTab = new Map();
  host.onSentinelHold = tabId => {
    const s = snapsByTab.get(tabId);
    if (!s || !s.st || s.post) return;
    const w = watchByTab.get(tabId), acted = w ? w.actionAt : 0;
    const start = acted >= s.takenAt ? acted : s.takenAt; // the agent's input on this tab after the snapshot (else the snapshot itself, taken right before the click)
    if (now() - start > opts.snapshotAnchorMs) return; // too late to be that click's: no anchor, so a drop restores nothing
    s.post = Promise.resolve().then(() => s.st.diff()).then(() => true, error => { log('snapshot anchor capture failed', error && error.message); return false; });
  };
  const getHub = (wc, tabId) => {
    const pipeline = host.api && host.api.getPipeline(wc.session, tabId);
    if (!pipeline) return null;
    let hub = hubs.get(pipeline);
    if (!hub) { hub = new Hub(host, pipeline, wc.session); hubs.set(pipeline, hub); }
    return hub;
  };
  // Once per session; every caller (the first claim, the first begin) awaits the same recovery, so no trial arms while an earlier crashed one is still being put right.
  // R101 green (CK-11): the journal directory is shared by every profile, so a recovery runs only the journals that NAME this session's profile (meta.profileId); another profile's crashed trial is never run against this jar.
  const recoverSession = (session, profileId) => {
    if (recovered.has(session)) return recovered.get(session);
    const run = (async () => {
      try {
        const mod = options.stateModule, journal = options.journal;
        if (mod && typeof mod.recoverTrials === 'function' && journal) { const out = await mod.recoverTrials({ journal, session, log, profileId }); if (out && (out.recovered || out.partial || out.failed || out.cookiesLeftAlone)) log('trial journal recovery', JSON.stringify(out)); }
      } catch (error) { log('trial journal recovery failed', error && error.message); }
    })();
    recovered.set(session, run);
    return run;
  };

  /** Who owns a webContents among the runs' tabs: {tabId, runId, trial?, watch?, root} (the tab itself or a popup of it). */
  function ownerOf(wc) {
    if (!wc || !host.api) return null;
    let root = null;
    try { const claim = host.api.claimOfContents(wc); root = claim ? { wc: claim.wc, runId: claim.runId } : null; } catch { return null; }
    if (!root) return null;
    const tabId = host.api.tabIdOfContents(root.wc);
    const trial = tabId ? trialsByTab.get(tabId) : null, watch = tabId ? watchByTab.get(tabId) : null;
    return { tabId, runId: root.runId, root: root.wc, trial: trial && trial.live ? trial : null, watch };
  }

  const trial = {
    stats, events,
    bind(api) { host.api = api; },
    feasible(tabId) {
      const gaps = [];
      if (!host.api) return { ok: false, gaps: ['host_not_bound'] };
      let wc = null; try { wc = host.api.contentsOfTab(tabId); } catch { wc = null; }
      if (!wc) gaps.push('tab_unavailable');
      else {
        if (pageLife.isGoing(wc)) gaps.push('page_going');
        if (!host.api.leaseHealthy(tabId)) gaps.push('lease_unhealthy');
        try { if (wc.isDevToolsOpened && wc.isDevToolsOpened()) gaps.push('devtools_open'); } catch { /* ignore */ }
        let pipeline = null; try { pipeline = host.api.getPipeline(wc.session, tabId); } catch { pipeline = null; }
        if (!pipeline) gaps.push('pipeline_unavailable'); else if (pipeline.networkStatus().blocked) gaps.push('network_barrier');
        const prior = trialsByTab.get(tabId); if (prior && prior.live) gaps.push('trial_active'); else if (prior && prior.draining) gaps.push('trial_reverting');
        if (options.requireJournal && !options.journal) gaps.push('journal_unavailable');
      }
      return { ok: gaps.length === 0, gaps };
    },
    async begin(tabId, o = {}) {
      const feas = trial.feasible(tabId);
      if (!feas.ok) throw Object.assign(new Error('trial infeasible: ' + feas.gaps.join(',')), { code: 'trial_infeasible', gaps: feas.gaps });
      if (o.signal && o.signal.aborted) throw Object.assign(new Error('trial aborted before arming'), { code: 'cancelled' });
      const wc = host.api.contentsOfTab(tabId);
      if (!wc) throw Object.assign(new Error('tab unavailable'), { code: 'trial_infeasible', gaps: ['tab_unavailable'] });
      await recoverSession(wc.session, host.api.profileIdOfTab ? host.api.profileIdOfTab(tabId) : undefined);
      if (wc.isDestroyed() || pageLife.isGoing(wc)) throw Object.assign(new Error('page is going'), { code: 'trial_infeasible', gaps: ['page_going'] });
      const hub = getHub(wc, tabId);
      if (!hub) throw Object.assign(new Error('no request pipeline for this tab'), { code: 'trial_infeasible', gaps: ['pipeline_unavailable'] });
      const frames = []; try { for (const f of wc.mainFrame.framesInSubtree) { const org = originOf(f.url); if (org) frames.push(org); } } catch { /* no frame API */ }
      const pageUrl = (() => { try { return wc.getURL(); } catch { return ''; } })();
      const origins = new Set(frames); const po = originOf(pageUrl); if (po) origins.add(po);
      const ctx = { tabId, runId: String(o.runId || ''), epoch: o.epoch, trialId: String(o.trialId || crypto.randomUUID()), signal: o.signal, ttlMs: o.ttlMs, wc, wcId: wc.id, session: wc.session, pipeline: hub.pipeline, origins, frameOrigins: new Set(origins), pageUrl, site: siteOf(pageUrl), rtcBlocked: false, digest: o.digest };
      const t = new Trial(host, hub, ctx);
      // WebRTC: no UDP candidates outside a proxy while the tab is claimed (E10 measures what remains).
      t.rtcBlocked = ensureRtcPolicy(wc);
      // Write-ahead journal + pre-trial snapshot (WP-B). Failing here arms nothing.
      try {
        if (options.journal && typeof options.journal.open === 'function') t.journalHandle = await options.journal.open({ trialId: t.trialId, runId: t.runId, origins: [...origins], profileId: host.api.profileIdOfTab ? host.api.profileIdOfTab(tabId) : undefined });
        const mod = options.stateModule;
        if (mod && typeof mod.createTrialState === 'function') {
          const lease = host.api.acquireLease ? host.api.acquireLease(tabId, 'acira-trial') : null;
          if (!lease) throw Object.assign(new Error('could not take a trial debugger lease'), { code: 'trial_infeasible', gaps: ['lease_unavailable'] });
          t.lease = lease;
          t.tState = mod.createTrialState({ lease, wc, session: wc.session, origins: [...origins], journal: t.journalHandle || undefined, isAgentTab: other => { try { return Boolean(host.api.claimOfContents(other)); } catch { return false; } } });
          await t.tState.snapshot();
          if (t.journalHandle && typeof t.journalHandle.fsync === 'function') await t.journalHandle.fsync(); // write-ahead: the pre-trial snapshot is on disk before anything can change
          await t.tState.observe();
        }
      } catch (error) { await t.finish().catch(() => {}); throw error; }
      if (o.signal && o.signal.aborted) { await t.finish().catch(() => {}); throw Object.assign(new Error('trial aborted before arming'), { code: 'cancelled' }); }
      if (wc.isDestroyed() || pageLife.isGoing(wc)) { await t.finish().catch(() => {}); throw Object.assign(new Error('page is going'), { code: 'trial_infeasible', gaps: ['page_going'] }); }
      // Arm: the hold participant is already part of the hub; registering the trial makes it live. Everything below is synchronous.
      hub.addTrial(t); trialsByTab.set(tabId, t);
      t.offs.push(() => { if (trialsByTab.get(tabId) === t) trialsByTab.delete(tabId); });
      const abort = reason => t.dropSync(reason);
      const onDestroyed = () => abort('tab_closed'), onGone = () => abort('renderer_crashed'), onDevtools = () => abort('devtools_opened');
      const onDetach = () => abort('debugger_detached');
      try { wc.once('destroyed', onDestroyed); wc.on('render-process-gone', onGone); wc.on('devtools-opened', onDevtools); wc.debugger.on('detach', onDetach); } catch { /* stand-ins */ }
      t.offs.push(() => { try { wc.removeListener('destroyed', onDestroyed); wc.removeListener('render-process-gone', onGone); wc.removeListener('devtools-opened', onDevtools); wc.debugger.removeListener('detach', onDetach); } catch { /* gone */ } });
      const poll = setInterval(() => { try { if (hub.pipeline.networkStatus().blocked) abort('network_blocked'); else if (pageLife.isGoing(wc)) abort('page_going'); } catch { /* ignore */ } }, 200); poll.unref?.();
      t.offs.push(() => clearInterval(poll));
      if (o.signal) { const onSignal = () => abort('signal'); o.signal.addEventListener('abort', onSignal, { once: true }); t.offs.push(() => o.signal.removeEventListener('abort', onSignal)); }
      t.armTtl();
      return t.handle;
    },
    /**
     * WP-C: a storage-only snapshot (WP-B state module, no egress hold) taken right before an ORDINARY agent write click on a claimed tab.
     * When the always-on sentinel later drops a request that click caused (the person said no, or a block-level rule), the core reverts it so the
     * page's local writes (cookies, DOM storage, new IDB / caches) go too: compare-and-restore, same code as a trial drop. Null = not available.
     */
    async snapshotTab(tabId, o = {}) {
      const mod = options.stateModule;
      if (!mod || typeof mod.createTrialState !== 'function' || trialsByTab.get(tabId)) return null;
      const wc = host.api.contentsOfTab(tabId);
      if (!wc || wc.isDestroyed() || pageLife.isGoing(wc)) return null;
      const pageUrl = (() => { try { return wc.getURL(); } catch { return ''; } })();
      // S3 final pass: an ORDINARY click has no post-click capture, so a revert puts the whole snapshotted state back. A page can embed another site's frame (a webmail, a bank) and cause a
      // sentinel drop on purpose, so this snapshot covers only the page's OWN site: never the cookies / storage of a cross-site frame (restoring those could log the person out of, or
      // overwrite the rotated cookies of, a site the page merely framed).
      const pageSite = siteOf(pageUrl);
      const frames = []; try { for (const f of wc.mainFrame.framesInSubtree) { const org = originOf(f.url); if (org && siteOf(f.url) === pageSite) frames.push(org); } } catch { /* no frame API */ }
      const origins = new Set(frames); const po = originOf(pageUrl); if (po) origins.add(po);
      const lease = host.api.acquireLease ? host.api.acquireLease(tabId, 'acira-snapshot') : null;
      if (!lease) return null;
      let st = null, closed = false;
      // Q-SEC: the revert is ANCHORED. The post capture is taken the moment the sentinel first holds a request of this tab after the agent's input
      // (host.onSentinelHold, within opts.snapshotAnchorMs of that input); the revert then puts back only what changed between the snapshot and that
      // anchor AND still holds the value the click left. What the person (or the page) wrote later is left alone, and a hold outside the window (a page
      // that triggers a drop on purpose much later) gets no anchor, so its drop restores nothing.
      const snap = { tabId, takenAt: now(), st: null, post: null };
      const close = async () => { if (closed) return; closed = true; if (snapsByTab.get(tabId) === snap) snapsByTab.delete(tabId); try { if (st) await st.dispose(); } catch { /* gone */ } try { lease.release(); } catch { /* gone */ } };
      try { st = mod.createTrialState({ lease, wc, session: wc.session, origins: [...origins], isAgentTab: other => { try { return Boolean(host.api.claimOfContents(other)); } catch { return false; } } }); await st.snapshot(); await st.observe(); }
      catch (error) { log('tab snapshot failed', error && error.message); await close(); return null; }
      snap.st = st; snap.takenAt = now();
      const prior = snapsByTab.get(tabId); snapsByTab.set(tabId, snap); if (prior && prior.dispose) void prior.dispose().catch(() => {});
      snap.dispose = close;
      return {
        runId: String(o.runId || ''), tabId, at: snap.takenAt,
        async revert(revertOpts) {
          if (closed) return { status: 'none', residue: [] };
          try {
            if (!snap.post) return { status: 'partial', residue: ['not_reverted:no_post_capture'] };
            await snap.post;
            const r = await st.revert({ reload: false, anchored: true, ...(revertOpts && revertOpts.keepNewDocument === true ? { keepNewDocument: true } : {}) }); // SPEED1: only the caller that verified the navigation was allowed says so
            return { status: r && r.status ? r.status : 'partial', residue: (r && r.residue) || [] };
          }
          catch (error) { return { status: 'partial', residue: ['revert_error:' + String(error && error.message).slice(0, 60)] }; }
          finally { await close(); }
        },
        dispose: close,
      };
    },
    /** R101 DEMO-E (network-recovery.cjs): Chromium's network service crashed and restarted. Every request it held is gone, so every held trial and every sentinel hold is failed NOW (nothing is released into a service that no longer has the request, and no page waits on a callback that nobody will answer). Returns how many holds were failed. */
    networkRestarted(reason = 'network_restart') {
      let failed = 0;
      for (const t of [...trialsByTab.values()]) { try { if (t.dropSync(String(reason))) failed++; } catch (error) { log('network restart: trial drop failed', error && error.message); } }
      for (const hub of hubs.values()) { try { for (const hold of [...hub.sentinelHolds]) { hold.finish('drop', 'abort:' + reason); failed++; } } catch (error) { log('network restart: sentinel drop failed', error && error.message); } }
      return failed;
    },
    /** SYNCHRONOUS Stop: every trial of the run flips to 'dropping' and cancels its parked callbacks in this turn; sentinel holds of the run too. */
    abortRun(runId, reason = 'stop') {
      for (const t of [...trialsByTab.values()]) { try { if (t.runId === runId) t.dropSync(String(reason)); } catch (error) { log('abortRun failed', error && error.message); } }
      for (const hub of hubs.values()) { try { hub.abortRun(runId, String(reason)); } catch (error) { log('abortRun failed', error && error.message); } }
      for (const [id, w] of watchByTab) if (w.runId === runId) w.blocked.clear();
      personNos.delete(String(runId || ''));
    },
    watchTab(tabId, wc, runId) {
      if (!host.api || !wc || wc.isDestroyed()) return false;
      const prior = watchByTab.get(tabId); if (prior) { prior.runId = runId; return true; }
      const hub = getHub(wc, tabId); if (!hub) return false;
      void recoverSession(wc.session, host.api.profileIdOfTab ? host.api.profileIdOfTab(tabId) : undefined); // a crashed trial of an earlier run is put right as soon as an agent run first touches this profile (begin() awaits the same recovery)
      const url = (() => { try { return wc.getURL(); } catch { return ''; } })();
      const site = siteOf(url);
      const w = { tabId, runId, wc, wcId: wc.id, hub, armedAt: now(), site, known: new Set(site ? [site] : []), loaded: new Map(), origins: new Set([originOf(url)].filter(Boolean)), sockets: [], blocked: new Map(), probation: null, loadEndedAt: 0, actionAt: 0, docLoadSeen: false, navReqAt: 0, docSeq: 0, navUrls: [], docBody: false, navChain: [], navChainBody: false, preexisting: null, resolving: null, offs: [] };
      watchByTab.set(tabId, w); hub.watches.set(wc.id, w); try { clipboardGuard.watch(wc, tabId); } catch { /* the clipboard guard is best effort */ }
      w.rtc = rtcPrior(wc); ensureRtcPolicy(wc);
      const onStop = () => { w.loadEndedAt = now(); };
      // A navigation that commits replaces the document: from here every socket of the page was opened after the claim and the sentinel saw its handshake.
      const onNav = (_e, navUrl) => { const s = siteOf(navUrl); if (s) { w.site = s; w.known.add(s); const o = originOf(navUrl); if (o) w.origins.add(o); } w.docLoadSeen = true; w.preexisting = null; w.sockets = w.sockets.filter(x => x.at >= w.navReqAt - 50);
        // R101 CARD20 (page lifecycle, never time): a COMMITTED top-level navigation (did-navigate; an in-page change does not fire it) is a new document. The counter, every address the navigation went through (each hop the pipeline saw + the committed one) and whether it carried a body are what the core reads to tell a document the agent never put anything into from one it did.
        w.docSeq = (w.docSeq || 0) + 1; w.navUrls = [...(w.navChain || []).slice(-10), navUrl].filter(u => typeof u === 'string' && u.length > 0 && u.length < 4096); w.docBody = w.navChainBody === true; (w.docHistory || (w.docHistory = [])).push({ docSeq: w.docSeq, at: now(), navUrls: w.navUrls.slice(), docBody: w.docBody }); if (w.docHistory.length > 6) w.docHistory.shift(); w.navChain = []; w.navChainBody = false; };
      const onDestroyed = () => trial.unwatchTab(tabId);
      try { wc.on('did-stop-loading', onStop); wc.on('did-navigate', onNav); wc.once('destroyed', onDestroyed); } catch { /* stand-ins */ }
      w.offs.push(() => { try { wc.removeListener('did-stop-loading', onStop); wc.removeListener('did-navigate', onNav); wc.removeListener('destroyed', onDestroyed); } catch { /* gone */ } });
      // Seed what the page already talks to: its frames and what its resource timeline shows, so a normal page's CDN and API hosts are not "new".
      try { for (const f of wc.mainFrame.framesInSubtree) { const s = siteOf(f.url); if (s) w.known.add(s); const o = originOf(f.url); if (o) w.origins.add(o); } } catch { /* no frame API */ }
      seedKnown(wc, w, siteOf);
      // A page that was already open (the agent attaches to a tab the person has): what is open in it is resolved now, off the click path and cached for this document.
      if (!/^https?:/i.test(url)) w.preexisting = { state: 'resolved', sockets: [], rtc: 0, workers: 0, unknown: false, ms: 0, reasons: ['no_document'] };
      else {
        // One run (attempt 0) at claim, in the background. A run that timed out on a heavy page is repeated ONCE with wider limits (channelRetryScale), so the next click on this page is clean.
        const resolveOnce = attempt => { w.resolveRunning = true; return resolvePreexisting(host, w, attempt).then(r => { if (!w.docLoadSeen) w.preexisting = r; host.stats.channelResolveMs.push(r.ms); if (host.stats.channelResolveMs.length > 200) host.stats.channelResolveMs.shift(); return r; }).catch(error => { if (!w.docLoadSeen) w.preexisting = { state: 'failed', sockets: [], rtc: 0, workers: 0, unknown: true, ms: 0, reasons: ['error'] }; log('channel resolve failed', error && error.message); return w.preexisting; }).finally(() => { w.resolveRunning = false; }); };
        const kick = () => {
          if (w.docLoadSeen || w.resolving) return;
          w.resolving = resolveOnce(0).then(r => {
            if (r && r.unknown && !w.docLoadSeen && (r.reasons || []).some(x => /^(?:timeout:[A-Za-z.]+:walk|budget|frame_unreachable|worker_unreachable|shared_worker_unreachable)/.test(x))) {
              const t = setTimeout(() => { if (w.docLoadSeen || !watchByTab.has(tabId) || w.resolveRunning) return; w.resolving = resolveOnce(1); }, host.opts.channelRetryMs); t.unref?.();
            }
            return r;
          });
        };
        // OFFICE-A cause 7: this `once` used to stay on the page when the tab was released before loading stopped (Gmail, Docs and Sheets never stop loading for long): one more listener per claim,
        // 33 of them and Node logged MaxListenersExceededWarning in 4 real runs. It now goes away with the watch (w.offs), and only one is ever pending.
        try {
          if (wc.isLoading()) {
            if (!w.kickPending) {
              w.kickPending = true;
              const once = () => { w.kickPending = false; kick(); };
              wc.once('did-stop-loading', once);
              w.offs.push(() => { w.kickPending = false; try { wc.removeListener('did-stop-loading', once); } catch { /* gone */ } });
            }
          } else kick();
        } catch { kick(); }
      }
      return true;
    },
    /** Tests and audit: what the claim-time resolution found for a tab ({summary, state, unknown, sockets, rtc, workers, ms, reasons}). */
    channels(tabId) { const w = watchByTab.get(tabId); return w ? { summary: w.hub.channelSummary(tabId), ...(w.preexisting || { state: 'pending' }), docLoadSeen: w.docLoadSeen } : null; },
    /** The agent transport is about to claim the page (it applies auto-attach too): wait (bounded) for the claim-time channel query, then tell it not to switch auto-attach off behind the transport's back. */
    async beforeTransport(tabId, ms = 1500) {
      const w = watchByTab.get(tabId); if (!w) return;
      if (w.resolving && (w.resolveRunning || !w.preexisting)) { try { await boundedP(w.resolving, ms, 'channel resolve'); } catch { /* still running: it will see transportOpening */ } }
      w.transportOpening = true;
    },
    channelsReady(tabId) { const w = watchByTab.get(tabId); return w && w.resolving ? w.resolving.catch(() => {}) : Promise.resolve(); },
    unwatchTab(tabId) {
      dropDownloadState(a => a.tabId === tabId); // DL2
      const w = watchByTab.get(tabId); if (!w) return;
      clipboardGuard.forget(tabId);
      watchByTab.delete(tabId); w.hub.watches.delete(w.wcId);
      w.hub.dropWatchHolds(w, 'unwatch');
      for (const off of w.offs.splice(0)) { try { off(); } catch { /* gone */ } }
      restoreRtc(w.wc, w.rtc);
      w.hub.maybeDispose();
    },
    /** The agent dispatched input on this tab: from now on a request is no longer "page load" until the next load finishes (the load grace never covers an action). */
    /** R101 CARD20: the page-lifecycle document counter of a watched tab (+1 per committed top-level navigation); undefined = not watched. */
    docSeq(tabId) { const w = watchByTab.get(tabId); return w ? w.docSeq : undefined; },
    // STRICT6: the last committed documents of the tab (oldest first): when each committed, every hop of its navigation, whether a hop carried a body. The shell binds a click's own navigation to it.
    docNav(tabId) { const w = watchByTab.get(tabId); return w ? (w.docHistory || []).map(x => ({ docSeq: x.docSeq, at: x.at, navUrls: x.navUrls.slice(), docBody: x.docBody === true })) : undefined; },
    noteAgentInput(tabId) { const w = watchByTab.get(tabId); if (w) { w.actionAt = now(); clipboardGuard.note(w.wc, tabId); } },
    /** Q-SEC: the sentinel held a request of this tab (the Hub calls host.onSentinelHold directly; exposed for the snapshot tests). */
    noteSentinelHold(tabId) { host.onSentinelHold(tabId); },
    /** Browser-host listenNavigation: a page-initiated navigation waits for the gate in the pipeline instead of being re-issued by address. */
    holdNavigation(wc, url, tabId, runId, decision, o) {
      const hub = hubs.get(host.api && host.api.getPipeline(wc.session, tabId));
      if (!hub) return false;
      hub.holdNavigation(wc, url, tabId, runId, decision, o); return true;
    },
    /** Browser-host denyWindowOpen: during a trial every popup is denied and recorded; returns 'deny' | null. */
    /** R101 GOPEN: the window the run adopted (the runtime judged it) belongs to its opener's trial from its very first request (the browser's tab list does not know it yet): its requests are attributed, not "page-less". */
    adoptWindow(openerWc, childWc) { try { if (openerWc && childWc) adoptedWindows.set(childWc, openerWc); } catch { /* gone */ } },
    onWindowOpen(wc, details, adopt) {
      const owner = ownerOf(wc);
      // R101 GOPEN: a window the run adopts (the runtime judged it: plan site, clean address, one per allowed step) opens; it is recorded as adopted, so it is not a side effect to ask about
      if (owner && owner.trial && adopt === true) { owner.trial.attempts.push({ kind: 'popup', at: now(), url: details && details.url, denied: false, adopted: true }); return null; }
      if (owner && owner.trial) { owner.trial.attempts.push({ kind: 'popup', at: now(), url: details && details.url, denied: true }); return 'deny'; }
      return null;
    },
    ownerOf,
    sentinel: {
      setResolver(fn) { host.resolver = typeof fn === 'function' ? fn : null; },
      setClassifier(fn) { host.classifier = typeof fn === 'function' ? fn : null; },
      setMode(mode) { host.sentinelMode = mode === 'audit' ? 'audit' : 'enforce'; },
      mode: () => host.sentinelMode,
      events: () => events.slice(),
      clearEvents: () => { events.length = 0; dropRows.clear(); },
      stats: () => ({ ...stats, meanPassUs: stats.pass ? stats.passNs / stats.pass / 1000 : 0 }),
      resetStats: () => { stats.pass = 0; stats.passNs = 0; },
      setMeasure: v => { host.measure = Boolean(v); },
      watched: () => [...watchByTab.keys()],
      /** introspection for the shell's own tests (the live watch of a tab: probation, released shapes); never used by the runtime */
      watchOf: tabId => watchByTab.get(tabId) || null,
    },
    gate: {
      /** will-download: deny during a trial; deny executables of an agent-owned tab unless the user approved. */
      download(wc, item) {
        const owner = ownerOf(wc); if (!owner) return null;
        try {
          const read = (m, fb = '') => { try { return item[m](); } catch { return fb; } };
          const info = { url: read('getURL'), filename: read('getFilename'), mime: read('getMimeType'), disposition: read('getContentDisposition') };
          if (owner.trial) { owner.trial.attempts.push({ kind: 'download', at: now(), url: info.url, denied: true }); stats.downloadsBlocked++; return { deny: true, reason: 'trial' }; }
          // R101 W-GAPS-A (founder ruling on ads, point 3): a download on an agent-held tab that the AGENT did not start is dropped and noted: an ad's "Download" or a page's own script started it
          // (the agent's click, key or navigation on that tab within the last AGENT_START_MS is what "started by the agent" means; a countdown page that starts the file a few seconds after the
          // agent's click is still the agent's). Whatever the type; a person's own use of the tab is not touched (the gate only knows tabs a run holds).
          const watch = owner.watch;
          // DL2: the agent's own download tool is starting exactly this address on this tab (its FIRST address equals the tool's): that item is the agent's, whatever came before. Taken by the first matching item only;
          // any other item (a page's own download of another file in the same seconds) gets no such credit.
          const first = firstUrlOf(item, info.url);
          // DL3: a STRICT expectation (the agent's own click, kept until its step ends) credits ONLY the element's own target (first address equal) or, with no target known, the first item the click creates (once);
          // while it lives the tab-wide "the agent just acted" window credits nothing else: a page's own download in the same seconds is dropped, even after the click's own file was taken.
          const live = agentDownloads.filter(a => a.tabId === owner.tabId && a.until > now());
          // DL5 (N2): an item the browser started BEFORE the tool's own start (a page's twin of the same address, issued earlier) is not the tool's: the expectation records when the host began, and the item says when it began
          const startMs = (() => { try { const n = item.getStartTime(); return Number.isFinite(n) && n > 0 ? n * 1000 : 0; } catch { return 0; } })();
          const xi = live.findIndex(a => !a.used && (!startMs || !a.t0 || startMs >= a.t0 - 250) && (a.url === null ? a.strict : a.url === first));
          const startedByTool = xi >= 0; const byTool = startedByTool ? live[xi] : null;
          if (byTool) { if (byTool.strict) byTool.used = true; else agentDownloads.splice(agentDownloads.indexOf(byTool), 1); }
          // DL4 (F2): while a one-time pass of this tab lives, the page's own downloads get no tab-wide credit either: only the agent's own start (the expectation above) can reach the pass
          const tabStrict = live.some(a => a.strict) || askPasses.some(a => a.tabId === owner.tabId && a.until > now());
          // DL5 (N3, ruled 12 Dec 2026): an item is "declared" (judged as before) only when the agent named it: the download tool was called for that address, or the pressed element's own target is that file (its address, as the
          // element declares it, is the item's first address). Any other item after an agent press (the first item an untargeted press creates, one made by script, one made by a redirect from another address) is UNDECLARED:
          // never saved silently, it is held for ONE question naming the file and the site (one per press); a block stays a block and a dangerous kind is judged as before. No agent action in the window: dropped.
          let undeclared = Boolean(byTool && byTool.url === null);
          if (undeclared && watch) watch.undeclaredFor = Math.max(watch.actionAt || 0, watch.navReqAt || 0);
          if (watch && !startedByTool) {
            const last = Math.max(watch.actionAt || 0, watch.navReqAt || 0);
            const credit = !tabStrict && last > 0 && now() - last < AGENT_START_MS && watch.undeclaredFor !== last;
            if (credit) { watch.undeclaredFor = last; undeclared = true; }
            if (!credit) {
              stats.downloadsBlocked++;
              const bytes = (() => { try { const n = item.getTotalBytes(); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; } })();
              const report = { tabId: owner.tabId, runId: owner.runId, url: info.url, filename: cleanName(info.filename) || cleanName(filenameFromDisposition(info.disposition)), mime: info.mime, reason: 'not_started_by_agent', ...(bytes ? { bytes } : {}) };
              host.sentinelEvent({ ...report, kind: 'download_not_agent' });
              for (const fn of [...downloadHandlers]) { try { fn(report); } catch (error) { log('download handler failed', error && error.message); } }
              return { deny: true, reason: 'not_started_by_agent', ...report };
            }
          }
          const cls = classifyDownload(info);
          // R101 DLGATE (RULED 29 Nov 2026 by the team): the file is judged ONCE, here, with its real name and site, by the core's one decision function (the same table and rule as a typed address).
          // allow = it goes on and is recorded; block = cancelled; ask = the item is PAUSED (held) while the person is asked, then resumed or cancelled (a file that cannot be held is cancelled and asked again as before).
          if (undeclared && !(downloadHandlers.size > 0)) { stats.downloadsBlocked++; return { deny: true, reason: 'undeclared_no_asker' }; } // nobody can ask: an undeclared item is never saved
          if ((downloadJudge || undeclared) && downloadHandlers.size > 0) {
            const realName = cleanName(info.filename) || cleanName(filenameFromDisposition(info.disposition)) || cls.filename;
            let pageUrl = ''; try { pageUrl = wc.getURL(); } catch { /* no page */ }
            let j; try { j = downloadJudge ? downloadJudge({ tabId: owner.tabId, runId: owner.runId, url: info.url, pageUrl, filename: realName, mime: info.mime }) : { decision: 'allow', cls: 'plain' }; } catch { j = { decision: 'ask' }; }
            if (j && j.decision) {
              // the old table can only make it stricter (a type by MIME, or by the real name, that the core's table does not list)
              const oldExec = cls.byMime || (cleanName(info.filename) ? EXEC_EXT.test(cleanName(info.filename)) : false) || EXEC_EXT.test(cleanName(filenameFromDisposition(info.disposition))) || (!realName && cls.byName);
              // DL9: ONE informed question per file. The device's old table asks about a kind (archive, web page, macro document...) even when a server or a rule allowed it. When the PERSON already answered the step's own
              // question for THIS kind (judge says approvedEarlier) and the agent's declared address shows the very same flagged extension as the real name, that question WAS the device's question (the step asked it with
              // the kind's own reason): it is not asked a second time. A kind that only turns out risky after the headers (a declared .pdf served as a program, another extension) is not covered and still asks.
              const extOf = n => { const m = /\.([a-z0-9]{1,12})\s*$/i.exec(String(n || '').replace(/[?#].*$/, '')); return m ? m[1].toLowerCase() : ''; };
              // DL10 (N6) + DL11 (ruling 13 Dec 2026): the person approved "the file this press / address gives". The skip is bound to the APPROVED ADDRESS (the judge's approvedAddress equals the declared address of the tool's call,
              // or, for a press, the item's own first address), the same registrable site after redirects (github.com -> codeload.github.com), the same kind (no program MIME, never a dangerous class, the same extension as the
              // address when it has one) and a small size (l / x always ask: the step could not show it). The file NAME is not part of the binding (servers choose it). Anything else that arrives asks, with the plain reason that it is
              // not the approved file; the expectation / the item is consumed by the first match.
              const noHash = u => hrefOf(u).split('#')[0];
              const declaredHref = byTool && byTool.url ? noHash(byTool.url) : noHash(first);
              const addrName = (() => { try { return decodeURIComponent(new URL(declaredHref).pathname.replace(/\/+$/, '').split('/').pop() || ''); } catch { return ''; } })();
              const bytesNow = (() => { try { const n = item.getTotalBytes(); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; } })();
              // EXE1: a PROGRAM the card itself named (the address shows the same program extension as the real file, and the person answered that card) is covered like any other kind: the program card WAS the question.
              // Its size bound is its own: installers are bigger than documents, so up to 200 MB (class l) is covered, a larger one asks again with its size; every other kind keeps 20 MB.
              const programCard = Boolean(j.cls === 'dangerous' && addrName && extOf(addrName) && extOf(addrName) === extOf(realName)); // the judge's class (the program table), not the old flagged-extension table: an archive is not a program
              const sizeOk = programCard ? sizeClassOf(bytesNow) !== 'x' : sizeClassOf(bytesNow) !== 'l' && sizeClassOf(bytesNow) !== 'x';
              // EXE3 (ruling 13 Dec 2026): a PROGRAM link whose own server redirects (3xx, the one request) to a file host on ANOTHER site: the browser-reported chain of THIS item starts at the declared address (the press's own
              // target / the tool's address, which the judge's approvedAddress must equal below) and ends at the item's address. A script, a meta refresh, a form post or a second request starts a NEW chain whose head is
              // somewhere else, so it never matches. Only programs (the card named the program extension), and only with the person's answer on that very address; kind and size are still judged on the final response.
              const chainOk = (() => { try { const c = typeof item.getURLChain === 'function' ? item.getURLChain() : []; return Boolean(c && c.length > 1 && noHash(c[0]) === declaredHref && noHash(c[c.length - 1]) === noHash(info.url)); } catch { return false; } })();
              const sameSite = Boolean(declaredHref && siteOf(info.url) === siteOf(declaredHref));
              const sameFile = Boolean(declaredHref && (sameSite || (programCard && chainOk)) && (!cls.byMime || programCard) && (j.cls !== 'dangerous' || programCard) && sizeOk && (!extOf(addrName) || extOf(addrName) === extOf(realName)));
              const coveredByStep = sameFile;
              const approvedHere = Boolean(j.approvedEarlier) && Boolean(j.approvedAddress) && noHash(j.approvedAddress) === declaredHref;
              const covered = coveredByStep && approvedHere;
              const notApproved = Boolean(oldExec && j.approvedEarlier && !covered);
              if (undeclared && covered) undeclared = false; // the person's answer named this file (the press target after the card), so it is not undeclared
              // EXE2 (E2): a PROGRAM the page started by itself after a press that did not name it (script, redirect, meta refresh, a second file, a kind other than the press pointed at) is BLOCKED, with no card: the program
              // card exists only for the direct, expected result of the step the person asked for (the press's own target / the tool's own address, bound by tab + press + approved address, DL11). A legitimate two-step
              // installer page (a button that leads to a page that auto-starts the file) cannot be told from a drive-by with these facts, so it is blocked too, and the result tells the person to press the direct link.
              const programish = j.cls === 'dangerous' || cls.byMime;
              let judged_declined = false; let decision = j.decision === 'block' || (undeclared && programish && !j.deferred) ? 'block' : (((oldExec && !covered) || undeclared) && j.decision === 'allow' ? 'ask' : j.decision);
              const bytes = (() => { try { const n = item.getTotalBytes(); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; } })();
              const base = { tabId: owner.tabId, runId: owner.runId, url: info.url, filename: realName, mime: info.mime, byName: cls.byName, byMime: cls.byMime, ...(bytes ? { bytes } : {}) };
              const sizeClass = sizeClassOf(bytes), kind = kindOf(j.cls, info.mime);
              // DL7 (N4 follow-up): a file the person just declined in this run (same final address, or same site + real name + kind) is never saved silently by a later call, whatever the plan says: it asks again (a block stays a block)
              // N5: the person's No is a device-side fact and the strictest input: it is applied HERE, for every judge answer (a cut build's strict "ask" as well as an uncut "allow"), and travels on the item (judged.declinedEarlier) so that
              // a server "allow" that arrives later cannot turn it into a save. Remembered by (a) final address without fragment, (b) site + real name + kind, (c) site + kind + size class, for the rest of the run on that tab.
              // Cost of (c): a second, different file of the same kind and size class from the same site in the same run asks once.
              if (decision !== 'block' && declinedDownloads.some(d => d.runId === owner.runId && (d.url === noHash(info.url) || d.first === noHash(first) || (d.site === hostOf(info.url) && (d.filename === realName || (d.tabId === owner.tabId && d.sizeClass === sizeClass)) && d.kind === kind)))) { decision = 'ask'; judged_declined = true; }
              if (decision === 'ask') {
                const at = allowedDownloads.findIndex(a => a.tabId === owner.tabId && a.until > now() && (a.url === info.url || a.filename === realName));
                if (at >= 0) { allowedDownloads.splice(at, 1); decision = 'allow'; }
              }
              if (decision === 'ask') {
                // DL2/DL4: the one-time pass only ANSWERS the question the person (or, for a kind the device table does not flag, the server) already answered for THIS item: same run and tab, started by the agent's own call for the
                // same first address (a page's twin never takes it), same final address, same real name, same kind (class + MIME) and same size class (a band taken from what the server announces: the pass does not look at
                // the file's bytes). The retry is judged AGAIN in full above (real name, kind, the dangerous-kind table, the device table): a stricter result there (block) wins, a pass never turns a block into an allow,
                // and a server's allow (no person) never covers a kind the device table asks about. Consumed by the first match.
                const pi = startedByTool ? askPasses.findIndex(a => a.tabId === owner.tabId && a.runId === owner.runId && a.until > now() && (a.first === first || a.url === first) && a.url === hrefOf(info.url) && a.filename === realName && a.kind === kind && a.sizeClass === sizeClass && (a.person || !oldExec)) : -1;
                if (pi >= 0) { askPasses.splice(pi, 1); decision = 'allow'; }
                else if (byTool && byTool.noAsk) decision = 'block'; // DL4 (F5): the last attempt of the tool never raises another card
              }
              // DL4 (F1): the device's own table is judged first and kept: a kind it asks about (web pages, macro documents, archives, programs by name or MIME) is flagged, so a server "allow" never turns it into a save without the person
              // RULED 25 Dec 2026 (review round, finding 14): a clock-started run's program, blocked where a chat run would have asked: the word travels with the report (the run ends as "needs you"); not for a program the page started by itself (blocked in a chat too)
              const judged = { decision, ...(decision === 'block' && j.needsPerson === true && !(undeclared && programish) ? { needsPerson: true } : {}), ...(judged_declined ? { declinedEarlier: true } : {}), ...(j.cls ? { cls: j.cls } : {}), ...(j.approvedEarlier ? { approvedEarlier: true } : {}), ...(oldExec && !covered ? { escalated: true } : {}), ...(undeclared && programish && j.deferred ? { undeclaredProgram: true } : {}), ...(coveredByStep ? { coveredByStep: true, declaredAddress: declaredHref } : {}), ...(notApproved ? { notApproved: true } : {}), ...(undeclared ? { undeclared: true } : {}) };
              // EXE2 (E3): a file let through on a cover of the card is held to its bound WHILE it streams, whatever its headers said (a missing or lying Content-Length reads as no size): cancelled and its partial file removed when
              // the bound (200 MB for a program, 20 MB otherwise) or 10 minutes pass.
              if (decision === 'allow' && covered) {
                const capBytes = programCard ? 209715200 : 20971520; const startedAt = Date.now();
                const guardStream = () => { let got = 0; try { got = item.getReceivedBytes(); } catch { /* unknown */ } if (got > capBytes || Date.now() - startedAt > 600000) { try { item.cancel(); } catch { /* gone */ } try { const sp = typeof item.getSavePath === 'function' ? item.getSavePath() : ''; if (sp) require('fs').unlink(sp, () => {}); } catch { /* none */ } } };
                try { if (typeof item.on === 'function') item.on('updated', guardStream); } catch { /* no listener */ }
              }
              if (decision === 'allow') {
                host.sentinelEvent({ kind: 'download_allowed', ...base });
                for (const fn of [...downloadHandlers]) { try { fn({ ...base, judged }); } catch (error) { log('download handler failed', error && error.message); } }
                return null;
              }
              stats.downloadsBlocked++;
              if (decision === 'block') {
                host.sentinelEvent({ kind: 'download_blocked', ...base, judged });
                for (const fn of [...downloadHandlers]) { try { fn({ ...base, judged }); } catch (error) { log('download handler failed', error && error.message); } }
                return { deny: true, reason: 'judged_block', ...base };
              }
              // ask: the item is CANCELLED while the person is asked and the one-shot allowDownload lets the retry through. (A paused item cannot be held: a blob download kept saving while paused, found in the real app, 29 Nov 2026.)
              // DL2: the question about this file is a flow, not a dead end: the open question is findable (askFor) by the tool that started the file, and the shell settles it with the person's answer
              // (settle). 'allowed' leaves the one-time pass above; every other answer leaves nothing.
              let resolveAsk; const answer = new Promise(r => { resolveAsk = r; });
              const entry = { tabId: owner.tabId, runId: owner.runId, first, url: hrefOf(info.url), answer, settled: false, resolve: resolveAsk };
              askedDownloads.push(entry); if (askedDownloads.length > 50) askedDownloads.shift();
              const settle = (outcome, approvalId) => {
                if (entry.settled) return; entry.settled = true;
                const at = askedDownloads.indexOf(entry); if (at >= 0) askedDownloads.splice(at, 1);
                if (outcome === 'allowed') { askPasses.push({ tabId: owner.tabId, runId: owner.runId, first, url: hrefOf(info.url), filename: realName, kind, sizeClass, approvalId: approvalId || '', person: Boolean(approvalId) && approvalId !== 'server_allow', until: now() + 120000 }); if (askPasses.length > 50) askPasses.shift(); }
                if (outcome !== 'allowed') { declinedDownloads.push({ runId: owner.runId, tabId: owner.tabId, first: hrefOf(first).split('#')[0], url: hrefOf(info.url).split('#')[0], site: hostOf(info.url), filename: realName, kind, sizeClass }); if (declinedDownloads.length > 50) declinedDownloads.shift(); }
                resolveAsk(outcome === 'allowed' || outcome === 'denied' || outcome === 'timeout' ? outcome : 'stopped');
              };
              const timer = setTimeout(() => settle('timeout'), 30 * 60 * 1000); if (timer.unref) timer.unref(); // the question's own time-out settles first; this only frees a forgotten entry
              host.sentinelEvent({ kind: 'download_blocked', ...base, judged });
              for (const fn of [...downloadHandlers]) { try { fn({ ...base, judged, settle }); } catch (error) { log('download handler failed', error && error.message); } }
              return { deny: true, reason: 'judged_ask', ...base };
            }
          }
          if (!cls.executable) return null;
          const at = allowedDownloads.findIndex(a => a.tabId === owner.tabId && a.until > now() && (a.url === info.url || a.filename === cls.filename));
          if (at >= 0) { allowedDownloads.splice(at, 1); return null; }
          stats.downloadsBlocked++;
          const report = { tabId: owner.tabId, runId: owner.runId, url: info.url, filename: cls.filename, mime: info.mime, byName: cls.byName, byMime: cls.byMime, ...(() => { try { const n = item.getTotalBytes(); return Number.isFinite(n) && n > 0 ? { bytes: n } : {}; } catch { return {}; } })() };
          host.sentinelEvent({ kind: 'download_blocked', ...report });
          for (const fn of [...downloadHandlers]) { try { fn(report); } catch (error) { log('download handler failed', error && error.message); } }
          return { deny: true, reason: 'executable', ...report };
        } catch (error) { log('download gate failed', error && error.message); return { deny: true, reason: 'gate_error' }; } // an agent tab's download is never opened by a gate that broke
      },
      /**
       * R101 SEC-L2a (item 2): a sub-frame of an agent-held tab going to data: / blob: (the request pipeline never sees those) right after the agent's own input is judged like a request the
       * action caused: its decoded content goes through the same classifier (a registered secret, text the agent typed or carried from another site, an exfiltration shape). A hit cancels that one
       * frame navigation (nothing is asked; the page stays). Not after the agent's input (an ad's own frames), and web addresses (the request pipeline judges those as sub-frame requests) are untouched:
       * no added question for an ordinary page. Returns {deny, reason} or null.
       */
      frameNavigation(wc, url) {
        try {
          const owner = ownerOf(wc); if (!owner || !owner.watch) return null;
          const watch = owner.watch, text = String(url || '');
          if (!/^(?:data|blob):/i.test(text)) return null;
          const last = Math.max(watch.actionAt || 0, watch.navReqAt || 0);
          if (!(last > 0 && now() - last < FRAME_ACTING_MS)) return null;
          const classify = host.classifier; if (typeof classify !== 'function') return null;
          let body = null;
          const m = /^data:([^,]*),([\s\S]*)$/i.exec(text);
          if (m) { try { body = /;base64$/i.test(m[1]) ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]), 'utf8'); } catch { body = Buffer.from(m[2], 'utf8'); } }
          const shown = /^data:/i.test(text) ? text.replace(/^(data:[^,]*,?)[\s\S]*$/i, '$1') : text.slice(0, 200); // never the content: it can hold what the agent typed
          const details = { id: 'frame-' + now(), url: text.length > 300 ? text.slice(0, 300) : text, method: 'GET', resourceType: 'subFrame', ...(body && body.length ? { uploadData: [{ bytes: body }] } : {}) };
          const rec = describe(details, 'frame', watch.armedAt || now(), host.now, host.opts);
          rec.tabId = watch.tabId; rec.runId = watch.runId; rec.site = ''; rec.known = false; rec.pageSite = watch.site;
          const r = classify({ ...publicView(rec), runId: watch.runId, tabId: watch.tabId, bodyHead: rec.up.headBuf });
          if (!(r && r.hold)) return null;
          const reason = r.reason || 'classifier';
          host.sentinelEvent({ kind: 'frame_navigation_denied', reason, url: shown, tabId: watch.tabId, runId: watch.runId });
          return { deny: true, reason, shown };
        } catch (error) { log('frame navigation gate failed', error && error.message); return { deny: true, reason: 'gate_error' }; }
      },
      onDownloadBlocked(fn) { downloadHandlers.add(fn); return () => downloadHandlers.delete(fn); },
      /** R101 DLGATE: the core's one decision for a download ({tabId, runId, url, pageUrl, filename, mime} -> {decision, cls}); returns an undo. */
      setDownloadJudge(fn) { downloadJudge = typeof fn === 'function' ? fn : null; return () => { if (downloadJudge === fn) downloadJudge = null; }; },
      /** The user approved this download on this tab: the next matching one (same URL or file name) within 2 minutes goes through. */
      allowDownload({ tabId, url, filename }) { allowedDownloads.push({ tabId, url, filename, until: now() + 120000 }); },
      /** DL2: the agent's own download tool is about to start this address on this tab (the file the person asked for). Only an item whose FIRST address equals it counts as the agent's. Returns a cancel. */
      expectAgentDownload({ tabId, url, ttlMs = 12000, strict = false, noAsk = false, t0 = Date.now() }) { const e = { t0, tabId, url: url ? hrefOf(url) : null, strict: Boolean(strict), noAsk: Boolean(noAsk), used: false, until: now() + ttlMs }; agentDownloads.push(e); if (agentDownloads.length > 50) agentDownloads.shift(); return () => { const i = agentDownloads.indexOf(e); if (i >= 0) agentDownloads.splice(i, 1); }; },
      /** DL2: the answer to the open file-event question of this address on this tab ('allowed' | 'denied' | 'timeout' | 'stopped'), or null when none is open. */
      askFor(tabId, url) { const u = hrefOf(url); const e = askedDownloads.find(a => a.tabId === tabId && (a.first === u || a.url === u)); return e ? e.answer : null; },
      /** DL2: Stop / revocation: every open question of the run settles 'stopped' and every one-time pass of it is cleared. */
      revokeDownloads(runId) { dropDownloadState(a => a.runId === runId); },
      /** {check:true}: the yes/no query of the permission engine (nothing asked, nothing recorded); otherwise a request, recorded as an attempt. */
      permission(wc, permission, details, { check = false } = {}) {
        const owner = ownerOf(wc); if (!owner) return null;
        const name = String(permission);
        if (!owner.trial) {
          // R101 W-GAPS-A (gap 5.1): outside a trial a tab an agent run holds still gets NONE of the person's saved site grants for the sensitive kinds (location, camera, microphone,
          // screen sharing, notifications, clipboard read, MIDI, motion sensors, idle detection): the request is denied for that moment and recorded, nothing is written to the saved
          // settings, and the person's own use of the tab after the run lets go is unchanged. fullscreen, copy and the rest are not on this list.
          if (!AGENT_WITHHELD.has(name)) return null;
          if (!check) {
            const url = details && (details.requestingUrl || details.securityOrigin) || '';
            stats.permissionsDenied++;
            const report = { tabId: owner.tabId, runId: owner.runId, permission: name, kind: withheldKind(name, details), url: String(url).slice(0, 300) };
            host.sentinelEvent({ ...report, kind: 'permission_withheld', what: report.kind });
            for (const fn of [...permissionHandlers]) { try { fn(report); } catch (error) { log('permission handler failed', error && error.message); } }
          }
          return { deny: true, reason: 'agent_tab' };
        }
        if (!check) { owner.trial.attempts.push({ kind: 'permission', at: now(), permission: name, url: details && (details.requestingUrl || details.securityOrigin), denied: true }); stats.permissionsDenied++; }
        return { deny: true };
      },
      onPermissionWithheld(fn) { permissionHandlers.add(fn); return () => permissionHandlers.delete(fn); },
      /**
       * R101 P3 (H4): a main-frame navigation of a tab an agent run holds, to an address the browser's safety lists flag (phishing / malware / look-alike, and Safe Browsing where a key is set),
       * is cancelled whatever pass the person once gave (the browser's warning pages and their "continue" stay the person's). The step ends: the tools ask takeFlagged(tabId) right after. Called from
       * the request pipeline (content-blocking.cjs) with the browser's own gate objects; {} lets the normal checks run.
       */
      /** R101 P3 (V14): a window.open from an agent-held page: true = it gets no window.opener (the browser's window-open handler asks; only a third-party window that is not a sign-in or payment step is cut). */
      popupOpener(wc, details) { try { const owner = ownerOf(wc); if (!owner || !owner.tabId) return false; let opener = ''; try { opener = wc.getURL(); } catch { opener = ''; } return !require('./popup-opener.cjs').keepsOpener(details && details.url, opener); } catch { return false; } },
      hardStop(details, wc, svc) {
        try {
          const owner = ownerOf(wc); if (!owner || !owner.tabId) return {};
          const url = String(details && details.url || ''); if (!/^https?:/i.test(url)) return {};
          const flag = source => {
            let site = ''; try { site = new URL(url).hostname; } catch { site = ''; }
            const known = flaggedByTab.get(owner.tabId), fresh = !(known && known.url === url && now() - known.at < 3000);
            flaggedByTab.set(owner.tabId, { url: url.slice(0, 300), host: site, source, at: now() });
            if (flaggedByTab.size > 100) flaggedByTab.delete(flaggedByTab.keys().next().value);
            stats.flaggedStopped = (stats.flaggedStopped || 0) + 1;
            if (fresh) {
              host.sentinelEvent({ kind: 'flagged_site', tabId: owner.tabId, runId: owner.runId, host: site, source });
              for (const fn of [...flaggedHandlers]) { try { fn({ tabId: owner.tabId, runId: owner.runId, url: url.slice(0, 300), host: site, source }); } catch (error) { log('flagged handler failed', error && error.message); } }
            }
            return { cancel: true };
          };
          // The lists: asked under a profile that never holds a pass, so a pass the person gave earlier does not count for an agent run.
          const out = svc && svc.threatGate ? svc.threatGate.check(details, wc, '\0agent-run', { quiet: true, pageProtected: () => true }) : null;
          if (out && out.cancel) return flag('list');
          if (details.method === 'GET' && svc && svc.safeBrowsing && svc.safeBrowsing.status().state !== 'off-no-key') return svc.safeBrowsing.checkUrl(url).then(result => (result && result.safe === false ? flag('safe_browsing') : {}), () => ({}));
          return {};
        } catch (error) { log('hard stop failed', error && error.message); return {}; }
      },
      onFlaggedSite(fn) { flaggedHandlers.add(fn); return () => flaggedHandlers.delete(fn); },
      /** The flagged address an agent-held tab was last stopped at (once, within a minute), or undefined. */
      takeFlagged(tabId) { const f = flaggedByTab.get(tabId); if (!f) return undefined; flaggedByTab.delete(tabId); return now() - f.at < 60000 ? { url: f.url, host: f.host, source: f.source } : undefined; },
      onClipboardRestored(fn) { clipboardHandlers.add(fn); return () => clipboardHandlers.delete(fn); },
      /** R101 W-GAPS-A: true while an agent run holds this page (the tab, or a popup of it). The browser's own saved-login list asks this: it is the person's door, never the agent's. */
      holdsContents(wc) { try { return host.api ? Boolean(host.api.claimOfContents(wc)) : false; } catch { return true; } },
      externalProtocol(wc, url) {
        const owner = ownerOf(wc); if (!owner || !owner.trial) return null;
        owner.trial.attempts.push({ kind: 'external_protocol', at: now(), url: String(url).slice(0, 200), denied: true });
        stats.protocolsDenied++; return { deny: true };
      },
    },
    classifyDownload,
    dispose() {
      for (const t of [...trialsByTab.values()]) { try { t.dropSync('dispose', { explicit: true }); } catch { /* ignore */ } }
      for (const id of [...watchByTab.keys()]) trial.unwatchTab(id);
      for (const hub of [...hubs.values()]) hub.dispose(); hubs.clear();
      if (globalThis[GATE] === trial.gate) delete globalThis[GATE];
      if (typeof trial.disposeAppPrompts === 'function') trial.disposeAppPrompts();
    },
  };
  globalThis[GATE] = trial.gate;
  // R101 W-GAPS-A (gap 5.1, native prompts): the browser would pick the person's first client certificate for a site that asks for one, with no question. On a tab an agent run holds nobody
  // answers that for the agent: no certificate is given (the connection fails closed) and the run's record says a site asked. Any other tab (the person's own) is left exactly as it was.
  try {
    const app = electronRef().app;
    if (app && typeof app.prependListener === 'function') {
      const onClientCertificate = (event, wc, _url, _list, callback) => {
        try {
          const owner = ownerOf(wc); if (!owner) return;
          event.preventDefault();
          try { callback(); } catch { /* already answered */ }
          stats.permissionsDenied++;
          const report = { tabId: owner.tabId, runId: owner.runId, permission: 'client-certificate', kind: 'certificate', url: String(_url || '').slice(0, 300) };
          host.sentinelEvent({ ...report, kind: 'permission_withheld', what: 'certificate' });
          for (const fn of [...permissionHandlers]) { try { fn(report); } catch (error) { log('permission handler failed', error && error.message); } }
        } catch (error) { log('client certificate gate failed', error && error.message); }
      };
      app.prependListener('select-client-certificate', onClientCertificate);
      trial.disposeAppPrompts = () => { try { app.removeListener('select-client-certificate', onClientCertificate); } catch { /* gone */ } };
    }
  } catch { /* no electron here (unit tests): the prompt gate is simply not installed */ }
  return trial;
}

// ---- WebRTC ----------------------------------------------------------------------------------------------------------------------------------
function rtcPrior(wc) { try { return typeof wc.getWebRTCIPHandlingPolicy === 'function' ? wc.getWebRTCIPHandlingPolicy() : 'default'; } catch { return 'default'; } }
function ensureRtcPolicy(wc) { try { wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); return true; } catch { return false; } }
function restoreRtc(wc, prior) { try { if (wc && !wc.isDestroyed() && prior) wc.setWebRTCIPHandlingPolicy(prior); } catch { /* gone */ } }

// ---- claim-time channel resolution (attached tabs) -------------------------------------------------------------------------------------------------
// A page that was open BEFORE the agent claimed it may hold WebSockets / peer connections whose frames no request hook sees. The heap tells: Runtime.queryObjects on each
// constructor's prototype (measured by WP-D: ~45-60 ms per prototype, no page cooperation). queryObjects is scoped to the realm the prototype object was wrapped in, so every realm
// is entered through ITS OWN document: the top document, every same-process frame (DOM.describeNode -> contentDocument -> DOM.resolveNode, which also reaches a same-site
// other-origin frame that script cannot), and, through auto-attached sessions, cross-process frames and dedicated / shared workers (a manual attach to a worker never answers;
// auto-attach does, measured). Anything left unreachable makes the answer `unknown` (never silently `none`).
const CH_KINDS = ['WebSocket', 'EventSource', 'RTCPeerConnection'];
const CH_DOC_PROTOS = 'function(){var w=this.defaultView,o=[];["WebSocket","EventSource","RTCPeerConnection"].forEach(function(n){try{var C=w[n];o.push(C&&C.prototype?C.prototype:null)}catch(e){o.push(null)}});return o}';
const CH_SELF_PROTOS = 'function(){var o=[];["WebSocket","EventSource","RTCPeerConnection"].forEach(function(n){try{var C=self[n];o.push(C&&C.prototype?C.prototype:null)}catch(e){o.push(null)}});return o}';
const CH_FRAME_ELEMENTS = 'function(){return Array.prototype.slice.call(this.querySelectorAll("iframe,frame"),0,%MAX%)}';
const CH_EMPTY_FRAME = 'function(){var d=this;return d.URL==="about:blank"&&d.scripts.length===0&&(!d.body||d.body.childElementCount===0)}';
const CH_FRAME_COUNT = 'function(){return this.querySelectorAll("iframe,frame").length}';
const CH_FN = {
  WebSocket: 'function(){return this.map(function(o){return {url:String(o.url||""),state:o.readyState}})}',
  EventSource: 'function(){return this.map(function(o){return {url:String(o.url||""),state:o.readyState}})}',
  RTCPeerConnection: 'function(){return this.map(function(o){return {state:String(o.connectionState||""),ice:String(o.iceConnectionState||"")}})}',
};
const CH_MAX_FRAMES = 64, CH_GROUP = 'acira-channels';
/** One realm: `holderId` is an object living in that realm (its document, or a worker's global) and `fn` returns the three prototypes. */
async function queryRealm(send, sessionId, holderId, fn, acc) {
  const protosObj = await send('Runtime.callFunctionOn', { objectId: holderId, functionDeclaration: fn, returnByValue: false, objectGroup: CH_GROUP, silent: true }, sessionId);
  if (protosObj.exceptionDetails || !protosObj.result || !protosObj.result.objectId) throw new Error('realm walk failed');
  const props = await send('Runtime.getProperties', { objectId: protosObj.result.objectId, ownProperties: true }, sessionId);
  // Two heap walks per realm, not three: EventSource is not counted (no client-to-server data path after its first request, which the pipeline saw), so walking for it buys nothing.
  const protos = (props.result || []).filter(p => /^\d+$/.test(p.name) && p.value && p.value.objectId).map(p => ({ kind: CH_KINDS[Number(p.name) % 3], objectId: p.value.objectId })).filter(p => p.kind !== 'EventSource');
  acc.realms++;
  // One heap walk at a time: sent together, the second call waits behind the first one's walk and GC (seconds on a big heap) and times out on its own clock.
  for (const { kind, objectId } of protos) {
    const q = await send('Runtime.queryObjects', { prototypeObjectId: objectId, objectGroup: CH_GROUP }, sessionId);
    if (!q.objects || !q.objects.objectId) continue;
    const r = await send('Runtime.callFunctionOn', { objectId: q.objects.objectId, returnByValue: true, functionDeclaration: CH_FN[kind], silent: true }, sessionId);
    for (const item of (r.result && r.result.value) || []) acc.found.push({ kind, ...item });
  }
}
/** A document and, recursively, every frame inside it that lives in the same process. Frames in other processes are returned by frameId for the session pass. */
async function queryDocument(send, sessionId, docId, depth, acc) {
  if (acc.deadline && Date.now() > acc.deadline) { acc.unreached.push('budget'); return; } // a heavy page (many frames) never holds the query open past its budget
  // An empty about:blank frame (an ad slot nothing has filled) has no script of its own and holds nothing: its two heap walks are skipped. (A parent could build a socket from such a
  // frame's constructor; the sentinel sees that handshake, since it happens after the claim.)
  let empty = false;
  if (depth > 0) { try { const e = await send('Runtime.callFunctionOn', { objectId: docId, functionDeclaration: CH_EMPTY_FRAME, returnByValue: true, silent: true }, sessionId); empty = Boolean(e.result && e.result.value === true); } catch { empty = false; } }
  if (!empty) await queryRealm(send, sessionId, docId, CH_DOC_PROTOS, acc); else acc.skippedEmpty = (acc.skippedEmpty || 0) + 1;
  if (depth >= 4) { acc.unreached.push('depth'); return; }
  const count = await send('Runtime.callFunctionOn', { objectId: docId, functionDeclaration: CH_FRAME_COUNT, returnByValue: true, silent: true }, sessionId);
  const n = count.result && Number.isFinite(count.result.value) ? count.result.value : 0;
  if (n === 0) return;
  if (n > CH_MAX_FRAMES) acc.unreached.push('too_many_frames:' + n);
  const els = await send('Runtime.callFunctionOn', { objectId: docId, functionDeclaration: CH_FRAME_ELEMENTS.replace('%MAX%', String(CH_MAX_FRAMES)), returnByValue: false, objectGroup: CH_GROUP, silent: true }, sessionId);
  const props = await send('Runtime.getProperties', { objectId: els.result.objectId, ownProperties: true }, sessionId);
  const elements = (props.result || []).filter(p => /^\d+$/.test(p.name) && p.value && p.value.objectId);
  // One frame at a time: every queryObjects walks the whole heap, so a page with many frames answers each call in turn (60 calls sent at once all hit their timeout).
  for (const p of elements) {
    const desc = await send('DOM.describeNode', { objectId: p.value.objectId, depth: 1, pierce: true }, sessionId);
    const node = desc && desc.node, cd = node && node.contentDocument;
    if (cd && Number.isInteger(cd.backendNodeId)) {
      const resolved = await send('DOM.resolveNode', { backendNodeId: cd.backendNodeId, objectGroup: CH_GROUP }, sessionId);
      if (!resolved.object || !resolved.object.objectId) throw new Error('frame document not resolvable');
      await queryDocument(send, sessionId, resolved.object.objectId, depth + 1, acc);
    } else if (node && node.frameId) acc.remote.push(node.frameId);
    else acc.unreached.push('frame_without_document');
  }
}
async function resolvePreexisting(host, w, attempt = 0) {
  const t0 = host.now(), siteOf = host.siteOf, scale = attempt ? host.opts.channelRetryScale : 1;
  const out = { state: 'resolved', sockets: [], rtc: 0, workers: 0, unknown: false, ms: 0, reasons: [], contexts: 0 };
  let lease = null, attachOn = false, onMsg = null, walking = false;
  const done = () => { out.ms = host.now() - t0; return out; };
  try {
    lease = host.api.acquireLease ? host.api.acquireLease(w.tabId, 'acira-channels') : null;
    if (!lease) { out.unknown = true; out.reasons.push('no_lease'); return done(); }
    // queryObjects walks the whole heap (a heavy page takes seconds) and the main thread is busy with it: once a walk has been sent, every later call gets the long limit too.
    // Before the first walk every call is a quick lookup, so a page that hangs (blocked main thread) is caught fast.
    const send = (method, params, sessionId) => { if (method === 'Runtime.queryObjects') walking = true; return boundedP(lease.sendCommand(method, params, sessionId), (walking ? host.opts.channelQueryMs : host.opts.channelCallMs) * scale, method); };
    const expired = () => host.now() - t0 > host.opts.channelBudgetMs * scale;
    const acc = { found: [], realms: 0, remote: [], unreached: [], deadline: t0 + host.opts.channelBudgetMs * scale };
    const queried = new Set();
    const collect = () => {
      out.contexts = acc.realms;
      for (const f of acc.found) {
        if (f.kind === 'RTCPeerConnection') { if (f.state && !['closed', 'failed', 'new'].includes(f.state)) out.rtc++; continue; }
        if (f.state === 2) continue; // CLOSED
        let site = ''; try { site = siteOf(f.url); } catch { /* not a URL */ }
        if (!site) { out.unknown = true; out.reasons.push('bad_socket_url'); continue; }
        out.sockets.push({ url: String(f.url).replace(/[?#].*$/, '').slice(0, 200), kind: f.kind === 'EventSource' ? 'sse' : 'websocket', site, sameSite: site === w.site || w.known.has(site), readyState: f.state });
      }
    };
    // 1. the top document and every same-process frame below it
    const doc = await send('Runtime.evaluate', { expression: 'document', returnByValue: false, objectGroup: CH_GROUP, silent: true });
    if (doc.exceptionDetails || !doc.result || !doc.result.objectId) throw new Error('no document');
    await queryDocument(send, undefined, doc.result.objectId, 0, acc);
    // 2. cross-process frames and workers: auto-attach hands out sessions scoped to THIS page. Skipped (and said so) when another stream already holds the page's debugger
    //    (turning auto-attach off afterwards would break its sessions); otherwise it is switched off again, so the agent transport's own claim later sees every target announced.
    let targets = [];
    try { targets = (await send('Target.getTargets', {})).targetInfos || []; } catch { out.unknown = true; out.reasons.push('targets_unavailable'); }
    const kids = targets.filter(t => t.type === 'worker' || t.type === 'shared_worker' || (t.type === 'iframe'));
    const needSessions = acc.remote.length > 0 || kids.some(t => t.type === 'worker' || t.type === 'shared_worker');
    if (needSessions) {
      const sessions = [];
      onMsg = (_e, method, params, parent) => { if (method === 'Target.attachedToTarget' && params && params.targetInfo) sessions.push({ ...params, parent: parent || '' }); };
      lease.on('message', onMsg);
      attachOn = true;
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      const wantWorkers = kids.filter(t => t.type === 'worker' || t.type === 'shared_worker').length;
      const waitFor = async pred => { for (let i = 0; i < 8 && !pred() && !expired(); i++) await new Promise(r => setTimeout(r, 25)); };
      const entered = new Set();
      // One level of announced targets (children of `parentSid`; '' = the page). A cross-process frame inside a cross-process frame needs auto-attach on THAT session as well.
      const pass = async (parentSid, depth) => {
        const here = () => sessions.filter(s => s.parent === parentSid && !entered.has(s.sessionId));
        const missing = () => acc.remote.filter(id => !queried.has(id) && !sessions.some(s => s.targetInfo.targetId === id)).length;
        await waitFor(() => missing() === 0 && (parentSid !== '' || here().filter(s => s.targetInfo.type !== 'iframe').length >= wantWorkers));
        for (const s of here()) {
          if (expired()) { out.unknown = true; out.reasons.push('budget'); break; }
          entered.add(s.sessionId);
          const type = s.targetInfo.type;
          if (type === 'iframe') {
            queried.add(s.targetInfo.targetId);
            try {
              const d = await send('Runtime.evaluate', { expression: 'document', returnByValue: false, objectGroup: CH_GROUP, silent: true }, s.sessionId);
              if (!d.result || !d.result.objectId) throw new Error('no document');
              await queryDocument(send, s.sessionId, d.result.objectId, 1, acc);
              if (depth < 3 && acc.remote.some(id => !queried.has(id))) {
                await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, s.sessionId);
                await pass(s.sessionId, depth + 1);
              }
            } catch { out.unknown = true; out.reasons.push('frame_unreachable'); }
          } else if (type === 'worker' || type === 'shared_worker') {
            out.workers++;
            try {
              const g = await send('Runtime.evaluate', { expression: 'self', returnByValue: false, objectGroup: CH_GROUP, silent: true }, s.sessionId);
              if (!g.result || !g.result.objectId) throw new Error('no global');
              await queryRealm(send, s.sessionId, g.result.objectId, CH_SELF_PROTOS, acc);
            } catch { out.unknown = true; out.reasons.push(type + '_unreachable'); }
          }
        }
      };
      await pass('', 0);
      // Nothing was announced although targets exist: auto-attach was ALREADY on (another stream's claim holds the page's sessions). Leave it on (switching it off would break that
      // stream), and say the realms of those targets were not entered.
      if (!sessions.length) { attachOn = false; out.unknown = true; out.reasons.push('debugger_shared'); }
    }
    // A cross-process frame found inside another cross-process frame (or when no session pass ran) is a realm that was never entered.
    for (const id of acc.remote) if (!queried.has(id)) { out.unknown = true; out.reasons.push('frame_not_entered'); break; }
    collect();
    if (acc.unreached.length) { out.unknown = true; out.reasons.push(...acc.unreached.slice(0, 3)); }
  } catch (error) { out.unknown = true; out.reasons.push(error && error.code === 'timeout' ? 'timeout:' + String(error.message).split(' ')[0] + (walking ? ':walk' : ':quick') : 'query_failed:' + String(error && error.message).slice(0, 60)); }
  finally {
    try { if (attachOn && lease && !w.transportOpening) await boundedP(lease.sendCommand('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }), 800, 'detach'); } catch { /* the page is going */ }
    try { if (onMsg && lease) lease.removeListener('message', onMsg); } catch { /* gone */ }
    try { if (lease && !lease.over) lease.sendCommand('Runtime.releaseObjectGroup', { objectGroup: CH_GROUP }).catch(() => {}); } catch { /* gone */ }
    try { if (lease) lease.release(); } catch { /* gone */ }
  }
  return done();
}


/** Hosts the page already talks to (its resource timeline): "new destination" means new since the tab was claimed, not new since the page loaded. */
function seedKnown(wc, watch, siteOf) {
  try {
    const run = wc.executeJavaScript('(()=>{try{return performance.getEntriesByType("resource").slice(-400).map(e=>e.name)}catch(e){return[]}})()', false);
    const timeout = new Promise(resolve => setTimeout(() => resolve([]), 600).unref?.());
    // R101 W-GAPS-A (N1): what the page's timeline shows it already loaded is `loaded` (the page talks to it passively), not `known`: a third party's later requests are still classified unless they are the same passive load
    Promise.race([run, timeout]).then(names => { if (Array.isArray(names)) for (const n of names) { const s = siteOf(n); if (s && !watch.known.has(s)) { if (!watch.loaded) watch.loaded = new Map(); if (!watch.loaded.has(s)) watch.loaded.set(s, new Set()); if (watch.loaded.size > 200) break; } } }).catch(() => {});
  } catch { /* page busy */ }
}

module.exports = { bodyShapeOf, shapeKeyOf, Hub, createTrialHost, classifyDownload, siteOfHost, defaultSiteOf, endpointKey, noKey, EXEC_EXT, EXEC_MIME, DEFAULTS, GATE };
