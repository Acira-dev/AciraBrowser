'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Shared safety helpers for "vault bridges": password-manager integrations (1Password, Bitwarden, KeePassXC, Proton Pass, Dashlane, LastPass, Keeper) whose logins
// Acira can type into a page WITHOUT the model ever seeing them. Every bridge uses these so the rules are the same everywhere:
//   - never a shell: only a native executable found by absolute path, fixed argument arrays, no string concatenation into a command line
//   - the person's master password is never asked for, seen or stored; a session key (if a manager needs one) lives in memory only and goes to the child through its
//     environment, never argv
//   - CLI output is UNTRUSTED DATA and may contain secrets: it is parsed in memory and dropped; errors are fixed text (BridgeError) and never contain any of it
//   - a handle is an opaque stable 32-hex id; only masked metadata (masked username, origin, hasTotp) ever leaves a bridge before the fill
//   - exact-origin matching is done HERE with Acira's own rules (exact, or http->https upgrade), whatever the manager's own matching does
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const {classify, normalizeOrigin} = require('../../passwords/origin-match.cjs');

const MESSAGES = {
  not_installed: 'That password manager is not installed, or Acira cannot find it.',
  needs_native: 'Only the native program can be used. Install the native build of its command line tool.',
  needs_login: 'Sign in to that password manager first (in its own app or terminal).',
  locked: 'That password manager is locked. Unlock it yourself, then try again.',
  not_connected: 'That password manager is not connected in Acira Settings.',
  not_found: 'No saved login for this exact website was found there.',
  ambiguous: 'More than one saved login matched. Nothing was released.',
  origin_mismatch: 'That saved login belongs to a different website. Nothing was released.',
  timeout: 'The password manager did not answer in time.',
  denied: 'The password manager refused the request.',
  too_large: 'The password manager answered with too much data.',
  bad_output: 'The password manager gave an answer Acira could not read.',
  unsupported: 'This password manager cannot do that.',
  cancelled: 'Stopped.',
  failed: 'The password manager could not complete the request.',
};

/** Fixed text only: never wraps a CLI's stdout/stderr, an item name, a username or a URL. */
class BridgeError extends Error {
  constructor(code, message) {
    const known = Object.prototype.hasOwnProperty.call(MESSAGES, code) ? code : 'failed';
    super(message || MESSAGES[known]);
    this.name = 'BridgeError';
    this.code = known;
  }
}
const fail = code => { throw new BridgeError(code); };

/** Same rule as the shell's masking of usernames ("randomdude@gmail.com" -> "ran...@gmail.com"). A test compares it with vault-fill's maskUsername. */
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

/** A saved URI -> an http(s) origin, or null (android://, file:, javascript:, credentials in the URL). A bare host counts as https. */
function uriToOrigin(uri) {
  let value = String(uri == null ? '' : uri).trim();
  if (!value || value.length > 2048) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[^/]+:\d+(\/|$)/.test(value)) return null;
    value = `https://${value}`;
  }
  return normalizeOrigin(value);
}

/** The best exact / http->https-upgrade match of a list of saved URIs for the page origin: {origin, kind} or null. NEVER the looser "same site" match. */
function bestMatch(uris, pageOrigin) {
  let best = null;
  for (const uri of uris || []) {
    const origin = uriToOrigin(uri);
    if (!origin) continue;
    const kind = classify(origin, pageOrigin);
    if (kind !== 'exact' && kind !== 'upgrade') continue;
    if (!best || (kind === 'exact' && best.kind !== 'exact')) best = {origin, kind};
  }
  return best;
}

/** Defence in depth: a released login is only used on the origin it was saved for. */
function assertSameSite(releasedOrigin, liveOrigin) {
  const kind = classify(releasedOrigin, liveOrigin);
  if (kind !== 'exact' && kind !== 'upgrade') fail('origin_mismatch');
}

// --- finding a native executable ----------------------------------------------------------------------------------------------
/**
 * Looks for one of `names` ("op", "bw") on PATH and in `extraDirs`. On Windows only .exe/.com are ever run: a .cmd/.bat/.ps1 shim (npm, pip wrappers) needs a shell
 * to start, which Acira never uses, so it is reported as `{path:null, shim}` and the bridge says "install the native build".
 */
function findExecutable(names, {env = process.env, platform = process.platform, fsApi = fs, extraDirs = []} = {}) {
  const win = platform === 'win32';
  const dirs = [];
  const raw = (env.PATH || env.Path || env.path || '').split(win ? ';' : ':');
  for (const dir of [...raw, ...extraDirs]) if (dir && !dirs.includes(dir)) dirs.push(dir.replace(/^"|"$/g, ''));
  const native = win ? ['.exe', '.com'] : [''];
  const shims = win ? ['.cmd', '.bat', '.ps1'] : [];
  let shim = null;
  const isFile = file => { try { return fsApi.statSync(file).isFile(); } catch { return false; } };
  for (const dir of dirs) {
    for (const name of names) {
      for (const ext of native) { const file = path.join(dir, name + ext); if (isFile(file)) return {path: file, shim: null}; }
      for (const ext of shims) { const file = path.join(dir, name + ext); if (!shim && isFile(file)) shim = file; }
    }
  }
  return {path: null, shim};
}

