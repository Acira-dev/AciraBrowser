'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// 1Password vault bridge: use the logins a person ALREADY keeps in 1Password without exporting them and WITHOUT the model ever seeing one.
// Runs in the browser's main process only. It drives the user's own native 1Password CLI (`op`) with the DESKTOP-APP integration: the 1Password app
// itself shows its unlock / Windows Hello prompt, so Acira never asks for, sees or stores a master password, a Secret Key or a token.
//
//  - Never a shell: `op.exe` found by absolute path (cli-base.findExecutable), fixed argv arrays, `shell:false`. A .cmd/.bat/.ps1 shim is reported, not run.
//  - Listing: `op item list --categories Login --format json` (op has NO url filter). Every item's saved URLs are matched HERE against the exact page origin with
//    cli-base.bestMatch (exact, or http->https upgrade; NEVER the looser "same site"). Only metadata survives: an opaque handle, the saved origin, a masked
//    username (from the list output's subtitle when it carries one, otherwise `deferred:true`) and hasTotp (the list does not say: always false here, so a
//    caller must still try getTotp). Titles, vault names, ids, notes and everything else in the list are dropped on the spot.
//  - At fill (only the shell's fill path calls this, after Windows Hello): the live origin is re-checked against the handle, the item's CURRENT urls are
//    re-read (an item edited since the listing is refused), then ONLY its username + password are fetched (`--fields label=username,label=password`) so
//    no notes, no other fields and no 2FA seed come with them. The one-time code is made by `op item get <id> --otp`: the seed never enters this process.
//  - A service account that is ALREADY in the launch environment (OP_SERVICE_ACCOUNT_TOKEN) is tolerated (the child inherits it; it can only read named
//    vaults, so the bridge enumerates them). Acira never asks for, reads, stores or logs it.
//  - CLI output is UNTRUSTED DATA: size capped, parsed in memory, buffers zeroed, never put in an error, a log or an audit line. Errors are cli-base
//    BridgeError fixed text. One CLI call at a time (the app shows one prompt at a time). An AbortSignal (Stop) kills the child.
//  - Nothing is cached except metadata handles (30 min, capped) and the executable path; forget() drops both.
//
// UNVERIFIED (no real `op` was run while writing this; each item is from the vendor docs or the research notes, .scratch/builders/V2-bridge-research.md 4.1):
//   `op --version`; `op account list --format json` (array; empty or "No accounts configured" = nothing set up); `op whoami --format json` (also the unlock probe:
//   whether it prompts the app when locked, and how long one authorisation lasts); `op vault list --format json` ([{id,name}]); `op item list --categories Login
//   --format json` ([{id, title, vault:{id,name}, category:'LOGIN', urls:[{label,primary,href}], additional_information (= the username for logins)}]);
//   `op item get <id> --vault <v> --fields label=username,label=password --format json` (array of {id,type,purpose,label,value,reference}, an object, or a flat
//   object: all three are read; whether the concealed password is printed without --reveal: if the first reply has no password the call is repeated once WITH
//   --reveal); `op item get <id> --vault <v> --otp` (plain digits); the stderr wording used to tell "not signed in" / "locked" / "denied" / "no OTP" apart.
const nodeChild = require('node:child_process');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const {normalizeOrigin} = require('../../passwords/origin-match.cjs');
const {BridgeError, MESSAGES, fail, maskUsername, bestMatch, assertSameSite, findExecutable, personCheck, runCli, parseJson, zero, childEnv, createHandleTable} = require('./cli-base.cjs');

