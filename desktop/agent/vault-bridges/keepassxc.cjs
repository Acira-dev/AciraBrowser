'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// KeePassXC vault bridge: use the KeePassXC database a person ALREADY has, without exporting it and without the model ever seeing a secret.
// Runs in the browser's main process only. Interface: see the top of ./manager.cjs.
//
// HOW IT TALKS TO KEEPASSXC
//   KeePassXC has a local "browser integration" server (a Windows named pipe `\\.\pipe\org.keepassxc.KeePassXC.BrowserServer_<USERNAME>`, a unix
//   socket under XDG_RUNTIME_DIR / TMPDIR elsewhere). Acira connects to it directly (no browser extension, no native-messaging proxy, no CLI, no shell).
//   Framing is raw JSON objects (no length prefix); the OUTER envelope is flat (KeePassXC splits input on "}"). Everything after the key exchange is an
//   NaCl crypto_box (curve25519-xsalsa20-poly1305, TweetNaCl, never hand-written crypto) with a fresh client keypair per session; a reply's nonce must
//   be our request nonce + 1 (little-endian with carry), both outside and inside the decrypted JSON, or the whole session is dropped.
//   Messages used: change-public-keys, get-databasehash, associate, test-associate, get-logins, get-totp (and, optionally, get-database-entries).
//
// WHAT THE PERSON DOES (Acira never sees the database password)
//   Opens and unlocks the database in KeePassXC, turns on Settings > Browser Integration, and presses Connect in Acira. KeePassXC shows ITS OWN window
//   asking to name and approve the new connection. The first time a website asks for a login KeePassXC may show its own "Confirm Access" window.
//
// WHAT IS PERSISTED: only the association (KeePassXC's connection name + the identification PUBLIC key + the database hash), in a small JSON file (mode 0600,
//   atomic write) in the app's user-data folder. That is not a vault secret, but it is never logged and never sent to the panel. No password, user name,
//   TOTP seed or entry id is ever written anywhere. Handles are in memory only.
//
// THE EXACT-ORIGIN RULE (read this)
//   KeePassXC matches saved URLs far more loosely than Acira: roughly "same registrable domain AND the page host ends with the entry host", so an entry
//   saved for `example.com` is returned for `evil.example.com`, and an entry for `shop.example.com` even for `myshop.example.com`. The get-logins reply does
//   NOT carry the entry URL. So every KeePassXC row is checked HERE before it is offered and AGAIN before any secret is released:
//     1. We ask get-logins ONLY for the page's exact origin (the browser-process origin, never a path or query) and treat every returned entry as
//        UNVERIFIED. Only metadata is kept (uuid, masked username, "has 2FA"); passwords/TOTP in the reply are dropped immediately.
//     2. SENTINEL PROBE: we ask get-logins once more for a probe origin = the page origin with ONLY THE FIRST CHARACTER of the host changed (same scheme
//        and port, e.g. `shop.example.com` -> `zhop.example.com`). An entry that KeePassXC also returns for the probe was saved for a looser host (a parent
//        domain, a wildcard, any proper suffix of the page host): it is NOT an exact match, so its row is dropped / its fill refused. An entry saved for
//        exactly the page host is not returned for the probe. (A changed first character beats a random sibling label: it also catches suffix matches that
//        are not label-aligned.) Probe origins are never put in a row, an error, a log or a file. A probe that errors, times out or is refused FAILS CLOSED
//        (the call fails with a fixed error; nothing is offered or released). Hosts with no second label or an IP literal cannot be probed: there a row is
//        only offered when step 3 proves the saved URL, otherwise it is dropped.
//     3. Optional extra proof: if KeePassXC answers `get-database-entries` (UNVERIFIED: newer versions only, shape assumed {entries:[{uuid, url, ...}]}),
//        the saved URL of each remaining entry is read and checked with Acira's matcher (exact or http->https upgrade); the row then carries the saved origin.
//   There are no "deferred" (unverified) rows any more: a row exists only if step 2 (or, for hosts that cannot be probed, step 3) proved it.
//   Residual limits (see the status file): the probe can raise KeePassXC's own "Confirm Access" window for the probe host when a looser entry exists (that
//   entry is dropped anyway); if the person DENIES that window KeePassXC says "no logins", which looks like "exact" (the real host went through its own
//   confirm window and the Windows Hello prompt shows the real origin); KeePassXC may match across schemes (Acira's https-only fill rule is the guard).
//
// JS strings cannot be zeroed: the decrypted bytes and secret keys ARE zeroed, and the parsed reply fields we do not need are cleared, but a password string
// that reached getSecretForFill lives until the garbage collector frees it (same as the Bitwarden bridge).
//
// UNVERIFIED (no real KeePassXC was ever contacted while writing this; each item is from the KeePassXC source/protocol notes in .scratch/builders/V2-bridge-research.md):
//   - the exact Windows pipe name (we list \\.\pipe\ and match the prefix `org.keepassxc.KeePassXC.BrowserServer`) and the unix socket locations
//   - whether the change-public-keys reply carries a nonce (we accept none, the request nonce, or nonce+1)
//   - the get-database-entries message and its reply shape; that a path-less URL (`<origin>/`) matches entries saved with a path
//   - KeePassXC's exact host-matching rule (assumed: same base domain and page host ends with the entry host) and what it does for the probe origin
//     (a "Confirm Access" window, error 15 for "nothing", or 19 for "denied": 6 and 19 are treated as a failed probe = fail closed)
//   - the wording/behaviour of KeePassXC's association and "Confirm Access" windows; behaviour when KeePassXC runs elevated and Acira does not
//   - whether `triggerUnlock` on the get-databasehash envelope raises KeePassXC's unlock window (we send it only from connect())
const nodeNet = require('node:net');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const nodeCrypto = require('node:crypto');
const {BridgeError, fail, maskUsername, bestMatch, assertSameSite, findExecutable, createHandleTable} = require('./cli-base.cjs');
const {normalizeOrigin} = require('../../passwords/origin-match.cjs');

