'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Dashlane vault bridge: use the vault a person ALREADY has in Dashlane, through Dashlane's own command line tool (`dcli`), without the model ever seeing a secret.
// Runs in the browser's main process only. Interface: see the top of manager.cjs. Shared safety helpers: cli-base.cjs.
//
//  - Only a NATIVE dcli (dcli.exe on Windows) is ever run, by absolute path, with a fixed argument array and no shell. A .cmd/.ps1 wrapper is reported, never run.
//  - Acira never asks for, sees or stores the Dashlane master password or any 2FA code. The person signs in in their own terminal (`dcli sync`); dcli keeps its own
//    device registration and (by default) the master password in the OS keychain. Acira just runs fixed READ commands. No session or token passes through Acira,
//    and DASHLANE_* variables in our own environment (master password, service keys) are stripped from the child.
//  - dcli has no "find by exact origin": `dcli password url=<host> -o json` is a fuzzy url/title match that returns the FULL entries. We parse that in memory, keep
//    only an id + masked username + "has 2FA", and re-check every saved URL here against the EXACT origin with the browser's own rules (exact, or http->https
//    upgrade; never the same-site rule). Nothing the CLI returned is kept: the secrets die with the parse.
//  - At fill time ONE entry is fetched fresh by id, its URLs are validated again against the LIVE origin, and only {origin, username, password} is returned to the
//    shell fill path (which runs after Windows Hello). The 2FA code comes from dcli's own `-f otp`, so no seed is ever needed here.
//  - CLI output is untrusted data: size capped, tolerant JSON, bounded counts. Every error is a cli-base BridgeError with fixed text: no CLI output, username or URL
//    ever reaches an error, a log or an audit line. stdin is closed at once so dcli can never wait for a prompt Acira cannot answer.
//
// UNVERIFIED (no real dcli was run; each item is from the public dcli docs or the research notes, see .scratch/builders/V2-bridgeC.md):
//   - the JSON keys of `dcli password -o json` entries (read case-insensitively: id, url/urls, login, email, secondaryLogin, password, otp*), and that ids look like `{GUID}`
//   - that `id=<id>` accepts the id exactly as printed (with braces) and `url=<host>` matches the host inside a saved URL
//   - `-f otp -o console` prints the current code (plus remaining time) and nothing that looks like another 6-10 digit number
//   - how a signed-out / locked dcli fails without a terminal (stderr wording is only used to pick a fixed state, see classifyFailure)
//   - `dcli --version`
const nodeChild = require('node:child_process');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const {normalizeOrigin} = require('../../passwords/origin-match.cjs');
const {BridgeError, fail, maskUsername, bestMatch, assertSameSite, findExecutable, personCheck, runCli, zero, childEnv, createHandleTable} = require('./cli-base.cjs');

