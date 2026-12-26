'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Bitwarden bridge: use the vault a person ALREADY has in Bitwarden without exporting it. Runs in the browser's main process only.
//
//  - It drives the user's own native Bitwarden CLI (`bw`) or the Agent Access CLI (`aac`) with execFile, an absolute path and a fixed
//    argument array. Never a shell. An npm script shim cannot be run safely without a shell, so it is reported (needsNative) and not run.
//  - Acira never asks for, sees or stores the master password. "Unlock" is the person's own: `bw unlock --raw` in their terminal. The resulting
//    session key comes from BW_SESSION at launch or is pasted once in Settings. It lives in memory only (a zeroable Buffer), reaches the child
//    through ITS environment (never argv, so it is not in the process list), and is wiped by disconnect(), lock and dispose(). It is never
//    written to disk, a log or the secret box.
//  - Listing returns metadata only (masked username, 2FA yes/no, the saved site). Every item the CLI returns is re-checked here against the
//    EXACT origin with the browser's own matcher (accepted: 'exact' and the http->https 'upgrade'; never 'site'): the CLI's looser matching
//    is not trusted. Passwords and 2FA seeds in CLI output are dropped on the spot.
//  - getLogin / getTotpCode fetch the secret AT FILL TIME only, validate it, and hand it to the single fill consumer. Nothing is cached, logged
//    or put into an error. Errors are FIXED text: CLI stdout/stderr can contain secrets and is only ever classified internally.
//  - All CLI output is untrusted data: size capped, JSON.parse in try/catch, only the fields we need are read, with bounded counts.
//  - One CLI call at a time per CLI (queued), a timeout on every call, and an AbortSignal on every public method.
//
// UNVERIFIED (no real bw/aac was run while writing this; each flag below is from the documented CLI or the research notes):
//   bw: `status`, `list items --url <url>`, `list items --search <text>`, `get item <id>`, `get totp <id>`, `lock`, `--version`, `--nointeraction`;
//       that `bw status` reports "locked" for a missing/invalid session key; the premium-only wording of `get totp` failures.
//   aac: `connect [--token <t>] --domain <host> --output json` and its JSON shape (see extractAacCredential, deliberately tolerant),
//       whether a pairing token is reusable, `--version`. Agent Access is an early alpha: APIs may change.
const nodeCrypto = require('node:crypto');
const nodeChild = require('node:child_process');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const {classify, normalizeOrigin} = require('../passwords/origin-match.cjs');

const DEFAULTS = Object.freeze({
  timeoutMs: 15_000,          // every bw call
  aacTimeoutMs: 180_000,      // an aac call waits for the person to approve it in their Agent Access provider
  versionTimeoutMs: 5_000,
  maxOutput: 2 * 1024 * 1024, // bytes of CLI output we accept
  detectTtlMs: 30_000,
  handleTtlMs: 30 * 60_000,
  maxHandles: 500,
});
const MAX_ITEMS = 200;       // items read from one list reply
const MAX_URIS = 25;         // saved URIs read per item
const MAX_RESULTS = 20;      // rows returned for one site
const MAX_USERNAME = 512;
const MAX_PASSWORD = 4096;
const MAX_SEED = 4096;
const NEVER_MATCH = 5;       // Bitwarden URI match type "Never": the person told Bitwarden not to offer this URI

const MESSAGES = Object.freeze({
  no_cli: 'The Bitwarden command line tool was not found. Install the native Bitwarden CLI first.',
  native_required: 'Only a Bitwarden script (the npm .cmd shim) was found. Install the native Bitwarden CLI (winget install Bitwarden.CLI).',
  not_connected: 'Bitwarden is not connected. Connect it in Settings > Passwords & cards.',
  locked: 'Your Bitwarden vault is locked. Run bw unlock --raw in your own terminal and paste the new key in Settings.',
  unauthenticated: 'Bitwarden is not logged in. Run bw login in your own terminal first.',
  session_rejected: 'Bitwarden did not accept that session key. Run bw unlock --raw in your own terminal and paste the key again.',
  timeout: 'Bitwarden took too long to answer.',
  aborted: 'Canceled.',
  too_large: 'Bitwarden returned more data than Acira accepts.',
  bad_output: 'Bitwarden returned something Acira could not read.',
  cli_failed: 'The Bitwarden command line tool could not complete that request.',
  aac_failed: 'Bitwarden Agent Access did not return a login. Check that aac listen is running in your terminal and approve the request there.',
  denied: 'Bitwarden did not approve that request.',
  not_found: 'No Bitwarden login matches this site exactly.',
  ambiguous: 'More than one Bitwarden login matches this site. Keep a single login for it in Bitwarden, or import it with a CSV file.',
  origin_mismatch: 'That Bitwarden login does not match this site.',
  bad_request: 'That request is not valid.',
  bad_session: 'That does not look like a Bitwarden session key. Paste the output of bw unlock --raw.',
  totp_unavailable: 'Bitwarden could not produce a 2FA code for this login (a premium plan may be required).',
  unknown_handle: 'That Bitwarden login is no longer available. Look it up again.',
  not_available: 'This action is not available here.',
});

