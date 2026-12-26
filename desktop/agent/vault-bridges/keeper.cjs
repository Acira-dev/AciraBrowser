'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Keeper vault bridge: use the vault a person ALREADY has in Keeper, through Keeper Commander (`keeper`), without the model ever seeing a secret.
// Runs in the browser's main process only. Interface: see the top of manager.cjs. Shared safety helpers: cli-base.cjs.
//
//  - Only a NATIVE keeper (keeper.exe) is ever run, by absolute path, with a fixed argument array and no shell. A .cmd/.ps1 wrapper is reported, never run.
//  - Acira never asks for, sees or stores the Keeper master password, a 2FA code or a device token. The person signs in in their own terminal (`keeper shell`) and turns on
//    PERSISTENT LOGIN for this device (`this-device`), so later `keeper <command>` calls run without a prompt. Acira only runs fixed READ commands. stdin is closed at once;
//    KEEPER_PASSWORD / KEEPER_TOTP in our own environment are stripped from the child.
//  - Commander has no exact-origin search. `keeper search <host> --format json` is a partial-word search that only gives us record ids; each candidate is then read with
//    `keeper get <uid> --format json` (not unmasked at that stage) and its saved URLs are re-checked HERE against the EXACT origin with the browser's own rules (exact, or http->https
//    upgrade; never the same-site rule). Only an id, a masked username and "has 2FA" are kept: whatever else the CLI printed dies with the parse. A bounded number of candidates is read.
//  - At fill time ONE record is fetched fresh (`get <uid> --format json --unmask`), its URLs are validated against the LIVE origin, and only {origin, username, password} is
//    returned to the shell fill path (which runs after Windows Hello). The 2FA code comes from Commander's own `clipboard-copy --output stdout --totp`: no seed is needed here.
//  - CLI output is untrusted data: size capped, tolerant JSON, bounded counts. Every error is a cli-base BridgeError with fixed text: no CLI output, username or URL ever reaches
//    an error, a log or an audit line.
//
// UNVERIFIED (no real keeper was run; each item is from the public Commander docs or the research notes, see .scratch/builders/V2-bridgeC.md):
//   - the JSON of `search --format json` (we only look for record_uid/uid per row) and of `get --format json` (typed records: fields[{type: login|password|url|oneTimeCode, value:[...]}];
//     the legacy flat keys login/password/login_url/totp are read too), and whether the JSON is masked without --unmask
//   - that a signed-out Commander fails without a prompt when stdin is closed (it may hang instead: every call has a timeout, and a probe timeout is reported as "probably not signed in")
//   - `clipboard-copy <uid> --output stdout --totp` prints just the code
//   - uids that start with "-" are skipped (they could be read as an option); Commander accepts no `--` separator we could verify
//   - each keeper call logs in and syncs the vault (several seconds): a lookup is 1 search + up to 6 reads
const nodeChild = require('node:child_process');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const {normalizeOrigin} = require('../../passwords/origin-match.cjs');
const {BridgeError, fail, maskUsername, bestMatch, assertSameSite, findExecutable, personCheck, runCli, zero, childEnv, createHandleTable} = require('./cli-base.cjs');

const ID = 'keeper';
const NAME = 'Keeper';
const TIMEOUT = Object.freeze({list: 30_000, fill: 30_000, probe: 6_500, connect: 40_000});   // probe stays under the manager's 8 s status limit
const MAX_OUTPUT = 2 * 1024 * 1024;
const MAX_CANDIDATES = 6;    // records read for one site
const MAX_FIELDS = 100;      // fields read per record
const MAX_URLS = 25;         // saved URLs read per record
const MAX_RESULTS = 20;      // rows returned for one site
const MAX_USERNAME = 512;
const MAX_PASSWORD = 4096;
const DETECT_TTL_MS = 30_000;
const PROBE_TTL_MS = 30_000;
const PROBE_TERM = 'acira-status-probe';
const UID = /^[A-Za-z0-9_][A-Za-z0-9_-]{15,39}$/;   // Keeper uids are 22 base64url characters; never "-x" (an option)
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/i;
const SLOW_HINT = 'Keeper did not answer. Most likely persistent login is not set up: run keeper shell in your own terminal, log in, then turn on persistent login (this-device).';