const ID = 'onepassword';
const DEFAULTS = Object.freeze({
  unlockTimeoutMs: 180_000,   // a call may wait for the person to unlock / approve in the 1Password app (about three minutes; Stop still cancels at once)
  probeTimeoutMs: 4_000,      // the `whoami` probe behind status(): the manager gives status() 8 s in all
  accountsTimeoutMs: 3_000,
  versionTimeoutMs: 5_000,
  maxOutput: 2 * 1024 * 1024,
  detectTtlMs: 30_000,
  handleTtlMs: 30 * 60_000,
  maxHandles: 500,
});
const MAX_ITEMS = 5000;       // items read from one list reply
const MAX_URLS = 25;          // saved URLs read per item
const MAX_RESULTS = 20;       // rows returned for one site
const MAX_VAULTS = 20;
const MAX_FIELDS = 64;
const MAX_USERNAME = 512;
const MAX_PASSWORD = 4096;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/;        // item / vault ids: never flag-like (no leading "-"), no whitespace
const SAFE_ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}$/; // an account sign-in address or id (not a secret)
const OTHER_MANAGER_ENV = /^(BW_(SESSION|PASSWORD|CLIENTID|CLIENTSECRET)|PROTON_PASS_.*|DASHLANE_.*|LPASS_.*|KEEPER_.*)$/i;

const TEXT = Object.freeze({
  needs_login: 'Turn on "Integrate with 1Password CLI" in the 1Password app (Settings > Developer) and sign in there first.',
  ready: platform => `Press Connect: 1Password will ask you to unlock it${platform === 'win32' ? ' with Windows Hello' : ''}. Acira never sees your master password.`,
  locked: '1Password is locked. It will ask you to unlock it when Acira needs a login.',
  no_otp: 'That 1Password login has no one-time password.',
  multi_account: 'More than one 1Password account is signed in. Choose which one to use when you connect.',
  bad_account: 'That 1Password account name is not valid.',
});

/** How to set it up on this system. A command stands here only where the maker's own page gives it for that system; elsewhere the step names the maker's address. Windows keeps every word. */
function setupGuide(platform = process.platform) {
  const win = platform === 'win32', mac = platform === 'darwin';
  return Object.freeze({
    title: 'Connect 1Password',
    ...(win ? {install: 'winget install AgileBits.1Password.CLI'} : mac ? {install: 'brew install 1password-cli'} : {}),
    steps: Object.freeze([
      `Install the 1Password desktop app and sign in once (turn on ${win ? 'Windows Hello' : mac ? 'Touch ID' : '"Unlock using system authentication"'} in its Security settings).`,
      win ? 'Install the 1Password command line tool: run the command above in a terminal, or follow developer.1password.com/docs/cli/get-started.'
        : mac ? 'Install the 1Password command line tool: run the command above in a terminal (it needs Homebrew, brew.sh), or follow developer.1password.com/docs/cli/get-started.'
          : 'Install the 1Password command line tool by following developer.1password.com/docs/cli/get-started.',
      'In the 1Password app open Settings > Developer and turn on "Integrate with 1Password CLI". Keep the app running.',
      'Come back here and press Connect. 1Password asks you to unlock; Acira never sees your master password or Secret Key.',
      `Every time Acira fills a login it asks for ${personCheck(platform)} first, then reads only that one login from 1Password.`,
    ]),
  });
}