// --- the words of a setup guide ------------------------------------------------------------------------------------------------
/** What Acira's own check of the person is called on this system (desktop/passwords/gate.cjs): a guide names what they will really see. */
const personCheck = (platform = process.platform) => (platform === 'win32' ? 'Windows Hello' : platform === 'darwin' ? 'Touch ID or your Mac password' : 'your system password');

// --- running a CLI -------------------------------------------------------------------------------------------------------------
/**
 * One child process, no shell. Resolves {stdout:Buffer}. Rejects with a BridgeError (fixed text). `classifyFailure(stderrText, exitCode) -> code|undefined` lets a
 * bridge map "vault is locked" style failures; stderr is read only there, in memory, and never returned or logged.
 */
function runCli({exec = childProcess.execFile, file, args = [], env, timeoutMs = 15000, maxBytes = 2 * 1024 * 1024, signal, input, classifyFailure}) {
  return new Promise((resolve, reject) => {
    if (typeof file !== 'string' || !path.isAbsolute(file)) return reject(new BridgeError('not_installed'));
    if (signal && signal.aborted) return reject(new BridgeError('cancelled'));
    let child;
    let settled = false;
    const done = (fn, value) => { if (settled) return; settled = true; if (signal) signal.removeEventListener('abort', onAbort); fn(value); };
    const onAbort = () => { try { child && child.kill(); } catch { /* already gone */ } done(reject, new BridgeError('cancelled')); };
    try {
      child = exec(file, args, {env, timeout: timeoutMs, maxBuffer: maxBytes, windowsHide: true, shell: false, encoding: 'buffer'}, (error, stdout, stderr) => {
        if (!error) return done(resolve, {stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout || ''))});
        if (error.code === 'ENOENT') return done(reject, new BridgeError('not_installed'));
        if (error.killed || error.signal === 'SIGTERM') return done(reject, new BridgeError('timeout'));
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return done(reject, new BridgeError('too_large'));
        let mapped;
        try { mapped = classifyFailure ? classifyFailure(Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || ''), typeof error.code === 'number' ? error.code : undefined) : undefined; } catch { mapped = undefined; }
        return done(reject, new BridgeError(mapped || 'failed'));
      });
      if (signal) signal.addEventListener('abort', onAbort, {once: true});
      if (input !== undefined && child && child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    } catch {
      done(reject, new BridgeError('not_installed'));
    }
  });
}

/** JSON.parse of CLI output with a size cap. Throws BridgeError('bad_output'|'too_large'). */
function parseJson(buffer, maxBytes = 2 * 1024 * 1024) {
  if (!buffer || buffer.length > maxBytes) fail('too_large');
  try { return JSON.parse(buffer.toString('utf8')); } catch { return fail('bad_output'); }
}
const zero = buffer => { try { if (Buffer.isBuffer(buffer)) buffer.fill(0); } catch { /* ignore */ } };

/** The child's environment: ours, minus anything a bridge strips, plus what it adds (a session key goes here, never into argv). */
function childEnv(base = process.env, {strip = [], add = {}} = {}) {
  const out = {};
  for (const [k, v] of Object.entries(base)) if (typeof v === 'string' && !strip.includes(k)) out[k] = v;
  return {...out, ...add};
}

// --- handles --------------------------------------------------------------------------------------------------------------------
/**
 * Opaque item handles the model can hold: a stable 32-hex id (sha256 of "<bridge>|<item ref>") mapped, in memory only, to the manager's own item reference plus the
 * origin it was matched for. Capped and expiring; cleared by forget().
 */
function createHandleTable(bridgeId, {max = 500, ttlMs = 30 * 60 * 1000, now = Date.now} = {}) {
  const map = new Map();
  const prune = () => { const t = now(); for (const [k, v] of map) if (v.at + ttlMs < t) map.delete(k); };
  return {
    remember(itemRef, data) {
      prune();
      const handle = crypto.createHash('sha256').update(`${bridgeId}|${itemRef}`).digest('hex').slice(0, 32);
      if (map.size >= max && !map.has(handle)) map.delete(map.keys().next().value);
      map.set(handle, {itemRef: String(itemRef), ...data, at: now()});
      return handle;
    },
    lookup(handle) { prune(); const entry = map.get(handle); return entry ? {...entry} : null; },
    has: handle => map.has(handle),
    clear: () => map.clear(),
    get size() { return map.size; },
  };
}

module.exports = {BridgeError, MESSAGES, fail, maskUsername, uriToOrigin, bestMatch, assertSameSite, findExecutable, personCheck, runCli, parseJson, zero, childEnv, createHandleTable};