/** Thrown for every failure. `message` is fixed text chosen by `code`; nothing from a CLI ever reaches it. */
class BitwardenBridgeError extends Error {
  constructor(code) {
    super(MESSAGES[code] || MESSAGES.cli_failed);
    this.name = 'BitwardenBridgeError';
    this.code = MESSAGES[code] ? code : 'cli_failed';
  }
}
const fail = code => { throw new BitwardenBridgeError(code); };

// Same rule as maskUsername in vault-fill.cjs and packages/agent-core/src/vault/mask.ts (copied, not imported: vault-fill requires this module).
function maskUsername(username) {
  const value = String(username == null ? '' : username).trim();
  if (!value) return '';
  const at = value.lastIndexOf('@');
  if (at > 0 && at < value.length - 1) {
    const local = value.slice(0, at);
    return `${local.slice(0, local.length <= 3 ? 1 : 3)}...@${value.slice(at + 1)}`;
  }
  return `${value.slice(0, value.length <= 3 ? 1 : 2)}...`;
}

/** The key out of whatever the person pasted: the bare output of `bw unlock --raw`, or the line plain `bw unlock` prints (`$env:BW_SESSION="..."`, `export BW_SESSION="..."`). */
function normalizeSession(text) {
  if (typeof text !== 'string' || text.length > 2048) return null;
  let value = text.trim();
  const assign = /BW_SESSION\s*=\s*["']?([A-Za-z0-9+/=_-]+)["']?/.exec(value);
  if (assign) value = assign[1];
  value = value.replace(/^["']+|["']+$/g, '').trim();
  return /^[A-Za-z0-9+/=_-]{20,512}$/.test(value) ? value : null;
}
const normalizeToken = text => (typeof text === 'string' && /^[A-Za-z0-9._~+/=:-]{8,512}$/.test(text.trim()) ? text.trim() : null);

const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const text = (value, max) => (typeof value === 'string' && value.length <= max ? value : '');
const toBuffer = value => (Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : '', 'utf8'));
const wipe = buffer => { try { if (Buffer.isBuffer(buffer)) buffer.fill(0); } catch { /* ignore */ } };
const hash32 = (kind, id) => nodeCrypto.createHash('sha256').update(`${kind}|${id}`).digest('hex').slice(0, 32);

/** A saved Bitwarden URI as an origin: http(s) only; a scheme-less "example.com/login" counts as https. Anything else (androidapp://, javascript:) is not a website. */
function uriToOrigin(uri) {
  if (typeof uri !== 'string') return null;
  const value = uri.trim();
  if (!value || value.length > 2048) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z][a-z0-9+.-]*:\d+(\/|$)/i.test(value)) return normalizeOrigin(value);
  if (/^[^\s/@:]+(:\d{1,5})?(\/.*)?$/.test(value)) return normalizeOrigin(`https://${value}`);
  return null;
}
const isGoodMatch = kind => kind === 'exact' || kind === 'upgrade';