const ID = 'dashlane';
const NAME = 'Dashlane';
const TIMEOUT = Object.freeze({list: 20_000, fill: 20_000, probe: 8_000, connect: 25_000, version: 4_000});
const MAX_OUTPUT = 2 * 1024 * 1024;
const MAX_ROWS = 300;        // entries read from one reply
const MAX_URLS = 25;         // saved URLs read per entry
const MAX_RESULTS = 20;      // rows returned for one site
const MAX_USERNAME = 512;
const MAX_PASSWORD = 4096;
const DETECT_TTL_MS = 30_000;
const PROBE_TTL_MS = 20_000;
const PROBE_ID = 'acira-status-probe';
const ITEM_ID = /^[A-Za-z0-9{][A-Za-z0-9{}_-]{5,79}$/;   // `{GUID}`; never starts with "-" (that would be read as an option)
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/i;

/** How to set it up on this system. A command stands here only where the maker's own page gives it for that system; elsewhere the step names the maker's address. Windows keeps every word. */
function setupGuide(platform = process.platform) {
  const win = platform === 'win32', mac = platform === 'darwin';
  return {
    title: 'Set up the Dashlane command line tool (dcli)',
    install: win ? 'winget install Dashlane.CLI' : 'brew install dashlane/tap/dashlane-cli',
    steps: [
      win ? 'Install the native Dashlane CLI with the command above (or download dcli-win-x64.exe from github.com/Dashlane/dashlane-cli/releases and keep it in a folder on your PATH). Acira runs only the native program, never a script wrapper.'
        : 'Install the Dashlane CLI with the command above (it needs Homebrew, brew.sh), or follow cli.dashlane.com/install.',
      'Open your own terminal and run: dcli sync. Enter your email, the code Dashlane asks for and your master password THERE. Acira never sees them.',
      `Acira needs dcli to remember your master password, which is its default${win ? ' (stored in the Windows credential store)' : ''}. If you turned that off with dcli configure save-master-password false, turn it back on with dcli configure save-master-password true.`,
      `Be aware: while this is set up, any program that runs as you can read your vault through dcli. Acira only releases a login for the exact website, after ${personCheck(platform)}, straight into the page.`,
      'Come back here and press Connect.',
    ],
  };
}
const SHIM_NOTE = 'Only a script wrapper (.cmd/.ps1) of the Dashlane CLI was found. Install the native dcli.exe: winget install Dashlane.CLI.';

/** Which fixed state / code a failed dcli run means. The text is read here only and is never kept, returned or logged. */
function classifyFailure(stderr) {
  const value = String(stderr || '').slice(0, 4000).toLowerCase();
  if (/no (matching|result|password|entr|item)|not found|nothing found/.test(value)) return 'not_found';
  if (/master password|unlock|locked/.test(value)) return 'locked';
  if (/log ?in|sign ?in|register|authenticat|device|not .*(logged|connected|synced)|email|interactive|prompt|\btty\b|stdin/.test(value)) return 'needs_login';
  return undefined;
}

const parseLoose = buffer => {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_OUTPUT) return fail('too_large');
  const source = buffer.toString('utf8').replace(/^\uFEFF/, '');
  let tries = 0;
  for (const m of source.matchAll(/^[ \t]*[[{]/gm)) {
    if (tries++ >= 5) break;
    try { return JSON.parse(source.slice(m.index)); } catch { /* try the next candidate start */ }
  }
  return fail('bad_output');
};
const fieldMap = row => { const out = Object.create(null); for (const [k, v] of Object.entries(row)) out[k.toLowerCase()] = v; return out; };
const text = (value, max) => (typeof value === 'string' && value.length <= max ? value : '');

/** The entries of a `dcli password -o json` reply (an array, or an object wrapping one). */
function rowsOf(data) {
  if (Array.isArray(data)) return data.slice(0, MAX_ROWS);
  if (data && typeof data === 'object') {
    for (const key of ['credentials', 'passwords', 'items', 'results', 'data']) if (Array.isArray(data[key])) return data[key].slice(0, MAX_ROWS);
    return [data];
  }
  return fail('bad_output');
}

/** One entry -> {id, urls, username, password, hasTotp}; null when it is not a usable login. Secrets are only ever held by the caller for as long as it needs them. */
function readEntry(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const f = fieldMap(row);
  const id = text(f.id, 80);
  if (!ITEM_ID.test(id)) return null;
  const urls = [];
  const addUrl = value => {
    if (urls.length >= MAX_URLS) return;
    if (typeof value === 'string' && value) urls.push(value);
    else if (value && typeof value === 'object' && typeof value.url === 'string') urls.push(value.url);
  };
  addUrl(f.url);
  if (Array.isArray(f.urls)) for (const value of f.urls.slice(0, MAX_URLS)) addUrl(value);
  const username = text(f.login, MAX_USERNAME) || text(f.email, MAX_USERNAME) || text(f.secondarylogin, MAX_USERNAME);
  const hasTotp = Object.keys(f).some(key => key.startsWith('otp') && typeof f[key] === 'string' && f[key].length > 0);
  return {id, urls, username, password: text(f.password, MAX_PASSWORD), hasTotp};
}
const sameId = (a, b) => String(a).replace(/[{}]/g, '').toLowerCase() === String(b).replace(/[{}]/g, '').toLowerCase();

/** The current 2FA code in dcli's console output (a code, maybe followed by the time left). Digits only, 6-10 of them, as a whole token. */
function readCode(buffer) {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length > 4096) return null;
    const match = /(?<![\w.:-])(\d{6,10})(?![\w.:-])/.exec(buffer.toString('utf8'));
    return match ? match[1] : null;
  } finally { zero(buffer); }
}