const PIPE_PREFIX = 'org.keepassxc.KeePassXC.BrowserServer';
const PIPE_DIR = '\\\\.\\pipe\\';
const STORE_FILE = 'keepassxc-association.json';

const DEFAULTS = Object.freeze({
  timeoutMs: 6000,               // an ordinary request (the panel waits at most 8 s for a status)
  interactiveTimeoutMs: 120000,  // a request that waits for the person in KeePassXC (unlock, new connection, "Confirm Access")
  connectTimeoutMs: 3000,
  maxMessageBytes: 2 * 1024 * 1024,
  idleMs: 30000,                 // an idle session (socket + keys) is closed after this long
  handleTtlMs: 30 * 60 * 1000,
  lookupBackoffMs: 5 * 60 * 1000,
});
const MAX_ASSOCIATIONS = 8;
const MAX_ENTRIES = 100;         // entries read from one get-logins reply
const MAX_DB_ENTRIES = 5000;     // entries read from one get-database-entries reply
const MAX_ROWS = 20;
const MAX_USERNAME = 512;
const MAX_PASSWORD = 4096;
const MAX_URLS = 10;
const UUID = /^[0-9a-f]{32}$/;

const NOT_RUNNING = 'KeePassXC is not running, or its browser integration is turned off. Open KeePassXC, turn on Settings > Browser Integration, and unlock your database.';
const NOT_RUNNING_NOTE = 'KeePassXC is installed, but it is not running or browser integration is off.';
const CONNECT_DENIED = 'KeePassXC did not approve the connection. Press Connect again and approve it in the KeePassXC window.';
const LOCKED_NOTE = 'KeePassXC is open but no database is unlocked. Unlock it yourself in KeePassXC.';
const NOT_LINKED = 'KeePassXC is unlocked. Press Connect to link it with Acira.';
const LINK_LOST = 'KeePassXC no longer recognises this Acira connection (or a different database is open). Press Connect again.';

/** How to set it up on this system. A command stands here only where the maker's own page gives it for that system; elsewhere the step names the maker's address. Windows keeps every word. */
function setupGuide(platform = process.platform) {
  const win = platform === 'win32', mac = platform === 'darwin';
  return Object.freeze({
    title: 'Connect KeePassXC',
    install: win ? 'winget install KeePassXCTeam.KeePassXC' : mac ? 'brew install --cask keepassxc' : 'sudo snap install keepassxc',
    steps: Object.freeze([
      win ? 'Install KeePassXC (command above) or open it if you already have it.' : 'Install KeePassXC (command above, or keepassxc.org/download) or open it if you already have it.',
      'Open your database and unlock it in KeePassXC. Acira never asks for or sees your database password.',
      `In KeePassXC open ${mac ? 'its Settings, then' : 'Tools > Settings >'} Browser Integration and tick "Enable browser integration". You do not need to tick any browser for Acira.`,
      'Back in Acira press Connect. KeePassXC shows its own window asking you to name and approve the new connection: approve it there.',
      'Keep the database unlocked while the agent works. The first time a website asks for a login KeePassXC may show "Confirm Access": allow only that exact site, and do not turn on "always allow access".',
    ]),
  });
}

// KeePassXC browser-protocol error codes (src/browser/BrowserMessageBuilder.h) -> Acira's fixed codes.
const KP_ERRORS = Object.freeze({
  1: 'locked',          // database not opened
  2: 'failed',          // database hash not received
  3: 'failed',          // client public key not received
  4: 'failed',          // cannot decrypt message
  5: 'timeout',         // timeout or not connected
  6: 'denied',          // action cancelled or denied
  7: 'failed',          // cannot encrypt message
  8: 'not_connected',   // association failed / not recognised
  9: 'failed',          // key change failed
  10: 'failed',         // encryption key is not recognised
  11: 'locked',         // no saved databases found
  12: 'unsupported',    // incorrect action
  13: 'failed',         // empty message received
  14: 'not_found',      // no URL provided
  15: 'not_found',      // no logins found
  16: 'unsupported',    // no groups found
  17: 'unsupported',    // cannot create group
  18: 'failed',         // no valid UUID provided
  19: 'denied',         // access to all entries denied
  34: 'unsupported',    // cannot use references
});

// ---- small helpers ---------------------------------------------------------------------------------------------------------------------
const b64 = bytes => Buffer.from(bytes).toString('base64');
const zeroBytes = bytes => { try { if (bytes && typeof bytes.fill === 'function') bytes.fill(0); } catch { /* ignore */ } };
const text = (value, max) => (typeof value === 'string' && value.length <= max ? value : '');
const cleanVersion = value => (typeof value === 'string' && /^\d+(\.\d+){1,3}[\w.+-]{0,24}$/.test(value) ? value : '');
const cleanHash = value => (typeof value === 'string' && /^[0-9a-fA-F]{16,128}$/.test(value) ? value.toLowerCase() : '');
const cleanName = value => (typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : '');
const cleanUuid = value => (typeof value === 'string' && UUID.test(value.toLowerCase()) ? value.toLowerCase() : '');
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const flag = value => value === true || value === 'true';

/** libsodium sodium_increment: little-endian +1 with carry. KeePassXC answers with nonce + 1. */
function incrementNonce(nonce) {
  const out = new Uint8Array(nonce);
  let carry = 1;
  for (let i = 0; i < out.length; i += 1) { carry += out[i]; out[i] = carry & 0xff; carry >>= 8; }
  return out;
}

/** Base64 text -> Uint8Array, strictly. `length` (optional) is the exact decoded length. null when it is not that. */
function decodeBase64(value, length) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return null;
  const bytes = new Uint8Array(Buffer.from(value, 'base64'));
  if (length !== undefined && bytes.length !== length) return null;
  return bytes;
}
const validKey = value => decodeBase64(value, 32) !== null;

/**
 * Splits a byte stream into complete top-level JSON objects ("{...}"), aware of strings and escapes. Bounded: more than `maxBytes` buffered is
 * 'too_large'; anything but whitespace or "{" between objects is 'bad_output'. KeePassXC may send several objects in one chunk or one in several.
 */