/** How to set it up on this system. A command stands here only where the maker's own page gives it for that system; elsewhere the step names the maker's address. Windows keeps every word. */
function setupGuide(platform = process.platform) {
  const win = platform === 'win32', mac = platform === 'darwin';
  return {
    title: 'Set up Keeper Commander (keeper)',
    ...(win ? {install: 'winget install KeeperSecurity.Commander'} : mac ? {install: 'brew install keeper-commander'} : {}),
    steps: [
      win ?
        'Install Keeper Commander with the command above (or the PowerShell installer from github.com/Keeper-Security/Commander/releases, or pip install keepercommander if its keeper.exe launcher is on your PATH). Acira runs only a native keeper.exe, never a script wrapper.'
        : mac ? 'Install Keeper Commander with the command above (it needs Homebrew, brew.sh), or follow docs.keeper.io/en/keeperpam/commander-cli/commander-installation-setup.'
          : 'Install Keeper Commander by following docs.keeper.io/en/keeperpam/commander-cli/commander-installation-setup.',
      'In your own terminal run: keeper shell. Log in THERE with your email, master password and 2FA. Acira never sees them.',
      'Still in that shell run: this-device, and turn on persistent login (type help this-device for the exact subcommand) so later keeper commands work without a prompt. Pick a logout timeout you accept.',
      'Check in a NEW terminal that: keeper search test finishes without asking you anything.',
      `Be aware: Commander keeps a device token in your .keeper folder, so while persistent login is on, any program that runs as you can read your vault through keeper. Acira only releases a login for the exact website, after ${personCheck(platform)}, straight into the page. Commander is slow to start (it syncs your vault): a lookup can take several seconds.`,
      'Come back here and press Connect.',
    ],
  };
}
const SHIM_NOTE = 'Only a script wrapper (.cmd/.ps1) of Keeper Commander was found. Install the native keeper.exe: winget install KeeperSecurity.Commander.';

/** Which fixed code a failed keeper run means (the text is read here only and is never kept, returned or logged). */
function classifyFailure(stderr) {
  const value = String(stderr || '').slice(0, 4000).toLowerCase();
  if (/not found|no such record|invalid (record|uid)/.test(value)) return 'not_found';
  if (/not logged in|log ?in|session|two.?factor|2fa|device (approval|verification)|master password|enter password/.test(value)) return 'needs_login';
  return undefined;
}
/** The same idea for text a keeper that EXITED 0 printed (Commander often reports problems that way). */
function codeFromText(buffer) {
  const value = buffer.toString('utf8', 0, Math.min(buffer.length, 4000)).toLowerCase();
  if (/not\s+logged\s+in|login\s+(required|failed)|please\s+log\s*in|enter\s+(your\s+)?(master\s+)?password|session\s+(has\s+)?(expired|invalid)|logged\s+out|device\s+(approval|verification)/.test(value)) return 'needs_login';
  if (/invalid\s+(record|folder|uid)|(record|uid)[^\n]{0,40}(not\s+found|invalid)|no\s+such\s+record/.test(value)) return 'not_found';
  return null;
}
const looksEmpty = buffer => /^\s*(no\s+(records?|matches|results?)|nothing)/i.test(buffer.toString('utf8', 0, Math.min(buffer.length, 200)));

