'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// LastPass vault bridge: use the vault a person ALREADY has in LastPass, through LastPass's own command line tool (`lpass`), without the model ever seeing a secret.
// Runs in the browser's main process only. Interface: see the top of manager.cjs. Shared safety helpers: cli-base.cjs.
//
// HONEST LIMITS (this is the weakest of the bridges, and the setup guide says so):
//   - lastpass-cli has NO native Windows build and no winget package. It is made for Linux, macOS and Cygwin. So on Windows the only thing Acira can drive is a native
//     lpass.exe (for example the Cygwin package, with its bin folder on PATH). `wsl.exe -e lpass` is NOT used: the WSL session is a separate Linux environment and quoting
//     through wsl.exe is not something Acira trusts. detect() says exactly this instead of pretending.
//   - lpass has no 2FA-code command (the code would have to come from a seed in this process), so getTotp() is deliberately "unsupported" and hasTotp is always false.
//   - the person can always import a LastPass CSV export into the Acira vault instead (Settings > Passwords); the guide mentions it.
//
// Rules shared with the other bridges:
//  - Only a NATIVE lpass is ever run: absolute path, fixed argument array, no shell. A .cmd/.ps1 wrapper is reported, never run.
//  - Acira never asks for, sees or stores the LastPass master password or a multifactor code. The person runs `lpass login` in their own terminal; the lpass agent then keeps
//    the key in ITS memory (1 hour by default, LPASS_AGENT_TIMEOUT changes it). Acira runs fixed READ commands only; stdin is closed at once and LPASS_DISABLE_PINENTRY=1 is set so
//    lpass can never wait for, or pop up, a prompt that Acira cannot answer.
//  - `lpass ls --format` lists id + url + username of every login (never a password). Each saved URL is re-checked HERE against the EXACT origin with the browser's own rules (exact, or
//    http->https upgrade; never the same-site rule). Only an id and a masked username are kept.
//  - At fill time ONE login is fetched fresh by id (`lpass show --json`), the id and URL are validated against the LIVE origin again, and only {origin, username, password} is returned
//    to the shell fill path (which runs after Windows Hello).
//  - CLI output is untrusted data: size capped, tolerant JSON, bounded counts. Every error is a cli-base BridgeError with fixed text: no CLI output, username or URL ever reaches an
//    error, a log or an audit line.
//
// UNVERIFIED (no real lpass was run; from the lpass manpage and the research notes, see .scratch/builders/V2-bridgeC.md):
//   - `lpass ls --sync=auto --format "%ai %al %au"` prints one account per line (placeholders %ai id, %al URL, %au username are documented; ls accepting --format is shown in the
//     manpage example, although the synopsis line omits it), and that an empty URL prints as an empty word
//   - `lpass show --json --sync=no <id>` prints an array of {id, name, url, username, password, ...} and "Could not find specified account(s)." on a miss
//   - `lpass status --quiet` exits 0 only while the agent holds the key; `lpass --version`
//   - that a Cygwin lpass.exe started from a native Windows process finds its agent and cache
const nodeChild = require('node:child_process');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const {normalizeOrigin} = require('../../passwords/origin-match.cjs');
const {BridgeError, fail, maskUsername, bestMatch, assertSameSite, findExecutable, personCheck, runCli, zero, childEnv, createHandleTable} = require('./cli-base.cjs');

const ID = 'lastpass';
const NAME = 'LastPass';
const TIMEOUT = Object.freeze({list: 30_000, fill: 20_000, probe: 7_000, connect: 20_000, version: 4_000});
const MAX_OUTPUT = 2 * 1024 * 1024;
const MAX_LINES = 20_000;    // accounts read from one `ls`
const MAX_RESULTS = 20;      // rows returned for one site
const MAX_USERNAME = 512;
const MAX_PASSWORD = 4096;
const DETECT_TTL_MS = 30_000;
const PROBE_TTL_MS = 20_000;
const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;      // lpass ids are numeric; never "-x" (an option) and never empty