/** `{exec, env, platform, fsApi, now}` are injectable (tests pass a fake exec / fs). Returns a bridge object (see manager.cjs). */
function create(options = {}) {
  const {exec = nodeChild.execFile, env = process.env, platform = process.platform, fsApi = nodeFs, now = () => Date.now()} = options;
  const positive = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback);
  const limits = {
    unlockTimeoutMs: positive(options.timeoutMs, DEFAULTS.unlockTimeoutMs),
    probeTimeoutMs: positive(options.probeTimeoutMs, DEFAULTS.probeTimeoutMs),
    accountsTimeoutMs: positive(options.accountsTimeoutMs, DEFAULTS.accountsTimeoutMs),
    versionTimeoutMs: positive(options.versionTimeoutMs, DEFAULTS.versionTimeoutMs),
    maxOutput: positive(options.maxOutput, DEFAULTS.maxOutput),
    detectTtlMs: positive(options.detectTtlMs, DEFAULTS.detectTtlMs),
  };
  const useListSubtitle = options.useListSubtitle !== false;
  const win = platform === 'win32';
  const handles = createHandleTable(ID, {max: DEFAULTS.maxHandles, ttlMs: DEFAULTS.handleTtlMs, now});

  // ---- in-memory state: opt-in flag, optional account choice, metadata handles. No secret is ever held. ----------------------------
  let connected = false;      // the person pressed Connect (and the app unlocked). Without it the agent never makes 1Password show a prompt.
  let disposed = false;
  let account = null;         // optional `--account` value (a sign-in address or id, not a secret)
  let detected = null;
  let detectedAt = 0;
  let chain = Promise.resolve();

  const serviceAccount = () => typeof env.OP_SERVICE_ACCOUNT_TOKEN === 'string' && env.OP_SERVICE_ACCOUNT_TOKEN.length > 0; // only its PRESENCE is read
  // The child inherits our environment (including a service-account token, which op needs) minus OTHER password managers' secrets, which it never needs.
  const envForChild = () => childEnv(env, {strip: Object.keys(env).filter(key => OTHER_MANAGER_ENV.test(key))});
  const guard = async fn => { try { return await fn(); } catch (error) { throw error instanceof BridgeError ? error : new BridgeError('failed'); } };

  /** One `op` call at a time (the app shows one prompt at a time). A queued call whose signal aborts gives up at once. */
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

  // ---- finding `op` ------------------------------------------------------------------------------------------------------------------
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
        add(nodePath.join(local, 'Microsoft', 'WinGet', 'Packages', 'AgileBits.1Password.CLI_Microsoft.Winget.Source_8wekyb3d8bbwe'));
        add(nodePath.join(local, 'Programs', '1Password CLI'));
      }
      if (files) add(nodePath.join(files, '1Password CLI'));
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
    return findExecutable(['op'], {env: {PATH: dirs.join(sep)}, platform, fsApi, extraDirs: commonDirs()});
  }
  function readVersion(buffer) {
    try {
      const line = buffer.toString('utf8').split(/\r?\n/, 1)[0] || '';
      const match = /(\d+\.\d+(?:\.\d+)?[\w.+-]{0,24})/.exec(line);
      return match ? match[1] : undefined;
    } finally { zero(buffer); }
  }

  /** {installed, path?, version?, note?}. Never unlocks anything. Cached for a short while; `refresh` looks again. */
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

  // ---- running `op` -------------------------------------------------------------------------------------------------------------------
  /** Only ever used to pick a fixed error code. The text is read in memory and dropped. */
  function classifyFailure(stderr) {
    const text = String(stderr || '').slice(0, 4000).toLowerCase();
    if (/\b(denied|declined|cancell?ed|dismissed|rejected)\b|not authori[sz]ed|forbidden/.test(text)) return 'denied';
    if (/not (currently )?signed in|no accounts (are )?configured|op signin|sign in (to|with)/.test(text)) return 'needs_login';
    if (/multiple accounts|more than one account/.test(text)) return 'ambiguous';
    if (/locked|lost ?connection|connection ?reset|connectionreset|not running|isn't running|desktop app|1password app/.test(text)) return 'locked';
    if (/one-time|\botp\b|totp/.test(text)) return 'unsupported';
    if (/isn't an item|is not an item|not found|no item|could not find|doesn't exist|does not exist/.test(text)) return 'not_found';
    return undefined;
  }
  const withAccount = () => (account ? ['--account', account] : []);
  const withVault = vaultId => (vaultId ? ['--vault', vaultId] : []);
  async function op(args, {timeoutMs, signal} = {}) {
    const info = await detect({signal});
    if (!info.installed) fail(info.note ? 'needs_native' : 'not_installed');
    try {
      return await serial(() => runCli({exec, file: info.path, args, env: envForChild(), timeoutMs, maxBytes: limits.maxOutput, signal, input: '', classifyFailure}), signal);
    } catch (error) {
      if (error instanceof BridgeError && error.code === 'needs_login') throw new BridgeError('needs_login', TEXT.needs_login);
      if (error instanceof BridgeError && error.code === 'ambiguous') throw new BridgeError('ambiguous', TEXT.multi_account);
      throw error;
    }
  }
  /** Parsed JSON of a reply (undefined when the reply is empty); the buffer is zeroed either way. */
  function readJson(out) {
    const buffer = out.stdout;
    try { return buffer.length === 0 ? undefined : parseJson(buffer, limits.maxOutput); } finally { zero(buffer); }
  }

  // ---- status / connect / disconnect ---------------------------------------------------------------------------------------------------
  async function accountCount(signal) {
    const data = readJson(await op(['account', 'list', '--format', 'json'], {timeoutMs: limits.accountsTimeoutMs, signal}));
    if (data === undefined) return 0;   // "No accounts configured" may arrive as an empty reply
    if (!Array.isArray(data)) fail('bad_output');
    return data.length;
  }
  const whoami = (timeoutMs, signal) => op(['whoami', ...withAccount(), '--format', 'json'], {timeoutMs, signal}).then(out => { zero(out.stdout); }); // the reply names the account: dropped
  function stateFromError(error) {
    const code = error && error.code;
    if (code === 'needs_login') { connected = false; return {state: 'needs_login', connected: false, message: TEXT.needs_login}; }
    if (code === 'locked' || code === 'timeout' || code === 'denied') return {state: 'locked', connected, message: TEXT.locked};
    return {state: 'error', connected, message: error instanceof BridgeError ? error.message : MESSAGES.failed};
  }
  /** {state: not_installed|needs_login|locked|unlocked|error, connected, message?}. Never a secret, never throws except when cancelled. */
  async function status({refresh = false, signal} = {}) {
    return guard(async () => {
      const info = await detect({refresh, signal});
      if (!info.installed) { connected = false; return {state: 'not_installed', connected: false, message: info.note || MESSAGES.not_installed}; }
      try {
        if (!connected) {
          // Not connected yet: look, but never make the 1Password app show a prompt (only the person's Connect does that).
          if (!serviceAccount() && (await accountCount(signal)) === 0) return {state: 'needs_login', connected: false, message: TEXT.needs_login};
          return {state: 'locked', connected: false, message: TEXT.ready(platform)};
        }
        await whoami(limits.probeTimeoutMs, signal);
        return {state: 'unlocked', connected: true};
      } catch (error) {
        if (error && error.code === 'cancelled') throw error;
        return stateFromError(error);
      }
    });
  }
  /** connect({account?}): the person's own opt-in. `op whoami` makes the 1Password app show its unlock prompt; nothing is handed to Acira. */
  async function connect(input = {}, {signal} = {}) {
    return guard(async () => {
      if (disposed) fail('not_connected');
      const info = await detect({refresh: true, signal});
      if (!info.installed) fail(info.note ? 'needs_native' : 'not_installed');
      const request = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
      let nextAccount = null;
      if (request.account !== undefined && request.account !== null && request.account !== '') {
        const value = typeof request.account === 'string' ? request.account.trim() : '';
        if (!SAFE_ACCOUNT.test(value)) throw new BridgeError('failed', TEXT.bad_account);
        nextAccount = value;
      }
      const previous = account;
      account = nextAccount;
      try { await whoami(limits.unlockTimeoutMs, signal); } catch (error) { account = previous; throw error; }
      connected = true;
      handles.clear();
      return {state: 'unlocked', connected: true};
    });
  }
  /** Forgets the opt-in and every handle. Never touches the 1Password app's own session. */
  async function disconnect({signal} = {}) {
    connected = false;
    account = null;
    handles.clear();
    return status({signal});
  }

  // ---- listing (metadata only, exact origin only) -------------------------------------------------------------------------------------
  /** A login item without anything but what matching needs, or null (not a login, archived, odd id). Everything else in the reply is dropped here. */
  function readItem(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.id !== 'string' || !SAFE_ID.test(raw.id)) return null;
    if (typeof raw.category === 'string' && raw.category.toUpperCase() !== 'LOGIN') return null;
    if (typeof raw.state === 'string' && raw.state.toUpperCase() === 'ARCHIVED') return null;
    const vault = raw.vault && typeof raw.vault === 'object' ? raw.vault : null;
    const urls = [];
    if (Array.isArray(raw.urls)) {
      for (const entry of raw.urls.slice(0, MAX_URLS)) {
        const href = entry && typeof entry === 'object' ? entry.href : entry;
        if (typeof href === 'string') urls.push(href);
      }
    }
    const subtitle = useListSubtitle && typeof raw.additional_information === 'string' && raw.additional_information.length <= MAX_USERNAME ? raw.additional_information : '';
    return {id: raw.id, vaultId: vault && typeof vault.id === 'string' && SAFE_ID.test(vault.id) ? vault.id : undefined, urls, subtitle};
  }
  async function listVaultIds(signal) {
    const data = readJson(await op(['vault', 'list', ...withAccount(), '--format', 'json'], {timeoutMs: limits.unlockTimeoutMs, signal}));
    if (data === undefined) return [];
    if (!Array.isArray(data)) fail('bad_output');
    const ids = [];
    for (const vault of data.slice(0, MAX_VAULTS)) if (vault && typeof vault === 'object' && typeof vault.id === 'string' && SAFE_ID.test(vault.id) && !ids.includes(vault.id)) ids.push(vault.id);
    return ids;
  }
  /** The login items of one vault (or all, with the desktop-app integration). A service account can only read named vaults, so they are enumerated. */
  async function listLogins({signal, vaultId} = {}) {
    if (serviceAccount() && !vaultId) {
      const rows = [];
      for (const id of await listVaultIds(signal)) rows.push(...await listLogins({signal, vaultId: id}));
      return rows;
    }
    const data = readJson(await op(['item', 'list', ...withAccount(), ...withVault(vaultId), '--categories', 'Login', '--format', 'json'], {timeoutMs: limits.unlockTimeoutMs, signal}));
    if (data === undefined) return [];
    if (!Array.isArray(data)) fail('bad_output');
    const rows = [];
    for (const raw of data.slice(0, MAX_ITEMS)) { const item = readItem(raw); if (item) rows.push(item); }
    return rows;
  }

  /** EXACT or http->https-upgrade matches only: [{handle, origin (the saved URL's origin), usernameMasked, hasTotp, deferred?}]. `origin` must come from the browser process. */
  async function findForOrigin(origin, {signal} = {}) {
    return guard(async () => {
      if (disposed || !connected) fail('not_connected');
      const page = normalizeOrigin(origin);
      if (!page) return [];   // not a website: nothing to look for, and no reason to make 1Password prompt
      const matched = [];
      for (const item of await listLogins({signal})) {
        const match = bestMatch(item.urls, page);   // the saved URLs are judged HERE; whatever else the list says is ignored
        if (match) matched.push({item, match});
      }
      matched.sort((a, b) => Number(a.match.kind !== 'exact') - Number(b.match.kind !== 'exact'));
      const seen = new Set();
      const rows = [];
      for (const {item, match} of matched) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const handle = handles.remember(item.id, {vaultId: item.vaultId, origin: match.origin});
        rows.push({handle, origin: match.origin, usernameMasked: maskUsername(item.subtitle), hasTotp: false, ...(item.subtitle ? {} : {deferred: true})});
        if (rows.length >= MAX_RESULTS) break;
      }
      return rows;
    });
  }

  // ---- secrets at fill time ------------------------------------------------------------------------------------------------------------
  function entryFor(handle, origin) {
    if (disposed || !connected) fail('not_connected');
    const entry = typeof handle === 'string' ? handles.lookup(handle) : null;
    if (!entry) fail('not_found');
    const live = normalizeOrigin(origin);
    if (!live) fail('origin_mismatch');
    assertSameSite(entry.origin, live);   // the login was matched for a site that is not the one on screen: nothing is asked of 1Password
    return {entry, live};
  }
  /** The item's CURRENT urls (a secret-free list call) must still match the live origin; returns the saved origin to report. */
  async function revalidate(entry, live, signal) {
    const row = (await listLogins({signal, vaultId: entry.vaultId})).find(item => item.id === entry.itemRef);
    if (!row) fail('not_found');   // deleted, archived or moved since it was listed
    const match = bestMatch(row.urls, live);
    if (!match) fail('origin_mismatch');   // edited since it was listed
    return match.origin;
  }
  /** Tolerant read of `op item get --fields ... --format json`: an array of fields, one field object, or a flat {username, password}. */
  function pickFields(data) {
    let username;
    let password;
    const take = (key, value) => {
      if (typeof value !== 'string') return;
      if (key === 'username' && username === undefined && value.length <= MAX_USERNAME) username = value;
      if (key === 'password' && password === undefined && value.length <= MAX_PASSWORD) password = value;
    };
    const fields = Array.isArray(data) ? data : (data && typeof data === 'object' ? (Array.isArray(data.fields) ? data.fields : [data]) : null);
    if (!fields) return fail('bad_output');
    for (const field of fields.slice(0, MAX_FIELDS)) {
      if (!field || typeof field !== 'object') continue;
      const purpose = typeof field.purpose === 'string' ? field.purpose.toUpperCase() : '';
      const label = String(typeof field.label === 'string' ? field.label : (typeof field.id === 'string' ? field.id : '')).toLowerCase();
      if (purpose === 'USERNAME' || label === 'username') take('username', field.value);
      if (purpose === 'PASSWORD' || label === 'password') take('password', field.value);
      if (!Array.isArray(data) && data === field) { take('username', field.username); take('password', field.password); }   // flat object
    }
    return {username: username === undefined ? '' : username, password: password || ''};
  }
  async function fetchFields(entry, signal, reveal) {
    const args = ['item', 'get', entry.itemRef, ...withVault(entry.vaultId), ...withAccount(), '--fields', 'label=username,label=password', ...(reveal ? ['--reveal'] : []), '--format', 'json'];
    return pickFields(readJson(await op(args, {timeoutMs: limits.unlockTimeoutMs, signal})));
  }

  /** {origin (the saved URL's origin), username, password}, fetched NOW. The ONLY consumer is the shell's fill path, after Windows Hello. Never kept. */
  async function getSecretForFill(handle, {origin, signal} = {}) {
    return guard(async () => {
      const {entry, live} = entryFor(handle, origin);
      const saved = await revalidate(entry, live, signal);
      let fields = await fetchFields(entry, signal, false);
      if (!fields.password) fields = await fetchFields(entry, signal, true);   // UNVERIFIED: some versions may need --reveal for a concealed value
      if (!fields.password) fail('not_found');
      return {origin: saved, username: fields.username, password: fields.password};
    });
  }

  /** {code}: the current one-time password, made by `op` itself so no seed ever enters this process. */
  async function getTotp(handle, {origin, signal} = {}) {
    return guard(async () => {
      const {entry, live} = entryFor(handle, origin);
      await revalidate(entry, live, signal);
      let out;
      try { out = await op(['item', 'get', entry.itemRef, ...withVault(entry.vaultId), ...withAccount(), '--otp'], {timeoutMs: limits.unlockTimeoutMs, signal}); } catch (error) {
        if (error instanceof BridgeError && error.code === 'unsupported') throw new BridgeError('unsupported', TEXT.no_otp);
        throw error;
      }
      let code = '';
      try { code = out.stdout.toString('utf8').trim(); } finally { zero(out.stdout); }
      if (!code) throw new BridgeError('unsupported', TEXT.no_otp);
      if (!/^\d{6,10}$/.test(code)) fail('bad_output');
      return {code};
    });
  }

  function forget() { handles.clear(); detected = null; detectedAt = 0; }
  function dispose() { disposed = true; connected = false; account = null; forget(); }

  return {
    id: ID,
    name: '1Password',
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

module.exports = {create, ID, setupGuide, DEFAULTS};