function parseLoose(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_OUTPUT) return fail('too_large');
  const source = buffer.toString('utf8').replace(/^\uFEFF/, '');
  let tries = 0;
  for (const m of source.matchAll(/^[ \t]*[[{]/gm)) {
    if (tries++ >= 5) break;
    try { return JSON.parse(source.slice(m.index)); } catch { /* try the next candidate start */ }
  }
  return fail(codeFromText(buffer) || 'bad_output');
}
const fieldMap = row => { const out = Object.create(null); for (const [k, v] of Object.entries(row)) out[k.toLowerCase()] = v; return out; };
const text = (value, max) => (typeof value === 'string' && value.length <= max ? value : '');
const strings = value => (Array.isArray(value) ? value.slice(0, 10) : [value]).filter(v => typeof v === 'string' && v.length > 0);

/** The record ids in a `search --format json` reply (an array, or an object wrapping one). Only ids are taken from it. */
function uidsOf(data) {
  let rows = data;
  if (rows && typeof rows === 'object' && !Array.isArray(rows)) rows = ['records', 'results', 'items', 'data'].map(k => rows[k]).find(Array.isArray) || [rows];
  if (!Array.isArray(rows)) return fail('bad_output');
  const out = [];
  for (const row of rows.slice(0, 500)) {
    const uid = typeof row === 'string' ? row : (row && typeof row === 'object' ? [row.record_uid, row.recordUid, row.uid, row.id].find(v => typeof v === 'string') : undefined);
    if (typeof uid === 'string' && UID.test(uid) && !out.includes(uid)) out.push(uid);
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

/** A `get --format json` record -> {uid?, username, password, urls, hasTotp} | null. Typed (v3) fields first, then the legacy flat keys. */
function readRecord(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const f = fieldMap(data);
  const urls = [];
  const addUrl = value => { if (typeof value === 'string' && value && urls.length < MAX_URLS) urls.push(value); };
  let username = '';
  let email = '';
  let password = '';
  let hasTotp = false;
  for (const raw of (Array.isArray(f.fields) ? f.fields : []).slice(0, MAX_FIELDS)) {
    if (!raw || typeof raw !== 'object') continue;
    const type = text(raw.type, 40).toLowerCase();
    const values = strings(raw.value);
    if (type === 'login' && !username) username = text(values[0], MAX_USERNAME);
    else if (type === 'email' && !email) email = text(values[0], MAX_USERNAME);
    else if (type === 'password' && !password) password = text(values[0], MAX_PASSWORD);
    else if (type === 'url') values.forEach(addUrl);
    else if (type === 'onetimecode' && values.length) hasTotp = true;
  }
  if (!username) username = text(f.login, MAX_USERNAME);
  if (!password) password = text(f.password, MAX_PASSWORD);
  addUrl(f.login_url);
  addUrl(f.url);
  if (strings(f.totp).length || strings(f.onetimecode).length) hasTotp = true;
  const uid = [f.record_uid, f.recorduid, f.uid].find(v => typeof v === 'string');
  return {uid, username: username || email, password, urls, hasTotp};
}

/** The code out of `clipboard-copy --output stdout --totp`: a line that is only 6-10 digits. */
function readCode(buffer) {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length > 4096) return null;
    for (const line of buffer.toString('utf8').split(/\r?\n/)) if (/^\s*\d{6,10}\s*$/.test(line)) return line.trim();
    return null;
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
  let probed = null;         // {value:{state,message?,code?}, at}
  let chain = Promise.resolve();

  // ---- finding keeper --------------------------------------------------------------------------------------------------------------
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
      if (local) { add(nodePath.join(local, 'keeper-commander')); add(nodePath.join(local, 'Microsoft', 'WinGet', 'Links')); }
      add(nodePath.join(env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData', 'chocolatey', 'bin'));
      if (home) add(nodePath.join(home, 'scoop', 'shims'));
    } else {
      for (const dir of ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin']) add(dir);
      if (home) { add(nodePath.join(home, '.local', 'bin')); add(nodePath.join(home, '.local', 'share', 'keeper-commander')); }
    }
    return out;
  };
  /** Nothing is executed to detect keeper: Commander logs in and syncs on every start, so even `--version` is not free. */
  async function detect({refresh = false, signal} = {}) {
    if (signal && signal.aborted) fail('cancelled');
    if (disposed) return {installed: false};
    if (!refresh && detected && now() - detectedAt < DETECT_TTL_MS) return {...detected};
    const found = findExecutable(['keeper'], {env: {PATH: absoluteDirs().join(win ? ';' : ':')}, platform, fsApi, extraDirs: extraDirs()});
    shim = false;
    let result;
    if (found.path) result = {installed: true, path: found.path};
    else if (found.shim) { shim = true; result = {installed: false, note: SHIM_NOTE}; } else result = {installed: false};
    detected = result;
    detectedAt = now();
    return {...result};
  }
  async function executable(signal) {
    const info = await detect({signal});
    if (!info.installed) fail(shim ? 'needs_native' : 'not_installed');
    return info.path;
  }

  // ---- running keeper (one call at a time; stdin closed; fixed argv; secrets only in memory) --------------------------------------
  const childEnvironment = () => childEnv(env, {strip: ['KEEPER_PASSWORD', 'KEEPER_TOTP'], add: {KEEPER_NO_UPDATE_PROMPT: '1', PYTHONIOENCODING: 'utf-8'}});
  const raceAbort = (promise, signal) => {
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new BridgeError('cancelled'));
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, {once: true});
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  };
  async function run(args, {signal, timeoutMs}) {
    const file = await executable(signal);
    const task = chain.then(() => runCli({exec, file, args, env: childEnvironment(), timeoutMs, maxBytes: MAX_OUTPUT, signal, input: '', classifyFailure}));
    chain = task.then(() => undefined, () => undefined);
    return raceAbort(task, signal);
  }

  // ---- status / connect / disconnect -------------------------------------------------------------------------------------------
  const stateOf = error => {
    const code = error instanceof BridgeError ? error.code : 'failed';
    if (code === 'needs_login') return {state: 'needs_login', message: error.message, code};
    if (code === 'locked') return {state: 'locked', message: error.message, code};
    if (code === 'not_installed' || code === 'needs_native') return {state: 'not_installed', message: error.message, code};
    if (code === 'timeout') return {state: 'needs_login', message: SLOW_HINT, code: 'needs_login'};   // a Commander that is not signed in persistently tends to wait for a prompt
    return {state: 'error', message: new BridgeError(code).message, code};
  };
  /** A harmless search that matches nothing: it only proves keeper can open the vault without a prompt. */
  async function probe({refresh = false, signal, timeoutMs = TIMEOUT.probe} = {}) {
    if (!refresh && probed && now() - probed.at < PROBE_TTL_MS) return probed.value;
    let value;
    try {
      const out = await run(['search', PROBE_TERM, '--format', 'json'], {signal, timeoutMs});
      const code = codeFromText(out.stdout);
      zero(out.stdout);
      value = code === 'needs_login' ? stateOf(new BridgeError('needs_login')) : {state: 'unlocked'};
    } catch (error) {
      if (error && error.code === 'cancelled') throw error;
      value = error && error.code === 'not_found' ? {state: 'unlocked'} : stateOf(error);
    }
    probed = {value, at: now()};
    return value;
  }
  async function status({refresh = false, signal} = {}) {
    const info = await detect({refresh, signal});
    if (!info.installed) return {state: 'not_installed', connected: false, message: new BridgeError(shim ? 'needs_native' : 'not_installed').message};
    const value = await probe({refresh, signal});
    return {state: value.state, connected: connected && value.state === 'unlocked', ...(value.message ? {message: value.message} : {})};
  }
  /** Connect = the person's explicit "yes, Acira may use my keeper". Nothing to hand over; it only checks keeper can open the vault. */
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
  /** Drops what Acira holds (handles, the "connected" yes). It does not log the person out of Keeper or end their persistent login. */
  async function disconnect({signal} = {}) {
    connected = false;
    handles.clear();
    return status({signal});
  }
  const isConnected = () => connected && !disposed;
  function forget() { handles.clear(); }
  function dispose() { disposed = true; connected = false; handles.clear(); detected = null; probed = null; }

  // ---- finding logins for ONE exact origin (metadata only) ---------------------------------------------------------------------
  function assertUsable() { if (disposed || !connected) fail('not_connected'); }
  const hostArg = page => { try { const host = new URL(page).hostname; return HOST.test(host) ? host : null; } catch { return null; } };   // never "-x" (an option) and never an IPv6 literal
  async function readOne(uid, {signal, unmask}) {
    const out = await run(['get', uid, '--format', 'json', ...(unmask ? ['--unmask'] : [])], {signal, timeoutMs: unmask ? TIMEOUT.fill : TIMEOUT.list});
    try {
      const record = readRecord(parseLoose(out.stdout));
      if (!record) return fail('bad_output');
      if (record.uid && record.uid !== uid) return fail('not_found');   // an answer for another record is never used
      return record;
    } finally { zero(out.stdout); }
  }
  async function findForOrigin(origin, {signal} = {}) {
    assertUsable();
    const page = normalizeOrigin(origin) || fail('not_found');
    const host = hostArg(page);
    if (!host) return [];
    const search = await run(['search', host, '--format', 'json'], {signal, timeoutMs: TIMEOUT.list});
    let candidates;
    try {
      if (looksEmpty(search.stdout)) return [];
      candidates = uidsOf(parseLoose(search.stdout));
    } finally { zero(search.stdout); }
    const rows = [];
    for (const uid of candidates) {
      let record;
      try { record = await readOne(uid, {signal, unmask: false}); } catch (error) { if (error && error.code === 'not_found') continue; throw error; }
      const match = bestMatch(record.urls, page);   // Commander's own matching is partial-word: only what WE accept survives
      if (match) rows.push({uid, origin: match.origin, kind: match.kind, usernameMasked: maskUsername(record.username), hasTotp: record.hasTotp});
    }
    rows.sort((a, b) => Number(b.kind === 'exact') - Number(a.kind === 'exact'));
    const result = [];
    for (const row of rows.slice(0, MAX_RESULTS)) {
      const handle = handles.remember(row.uid, {origin: row.origin, pageOrigin: page});
      result.push({handle, origin: row.origin, usernameMasked: row.usernameMasked, hasTotp: row.hasTotp});
    }
    return result;
  }

  // ---- fill time: ONE record, fresh, validated against the live origin ---------------------------------------------------------
  /** {record, match} for the handle's record, fetched now and re-validated. Throws fixed errors. The caller drops `record` after use. */
  async function fetchValidated(handle, origin, signal) {
    assertUsable();
    const remembered = typeof handle === 'string' ? handles.lookup(handle) : null;
    if (!remembered) fail('not_found');
    const live = normalizeOrigin(origin) || fail('origin_mismatch');
    assertSameSite(remembered.origin, live);
    const record = await readOne(remembered.itemRef, {signal, unmask: true});
    const match = bestMatch(record.urls, live);
    if (!match) fail('origin_mismatch');
    return {record, match, uid: remembered.itemRef};
  }
  /** ONLY for the shell fill path (after Windows Hello). {origin, username, password}. */
  async function getSecretForFill(handle, {origin, signal} = {}) {
    const {record, match} = await fetchValidated(handle, origin, signal);
    if (!record.password) fail('bad_output');
    return {origin: match.origin, username: record.username, password: record.password};
  }
  /** The current 2FA code from Commander itself (no seed in this process). */
  async function getTotp(handle, {origin, signal} = {}) {
    const {uid} = await fetchValidated(handle, origin, signal);
    const out = await run(['clipboard-copy', uid, '--output', 'stdout', '--totp'], {signal, timeoutMs: TIMEOUT.fill});
    const code = readCode(out.stdout);
    if (!code) fail('bad_output');
    return {code};
  }

  return {
    id: ID, name: NAME, kind: 'cli', connectNeeds: 'nothing', setupGuide: setupGuide(platform),
    detect, status, connect, disconnect, findForOrigin, getSecretForFill, getTotp, forget, dispose, isConnected,
  };
}

module.exports = {create, classifyFailure, readRecord, uidsOf, setupGuide, ID, NAME};