function setupGuide(platform) {
  const win = platform === 'win32';
  return {
    title: 'Set up the LastPass command line tool (lpass) - advanced',
    ...(win ? {} : {install: platform === 'darwin' ? 'brew install lastpass-cli' : 'sudo apt install lastpass-cli'}),
    steps: [
      ...(win
        ? ['LastPass has no native Windows command line tool and no winget package. Acira can only use a native lpass.exe, for example the lastpass-cli package of Cygwin with its bin folder (such as C:\\cygwin64\\bin) on your Windows PATH. A LastPass CLI inside WSL keeps its own separate session and is NOT used.']
        : ['Install lastpass-cli with the command above (or from github.com/lastpass/lastpass-cli).']),
      'In your own terminal run: lpass login --trust you@example.com. LastPass asks for your master password and multifactor code THERE; Acira never sees them.',
      `lpass keeps you signed in for one hour by default. To change that set LPASS_AGENT_TIMEOUT (in seconds, 0 means never) in your user environment. While signed in, any program that runs as you can read your vault through lpass. Acira only releases a login for the exact website, after ${personCheck(platform)}, straight into the page.`,
      'Come back here and press Connect.',
      'Simpler and safer option: export a CSV from LastPass and import it in Settings > Passwords (nothing stays connected). Note that Acira cannot fill LastPass 2FA codes through lpass.',
    ],
  };
}
const SHIM_NOTE = 'Only a script wrapper (.cmd/.ps1) of lpass was found. Acira runs only a native lpass program.';
const WSL_NOTE = 'No native lpass found. A LastPass CLI inside WSL has its own session and is not used. Install a native (e.g. Cygwin) lpass.exe on PATH, or import a CSV.';

/** Which fixed code a failed lpass run means (the text is read here only and is never kept, returned or logged). */
function classifyFailure(stderr) {
  const value = String(stderr || '').slice(0, 4000).toLowerCase();
  if (/could not find specified account|not found/.test(value)) return 'not_found';
  if (/decryption key|not logged in|need to login|lpass login|please login/.test(value)) return 'needs_login';
  return undefined;
}
/** `lpass status --quiet` exits non-zero (1) when no key is held: that is the only thing the probe reads. */
const classifyProbe = (stderr, exitCode) => (exitCode === 1 ? 'needs_login' : classifyFailure(stderr));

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
const goodId = id => typeof id === 'string' && ITEM_ID.test(id) && id !== '0';

