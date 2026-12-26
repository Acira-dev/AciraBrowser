'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Proton Pass vault bridge: use the logins a person ALREADY keeps in Proton Pass without exporting them and WITHOUT the model ever seeing one.
// Runs in the browser's main process only. It drives the user's own native Proton Pass CLI (`pass-cli`). The person signs in THEMSELVES in their own
// terminal (`pass-cli login` opens Proton's own web login: password, 2FA and security keys all stay with Proton); Acira never asks for, sees or stores a
// Proton password, a 2FA code or an extra password, and keeps no token. The CLI keeps its own session; Acira only runs commands against it.
//
//  - Never a shell: `pass-cli.exe` found by absolute path (cli-base.findExecutable), fixed argv arrays, `shell:false`. A .cmd/.bat/.ps1 shim is reported, not run.
//  - Listing: `pass-cli item list [--share-id <s>] --filter-type login --filter-state active --output json` per vault (pass-cli has NO url filter). Every item's saved
//    URLs are matched HERE against the exact page origin with cli-base.bestMatch (exact, or http->https upgrade; NEVER the looser "same site"). The list reply can
//    carry secrets (UNVERIFIED), so it is read in memory only for {id, share id, urls, username/email, hasTotp}; passwords and 2FA seeds are never copied anywhere
//    and the buffer is zeroed. Titles, notes and every other field are dropped on the spot.
//  - At fill (only the shell's fill path calls this, after Windows Hello): the live origin is re-checked against the handle, ONE item is fetched
//    (`item view --item-id`), its CURRENT urls must still match the live origin (an item edited since the listing is refused), and only {origin, username,
//    password} leave. The one-time code is made by the CLI (`item totp`), never computed here.
//  - CLI output is UNTRUSTED DATA: size capped, parsed in memory, buffers zeroed, never put in an error, a log or an audit line. Errors are cli-base BridgeError
//    fixed text. One CLI call at a time. An AbortSignal (Stop) kills the child. Nothing is cached except metadata handles (30 min, capped) and the executable
//    path; forget() drops both. A personal access token ALREADY in the launch environment (PROTON_PASS_PERSONAL_ACCESS_TOKEN) is passed through to the child
//    like any CLI setting but is never read, stored or logged; the extra-password variables are stripped.
//
// UNVERIFIED (no real `pass-cli` was run while writing this; each item is from the docs/research notes, .scratch/builders/V2-bridge-research.md 4.4):
//   `--version`; `vault list --output json` (used as the signed-in probe and to enumerate vaults: top-level array or {vaults:[...]}, each with a `share_id`/`shareId`;
//   when no share id is found the plain `item list` is used); `item list ... --output json` ({items:[...], folders:[...]}); the item JSON path of the login
//   (found by searching for the object that has a `urls` array; fields `username`, `email`, `password`, a `totp*` key; the real shape is probably
//   items[].content.content.Login but it is NOT assumed); `item view --share-id <s> --item-id <i> --output json`; `item totp --share-id <s> --item-id <i>`
//   (a bare code, or JSON holding it); whether `item list` without a vault covers every vault; the stderr wording that tells "not logged in" from "denied".
//   When both an email and a username are saved, the email is the one used.
const nodeChild = require('node:child_process');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const {normalizeOrigin} = require('../../passwords/origin-match.cjs');
const {BridgeError, MESSAGES, fail, maskUsername, bestMatch, assertSameSite, findExecutable, personCheck, runCli, parseJson, zero, childEnv, createHandleTable} = require('./cli-base.cjs');