function createFrameReader(maxBytes) {
  let buffer = Buffer.alloc(0);
  let pos = 0;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  return {
    push(chunk) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
      if (buffer.length > maxBytes) throw new BridgeError('too_large');
      const frames = [];
      for (; pos < buffer.length; pos += 1) {
        const c = buffer[pos];
        if (depth === 0) {
          if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) continue;
          if (c !== 0x7b) throw new BridgeError('bad_output');
          depth = 1; start = pos; inString = false; escaped = false;
          continue;
        }
        if (inString) {
          if (escaped) escaped = false;
          else if (c === 0x5c) escaped = true;
          else if (c === 0x22) inString = false;
          continue;
        }
        if (c === 0x22) inString = true;
        else if (c === 0x7b) depth += 1;
        else if (c === 0x7d) {
          depth -= 1;
          if (depth === 0) { frames.push(Buffer.from(buffer.subarray(start, pos + 1))); start = -1; }
        }
      }
      if (depth === 0) { buffer = Buffer.alloc(0); pos = 0; } else if (start > 0) { buffer = Buffer.from(buffer.subarray(start)); pos -= start; start = 0; }
      return frames;
    },
    reset() { buffer = Buffer.alloc(0); pos = 0; depth = 0; start = -1; inString = false; escaped = false; },
  };
}

const isSignal = message => (message.action === 'database-locked' || message.action === 'database-unlocked') && !('message' in message) && !('errorCode' in message);

/**
 * One socket, one request at a time. Anything that is not a clean reply (timeout, abort, garbage, too much data, a close) closes it for good:
 * a half-read stream cannot be trusted, so the caller makes a new connection and a new key exchange.
 */
class Connection {
  constructor(socket, {maxBytes, onSignal}) {
    this.socket = socket;
    this.maxBytes = maxBytes;
    this.onSignal = onSignal || null;
    this.closed = false;
    this.pending = null;
    this.reader = createFrameReader(maxBytes);
    socket.on('data', chunk => this.handleData(chunk));
    socket.on('close', () => this.handleClose());
    socket.on('error', () => this.handleClose());
  }

  settle(kind, value) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    if (pending.signal) pending.signal.removeEventListener('abort', pending.onAbort);
    pending[kind](value);
  }

  abort(error) {
    this.closed = true;
    this.settle('reject', error);
    try { this.socket.destroy(); } catch { /* already gone */ }
  }

  handleClose() {
    this.closed = true;
    this.settle('reject', new BridgeError('failed'));
  }

  handleData(chunk) {
    if (this.closed) return;
    let frames;
    try { frames = this.reader.push(chunk); } catch (error) { this.abort(error instanceof BridgeError ? error : new BridgeError('bad_output')); return; }
    for (const frame of frames) {
      let message;
      try { message = JSON.parse(frame.toString('utf8')); } catch { this.abort(new BridgeError('bad_output')); return; }
      zeroBytes(frame);
      if (!isObject(message)) { this.abort(new BridgeError('bad_output')); return; }
      if (isSignal(message)) { if (this.onSignal) { try { this.onSignal(message.action); } catch { /* ignore */ } } continue; }
      if (!this.pending) { this.abort(new BridgeError('bad_output')); return; }   // unsolicited data: not KeePassXC behaviour
      this.settle('resolve', message);
    }
  }

  send(envelope, {timeoutMs, signal}) {
    return new Promise((resolve, reject) => {
      if (this.closed) { reject(new BridgeError('failed')); return; }
      if (signal && signal.aborted) { reject(new BridgeError('cancelled')); return; }
      if (this.pending) { reject(new BridgeError('failed')); return; }
      let payload;
      try { payload = JSON.stringify(envelope); } catch { reject(new BridgeError('failed')); return; }
      if (Buffer.byteLength(payload) > this.maxBytes) { reject(new BridgeError('too_large')); return; }
      const pending = {resolve, reject, signal: signal || null, timer: null, onAbort: null};
      pending.timer = setTimeout(() => this.abort(new BridgeError('timeout')), timeoutMs);
      pending.onAbort = () => this.abort(new BridgeError('cancelled'));
      if (signal) signal.addEventListener('abort', pending.onAbort, {once: true});
      this.pending = pending;
      try { this.socket.write(payload); } catch { this.abort(new BridgeError('failed')); }
    });
  }

  destroy() { this.abort(new BridgeError('cancelled')); }
}

function connectTo({net, endpoint, maxBytes, connectTimeoutMs, signal}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new BridgeError('cancelled')); return; }
    let socket;
    let timer = null;
    let done = false;
    const finish = (settle, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      settle(value);
    };
    const onAbort = () => { try { socket && socket.destroy(); } catch { /* ignore */ } finish(reject, new BridgeError('cancelled')); };
    try { socket = net.connect({path: endpoint}); } catch { reject(new BridgeError('not_installed', NOT_RUNNING)); return; }
    if (signal) signal.addEventListener('abort', onAbort, {once: true});
    timer = setTimeout(() => { try { socket.destroy(); } catch { /* ignore */ } finish(reject, new BridgeError('timeout')); }, connectTimeoutMs);
    const onError = error => {
      try { socket.destroy(); } catch { /* ignore */ }
      const code = error && error.code;
      finish(reject, code === 'ENOENT' || code === 'ECONNREFUSED' ? new BridgeError('not_installed', NOT_RUNNING) : new BridgeError('failed'));
    };
    socket.once('error', onError);
    socket.once('connect', () => {
      socket.removeListener('error', onError);
      finish(resolve, new Connection(socket, {maxBytes}));
    });
  });
}

// ---- the association store ---------------------------------------------------------------------------------------------------------------
function normalizeState(raw) {
  const out = {enabled: false, associations: []};
  if (!isObject(raw)) return out;
  const list = Array.isArray(raw.associations) ? raw.associations : [];
  for (const entry of list.slice(0, MAX_ASSOCIATIONS)) {
    if (!isObject(entry)) continue;
    const id = cleanName(entry.id);
    if (id && validKey(entry.key)) out.associations.push({id, key: entry.key, hash: cleanHash(entry.hash)});
  }
  out.enabled = raw.enabled !== false && out.associations.length > 0;
  return out;
}