function createBitwardenBridge(options = {}) {
  const {
    exec = nodeChild.execFile,
    env = process.env,
    now = () => Date.now(),
    platform = process.platform,
    fsApi = nodeFs,
    scrubLaunchEnv = true,
  } = options;
  const limits = {
    timeoutMs: Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULTS.timeoutMs,
    aacTimeoutMs: Number.isInteger(options.aacTimeoutMs) && options.aacTimeoutMs > 0 ? options.aacTimeoutMs : DEFAULTS.aacTimeoutMs,
    versionTimeoutMs: Number.isInteger(options.versionTimeoutMs) && options.versionTimeoutMs > 0 ? options.versionTimeoutMs : DEFAULTS.versionTimeoutMs,
    maxOutput: Number.isInteger(options.maxOutput) && options.maxOutput > 0 ? options.maxOutput : DEFAULTS.maxOutput,
  };
  const win = platform === 'win32';
  const pathApi = win ? nodePath.win32 : nodePath.posix;

  // ---- in-memory state (nothing here is ever persisted) ------------------------------------------------------------------------
  let sessionBuf = null;          // the bw session key, as bytes we can zero
  let sessionSource = null;       // 'env' | 'pasted'
  let aacConnected = false;
  let aacToken = null;            // pairing token for `aac connect --token` (UNVERIFIED whether reusable); memory only
  let detected = null;
  let detectedAt = 0;
  let detecting = null;
  let disposed = false;
  const handles = new Map();      // handle -> {kind, itemId?, origin, pageOrigin, at}
  const queues = {bw: Promise.resolve(), aac: Promise.resolve()};

  const setSession = (value, source) => {
    clearSession();
    sessionBuf = Buffer.from(value, 'utf8');
    sessionSource = source;
  };
  function clearSession() {
    if (sessionBuf) wipe(sessionBuf);
    sessionBuf = null;
    sessionSource = null;
  }
  function clearAll() {
    clearSession();
    aacConnected = false;
    aacToken = null;
    handles.clear();
  }

  // The launch environment may hold the key (`$env:BW_SESSION = (bw unlock --raw); acira`). Take it into memory and remove it from our own
  // environment so that processes Acira starts later (MCP servers, helpers) do not inherit it.
  if (typeof env.BW_SESSION === 'string' && env.BW_SESSION) {
    const fromEnv = normalizeSession(env.BW_SESSION);
    if (fromEnv) setSession(fromEnv, 'env');
    if (scrubLaunchEnv) { try { delete env.BW_SESSION; } catch { /* read-only env */ } }
  }

  // ---- finding the CLIs ---------------------------------------------------------------------------------------------------------
  const isFile = file => { try { const stat = fsApi.statSync(file); return Boolean(stat && stat.isFile()); } catch { return false; } };
  const envPath = () => String(env.PATH ?? env.Path ?? env.path ?? '');
  function pathDirs() {
    const out = [];
    for (const raw of envPath().split(win ? ';' : ':')) {
      const dir = raw.trim().replace(/^"(.*)"$/, '$1');
      if (dir && pathApi.isAbsolute(dir) && !out.includes(dir)) out.push(dir);   // a relative or empty entry would mean "the current directory": never
    }
    return out;
  }
  function commonDirs(kind) {
    const out = [];
    const add = dir => { if (dir && pathApi.isAbsolute(dir) && !out.includes(dir)) out.push(dir); };
    const home = (win ? env.USERPROFILE || env.HOME : env.HOME) || '';
    if (win) {
      const local = env.LOCALAPPDATA || (home ? pathApi.join(home, 'AppData', 'Local') : '');
      const programData = env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData';
      const files = env.ProgramFiles || env.PROGRAMFILES;
      if (local) {
        add(pathApi.join(local, 'Microsoft', 'WinGet', 'Links'));
        if (kind === 'bw') add(pathApi.join(local, 'Microsoft', 'WinGet', 'Packages', 'Bitwarden.CLI_Microsoft.Winget.Source_8wekyb3d8bbwe'));
        add(pathApi.join(local, 'Programs', kind === 'bw' ? 'Bitwarden CLI' : 'Agent Access'));
        add(pathApi.join(local, 'Programs', kind));
      }
      add(pathApi.join(programData, 'chocolatey', 'bin'));
      if (kind === 'bw') add(pathApi.join(programData, 'chocolatey', 'lib', 'bitwarden-cli', 'tools'));
      if (home) {
        add(pathApi.join(home, 'scoop', 'shims'));
        if (kind === 'bw') add(pathApi.join(home, 'scoop', 'apps', 'bitwarden-cli', 'current'));
        add(pathApi.join(home, '.cargo', 'bin'));
      }
      if (files) add(pathApi.join(files, kind === 'bw' ? 'Bitwarden CLI' : 'Agent Access'));
    } else {
      for (const dir of ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/snap/bin']) add(dir);
      if (home) { add(pathApi.join(home, '.local', 'bin')); add(pathApi.join(home, '.cargo', 'bin')); }
    }
    return out;
  }
  function fileNames(kind) {
    if (!win) return [{file: kind, native: true}];
    const exts = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map(ext => ext.trim().toLowerCase()).filter(ext => /^\.[a-z0-9]{1,4}$/.test(ext));
    for (const ext of ['.exe', '.cmd', '.ps1']) if (!exts.includes(ext)) exts.push(ext);
    exts.sort((a, b) => Number(b === '.exe') - Number(a === '.exe'));
    // Without an extension, Windows leaves npm's shell script: not runnable by execFile, so it is ignored.
    return exts.map(ext => ({file: `${kind}${ext}`, native: ext === '.exe' || ext === '.com'}));
  }
  function findExecutable(kind) {
    let shim = null;
    for (const dir of [...pathDirs(), ...commonDirs(kind)]) {
      for (const entry of fileNames(kind)) {
        const file = pathApi.join(dir, entry.file);
        if (!isFile(file)) continue;
        if (entry.native) return {path: file, native: true};
        if (!shim) shim = {path: file, native: false};
      }
    }
    return shim;
  }
  const NATIVE_HINT = {
    bw: win ? 'Install the native Bitwarden CLI (winget install Bitwarden.CLI): the npm .cmd shim cannot be run safely without a shell.' : 'Install the Bitwarden CLI (bw) from bitwarden.com/download.',
    aac: 'Install the native Agent Access CLI (aac) from github.com/bitwarden/agent-access.',
  };
  function readVersion(buffer) {
    try {
      const line = buffer.toString('utf8').split(/\r?\n/, 1)[0] || '';
      const match = /(\d+\.\d+(?:\.\d+)?[\w.+-]{0,24})/.exec(line);
      return match ? match[1] : undefined;
    } finally { wipe(buffer); }
  }
  async function describeKind(kind) {
    const found = findExecutable(kind);
    if (!found) return null;
    if (!found.native) return {path: found.path, needsNative: true, hint: NATIVE_HINT[kind]};
    let version;
    try {
      const out = await run(kind, ['--version'], {file: found.path, timeoutMs: limits.versionTimeoutMs, noSession: true});
      version = readVersion(out.stdout);
    } catch { /* a binary that will not say its version is still listed */ }
    return {path: found.path, ...(version ? {version} : {})};
  }
  /** {bw: {path, version?}|{path, needsNative:true, hint}|null, aac: ...}. Cached for a short while; `refresh` looks again. */
  async function detect({refresh = false, signal} = {}) {
    if (signal && signal.aborted) fail('aborted');
    if (!refresh && detected && now() - detectedAt < DEFAULTS.detectTtlMs) return detected;
    if (!detecting || refresh) {
      const attempt = (async () => {
        const result = {bw: await describeKind('bw'), aac: await describeKind('aac')};
        detected = result;
        detectedAt = now();
        return result;
      })();
      detecting = attempt;
      attempt.then(() => { if (detecting === attempt) detecting = null; }, () => { if (detecting === attempt) detecting = null; });
    }
    return detecting;
  }
  async function executable(kind) {
    const info = (await detect())[kind];
    if (!info) fail('no_cli');
    if (info.needsNative) fail('native_required');
    return info.path;
  }

  // ---- running a CLI --------------------------------------------------------------------------------------------------------------
  const STRIPPED_ENV = new Set(['BW_SESSION', 'BW_PASSWORD', 'BW_CLIENTID', 'BW_CLIENTSECRET']);
  function childEnv(kind, useSession) {
    const out = {};
    for (const [key, value] of Object.entries(env)) if (typeof value === 'string' && !STRIPPED_ENV.has(key.toUpperCase())) out[key] = value;
    if (kind === 'bw' && useSession && sessionBuf) out.BW_SESSION = sessionBuf.toString('utf8');
    return out;
  }
  /** Only ever used to pick a fixed error code. The text is never kept or returned. */
  function classifyFailure(kind, stderr) {
    let value = '';
    try { value = stderr.toString('utf8').slice(0, 4000).toLowerCase(); } catch { /* ignore */ }
    if (/not logged in/.test(value)) return 'unauthenticated';
    if (/premium/.test(value)) return 'totp_unavailable';
    if (/vault is locked|\blocked\b|session key|invalid session|master password/.test(value)) return 'locked';
    if (/not found/.test(value)) return 'not_found';
    if (kind === 'aac') return /denied|declined|rejected|refused/.test(value) ? 'denied' : 'aac_failed';
    return 'cli_failed';
  }
  function execOnce(kind, file, args, {timeoutMs, signal, useSession}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let child = null;
      let timer = null;
      const kill = () => { try { if (child && typeof child.kill === 'function') child.kill(); } catch { /* ignore */ } };
      const finish = (settle, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        settle(value);
      };
      const onAbort = () => { kill(); finish(reject, new BitwardenBridgeError('aborted')); };
      if (signal && signal.aborted) { finish(reject, new BitwardenBridgeError('aborted')); return; }
      if (signal) signal.addEventListener('abort', onAbort, {once: true});
      timer = setTimeout(() => { kill(); finish(reject, new BitwardenBridgeError('timeout')); }, timeoutMs);
      try {
        child = exec(file, args, {env: childEnv(kind, useSession), timeout: timeoutMs, maxBuffer: limits.maxOutput, windowsHide: true, encoding: 'buffer', shell: false}, (error, stdout, stderr) => {
          const out = toBuffer(stdout);
          const err = toBuffer(stderr);
          if (error) {
            let code;
            if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') code = 'too_large';
            else if (error.killed || error.signal) code = 'timeout';
            else if (typeof error.code === 'string') code = kind === 'aac' ? 'aac_failed' : 'cli_failed';   // ENOENT, EACCES, EINVAL...
            else code = classifyFailure(kind, err);
            wipe(out); wipe(err);
            finish(reject, new BitwardenBridgeError(code));
            return;
          }
          wipe(err);
          if (out.length > limits.maxOutput) { wipe(out); finish(reject, new BitwardenBridgeError('too_large')); return; }
          finish(resolve, {stdout: out});
        });
        try { if (child && child.stdin && typeof child.stdin.end === 'function') child.stdin.end(); } catch { /* ignore */ }
      } catch {
        finish(reject, new BitwardenBridgeError(kind === 'aac' ? 'aac_failed' : 'cli_failed'));
      }
    });
  }
  /** One call at a time per CLI. Resolves {stdout: Buffer}: the caller parses it and wipes it. */
  async function run(kind, args, opts = {}) {
    const file = opts.file || await executable(kind);
    const timeoutMs = opts.timeoutMs || (kind === 'aac' ? limits.aacTimeoutMs : limits.timeoutMs);
    const task = () => execOnce(kind, file, args, {timeoutMs, signal: opts.signal, useSession: !opts.noSession});
    const result = queues[kind].then(task);
    queues[kind] = result.then(() => undefined, () => undefined);
    return result;
  }
  function parseJson(buffer) {
    try {
      const source = buffer.toString('utf8').replace(/^\uFEFF/, '');
      return JSON.parse(source);
    } catch { return fail('bad_output'); } finally { wipe(buffer); }
  }

  // ---- status / connect / disconnect ---------------------------------------------------------------------------------------------------
  const kindInfo = info => (info ? {found: true, ...(info.version ? {version: info.version} : {}), ...(info.needsNative ? {needsNative: true} : {})} : {found: false});
  async function bwState(signal) {
    const out = await run('bw', ['status', '--nointeraction'], {signal});
    const data = parseJson(out.stdout);
    const value = data && typeof data === 'object' && typeof data.status === 'string' ? data.status : '';
    if (value === 'unauthenticated' || value === 'locked' || value === 'unlocked') return value;
    return fail('bad_output');
  }
  /** {cli, state, bw:{found,version?,needsNative?}, aac:{...}, aacConnected, session?, hint?, code?}. Never a secret, never throws except when cancelled. */
  async function status({signal, refresh = false} = {}) {
    const found = await detect({signal, refresh});
    const result = {cli: null, state: 'no_cli', bw: kindInfo(found.bw), aac: kindInfo(found.aac), aacConnected: aacConnected && Boolean(found.aac && !found.aac.needsNative)};
    const bwReady = Boolean(found.bw && !found.bw.needsNative);
    const aacReady = Boolean(found.aac && !found.aac.needsNative);
    if (!bwReady && !aacReady) {
      const shim = [found.bw, found.aac].find(entry => entry && entry.needsNative);
      if (shim) result.needsNative = true;
      result.hint = shim ? shim.hint : (win ? 'Install the native Bitwarden CLI: winget install Bitwarden.CLI' : NATIVE_HINT.bw);
      return result;
    }
    if (bwReady && (sessionBuf || !aacConnected)) {
      result.cli = 'bw';
      try {
        const state = await bwState(signal);
        if (sessionBuf) {
          if (state === 'unlocked') { result.state = 'unlocked'; result.session = sessionSource; } else { clearSession(); result.state = state; }
        } else {
          result.state = state === 'unauthenticated' ? 'unauthenticated' : 'locked';   // logged in, but Acira holds no key
        }
      } catch (error) {
        if (error && error.code === 'aborted') throw error;
        result.state = 'error';
        result.code = error && error.code ? error.code : 'cli_failed';
        result.message = error && error.message ? error.message : MESSAGES.cli_failed;
      }
      return result;
    }
    result.cli = 'aac';
    result.state = result.aacConnected ? 'unlocked' : 'locked';   // aac has no master password: "unlocked" = paired, each login still needs approval in the provider
    return result;
  }

  /** connect({session}) for bw, connect({aac:true, token?}) for Agent Access. Resolves the new status. */
  async function connect(input = {}, {signal} = {}) {
    const request = input && typeof input === 'object' ? input : {};
    const found = await detect({refresh: true, signal});
    if (request.aac === true) {
      const info = found.aac;
      if (!info) fail('no_cli');
      if (info.needsNative) fail('native_required');
      aacToken = request.token === undefined || request.token === '' ? null : (normalizeToken(request.token) || fail('bad_request'));
      aacConnected = true;
      return status({signal});
    }
    const info = found.bw;
    if (!info) fail('no_cli');
    if (info.needsNative) fail('native_required');
    const session = normalizeSession(request.session) || fail('bad_session');
    setSession(session, 'pasted');
    let state;
    try { state = await bwState(signal); } catch (error) { clearSession(); throw error; }
    if (state !== 'unlocked') {
      clearSession();
      fail(state === 'unauthenticated' ? 'unauthenticated' : 'session_rejected');
    }
    return status({signal});
  }

  /** Forget everything held in memory. {lock:true} also runs `bw lock`, which ends the key for the person's other terminals too. */
  async function disconnect({lock = false, signal} = {}) {
    const hadSession = Boolean(sessionBuf);
    clearAll();
    let locked = false;
    if (lock && hadSession) {
      try { wipe((await run('bw', ['lock', '--nointeraction'], {signal, noSession: true})).stdout); locked = true; } catch (error) { if (error && error.code === 'aborted') throw error; }
    }
    return {ok: true, locked};
  }
  function dispose() { disposed = true; clearAll(); detected = null; }

  // ---- matching ------------------------------------------------------------------------------------------------------------------
  function activeBackend() {
    if (disposed) fail('not_connected');
    if (sessionBuf) return 'bw';
    if (aacConnected) return 'aac';
    return fail('not_connected');
  }
  /** Best exact/upgrade match of an item's saved URIs against the page origin: {origin, rank} | null. */
  function bestMatch(uris, pageOrigin) {
    let best = null;
    for (const uri of uris) {
      const saved = uriToOrigin(uri);
      if (!saved) continue;
      const kind = classify(saved, pageOrigin);
      if (!isGoodMatch(kind)) continue;
      const rank = kind === 'exact' ? 0 : 1;
      if (!best || rank < best.rank) best = {origin: saved, rank};
    }
    return best;
  }
  function readUris(login) {
    const uris = [];
    if (login && Array.isArray(login.uris)) {
      for (const entry of login.uris.slice(0, MAX_URIS)) {
        if (entry && typeof entry === 'object' && typeof entry.uri === 'string' && entry.match !== NEVER_MATCH) uris.push(entry.uri);
      }
    }
    return uris;
  }
  /** A login item without its secrets, or null (notes, cards, identities and trashed items are not logins we offer). */
  function readLoginMeta(raw) {
    if (!raw || typeof raw !== 'object' || raw.type !== 1 || raw.deletedDate) return null;
    const login = raw.login;
    if (!login || typeof login !== 'object' || typeof raw.id !== 'string' || !ITEM_ID.test(raw.id)) return null;
    return {id: raw.id, username: text(login.username, MAX_USERNAME), hasTotp: typeof login.totp === 'string' && login.totp.length > 0, uris: readUris(login)};
  }
  function remember(entry) {
    const handle = hash32(entry.kind, entry.kind === 'bw' ? entry.itemId : entry.pageOrigin);
    handles.delete(handle);
    handles.set(handle, {...entry, at: now()});
    while (handles.size > DEFAULTS.maxHandles) handles.delete(handles.keys().next().value);
    return handle;
  }
  function lookup(handle) {
    const entry = typeof handle === 'string' ? handles.get(handle) : undefined;
    if (!entry) return fail('unknown_handle');
    if (now() - entry.at > DEFAULTS.handleTtlMs) { handles.delete(handle); return fail('unknown_handle'); }
    return entry;
  }
  /** The live page, when the caller passes it (it must come from the browser process): the saved site must still match it. */
  function checkLive(entry, liveOrigin) {
    if (liveOrigin === undefined || liveOrigin === null) return;
    const live = normalizeOrigin(liveOrigin);
    if (!live || !isGoodMatch(classify(entry.origin, live))) fail('origin_mismatch');
  }

  // ---- listing (metadata only) -------------------------------------------------------------------------------------------------------
  async function bwQuery(args, pageOrigin, signal) {
    const out = await run('bw', args, {signal});
    const data = parseJson(out.stdout);
    if (!Array.isArray(data)) fail('bad_output');
    const rows = [];
    for (const raw of data.slice(0, MAX_ITEMS)) {
      const item = readLoginMeta(raw);
      if (!item) continue;
      const match = bestMatch(item.uris, pageOrigin);
      if (match) rows.push({item, match});   // the CLI's own matching is looser than ours: only what WE accept survives
    }
    return rows;
  }
  /**
   * Logins saved for exactly this site: [{handle, origin (the saved URI's origin), usernameMasked, hasTotp, source:'bitwarden'|'aac', deferred?}].
   * No password, no 2FA seed, no item id, no item name. `origin` must come from the browser process (the tab's real URL).
   */
  async function listForOrigin(origin, {signal} = {}) {
    const page = normalizeOrigin(origin) || fail('bad_request');
    if (activeBackend() === 'aac') {
      // Agent Access has no "list": it hands over one approved credential per request. So the row is a promise to ask at fill time; the real
      // site check (the returned uri/domain against this origin) runs in getLogin.
      const handle = remember({kind: 'aac', origin: page, pageOrigin: page});
      return [{handle, origin: page, usernameMasked: '', hasTotp: false, source: 'aac', deferred: true}];
    }
    let rows = await bwQuery(['list', 'items', '--url', `${page}/`, '--nointeraction'], page, signal);
    if (!rows.length) rows = await bwQuery(['list', 'items', '--search', new URL(page).hostname, '--nointeraction'], page, signal);   // URI match types other than the default can hide an exact site from --url
    rows.sort((a, b) => a.match.rank - b.match.rank);
    const seen = new Set();
    const out = [];
    for (const {item, match} of rows) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const handle = remember({kind: 'bw', itemId: item.id, origin: match.origin, pageOrigin: page});
      out.push({handle, origin: match.origin, usernameMasked: maskUsername(item.username), hasTotp: item.hasTotp, source: 'bitwarden'});
      if (out.length >= MAX_RESULTS) break;
    }
    return out;
  }

  // ---- secrets at fill time ----------------------------------------------------------------------------------------------------------
  /** Tolerant read of an `aac connect --output json` reply (UNVERIFIED shape: fields username, password, totp, uri, notes, domain, credential_id). */
  function extractAacCredential(data) {
    const queue = [[data, 0]];
    let visited = 0;
    while (queue.length && visited < 200) {
      const [node, depth] = queue.shift();
      visited += 1;
      if (Array.isArray(node)) { if (depth < 4) for (const child of node.slice(0, 20)) queue.push([child, depth + 1]); continue; }
      if (!node || typeof node !== 'object') continue;
      const has = key => Object.prototype.hasOwnProperty.call(node, key);
      if (has('password') || has('username') || has('totp')) {
        const pick = (...keys) => { for (const key of keys) if (has(key) && typeof node[key] === 'string') return node[key]; return ''; };
        return {
          username: text(pick('username', 'user', 'login'), MAX_USERNAME),
          password: text(pick('password'), MAX_PASSWORD),
          totp: text(pick('totp', 'otp'), MAX_SEED),
          uri: text(pick('uri', 'url', 'origin'), 2048),
          domain: text(pick('domain', 'host'), 512),
        };
      }
      if (depth < 4) for (const key of ['credential', 'credentials', 'data', 'result', 'login', 'item', 'items']) if (has(key)) queue.push([node[key], depth + 1]);
    }
    return null;
  }
  /** What aac returned must be for exactly the site we asked about; otherwise nothing is released. */
  function aacOrigin(credential, entry) {
    if (credential.uri) {
      const saved = uriToOrigin(credential.uri);
      if (saved && isGoodMatch(classify(saved, entry.pageOrigin))) return saved;
      return fail('origin_mismatch');
    }
    if (credential.domain) {
      const host = credential.domain.trim().toLowerCase();
      const page = new URL(entry.pageOrigin);
      if (page.protocol === 'https:' && host === page.hostname.toLowerCase()) return entry.pageOrigin;
    }
    return fail('origin_mismatch');   // nothing to verify the site against: refuse
  }
  async function aacFetch(entry, signal) {
    if (disposed || !aacConnected) fail('not_connected');
    const host = new URL(entry.pageOrigin).hostname;
    const args = ['connect', ...(aacToken ? ['--token', aacToken] : []), '--domain', host, '--output', 'json'];
    const out = await run('aac', args, {signal});
    const credential = extractAacCredential(parseJson(out.stdout)) || fail('bad_output');
    return {credential, origin: aacOrigin(credential, entry)};
  }
  async function bwItem(entry, signal) {
    const out = await run('bw', ['get', 'item', entry.itemId, '--nointeraction'], {signal});
    const raw = parseJson(out.stdout);
    if (!raw || typeof raw !== 'object' || raw.id !== entry.itemId || raw.type !== 1 || raw.deletedDate || !raw.login || typeof raw.login !== 'object') fail('bad_output');
    const stillSaved = readUris(raw.login).some(uri => uriToOrigin(uri) === entry.origin && isGoodMatch(classify(entry.origin, entry.pageOrigin)));
    if (!stillSaved) fail('origin_mismatch');   // the item was edited since we listed it
    return raw.login;
  }

  /**
   * {origin (the saved URI's origin), username, password}, fetched NOW. The only consumer is the trusted fill. `{origin}` (optional) is the live
   * page origin from the browser process: the saved site must match it too. Never log, cache or return this beyond the fill.
   */
  async function getLogin(handle, {origin, signal} = {}) {
    const entry = lookup(handle);
    checkLive(entry, origin);
    if (entry.kind === 'aac') {
      const {credential, origin: saved} = await aacFetch(entry, signal);
      return {origin: saved, username: credential.username, password: credential.password};
    }
    if (!sessionBuf) fail('not_connected');
    const login = await bwItem(entry, signal);
    return {origin: entry.origin, username: text(login.username, MAX_USERNAME), password: text(login.password, MAX_PASSWORD)};
  }

  /** {code}: the current 2FA code, produced by the CLI so no seed is ever in this process (bw). Validated to 6-8 digits. */
  async function getTotpCode(handle, {origin, signal} = {}) {
    const entry = lookup(handle);
    checkLive(entry, origin);
    if (entry.kind === 'aac') {
      const {credential} = await aacFetch(entry, signal);
      let code = credential.totp.trim();
      if (!/^\d{6,8}$/.test(code)) {
        // Fallback if aac hands over a seed or an otpauth link instead of a code (UNVERIFIED): compute it here, in this call only.
        try {
          const totp = require('../passwords/totp.cjs');
          code = totp.generate(totp.parseInput(code)).code;
        } catch { return fail('totp_unavailable'); }
      }
      return /^\d{6,8}$/.test(code) ? {code} : fail('totp_unavailable');
    }
    if (!sessionBuf) fail('not_connected');
    let out;
    try { out = await run('bw', ['get', 'totp', entry.itemId, '--nointeraction'], {signal}); } catch (error) { if (error && (error.code === 'cli_failed' || error.code === 'not_found')) fail('totp_unavailable'); throw error; }
    let value = '';
    try { value = out.stdout.toString('utf8').trim().replace(/^"+|"+$/g, ''); } finally { wipe(out.stdout); }
    return /^\d{6,8}$/.test(value) ? {code: value} : fail('totp_unavailable');
  }

  /**
   * "Copy into Acira vault": fetches the login and hands it ONLY to `savePassword({origin, savedOrigin, username, password, totp?})`; the bridge stores nothing.
   * `origin` is the site the person is on (the page origin), `savedOrigin` the URI saved in Bitwarden. `totp` (the seed as saved in Bitwarden) is
   * included only if the login has one, so the 2FA key can be copied with it. Resolves whatever `savePassword` resolves.
   */
  async function copyToAcira(handle, savePassword, {origin, signal} = {}) {
    if (typeof savePassword !== 'function') fail('not_available');
    const entry = lookup(handle);
    checkLive(entry, origin);
    let payload;
    if (entry.kind === 'aac') {
      const {credential, origin: saved} = await aacFetch(entry, signal);
      payload ={origin: entry.pageOrigin, savedOrigin: saved, username: credential.username, password: credential.password, ...(credential.totp ? {totp: credential.totp} : {})};
    } else {
      if (!sessionBuf) fail('not_connected');
      const login = await bwItem(entry, signal);
      const seed = text(login.totp, MAX_SEED);
      payload = {origin: entry.pageOrigin, savedOrigin: entry.origin, username: text(login.username, MAX_USERNAME), password: text(login.password, MAX_PASSWORD), ...(seed ? {totp: seed} : {})};
    }
    return savePassword(payload);   // nothing of it is kept here: the payload goes out of scope with this call
  }

  // ---- panel IPC ---------------------------------------------------------------------------------------------------------------------
  const ACTIONS = new Set(['status', 'connect', 'disconnect', 'copy']);
  /**
   * The `vault.bitwarden` channel. {action:'status'} | {action:'connect', session} | {action:'connect', aac:true, token?} | {action:'disconnect', lock?} | {action:'copy', url}.
   * ctx.copyToAcira(payload) saves into the Acira vault (it must ask Windows Hello itself); ctx.signal cancels. Replies never contain a secret.
   */
  async function ipc(payload, ctx = {}) {
    const request = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    if (!ACTIONS.has(request.action)) fail('bad_request');
    const signal = ctx && ctx.signal;
    switch (request.action) {
      case 'status': return {ok: true, ...(await status({signal, refresh: request.refresh === true}))};
      case 'connect': {
        const input = request.aac === true ? {aac: true, token: request.token} : {session: request.session};
        return {ok: true, ...(await connect(input, {signal}))};
      }
      case 'disconnect': {
        const result = await disconnect({lock: request.lock === true, signal});
        return {ok: true, locked: result.locked, ...(await status({signal}))};
      }
      default: {   // copy
        if (!ctx || typeof ctx.copyToAcira !== 'function') fail('not_available');
        const page = (typeof request.url === 'string' ? normalizeOrigin(request.url) : null) || fail('bad_request');
        const rows = await listForOrigin(page, {signal});
        if (!rows.length) fail('not_found');
        if (rows.length > 1) fail('ambiguous');
        const row = rows[0];
        const saved = await copyToAcira(row.handle, ctx.copyToAcira, {origin: page, signal});
        const extra = saved && typeof saved === 'object' ? saved : {};
        return {ok: true, saved: true, origin: page, usernameMasked: row.usernameMasked, hasTotp: row.hasTotp, ...(typeof extra.itemId === 'string' ? {itemId: extra.itemId} : {}), ...(extra.updated === true ? {updated: true} : {})};
      }
    }
  }

  return {detect, status, connect, disconnect, listForOrigin, getLogin, getTotpCode, copyToAcira, ipc, dispose, isConnected: () => Boolean(sessionBuf) || aacConnected};
}

module.exports = {createBitwardenBridge, BitwardenBridgeError, maskUsername, normalizeSession, uriToOrigin, MESSAGES, DEFAULTS};