function create(options = {}) {
  const {exec = nodeChild.execFile, env = process.env, platform = process.platform, fsApi = nodeFs, now = Date.now} = options;
  const win = platform === 'win32';
  const pathApi = win ? nodePath.win32 : nodePath.posix;
  const handles = createHandleTable(ID, {now});
  let connected = false;     // the person pressed Connect (in-memory only, nothing is persisted)
  let disposed = false;
  let detected = null;
  let detectedAt = 0;
  let shim = false;
  let probed = null;         // {value:{state,message?}, at}
  let chain = Promise.resolve();

  // ---- finding dcli ---------------------------------------------------------------------------------------------------------------
  const absoluteDirs = () => {
    const sep = win ? ';' : ':';
    return String(env.PATH ?? env.Path ?? env.path ?? '').split(sep).map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => dir && pathApi.isAbsolute(dir));   // a relative/empty entry means "the current folder": never
  };
  const extraDirs = () => {
    const out = [];
    const add = dir => { if (dir && pathApi.isAbsolute(dir) && !out.includes(dir)) out.push(dir); };
    const home = (win ? env.USERPROFILE || env.HOME : env.HOME) || '';
    if (win) {
      const local = env.LOCALAPPDATA || (home ? nodePath.join(home, 'AppData', 'Local') : '');
      if (local) add(nodePath.join(local, 'Microsoft', 'WinGet', 'Links'));
      add(nodePath.join(env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData', 'chocolatey', 'bin'));
      if (home) add(nodePath.join(home, 'scoop', 'shims'));
    } else {
      for (const dir of ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin']) add(dir);
      if (home) add(nodePath.join(home, '.local', 'bin'));
    }
    return out;
  };
  async function detect({refresh = false, signal} = {}) {
    if (signal && signal.aborted) fail('cancelled');
    if (disposed) return {installed: false};
    if (!refresh && detected && now() - detectedAt < DETECT_TTL_MS) return {...detected};
    const found = findExecutable(win ? ['dcli', 'dcli-win-x64'] : ['dcli'], {env: {PATH: absoluteDirs().join(win ? ';' : ':')}, platform, fsApi, extraDirs: extraDirs()});
    let result;
    shim = false;
    if (found.path) {
      let version;
      try {
        const out = await run(['--version'], {file: found.path, signal, timeoutMs: TIMEOUT.version});
        version = /(\d+\.\d+(?:\.\d+)?)/.exec(out.stdout.toString('utf8').split(/\r?\n/, 1)[0] || '');
        zero(out.stdout);
      } catch (error) { if (error && error.code === 'cancelled') throw error; /* a binary that will not say its version is still usable */ }
      result = {installed: true, path: found.path, ...(version ? {version: version[1]} : {})};
    } else if (found.shim) {
      shim = true;
      result = {installed: false, note: SHIM_NOTE};
    } else {
      result = {installed: false};
    }
    detected = result;
    detectedAt = now();
    return {...result};
  }
  async function executable(signal) {
    const info = await detect({signal});
    if (!info.installed) fail(shim ? 'needs_native' : 'not_installed');
    return info.path;
  }

  // ---- running dcli (one call at a time; stdin closed; fixed argv; secrets only in memory) -------------------------------------
  const childEnvironment = () => childEnv(env, {strip: Object.keys(env).filter(key => /^DASHLANE_/i.test(key))});
  const raceAbort = (promise, signal) => {
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new BridgeError('cancelled'));
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, {once: true});
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  };
  async function run(args, {file, signal, timeoutMs, classify = classifyFailure}) {
    const resolved = file || await executable(signal);   // resolved BEFORE queueing: detect() may itself run a (queued) version probe
    const task = chain.then(() => runCli({exec, file: resolved, args, env: childEnvironment(), timeoutMs, maxBytes: MAX_OUTPUT, signal, input: '', classifyFailure: classify}));
    chain = task.then(() => undefined, () => undefined);
    return raceAbort(task, signal);
  }

  // ---- status / connect / disconnect -------------------------------------------------------------------------------------------
  const stateOf = error => {
    const code = error instanceof BridgeError ? error.code : 'failed';
    if (code === 'needs_login') return {state: 'needs_login', message: error.message, code};
    if (code === 'locked') return {state: 'locked', message: error.message, code};
    if (code === 'not_installed' || code === 'needs_native') return {state: 'not_installed', message: error.message, code};
    return {state: 'error', message: new BridgeError(code).message, code};
  };
  /** A harmless read that matches nothing: it only proves dcli is signed in and can open the vault without a prompt. */
  async function probe({refresh = false, signal, timeoutMs = TIMEOUT.probe} = {}) {
    if (!refresh && probed && now() - probed.at < PROBE_TTL_MS) return probed.value;
    let value;
    try {
      const out = await run(['password', `id=${PROBE_ID}`, '-o', 'json'], {signal, timeoutMs});
      zero(out.stdout);
      value = {state: 'unlocked'};
    } catch (error) {
      if (error && error.code === 'cancelled') throw error;
      value = error && error.code === 'not_found' ? {state: 'unlocked'} : stateOf(error);   // "no such entry" still proves the vault opened
    }
    probed = {value, at: now()};
    return value;
  }
  async function status({refresh = false, signal} = {}) {
    const info = await detect({refresh, signal});
    if (!info.installed) return {state: 'not_installed', connected: false, message: new BridgeError(shim ? 'needs_native' : 'not_installed').message};
    const value = await probe({refresh, signal});
    return {state: value.state, connected: connected && value.state === 'unlocked', ...(value.message ? {message: value.message} : {})};
  }  /** Connect = the person's explicit "yes, Acira may use my dcli". Nothing to hand over; it only checks dcli can open the vault. */
  async function connect(input, {signal} = {}) {
    if (disposed) fail('not_connected');
    const info = await detect({refresh: true, signal});
    if (!info.installed) fail(shim ? 'needs_native' : 'not_installed');
    const value = await probe({refresh: true, signal, timeoutMs: TIMEOUT.connect});
    if (value.state === 'needs_login') fail('needs_login');
    if (value.state === 'locked') fail('locked');
    if (value.state !== 'unlocked') fail(value.code || 'failed');
    connected = true;
    return status({signal});
  }
  /** Drops what Acira holds (handles, the "connected" yes). It does not lock or sign out the person's own dcli. */
  async function disconnect({signal} = {}) {
    connected = false;
    handles.clear();
    return status({signal});
  }
  const isConnected = () => connected && !disposed;
  function forget() { handles.clear(); }
  function dispose() { disposed = true; connected = false; handles.clear(); detected = null; probed = null; }

  // ---- finding logins for ONE exact origin (metadata only) ---------------------------------------------------------------------
  const pageOf = origin => normalizeOrigin(origin) || fail('not_found');
  const hostArg = page => { try { const host = new URL(page).hostname; return HOST.test(host) ? host : null; } catch { return null; } };   // never "-x" (an option) and never an IPv6 literal
  function assertUsable() { if (disposed || !connected) fail('not_connected'); }
  async function findForOrigin(origin, {signal} = {}) {
    assertUsable();
    const page = pageOf(origin);
    const host = hostArg(page);
    if (!host) return [];
    const out = await run(['password', `url=${host}`, '-o', 'json'], {signal, timeoutMs: TIMEOUT.list});
    const rows = [];
    try {
      for (const raw of rowsOf(parseLoose(out.stdout))) {
        const entry = readEntry(raw);
        if (!entry) continue;
        const match = bestMatch(entry.urls, page);   // dcli's own matching is fuzzy: only what WE accept survives
        if (match) rows.push({id: entry.id, origin: match.origin, kind: match.kind, usernameMasked: maskUsername(entry.username), hasTotp: entry.hasTotp});
      }
    } finally { zero(out.stdout); }
    rows.sort((a, b) => Number(b.kind === 'exact') - Number(a.kind === 'exact'));
    const seen = new Set();
    const result = [];
    for (const row of rows) {
      if (seen.has(row.id) || result.length >= MAX_RESULTS) continue;
      seen.add(row.id);
      const handle = handles.remember(row.id, {origin: row.origin, pageOrigin: page});
      result.push({handle, origin: row.origin, usernameMasked: row.usernameMasked, hasTotp: row.hasTotp});
    }
    return result;
  }

  // ---- fill time: ONE entry, fresh, validated against the live origin -------------------------------------------------------
  /** {entry, match} for the handle's entry, fetched now and re-validated. Throws fixed errors. The caller drops `entry` after use. */
  async function fetchValidated(handle, origin, signal) {
    assertUsable();
    const remembered = typeof handle === 'string' ? handles.lookup(handle) : null;
    if (!remembered) fail('not_found');
    const live = normalizeOrigin(origin) || fail('origin_mismatch');
    assertSameSite(remembered.origin, live);
    const out = await run(['password', `id=${remembered.itemRef}`, '-o', 'json'], {signal, timeoutMs: TIMEOUT.fill});
    try {
      let entry = null;
      for (const raw of rowsOf(parseLoose(out.stdout))) {
        const candidate = readEntry(raw);
        if (candidate && sameId(candidate.id, remembered.itemRef)) { entry = candidate; break; }   // `id=` is a fuzzy filter: only the exact id counts
      }
      if (!entry) return fail('not_found');
      const match = bestMatch(entry.urls, live);
      if (!match) return fail('origin_mismatch');
      return {entry, match};
    } finally { zero(out.stdout); }
  }
  /** ONLY for the shell fill path (after Windows Hello). {origin, username, password}. */
  async function getSecretForFill(handle, {origin, signal} = {}) {
    const {entry, match} = await fetchValidated(handle, origin, signal);
    if (!entry.password) fail('bad_output');
    return {origin: match.origin, username: entry.username, password: entry.password};
  }
  /** The current 2FA code from dcli itself (no seed in this process). */
  async function getTotp(handle, {origin, signal} = {}) {
    const {entry} = await fetchValidated(handle, origin, signal);
    const id = entry.id;
    const out = await run(['password', '-f', 'otp', '-o', 'console', `id=${id}`], {signal, timeoutMs: TIMEOUT.fill});
    const code = readCode(out.stdout);
    if (!code) fail('bad_output');
    return {code};
  }

  return {
    id: ID, name: NAME, kind: 'cli', connectNeeds: 'nothing', setupGuide: setupGuide(platform),
    detect, status, connect, disconnect, findForOrigin, getSecretForFill, getTotp, forget, dispose, isConnected,
  };
}

module.exports = {create, classifyFailure, readEntry, setupGuide, ID, NAME};