const ID = 'protonpass';
const DEFAULTS = Object.freeze({
  timeoutMs: 30_000,
  probeTimeoutMs: 6_000,      // the signed-in probe behind status(): the manager gives status() 8 s in all
  versionTimeoutMs: 5_000,
  maxOutput: 2 * 1024 * 1024,
  detectTtlMs: 30_000,
  handleTtlMs: 30 * 60_000,
  maxHandles: 500,
});
const MAX_ITEMS = 5000;
const MAX_URLS = 25;
const MAX_RESULTS = 20;
const MAX_VAULTS = 20;
const MAX_USERNAME = 512;
const MAX_PASSWORD = 4096;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_=+-]{5,255}$/;   // share / item ids: never flag-like (no leading "-"), no whitespace
const OTHER_MANAGER_ENV = /^(BW_(SESSION|PASSWORD|CLIENTID|CLIENTSECRET)|OP_SERVICE_ACCOUNT_TOKEN|OP_SESSION_.*|OP_CONNECT_.*|DASHLANE_.*|LPASS_.*|KEEPER_.*|PROTON_PASS_(EXTRA_PASSWORD(_FILE)?|PASSWORD))$/i;
const PROBES = Object.freeze([Object.freeze(['vault', 'list', '--output', 'json']), Object.freeze(['user', 'info', '--output', 'json'])]);
const HARD = new Set(['cancelled', 'needs_login', 'locked', 'denied', 'timeout', 'too_large', 'not_installed', 'needs_native']);

const TEXT = Object.freeze({
  needs_login: 'Sign in to Proton Pass in your own terminal first: run pass-cli login and finish in your browser. Acira never sees your Proton password.',
  ready: platform => `Signed in to Proton Pass. Press Connect to let Acira use it (every fill still asks for ${personCheck(platform)}).`,
  no_totp: 'That Proton Pass login has no one-time password.',
});

/** How to set it up on this system. A command stands here only where the maker's own page gives it for that system; elsewhere the step names the maker's address. Windows keeps every word. */
function setupGuide(platform = process.platform) {
  const win = platform === 'win32';
  return Object.freeze({
    title: 'Connect Proton Pass',
    install: win ? 'winget install Proton.ProtonPass.CLI' : 'brew install protonpass/tap/pass-cli',
    steps: Object.freeze([
      `Install the Proton Pass command line tool: run the command above in a terminal${win ? '' : ' (it needs Homebrew, brew.sh)'}, or follow protonpass.github.io/pass-cli.`,
      'In your own terminal run: pass-cli login, and finish signing in in the browser window it opens. Your Proton password, 2FA and security key stay with Proton; Acira never sees them.',
      'Come back here and press Connect.',
      `Every time Acira fills a login it asks for ${personCheck(platform)} first, then reads only that one login from Proton Pass.`,
    ]),
  });
}

const str = (object, ...keys) => {
  if (!object || typeof object !== 'object') return '';
  for (const key of keys) if (typeof object[key] === 'string') return object[key];
  return '';
};
/** The login object inside whatever an item looks like: the first object (breadth first, bounded) that has a `urls` array. */
function findLoginNode(root) {
  const queue = [[root, 0]];
  let visited = 0;
  while (queue.length && visited < 400) {
    const [node, depth] = queue.shift();
    visited += 1;
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) { if (depth < 6) for (const child of node.slice(0, 20)) queue.push([child, depth + 1]); continue; }
    if (Array.isArray(node.urls)) return node;
    if (depth < 6) for (const value of Object.values(node)) if (value && typeof value === 'object') queue.push([value, depth + 1]);
  }
  return null;
}
/** What matching needs from a login node; `secret:true` (fill time only) also reads the password. */
function readLogin(node, {secret = false} = {}) {
  const urls = [];
  for (const entry of node.urls.slice(0, MAX_URLS)) if (typeof entry === 'string') urls.push(entry);
  const username = str(node, 'username');
  const email = str(node, 'email');
  const hasTotp = Object.keys(node).some(key => /^totp/i.test(key) && typeof node[key] === 'string' && node[key].length > 0);
  const shown = (email || username).slice(0, MAX_USERNAME);
  return {urls, username: shown, hasTotp, ...(secret ? {password: str(node, 'password').slice(0, MAX_PASSWORD + 1)} : {})};
}
const trashed = item => /^(trashed|deleted)$/i.test(str(item, 'state'));
const itemId = item => str(item, 'id', 'item_id', 'itemId');
const shareOf = item => { const id = str(item, 'share_id', 'shareId', 'shareID'); return SAFE_ID.test(id) ? id : undefined; };