/** One `ls` line "<id> <url> <username...>" -> {id, url, username} | null. The URL never contains a space. */
function readLine(line) {
  const match = /^(\S+) (\S*)(?: (.*))?$/.exec(line.replace(/\r$/, ''));
  if (!match || !goodId(match[1])) return null;
  return {id: match[1], url: match[2] || '', username: text(match[3] || '', MAX_USERNAME)};
}
/** One `show --json` object -> {id, url, username, password} | null. */
function readEntry(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const f = fieldMap(row);
  const id = typeof f.id === 'number' ? String(f.id) : text(f.id, 40);
  if (!goodId(id)) return null;
  return {id, url: text(f.url, 2048), username: text(f.username, MAX_USERNAME), password: text(f.password, MAX_PASSWORD)};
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

  // ---- finding lpass ---------------------------------------------------------------------------------------------------------------
  const absoluteDirs = () => {
    const sep = win ? ';' : ':';
    return String(env.PATH ?? env.Path ?? env.path ?? '').split(sep).map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => dir && pathApi.isAbsolute(dir));   // a relative/empty entry means "the current folder": never
  };
  const extraDirs = () => {
    const out = [];
    const add = dir => { if (dir && pathApi.isAbsolute(dir) && !out.includes(dir)) out.push(dir); };
    const home = (win ? env.USERPROFILE || env.HOME : env.HOME) || '';
    if (win) {
      add('C:\\cygwin64\\bin');
      add('C:\\cygwin\\bin');
      add(nodePath.join(env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData', 'chocolatey', 'bin'));
      if (home) add(nodePath.join(home, 'scoop', 'shims'));
    } else {
      for (const dir of ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/home/linuxbrew/.linuxbrew/bin']) add(dir);
      if (home) add(nodePath.join(home, '.local', 'bin'));
    }
    return out;
  };
  const search = names => findExecutable(names, {env: {PATH: absoluteDirs().join(win ? ';' : ':')}, platform, fsApi, extraDirs: extraDirs()});
  async function detect({refresh = false, signal} = {}) {
    if (signal && signal.aborted) fail('cancelled');
    if (disposed) return {installed: false};
    if (!refresh && detected && now() - detectedAt < DETECT_TTL_MS) return {...detected};
    const found = search(['lpass']);
    let result;
    shim = false;
    if (found.path) {
      let version;
      try {
        const out = await run(['--version'], {file: found.path, signal, timeoutMs: TIMEOUT.version});
        version = /v?(\d+\.\d+(?:\.\d+)?)/.exec(out.stdout.toString('utf8').split(/\r?\n/, 1)[0] || '');
        zero(out.stdout);
      } catch (error) { if (error && error.code === 'cancelled') throw error; /* a binary that will not say its version is still usable */ }
      result = {installed: true, path: found.path, ...(version ? {version: version[1]} : {})};
    } else if (found.shim) {
      shim = true;
      result = {installed: false, note: SHIM_NOTE};
    } else {
      result = {installed: false, ...(win && search(['wsl']).path ? {note: WSL_NOTE} : {})};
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

  // ---- running lpass (one call at a time; stdin closed; fixed argv; secrets only in memory) -------------------------------------
  const childEnvironment = () => childEnv(env, {add: {LPASS_DISABLE_PINENTRY: '1'}});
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
  /** `lpass status --quiet`: exit 0 means the lpass agent holds the key (the person ran `lpass login`). It reads nothing from the vault. */
  async function probe({refresh = false, signal, timeoutMs = TIMEOUT.probe} = {}) {
    if (!refresh && probed && now() - probed.at < PROBE_TTL_MS) return probed.value;
    let value;
    try {
      const out = await run(['status', '--quiet'], {signal, timeoutMs, classify: classifyProbe});
      zero(out.stdout);
      value = {state: 'unlocked'};
    } catch (error) {
      if (error && error.code === 'cancelled') throw error;
      value = stateOf(error);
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
  /** Connect = the person's explicit "yes, Acira may use my lpass session". Nothing to hand over; it only checks that lpass is signed in. */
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
  /** Drops what Acira holds (handles, the "connected" yes). It does not log the person out of lpass. */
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
  async function findForOrigin(origin, {signal} = {}) {
    assertUsable();
    const page = normalizeOrigin(origin) || fail('not_found');
    const out = await run(['ls', '--sync=auto', '--format', '%ai %al %au'], {signal, timeoutMs: TIMEOUT.list});
    const rows = [];
    try {
      if (out.stdout.length > MAX_OUTPUT) fail('too_large');   // execFile already caps this; checked again because the output is untrusted
      const lines = out.stdout.toString('utf8').replace(/^\uFEFF/, '').split('\n');
      for (const line of lines.slice(0, MAX_LINES)) {
        const item = readLine(line);
        if (!item || !item.url) continue;
        const match = bestMatch([item.url], page);   // lpass lists everything: only what WE accept survives
        if (match) rows.push({id: item.id, origin: match.origin, kind: match.kind, usernameMasked: maskUsername(item.username)});
      }
    } finally { zero(out.stdout); }
    rows.sort((a, b) => Number(b.kind === 'exact') - Number(a.kind === 'exact'));
    const seen = new Set();
    const result = [];
    for (const row of rows) {
      if (seen.has(row.id) || result.length >= MAX_RESULTS) continue;
      seen.add(row.id);
      const handle = handles.remember(row.id, {origin: row.origin, pageOrigin: page});
      result.push({handle, origin: row.origin, usernameMasked: row.usernameMasked, hasTotp: false});
    }
    return result;
  }

  // ---- fill time: ONE login, fresh, validated against the live origin ------------------------------------------------------------
  /** ONLY for the shell fill path (after Windows Hello). {origin, username, password}. */
  async function getSecretForFill(handle, {origin, signal} = {}) {
    assertUsable();
    const remembered = typeof handle === 'string' ? handles.lookup(handle) : null;
    if (!remembered) fail('not_found');
    const live = normalizeOrigin(origin) || fail('origin_mismatch');
    assertSameSite(remembered.origin, live);
    const out = await run(['show', '--json', '--sync=no', remembered.itemRef], {signal, timeoutMs: TIMEOUT.fill});
    try {
      const data = parseLoose(out.stdout);
      let entry = null;
      for (const raw of (Array.isArray(data) ? data : [data]).slice(0, 25)) {
        const candidate = readEntry(raw);
        if (candidate && candidate.id === remembered.itemRef) { entry = candidate; break; }   // a name that looks like an id must not release another login
      }
      if (!entry) return fail('not_found');
      const match = bestMatch([entry.url], live);
      if (!match) return fail('origin_mismatch');
      if (!entry.password) return fail('bad_output');
      return {origin: match.origin, username: entry.username, password: entry.password};
    } finally { zero(out.stdout); }
  }
  /** lpass has no 2FA-code command: a code would need a seed in this process. */
  async function getTotp() { return fail('unsupported'); }

  return {
    id: ID, name: NAME, kind: 'cli', connectNeeds: 'nothing', setupGuide: setupGuide(platform),
    detect, status, connect, disconnect, findForOrigin, getSecretForFill, getTotp, forget, dispose, isConnected,
  };
}

module.exports = {create, classifyFailure, readLine, readEntry, setupGuide, ID, NAME};