/** The default store: a small JSON file in the app's user-data folder (ACIRA_BROWSER_TEST_DATA in tests). Sync, atomic, mode 0600. Memory only when there is no folder. */
function createFileStore({fsApi, env}) {
  let dir = null;
  let memory = null;
  const resolveDir = () => {
    if (dir) return dir;
    const override = env && env.ACIRA_BROWSER_TEST_DATA;
    if (typeof override === 'string' && override) { dir = override; return dir; }
    try {
      const electron = require('electron');
      const app = electron && electron.app;
      if (app && typeof app.getPath === 'function') dir = app.getPath('userData');
    } catch { /* not running inside Electron */ }
    return dir;
  };
  const file = () => { const base = resolveDir(); return base ? nodePath.join(base, STORE_FILE) : null; };
  return {
    load() {
      const target = file();
      if (!target) return memory;
      try { return JSON.parse(fsApi.readFileSync(target, 'utf8')); } catch { return null; }
    },
    save(data) {
      const target = file();
      if (!target) { memory = data; return; }
      fsApi.mkdirSync(nodePath.dirname(target), {recursive: true});
      const tmp = `${target}.${process.pid}.${nodeCrypto.randomBytes(4).toString('hex')}.tmp`;
      try {
        fsApi.writeFileSync(tmp, JSON.stringify(data), {mode: 0o600});
        fsApi.renameSync(tmp, target);
      } catch (error) {
        try { fsApi.unlinkSync(tmp); } catch { /* ignore */ }
        throw error;
      }
    },
    clear() {
      memory = null;
      const target = file();
      if (!target) return;
      try { fsApi.unlinkSync(target); } catch { /* already gone */ }
    },
  };
}