/** `{exec, env, platform, fsApi, now}` are injectable (tests pass a fake exec / fs). Returns a bridge object (see manager.cjs). */
function create(options = {}) {
  const {exec = nodeChild.execFile, env = process.env, platform = process.platform, fsApi = nodeFs, now = () => Date.now()} = options;
  const positive = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback);
  const limits = {
    timeoutMs: positive(options.timeoutMs, DEFAULTS.timeoutMs),
    probeTimeoutMs: positive(options.probeTimeoutMs, DEFAULTS.probeTimeoutMs),
    versionTimeoutMs: positive(options.versionTimeoutMs, DEFAULTS.versionTimeoutMs),
    maxOutput: positive(options.maxOutput, DEFAULTS.maxOutput),
    detectTtlMs: positive(options.detectTtlMs, DEFAULTS.detectTtlMs),
  };
  const win = platform === 'win32';
  const handles = createHandleTable(ID, {max: DEFAULTS.maxHandles, ttlMs: DEFAULTS.handleTtlMs, now});

  // ---- in-memory state: opt-in flag and metadata handles. No secret and no token is ever held. ----------------------------------------
  let connected = false;      // the person pressed Connect (after signing in to pass-cli themselves)
  let disposed = false;
  let detected = null;
  let detectedAt = 0;
  let chain = Promise.resolve();

  const envForChild = () => childEnv(env, {strip: Object.keys(env).filter(key => OTHER_MANAGER_ENV.test(key))});
  const guard = async fn => { try { return await fn(); } catch (error) { throw error instanceof BridgeError ? error : new BridgeError('failed'); } };

  /** One CLI call at a time. A queued call whose signal aborts gives up at once. */
  function serial(task, signal) {
    const run = chain.then(() => (signal && signal.aborted ? Promise.reject(new BridgeError('cancelled')) : task()));
    chain = run.then(() => undefined, () => undefined);
    if (!signal) return run;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new BridgeError('cancelled'));
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, {once: true});
      run.then(value => { signal.removeEventListener('abort', onAbort); resolve(value); }, error => { signal.removeEventListener('abort', onAbort); reject(error); });
    });
  }

  // ---- finding `pass-cli` --------------------------------------------------------------------------------------------------------------
  function commonDirs() {
    const out = [];
    const add = dir => { if (dir && nodePath.isAbsolute(dir) && !out.includes(dir)) out.push(dir); };
    const home = (win ? env.USERPROFILE || env.HOME : env.HOME) || '';
    if (win) {
      const local = env.LOCALAPPDATA || (home ? nodePath.join(home, 'AppData', 'Local') : '');
      const files = env.ProgramFiles || env.PROGRAMFILES;
      const data = env.ProgramData || env.PROGRAMDATA;
      if (local) {
        add(nodePath.join(local, 'Microsoft', 'WinGet', 'Links'));
        add(nodePath.join(local, 'Microsoft', 'WinGet', 'Packages', 'Proton.ProtonPass.CLI_Microsoft.Winget.Source_8wekyb3d8bbwe'));
        add(nodePath.join(local, 'Programs', 'ProtonPass'));
        add(nodePath.join(local, 'Programs', 'pass-cli'));
      }
      if (files) add(nodePath.join(files, 'Proton Pass CLI'));
      if (data) add(nodePath.join(data, 'chocolatey', 'bin'));
      if (home) add(nodePath.join(home, 'scoop', 'shims'));
    } else {
      for (const dir of ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/snap/bin']) add(dir);
      if (home) add(nodePath.join(home, '.local', 'bin'));
    }
    return out;
  }
  function locate() {
    const sep = win ? ';' : ':';
    const dirs = [];
    for (const raw of String(env.PATH ?? env.Path ?? env.path ?? '').split(sep)) {
      const dir = raw.trim().replace(/^"(.*)"$/, '$1');
      if (dir && nodePath.isAbsolute(dir) && !dirs.includes(dir)) dirs.push(dir);   // a relative or empty entry would mean "the current directory": never
    }
    return findExecutable(['pass-cli'], {env: {PATH: dirs.join(sep)}, platform, fsApi, extraDirs: commonDirs()});
  }
  function readVersion(buffer) {
    try {
      const line = buffer.toString('utf8').split(/\r?\n/, 1)[0] || '';
      const match = /(\d+\.\d+(?:\.\d+)?[\w.+-]{0,24})/.exec(line);
      return match ? match[1] : undefined;
    } finally { zero(buffer); }
  }

  /** {installed, path?, version?, note?}. Never logs in or unlocks anything. Cached for a short while; `refresh` looks again. */
  async function detect({refresh = false, signal} = {}) {
    return guard(async () => {
      if (signal && signal.aborted) fail('cancelled');
      if (!refresh && detected && now() - detectedAt < limits.detectTtlMs) return {...detected};
      const found = locate();
      let result;
      if (!found.path || !nodePath.isAbsolute(found.path)) {
        result = {installed: false, ...(found.shim ? {note: MESSAGES.needs_native} : {})};
      } else {
        result = {installed: true, path: found.path};
        try {
          const out = await runCli({exec, file: found.path, args: ['--version'], env: envForChild(), timeoutMs: limits.versionTimeoutMs, maxBytes: 4096, signal, input: ''});
          const version = readVersion(out.stdout);
          if (version) result.version = version;
        } catch (error) {
          if (error && error.code === 'cancelled') throw error;
          if (error && error.code === 'not_installed') result = {installed: false};   // a binary that will not say its version is still listed
        }
      }
      detected = result;
      detectedAt = now();
      return {...result};
    });
  }

  // ---- running `pass-cli` ----------------------------------------------------------------------------------------------------------------
  /** Only ever used to pick a fixed error code. The text is read in memory and dropped. */
  function classifyFailure(stderr) {
    const text = String(stderr || '').slice(0, 4000).toLowerCase();
    if (/not (logged|signed) in|not authenticated|no (active )?session|session (has )?(expired|not found)|(please|must) (log ?in|sign in)|pass-cli login|login required|unauthori[sz]ed|invalid (session|token)|\b401\b/.test(text)) return 'needs_login';
    if (/forbidden|permission|access denied|\bdenied\b|not allowed|\b403\b/.test(text)) return 'denied';
    if (/locked|unlock|extra password|keyring|key ?provider|encryption key/.test(text)) return 'locked';
    if (/totp|one-time|\botp\b/.test(text)) return 'unsupported';
    if (/not found|no such|does not exist|doesn't exist/.test(text)) return 'not_found';
    return undefined;
  }
  async function pass(args, {timeoutMs, signal} = {}) {
    const info = await detect({signal});
    if (!info.installed) fail(info.note ? 'needs_native' : 'not_installed');
    try {
      return await serial(() => runCli({exec, file: info.path, args, env: envForChild(), timeoutMs, maxBytes: limits.maxOutput, signal, input: '', classifyFailure}), signal);
    } catch (error) {
      if (error instanceof BridgeError && error.code === 'needs_login') throw new BridgeError('needs_login', TEXT.needs_login);
      throw error;
    }
  }
  /** Parsed JSON of a reply; the buffer is zeroed either way. */
  function readJson(out) {
    const buffer = out.stdout;
    try { return parseJson(buffer, limits.maxOutput); } finally { zero(buffer); }
  }
  const withShare = shareId => (shareId ? ['--share-id', shareId] : []);

  // ---- status / connect / disconnect ---------------------------------------------------------------------------------------------------
  /** Is the CLI signed in? Tries the vault listing, then (only if that command itself is unusable) the user-info command. */
  async function probe(timeoutMs, signal) {
    let last = new BridgeError('failed');
    for (const args of PROBES) {
      try { const out = await pass([...args], {timeoutMs, signal}); zero(out.stdout); return; } catch (error) {
        if (!(error instanceof BridgeError)) throw error;
        if (HARD.has(error.code)) throw error;
        last = error;
      }
    }
    throw last;
  }
  function stateFromError(error) {
    const code = error && error.code;
    if (code === 'needs_login') { connected = false; return {state: 'needs_login', connected: false, message: TEXT.needs_login}; }
    if (code === 'locked' || code === 'denied') return {state: 'locked', connected, message: error.message};
    return {state: 'error', connected, message: error instanceof BridgeError ? error.message : MESSAGES.failed};
  }
  /** {state: not_installed|needs_login|locked|unlocked|error, connected, message?}. Never a secret, never throws except when cancelled. */
  async function status({refresh = false, signal} = {}) {
    return guard(async () => {
      const info = await detect({refresh, signal});
      if (!info.installed) { connected = false; return {state: 'not_installed', connected: false, message: info.note || MESSAGES.not_installed}; }
      try {
        await probe(limits.probeTimeoutMs, signal);   // pass-cli keeps its own session and never prompts: a probe is always safe
        return {state: 'unlocked', connected, ...(connected ? {} : {message: TEXT.ready(platform)})};
      } catch (error) {
        if (error && error.code === 'cancelled') throw error;
        return stateFromError(error);
      }
    });
  }
  /** connect(): the person's own opt-in after `pass-cli login` in their terminal. Nothing is handed to Acira. */
  async function connect(_input = {}, {signal} = {}) {
    return guard(async () => {
      if (disposed) fail('not_connected');
      const info = await detect({refresh: true, signal});
      if (!info.installed) fail(info.note ? 'needs_native' : 'not_installed');
      await probe(limits.timeoutMs, signal);
      connected = true;
      handles.clear();
      return {state: 'unlocked', connected: true};
    });
  }
  /** Forgets the opt-in and every handle. Never logs out of the person's pass-cli session. */
  async function disconnect({signal} = {}) {
    connected = false;
    handles.clear();
    return status({signal});
  }

  // ---- listing (metadata only, exact origin only) -------------------------------------------------------------------------------------
  /** The share ids of the vaults the CLI can read (tolerant of the reply's shape). An empty answer sends the caller to the plain, vault-less listing. */
  function readShareIds(data) {
    const list = Array.isArray(data) ? data : (data && typeof data === 'object' ? (Array.isArray(data.vaults) ? data.vaults : (Array.isArray(data.shares) ? data.shares : [])) : []);
    const ids = [];
    for (const vault of list.slice(0, MAX_VAULTS)) { const id = shareOf(vault); if (id && !ids.includes(id)) ids.push(id); }
    return ids;
  }
  async function listShareIds(signal) {
    try { return readShareIds(readJson(await pass(['vault', 'list', '--output', 'json'], {timeoutMs: limits.timeoutMs, signal}))); } catch (error) {
      if (!(error instanceof BridgeError) || HARD.has(error.code)) throw error;
      return [];   // the command is not usable here: fall back to the plain listing
    }
  }
  /** Login items (metadata + urls) of every readable vault. Passwords and seeds in the reply are never read. */
  async function listLogins(signal) {
    const shares = await listShareIds(signal);
    const rows = [];
    for (const shareId of shares.length ? shares : [undefined]) {
      const data = readJson(await pass(['item', 'list', ...withShare(shareId), '--filter-type', 'login', '--filter-state', 'active', '--output', 'json'], {timeoutMs: limits.timeoutMs, signal}));
      const items = Array.isArray(data) ? data : (data && typeof data === 'object' && Array.isArray(data.items) ? data.items : null);
      if (!items) fail('bad_output');
      for (const raw of items.slice(0, MAX_ITEMS)) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || trashed(raw)) continue;
        const id = itemId(raw);
        if (!SAFE_ID.test(id)) continue;
        const node = findLoginNode(raw);
        if (!node) continue;
        const login = readLogin(node);
        rows.push({id, shareId: shareId || shareOf(raw), urls: login.urls, username: login.username, hasTotp: login.hasTotp});
      }
    }
    return rows;
  }

  /** EXACT or http->https-upgrade matches only: [{handle, origin (the saved URL's origin), usernameMasked, hasTotp}]. `origin` must come from the browser process. */
  async function findForOrigin(origin, {signal} = {}) {
    return guard(async () => {
      if (disposed || !connected) fail('not_connected');
      const page = normalizeOrigin(origin);
      if (!page) return [];   // not a website: nothing to look for
      const matched = [];
      for (const row of await listLogins(signal)) {
        const match = bestMatch(row.urls, page);   // the saved URLs are judged HERE; whatever else the list says is ignored
        if (match) matched.push({row, match});
      }
      matched.sort((a, b) => Number(a.match.kind !== 'exact') - Number(b.match.kind !== 'exact'));
      const seen = new Set();
      const out = [];
      for (const {row, match} of matched) {
        const ref = `${row.shareId || ''}/${row.id}`;
        if (seen.has(ref)) continue;
        seen.add(ref);
        const handle = handles.remember(ref, {shareId: row.shareId, itemId: row.id, origin: match.origin});
        out.push({handle, origin: match.origin, usernameMasked: maskUsername(row.username), hasTotp: row.hasTotp});
        if (out.length >= MAX_RESULTS) break;
      }
      return out;
    });
  }

  // ---- secrets at fill time ------------------------------------------------------------------------------------------------------------
  function entryFor(handle, origin) {
    if (disposed || !connected) fail('not_connected');
    const entry = typeof handle === 'string' ? handles.lookup(handle) : null;
    if (!entry) fail('not_found');
    const live = normalizeOrigin(origin);
    if (!live) fail('origin_mismatch');
    assertSameSite(entry.origin, live);   // the login was matched for a site that is not the one on screen: nothing is asked of Proton Pass
    return {entry, live};
  }
  /** Fetches ONE item and checks it is still the same item, still a login, and still saved for the live origin. Returns the login object (it holds the password). */
  async function loadValidated(entry, live, signal) {
    const data = readJson(await pass(['item', 'view', ...withShare(entry.shareId), '--item-id', entry.itemId, '--output', 'json'], {timeoutMs: limits.timeoutMs, signal}));
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail('bad_output');
    const item = data.item && typeof data.item === 'object' && !Array.isArray(data.item) ? data.item : data;
    const gotId = itemId(item);
    if (gotId && gotId !== entry.itemId) fail('bad_output');   // not the item we asked for
    if (trashed(item)) fail('not_found');
    const node = findLoginNode(item) || fail('bad_output');
    const login = readLogin(node, {secret: true});
    const match = bestMatch(login.urls, live) || fail('origin_mismatch');   // edited since it was listed
    return {login, origin: match.origin};
  }

  /** {origin (the saved URL's origin), username, password}, fetched NOW. The ONLY consumer is the shell's fill path, after Windows Hello. Never kept. */
  async function getSecretForFill(handle, {origin, signal} = {}) {
    return guard(async () => {
      const {entry, live} = entryFor(handle, origin);
      const {login, origin: saved} = await loadValidated(entry, live, signal);
      if (!login.password) fail('not_found');
      if (login.password.length > MAX_PASSWORD) fail('too_large');
      return {origin: saved, username: login.username, password: login.password};
    });
  }

  /** The first run of 6-10 digits the CLI printed: a bare code, or a JSON reply that holds one. Null otherwise. */
  function readCode(buffer) {
    try {
      const text = buffer.toString('utf8').trim();
      if (/^\d{6,10}$/.test(text)) return text;
      let data;
      try { data = JSON.parse(text); } catch { return null; }
      const candidates = typeof data === 'string' ? [data] : (data && typeof data === 'object' ? [data.totp, data.code, data.otp, data.token, data.value] : []);
      for (const value of candidates) if (typeof value === 'string' && /^\d{6,10}$/.test(value.trim())) return value.trim();
      return null;
    } finally { zero(buffer); }
  }
  /** {code}: the current one-time password, made by the CLI itself. The item is re-validated against the live origin first. */
  async function getTotp(handle, {origin, signal} = {}) {
    return guard(async () => {
      const {entry, live} = entryFor(handle, origin);
      await loadValidated(entry, live, signal);
      let out;
      try { out = await pass(['item', 'totp', ...withShare(entry.shareId), '--item-id', entry.itemId], {timeoutMs: limits.timeoutMs, signal}); } catch (error) {
        if (error instanceof BridgeError && error.code === 'unsupported') throw new BridgeError('unsupported', TEXT.no_totp);
        throw error;
      }
      const code = readCode(out.stdout);
      if (!code) fail('bad_output');
      return {code};
    });
  }

  function forget() { handles.clear(); detected = null; detectedAt = 0; }
  function dispose() { disposed = true; connected = false; forget(); }

  return {
    id: ID,
    name: 'Proton Pass',
    kind: 'cli',
    setupGuide: setupGuide(platform),
    connectNeeds: 'nothing',
    detect,
    status,
    connect,
    disconnect,
    findForOrigin,
    getSecretForFill,
    getTotp,
    forget,
    dispose,
    isConnected: () => connected && !disposed,
  };
}

module.exports = {create, ID, setupGuide, DEFAULTS, findLoginNode, readLogin};