/** `options`: {net, fsApi, env, platform, now, nacl, store?, socketPath?, timeoutMs?, interactiveTimeoutMs?, connectTimeoutMs?, maxMessageBytes?, idleMs?, entryUrlLookup?}. */
function create(options = {}) {
  const net = options.net || nodeNet;
  const fsApi = options.fsApi || nodeFs;
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const positive = (value, fallback) => (Number.isInteger(value) && value >= 0 ? value : fallback);
  const limits = {
    timeoutMs: positive(options.timeoutMs, DEFAULTS.timeoutMs) || DEFAULTS.timeoutMs,
    interactiveTimeoutMs: positive(options.interactiveTimeoutMs, DEFAULTS.interactiveTimeoutMs) || DEFAULTS.interactiveTimeoutMs,
    connectTimeoutMs: positive(options.connectTimeoutMs, DEFAULTS.connectTimeoutMs) || DEFAULTS.connectTimeoutMs,
    maxMessageBytes: positive(options.maxMessageBytes, DEFAULTS.maxMessageBytes) || DEFAULTS.maxMessageBytes,
    idleMs: positive(options.idleMs, DEFAULTS.idleMs),
  };
  const lookupEnabled = options.entryUrlLookup !== false;
  const store = options.store || createFileStore({fsApi, env});
  const handles = createHandleTable('keepassxc', {now, ttlMs: DEFAULTS.handleTtlMs});

  let naclModule = options.nacl || null;
  const getNacl = () => {
    if (!naclModule) { try { naclModule = require('tweetnacl'); } catch { fail('failed'); } }
    return naclModule;
  };

  let session = null;           // {conn, keys, clientID, serverPk, version, verifiedKeys}
  let lastVersion = '';
  let state = null;             // {enabled, associations}
  let disposed = false;
  let busy = 0;
  let idleTimer = null;
  let queue = Promise.resolve();
  let lookupBackoffUntil = 0;

  // ---- finding KeePassXC ------------------------------------------------------------------------------------------------------------
  const isPipePath = candidate => typeof candidate === 'string' && candidate.toLowerCase().startsWith(PIPE_DIR.toLowerCase());
  function pipePresent(candidate) {
    try { return fsApi.readdirSync(PIPE_DIR).includes(candidate.slice(PIPE_DIR.length)); } catch { return false; }
  }
  const exists = candidate => { try { return Boolean(fsApi.existsSync(candidate)); } catch { return false; } };
  /** The path of KeePassXC's browser-integration pipe/socket if it is there right now, else null. */
  function findEndpoint() {
    if (typeof options.socketPath === 'string' && options.socketPath) {
      return (isPipePath(options.socketPath) ? pipePresent(options.socketPath) : exists(options.socketPath)) ? options.socketPath : null;
    }
    if (platform === 'win32') {
      let listing = [];
      try { listing = fsApi.readdirSync(PIPE_DIR); } catch { listing = []; }
      const exact = `${PIPE_PREFIX}_${env.USERNAME || ''}`;
      const name = listing.includes(exact) ? exact : listing.find(entry => typeof entry === 'string' && entry.startsWith(PIPE_PREFIX));
      return name ? `${PIPE_DIR}${name}` : null;
    }
    const dirs = [];
    const add = dir => { if (dir && nodePath.isAbsolute(dir) && !dirs.includes(dir)) dirs.push(dir); };
    const runtime = env.XDG_RUNTIME_DIR;
    if (runtime) { add(runtime); add(nodePath.join(runtime, 'app', 'org.keepassxc.KeePassXC')); }
    add(env.TMPDIR); add('/tmp');
    if (env.HOME) add(nodePath.join(env.HOME, '.cache'));
    // S3 / SEC-V5: /tmp and TMPDIR are world-writable. A socket created there by ANOTHER user would receive this person's saved association (id + identification key: a
    // bearer credential for KeePassXC's browser API). Only a socket owned by this user is used; where the platform cannot say (Windows, a test file system) nothing changes.
    const me = typeof options.uid === 'number' ? options.uid : (typeof process.getuid === 'function' ? process.getuid() : undefined);
    const mine = candidate => { if (me === undefined || typeof fsApi.statSync !== 'function') return true; try { return fsApi.statSync(candidate).uid === me; } catch { return false; } };
    for (const dir of dirs) { const candidate = nodePath.join(dir, PIPE_PREFIX); if (exists(candidate) && mine(candidate)) return candidate; }
    return null;
  }
  function findInstall() {
    try {
      const win = platform === 'win32';
      const extraDirs = [];
      if (win) {
        for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && nodePath.join(env.LOCALAPPDATA, 'Programs')]) if (base) extraDirs.push(nodePath.join(base, 'KeePassXC'));
      } else {
        extraDirs.push('/usr/bin', '/usr/local/bin', '/snap/bin', '/opt/homebrew/bin', '/Applications/KeePassXC.app/Contents/MacOS', '/var/lib/flatpak/exports/bin');
        if (env.HOME) extraDirs.push(nodePath.join(env.HOME, '.local', 'bin'));
      }
      const found = findExecutable(win ? ['KeePassXC'] : ['keepassxc', 'KeePassXC'], {env, platform, fsApi, extraDirs});
      return Boolean(found && found.path);
    } catch { return false; }
  }

  async function detect({signal} = {}) {
    if (signal && signal.aborted) fail('cancelled');
    const endpoint = findEndpoint();
    if (endpoint) return {installed: true, running: true, ...(lastVersion ? {version: lastVersion} : {})};
    if (findInstall()) return {installed: true, running: false, note: NOT_RUNNING_NOTE};
    return {installed: false, note: 'KeePassXC was not found. Install it, or open it if it is portable.'};
  }

  // ---- association state ---------------------------------------------------------------------------------------------------------------
  function loadState() {
    if (state) return state;
    let raw = null;
    try { raw = store.load(); } catch { raw = null; }
    state = normalizeState(raw);
    return state;
  }
  async function saveState() {
    const current = loadState();
    try { await store.save({version: 1, enabled: current.enabled, associations: current.associations.map(a => ({id: a.id, key: a.key, hash: a.hash}))}); } catch { fail('failed'); }
  }
  const isConnected = () => { if (disposed) return false; try { const current = loadState(); return current.enabled && current.associations.length > 0; } catch { return false; } };

  // ---- sessions ----------------------------------------------------------------------------------------------------------------------
  function clearIdle() { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } }
  function scheduleIdle() {
    clearIdle();
    if (!session || busy > 0 || !limits.idleMs) return;
    idleTimer = setTimeout(() => { idleTimer = null; if (busy === 0) dropSession(); }, limits.idleMs);
    if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
  }
  function dropSession() {
    clearIdle();
    const current = session;
    session = null;
    if (!current) return;
    if (current.keys) zeroBytes(current.keys.secretKey);
    current.verifiedKeys = null;
    try { current.conn.destroy(); } catch { /* ignore */ }
  }

  /** Runs one operation at a time; a Stop (signal) rejects a queued one at once. */
  function enqueue(signal, task) {
    if (signal && signal.aborted) return Promise.reject(new BridgeError('cancelled'));
    const run = async () => {
      if (signal && signal.aborted) fail('cancelled');
      if (disposed) fail('not_connected');
      busy += 1;
      clearIdle();
      try { return await task(); } finally { busy -= 1; scheduleIdle(); }
    };
    const result = queue.then(run, run);
    queue = result.then(() => undefined, () => undefined);
    if (!signal) return result;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new BridgeError('cancelled'));
      signal.addEventListener('abort', onAbort, {once: true});
      result.then(value => { signal.removeEventListener('abort', onAbort); resolve(value); }, error => { signal.removeEventListener('abort', onAbort); reject(error); });
    });
  }

  function replyFailure(reply, overrides) {
    if (!('errorCode' in reply) && !('error' in reply) && String(reply.success) !== 'false') return null;
    const raw = reply.errorCode;
    const code = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^\d{1,3}$/.test(raw) ? Number(raw) : null);
    const mapped = (overrides && code !== null && overrides[code]) || (code !== null && KP_ERRORS[code]) || 'failed';
    return new BridgeError(mapped, mapped === 'denied' && overrides && overrides.deniedMessage ? overrides.deniedMessage : undefined);
  }

  /** Encrypted request/response. Throws a BridgeError; a protocol violation also closes the connection. Returns the decrypted, verified reply object. */
  async function call(sess, action, payload, {timeoutMs = limits.timeoutMs, triggerUnlock = false, signal, overrides} = {}) {
    const nacl = getNacl();
    const nonce = nacl.randomBytes(24);
    const plain = Buffer.from(JSON.stringify({action, ...payload}), 'utf8');
    let boxed;
    try { boxed = nacl.box(new Uint8Array(plain), nonce, sess.serverPk, sess.keys.secretKey); } finally { zeroBytes(plain); }
    if (!boxed) fail('failed');
    const envelope = {action, message: b64(boxed), nonce: b64(nonce), clientID: sess.clientID};
    if (triggerUnlock) envelope.triggerUnlock = 'true';
    const reply = await sess.conn.send(envelope, {timeoutMs, signal});
    const failure = replyFailure(reply, overrides);
    if (failure) throw failure;
    const violation = () => { try { sess.conn.destroy(); } catch { /* ignore */ } return new BridgeError('bad_output'); };
    const expected = b64(incrementNonce(nonce));
    if (reply.action !== action || typeof reply.message !== 'string' || reply.nonce !== expected) throw violation();
    const cipher = decodeBase64(reply.message);
    const replyNonce = decodeBase64(reply.nonce, 24);
    if (!cipher || !replyNonce) throw violation();
    let opened = null;
    try { opened = nacl.box.open(cipher, replyNonce, sess.serverPk, sess.keys.secretKey); } catch { opened = null; }
    if (!opened) throw violation();
    let inner;
    try { inner = JSON.parse(Buffer.from(opened.buffer, opened.byteOffset, opened.length).toString('utf8')); } catch { inner = null; } finally { zeroBytes(opened); }
    if (!isObject(inner) || inner.nonce !== expected) throw violation();
    const innerFailure = replyFailure(inner, overrides);
    if (innerFailure) throw innerFailure;
    if (String(inner.success) !== 'true') throw violation();
    return inner;
  }

  async function openSession(endpoint, signal) {
    const nacl = getNacl();
    const conn = await connectTo({net, endpoint, maxBytes: limits.maxMessageBytes, connectTimeoutMs: limits.connectTimeoutMs, signal});
    const keys = nacl.box.keyPair();
    const clientID = b64(nacl.randomBytes(24));
    const sess = {conn, keys, clientID, serverPk: null, version: '', verifiedKeys: null};
    conn.onSignal = signalAction => { if (signalAction === 'database-locked') sess.verifiedKeys = null; };
    try {
      const nonce = nacl.randomBytes(24);
      const reply = await conn.send({action: 'change-public-keys', publicKey: b64(keys.publicKey), nonce: b64(nonce), clientID}, {timeoutMs: limits.timeoutMs, signal});
      const failure = replyFailure(reply);
      if (failure) throw failure;
      const serverPk = decodeBase64(reply.publicKey, 32);
      const sentNonce = b64(nonce);
      const okNonce = reply.nonce === undefined || reply.nonce === sentNonce || reply.nonce === b64(incrementNonce(nonce));
      if (reply.action !== 'change-public-keys' || String(reply.success) !== 'true' || !serverPk || !okNonce) throw new BridgeError('bad_output');
      sess.serverPk = serverPk;
      sess.version = cleanVersion(reply.version);
      if (sess.version) lastVersion = sess.version;
      return sess;
    } catch (error) {
      zeroBytes(keys.secretKey);
      try { conn.destroy(); } catch { /* ignore */ }
      throw error instanceof BridgeError ? error : new BridgeError('failed');
    }
  }
  async function ensureSession(signal) {
    clearIdle();
    if (session && !session.conn.closed) return session;
    dropSession();
    const endpoint = findEndpoint();
    if (!endpoint) throw new BridgeError('not_installed', NOT_RUNNING);
    const opened = await openSession(endpoint, signal);
    session = opened;
    return opened;
  }

  // ---- protocol steps -----------------------------------------------------------------------------------------------------------------
  /** test-associate for every saved association: the ones KeePassXC still recognises (for the open database). Cached per session. */
  async function verifyKeys(sess, signal) {
    if (sess.verifiedKeys && sess.verifiedKeys.length) return sess.verifiedKeys;
    const current = loadState();
    if (!current.enabled || !current.associations.length) fail('not_connected');
    const keys = [];
    for (const association of current.associations) {
      try {
        await call(sess, 'test-associate', {id: association.id, key: association.key}, {signal});
        keys.push({id: association.id, key: association.key});
      } catch (error) {
        if (sess.conn.closed) throw error;
        if (error && (error.code === 'not_connected' || error.code === 'failed')) continue;   // this association belongs to another database
        throw error;
      }
    }
    if (!keys.length) fail('not_connected');
    sess.verifiedKeys = keys;
    return keys;
  }

  /** get-logins for ONE exact page origin. Returns the raw entries (the caller keeps metadata only and calls scrub). 'no logins' is []. */
  async function getLoginsRaw(sess, page, keys, signal) {
    let reply;
    try {
      reply = await call(sess, 'get-logins', {url: `${page}/`, keys: keys.map(k => ({id: k.id, key: k.key}))}, {timeoutMs: limits.interactiveTimeoutMs, signal});
    } catch (error) {
      if (error && error.code === 'not_found') return [];
      throw error;
    }
    return Array.isArray(reply.entries) ? reply.entries.slice(0, MAX_ENTRIES).filter(isObject) : [];
  }
  const scrub = entries => { for (const entry of entries) { for (const key of ['password', 'totp', 'stringFields']) if (key in entry) entry[key] = ''; } };
  function readMeta(entry) {
    const uuid = cleanUuid(entry.uuid);
    if (!uuid || flag(entry.expired)) return null;
    return {uuid, username: text(entry.login, MAX_USERNAME), hasTotp: typeof entry.totp === 'string' && entry.totp.length > 0};
  }

  /**
   * UNVERIFIED optional step: the saved URLs of some entries, from KeePassXC's own `get-database-entries`. Map uuid -> [url]. null when it is off, not
   * supported, failed, or backing off: the sentinel probe alone then decides. Only the wanted uuids are kept; the rest of the reply is dropped.
   */
  async function lookupUrls(sess, wanted, signal) {
    if (!lookupEnabled || now() < lookupBackoffUntil) return null;
    let reply;
    try {
      reply = await call(sess, 'get-database-entries', {}, {signal});
    } catch (error) {
      if (error && error.code === 'cancelled') throw error;
      if (error && (error.code === 'bad_output' || error.code === 'too_large' || error.code === 'timeout')) lookupBackoffUntil = now() + DEFAULTS.lookupBackoffMs;
      return null;
    }
    if (!Array.isArray(reply.entries)) return null;
    const want = new Set(wanted);
    const urls = new Map();
    for (const entry of reply.entries.slice(0, MAX_DB_ENTRIES)) {
      if (!isObject(entry)) continue;
      const uuid = cleanUuid(entry.uuid);
      if (!uuid || !want.has(uuid)) continue;
      const list = [];
      for (const candidate of [entry.url, ...(Array.isArray(entry.urls) ? entry.urls : []), ...(Array.isArray(entry.additionalUrls) ? entry.additionalUrls : [])]) {
        if (typeof candidate === 'string' && candidate.length <= 2048 && list.length < MAX_URLS) list.push(candidate);
      }
      urls.set(uuid, list);
    }
    reply.entries.length = 0;
    return urls;
  }
  /**
   * The sentinel: the page origin with ONLY the first character of its host changed (same scheme and port): https://shop.example.com -> https://zhop.example.com.
   * KeePassXC returns an entry for it only if the entry was saved for a looser host (a parent domain, a wildcard, any proper suffix of the page host).
   * Deterministic on purpose: KeePassXC remembers its "Confirm Access" answer per host, so the person is asked at most once per looser entry. null when the
   * host cannot be probed (a single label such as `localhost`, an IP literal, or a host the URL parser will not accept in that form).
   */
  function probeOriginFor(page) {
    try {
      const url = new URL(page);
      const host = url.hostname;
      if (!host.includes('.') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return null;
      const probeHost = `${host[0] === 'z' ? 'y' : 'z'}${host.slice(1)}`;
      const probe = new URL(page);
      probe.hostname = probeHost;
      return probe.hostname === probeHost && probe.origin !== url.origin ? probe.origin : null;
    } catch { return null; }
  }
  /**
   * Which uuids KeePassXC ALSO returns for the sentinel origin (= saved for a looser host than the page): a Set, or null when the page cannot be probed.
   * Any failure (error, timeout, refusal, garbage) throws a fixed BridgeError: callers never treat "could not check" as "exact" (fail closed).
   */
  async function probeLoose(sess, page, keys, signal) {
    const probe = probeOriginFor(page);
    if (!probe) return null;
    const raw = await getLoginsRaw(sess, probe, keys, signal);
    const found = new Set();
    for (const entry of raw) { const uuid = cleanUuid(entry.uuid); if (uuid) found.add(uuid); }
    scrub(raw);
    raw.length = 0;
    return found;
  }
  /**
   * {origin} when the entry is proven to belong to exactly this site, else null. `loose` = probeLoose() result, `urls` = lookupUrls() result (either may be null).
   * Not probeable and no saved URL known = null: nothing is ever offered or released on a guess.
   */
  function verifiedOrigin(loose, urls, uuid, page) {
    if (loose) { if (loose.has(uuid)) return null; } else if (!urls) return null;
    if (!urls) return {origin: page};
    const known = urls.get(uuid);
    const match = known ? bestMatch(known, page) : null;
    return match ? {origin: match.origin} : null;
  }

  function requireConnected() { if (disposed || !isConnected()) fail('not_connected'); }

  // ---- status / connect / disconnect -------------------------------------------------------------------------------------------------
  async function statusInner(sess, signal) {
    try {
      await call(sess, 'get-databasehash', {}, {signal});
    } catch (error) {
      if (error && error.code === 'locked') return {state: 'locked', connected: false, message: LOCKED_NOTE};
      throw error;
    }
    if (!isConnected()) return {state: 'unlocked', connected: false, message: NOT_LINKED};
    sess.verifiedKeys = null;   // a status call always asks KeePassXC again: it may have forgotten the key since this session started
    try {
      await verifyKeys(sess, signal);
    } catch (error) {
      if (error && error.code === 'not_connected') return {state: 'unlocked', connected: false, message: LINK_LOST};
      throw error;
    }
    return {state: 'unlocked', connected: true};
  }

  /** {state: not_installed | locked | unlocked | error, connected, message?}. connected = an association exists AND KeePassXC just accepted it (test-associate). */
  async function status({signal} = {}) {
    if (disposed) return {state: 'error', connected: false, message: new BridgeError('not_connected').message};
    if (!findEndpoint()) {
      return findInstall() ? {state: 'error', connected: false, message: NOT_RUNNING} : {state: 'not_installed', connected: false};
    }
    return enqueue(signal, async () => {
      try {
        return await statusInner(await ensureSession(signal), signal);
      } catch (error) {
        if (error && error.code === 'cancelled') throw error;
        return {state: 'error', connected: false, message: error instanceof BridgeError ? error.message : new BridgeError('failed').message};
      }
    });
  }

  /**
   * The handshake. KeePassXC shows ITS OWN windows (unlock if needed, then "approve this connection"); Acira only waits (Stop cancels). Only the association
   * (name + identification PUBLIC key + database hash) is saved. `input` is ignored: nothing secret is ever passed in.
   */
  async function connect(input, {signal} = {}) {
    if (disposed) fail('not_connected');
    return enqueue(signal, async () => {
      const sess = await ensureSession(signal);
      const nacl = getNacl();
      const hashReply = await call(sess, 'get-databasehash', {}, {triggerUnlock: true, timeoutMs: limits.interactiveTimeoutMs, signal});
      const hash = cleanHash(hashReply.hash);
      const current = loadState();
      const existing = hash ? current.associations.find(a => a.hash === hash) : null;
      let linked = false;
      if (existing) {
        try { await call(sess, 'test-associate', {id: existing.id, key: existing.key}, {signal}); linked = true; } catch (error) {
          if (sess.conn.closed || !error || (error.code !== 'not_connected' && error.code !== 'failed')) throw error;
        }
      }
      if (!linked) {
        const idKeys = nacl.box.keyPair();   // the identification keypair: only its PUBLIC half is ever sent or kept
        let reply;
        try {
          reply = await call(sess, 'associate', {key: b64(sess.keys.publicKey), idKey: b64(idKeys.publicKey)}, {timeoutMs: limits.interactiveTimeoutMs, signal, overrides: {6: 'denied', 8: 'denied', deniedMessage: CONNECT_DENIED}});
        } finally { zeroBytes(idKeys.secretKey); }
        const id = cleanName(reply.id);
        if (!id) fail('bad_output');
        const association = {id, key: b64(idKeys.publicKey), hash: cleanHash(reply.hash) || hash};
        try { await call(sess, 'test-associate', {id: association.id, key: association.key}, {signal}); } catch (error) {
          if (error && error.code === 'not_connected') throw new BridgeError('denied', CONNECT_DENIED);
          throw error;
        }
        current.associations = [...current.associations.filter(a => a.id !== association.id && (!association.hash || a.hash !== association.hash)), association].slice(-MAX_ASSOCIATIONS);
      }
      current.enabled = true;
      sess.verifiedKeys = null;
      await saveState();
      return statusInner(sess, signal);
    });
  }

  /** Forget everything held in memory: socket, session keys (zeroed), handles. */
  function forget() { dropSession(); handles.clear(); lookupBackoffUntil = 0; }
  /**
   * Turn the bridge off: session and handles are dropped and Acira stops using KeePassXC (persisted, so it stays off after a restart). The association
   * stays (reconnecting needs no new approval) unless `{forgetAssociations: true}`, which deletes it from Acira's file. (To also remove the key from
   * KeePassXC itself: Database Settings > Browser Integration > Connected Browsers.)
   */
  async function disconnect({forgetAssociations = false, signal} = {}) {
    forget();
    const current = loadState();
    current.enabled = false;
    if (forgetAssociations === true) {
      current.associations = [];
      try { await store.clear(); } catch { /* ignore */ }
    } else {
      await saveState();
    }
    return status({signal});
  }
  function dispose() { disposed = true; forget(); }

  // ---- listing and fill ------------------------------------------------------------------------------------------------------------------
  /**
   * Masked logins KeePassXC offers for exactly this site: [{handle, origin, usernameMasked, hasTotp}]. No password, no seed, no entry id, no title. A row is only
   * returned when the entry is PROVEN exact (sentinel probe, see the header); a probe that cannot run fails the whole call with a fixed error (fail closed).
   */
  async function findForOrigin(origin, {signal} = {}) {
    requireConnected();
    const page = normalizeOrigin(origin) || fail('not_found');
    return enqueue(signal, async () => {
      const sess = await ensureSession(signal);
      const keys = await verifyKeys(sess, signal);
      const raw = await getLoginsRaw(sess, page, keys, signal);
      const metas = [];
      const seen = new Set();
      for (const entry of raw) {
        const meta = readMeta(entry);
        if (meta && !seen.has(meta.uuid)) { seen.add(meta.uuid); metas.push(meta); }
      }
      scrub(raw);
      raw.length = 0;
      if (!metas.length) return [];
      const loose = await probeLoose(sess, page, keys, signal);   // throws (fail closed) when the probe cannot run
      const survivors = loose ? metas.filter(m => !loose.has(m.uuid)) : metas;
      if (!survivors.length) return [];
      const urls = await lookupUrls(sess, survivors.map(m => m.uuid), signal);
      const rows = [];
      for (const meta of survivors) {
        const verified = verifiedOrigin(loose, urls, meta.uuid, page);
        if (!verified) continue;   // KeePassXC matched it loosely (a parent domain, a wildcard, another site) or exactness cannot be shown: not offered
        const handle = handles.remember(`${meta.uuid}@${page}`, {uuid: meta.uuid, pageOrigin: page, origin: verified.origin});
        rows.push({handle, origin: verified.origin, usernameMasked: maskUsername(meta.username), hasTotp: meta.hasTotp});
        if (rows.length >= MAX_ROWS) break;
      }
      return rows;
    });
  }

  /** Everything both fill paths check, in KeePassXC and here, before a secret is released. Returns the raw entry for this handle (caller scrubs). */
  async function reconfirm(entry, live, sess, signal) {
    const keys = await verifyKeys(sess, signal);
    const raw = await getLoginsRaw(sess, live, keys, signal);   // KeePassXC's own matching + "Confirm Access" apply to this exact origin again
    const found = raw.find(candidate => cleanUuid(candidate.uuid) === entry.uuid);
    if (!found) { scrub(raw); fail('not_found'); }
    try {
      // The exactness proof is repeated NOW, whatever the list said: the person may have edited the entry, and a probe that cannot run refuses the fill.
      const loose = await probeLoose(sess, live, keys, signal);
      if (loose && loose.has(entry.uuid)) fail('origin_mismatch');   // saved for a looser host than this page
      const urls = await lookupUrls(sess, [entry.uuid], signal);
      if (!loose && !urls) fail('failed');                            // cannot be probed and the saved URL is not readable: never on a guess
      const verified = verifiedOrigin(loose, urls, entry.uuid, live);
      if (!verified) fail('origin_mismatch');
      assertSameSite(verified.origin, live);
      return {found, raw, savedOrigin: verified.origin};
    } catch (error) {
      scrub(raw);
      raw.length = 0;
      throw error;
    }
  }
  function entryFor(handle, origin) {
    const entry = handles.lookup(handle) || fail('not_found');
    const live = normalizeOrigin(origin) || fail('origin_mismatch');
    assertSameSite(entry.pageOrigin, live);   // the live page must still be the one this row was listed for
    assertSameSite(entry.origin, live);
    return {entry, live};
  }

  /** ONLY for the shell fill path (after Windows Hello): {origin, username, password}, fetched NOW for the live origin. */
  async function getSecretForFill(handle, {origin, signal} = {}) {
    requireConnected();
    const {entry, live} = entryFor(handle, origin);
    return enqueue(signal, async () => {
      const sess = await ensureSession(signal);
      const {found, raw, savedOrigin} = await reconfirm(entry, live, sess, signal);
      try {
        const password = typeof found.password === 'string' ? found.password : fail('bad_output');
        if (password.length > MAX_PASSWORD) fail('too_large');
        return {origin: savedOrigin, username: text(found.login, MAX_USERNAME), password};
      } finally { scrub(raw); raw.length = 0; }
    });
  }

  /** ONLY for the shell fill path: {code} from KeePassXC's own get-totp (current code, digits only). */
  async function getTotp(handle, {origin, signal} = {}) {
    requireConnected();
    const {entry, live} = entryFor(handle, origin);
    return enqueue(signal, async () => {
      const sess = await ensureSession(signal);
      const {raw} = await reconfirm(entry, live, sess, signal);
      scrub(raw);
      raw.length = 0;
      const reply = await call(sess, 'get-totp', {uuid: entry.uuid}, {signal});
      const code = typeof reply.totp === 'string' ? reply.totp.trim() : '';
      if (!code) fail('unsupported');
      return /^\d{6,10}$/.test(code) ? {code} : fail('bad_output');
    });
  }

  return {
    id: 'keepassxc',
    name: 'KeePassXC',
    kind: 'native',
    connectNeeds: 'nothing',
    setupGuide: setupGuide(platform),
    detect, status, connect, disconnect, findForOrigin, getSecretForFill, getTotp, forget, dispose, isConnected,
  };
}

module.exports = {create, createFrameReader, incrementNonce, KP_ERRORS, DEFAULTS, setupGuide, PIPE_PREFIX};
