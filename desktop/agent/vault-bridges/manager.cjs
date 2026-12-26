'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The vault-bridge framework: ONE place that knows every connected password manager (1Password, Bitwarden, KeePassXC, Proton Pass, Dashlane, LastPass, Keeper).
// The model never sees a secret from any of them; the rules are Acira's own vault's rules:
//   - listing returns MASKED metadata only ({handle, source, origin, usernameMasked, hasTotp}); the handle is an opaque 32-hex id
//   - a login is released only inside the shell's fill path (vault-fill.cjs), AFTER Windows Hello, for the exact origin (+frame checks made there), straight into the field
//   - nothing is persisted: a bridge keeps no secret; "Copy into Acira vault" is an explicit user action on the panel
//   - errors are fixed text (BridgeError); no CLI output is ever put in a result, a log or an audit line
//
// A BRIDGE is an object (see each vault-bridges/<name>.cjs `create(options)`):
//   id, name, kind: 'cli' | 'native'
//   setupGuide: {title, install?: string, steps: string[]}          shown in Settings when `detect()` says not installed
//   connectNeeds: 'nothing' | 'session'                              what the person must hand over to connect ('session' = a session key they made themselves, kept in memory only)
//   async detect({refresh, signal})        -> {installed, path?, version?, note?}          never unlocks anything
//   async status({refresh, signal})        -> {state, connected, message?}                 state: not_installed | needs_login | locked | unlocked | error
//   async connect(input, {signal})         -> status                                       input e.g. {session}; secrets in memory only
//   async disconnect({signal})             -> status
//   async findForOrigin(origin, {signal})  -> [{handle, origin, usernameMasked, hasTotp, deferred?}]    EXACT or http->https-upgrade matches only
//   async getSecretForFill(handle, {origin, signal}) -> {origin, username, password}       ONLY called by the shell fill path
//   async getTotp(handle, {origin, signal})          -> {code}                             ONLY called by the shell fill path
//   forget()                               drop handles + session from memory
//   dispose()
//   isConnected() -> boolean
const fs = require('node:fs');
const nodePath = require('node:path');
const {BridgeError, assertSameSite, maskUsername} = require('./cli-base.cjs');

const MAX_ITEMS = 25;
const DETECT_TIMEOUT_MS = 8000;
const HANDLE = /^[0-9a-f]{32}$/;

const withTimeout = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new BridgeError('timeout')), ms); })]).finally(() => clearTimeout(timer));
};
const fixed = error => (error instanceof BridgeError ? error : new BridgeError('failed'));
/** The shape maskUsername() produces: at most three characters, "...", then optionally "@domain" ("ran...", "ran...@gmail.com"). */
const MASK_SHAPE = /^[^\s@]{1,3}\.\.\.(@[^\s@]+)?$/;
/**
 * S3 / SEC-V8: whatever a bridge calls "masked" is checked here too. A value that does not have the mask's shape (a full username, an e-mail address) is masked now,
 * so one careless bridge, or a CLI whose output changed, can never hand a full username to the model through list_saved_logins.
 */
const maskedOrMask = value => { const v = typeof value === 'string' ? value.slice(0, 200) : ''; return !v || MASK_SHAPE.test(v) ? v.slice(0, 80) : maskUsername(v).slice(0, 80); };

const SETTINGS_FILE = 'vault-bridges.json';
const RECONNECT_COOLDOWN_MS = 60 * 1000;

/**
 * Which managers the person connected, and their NON-SECRET settings (1Password's optional account name), so a restart shows "Connected - unlock to use" instead of starting over. NEVER a
 * session key, token, password, code or anything a manager returned: only {connected: [id], options: {id: {account}}}. One small JSON file in the user-data folder (mode 0600, atomic);
 * ACIRA_BROWSER_TEST_DATA in tests; memory only when there is no folder.
 */
function createFileSettings({fsApi = fs, env = process.env} = {}) {
  let dir = null;
  let memory = null;
  const resolveDir = () => {
    if (dir) return dir;
    const override = env && env.ACIRA_BROWSER_TEST_DATA;
    if (typeof override === 'string' && override) { dir = override; return dir; }
    try { const electron = require('electron'); if (electron && electron.app && typeof electron.app.getPath === 'function') dir = electron.app.getPath('userData'); } catch { /* not inside Electron */ }
    return dir;
  };
  const file = () => { const base = resolveDir(); return base ? nodePath.join(base, SETTINGS_FILE) : null; };
  return {
    load() { const target = file(); if (!target) return memory; try { return JSON.parse(fsApi.readFileSync(target, 'utf8')); } catch { return null; } },
    save(value) {
      memory = value;
      const target = file();
      if (!target) return;
      try {
        fsApi.mkdirSync(nodePath.dirname(target), {recursive: true});
        const tmp = target + '.tmp';
        fsApi.writeFileSync(tmp, JSON.stringify(value), {mode: 0o600});
        fsApi.renameSync(tmp, target);
      } catch { /* settings are a convenience: a failed write never breaks a connection */ }
    },
  };
}
const cleanOptions = input => {
  const out = {};
  if (input && typeof input === 'object' && typeof input.account === 'string' && input.account.trim() && input.account.length <= 100) out.account = input.account.trim();
  return out;
};

/** `bridges`: array of bridge objects. The manager never trusts what a bridge returns: shapes are re-checked and secrets are never copied out of getSecretForFill. `settings`: {load, save} (default: a file in the user-data folder). */
function createBridgeManager({bridges = [], settings = createFileSettings()} = {}) {
  const byId = new Map(bridges.filter(b => b && typeof b.id === 'string').map(b => [b.id, b]));
  // Remembered connections (non-secret): see createFileSettings.
  const remembered = new Set();
  const options = {};
  const retryAfter = new Map(); // bridge id -> time before which a failed silent reconnect is not tried again
  try {
    const saved = settings && settings.load();
    if (saved && Array.isArray(saved.connected)) for (const id of saved.connected) if (typeof id === 'string' && byId.has(id)) { remembered.add(id); options[id] = cleanOptions(saved.options && saved.options[id]); }
  } catch { /* start with nothing remembered */ }
  const persist = () => { try { settings && settings.save({connected: [...remembered], options: Object.fromEntries([...remembered].map(id => [id, options[id] || {}]))}); } catch { /* ignore */ } };
  const owner = new Map(); // handle -> bridge id (only handles this manager listed)

  const bridgeOf = id => { const b = byId.get(String(id)); if (!b) throw new BridgeError('unsupported'); return b; };
  const describe = b => ({id: b.id, name: b.name, kind: b.kind || 'cli', connectNeeds: b.connectNeeds || 'nothing', setupGuide: b.setupGuide || null});
  const safeStatus = async (b, signal) => {
    try {
      // refresh: "Check again" and every Settings open look at the machine again (an installed CLI is found at once, no stale "not installed").
      const detected = await withTimeout(b.detect({signal, refresh: true}), DETECT_TIMEOUT_MS);
      if (!detected || detected.installed !== true) return {...describe(b), installed: false, state: 'not_installed', connected: false, ...(detected && detected.note ? {note: String(detected.note).slice(0, 200)} : {})};
      const st = await withTimeout(b.status({signal}), DETECT_TIMEOUT_MS);
      const state = String((st && st.state) || 'error');
      const isConnected = Boolean(st && st.connected);
      const wasConnected = remembered.has(b.id) && !isConnected;
      return {...describe(b), installed: true, ...(detected.version ? {version: String(detected.version).slice(0, 40)} : {}), state, connected: isConnected, ...(remembered.has(b.id) ? {remembered: true} : {}), ...(wasConnected ? {message: 'Connected - unlock to use'} : st && st.message ? {message: String(st.message).slice(0, 200)} : {})};
    } catch (error) {
      return {...describe(b), installed: false, state: 'error', connected: false, message: fixed(error).message};
    }
  };

  const live = b => { try { return Boolean(b.isConnected && b.isConnected()); } catch { return false; } };
  // Connected now, or remembered and able to reconnect by itself (no key to paste: 1Password's app, KeePassXC's association, a CLI the person is already signed in to).
  const connected = () => bridges.filter(b => live(b) || (remembered.has(b.id) && (b.connectNeeds || 'nothing') !== 'session'));
  /** A remembered manager that needs no key reconnects silently on first use; a failure is quiet and not retried for a minute. */
  async function ensureConnected(b, signal) {
    if (live(b)) return true;
    if (!remembered.has(b.id) || (b.connectNeeds || 'nothing') === 'session' || typeof b.connect !== 'function') return false;
    if ((retryAfter.get(b.id) || 0) > Date.now()) return false;
    try { await b.connect(options[b.id] || {}, {signal}); return live(b); } catch { retryAfter.set(b.id, Date.now() + RECONNECT_COOLDOWN_MS); return false; }
  }

  /** Masked logins for ONE exact origin from every connected manager. A failing bridge is skipped (fixed text in `errors`), never fatal. */
  async function findForOrigin(origin, {signal} = {}) {
    const items = [];
    const errors = [];
    await Promise.all(connected().map(async b => {
      try {
        if (!(await ensureConnected(b, signal))) return;
        const rows = await b.findForOrigin(origin, {signal});
        for (const row of Array.isArray(rows) ? rows : []) {
          if (!row || typeof row.handle !== 'string' || !HANDLE.test(row.handle) || typeof row.origin !== 'string') continue;
          try { assertSameSite(row.origin, origin); } catch { continue; } // defence in depth: whatever a bridge says, only this site
          owner.set(row.handle, b.id);
          items.push({handle: row.handle, bridge: b.id, source: b.name, origin: row.origin, usernameMasked: maskedOrMask(row.usernameMasked), ...(row.hasTotp ? {hasTotp: true} : {}), ...(row.deferred ? {deferred: true} : {})});
        }
      } catch (error) {
        errors.push({bridge: b.id, code: fixed(error).code});
      }
    }));
    return {items: items.slice(0, MAX_ITEMS), errors};
  }

  const owns = handle => typeof handle === 'string' && owner.has(handle);
  const ownerOf = handle => { const id = owner.get(handle); if (!id) throw new BridgeError('not_found'); return bridgeOf(id); };

  /** ONLY for the shell fill path, after Windows Hello. Returns a fresh object; the caller types the values and drops them. */
  async function getSecretForFill(handle, {origin, signal} = {}) {
    const b = ownerOf(handle);
    let secret;
    try { secret = await b.getSecretForFill(handle, {origin, signal}); } catch (error) { throw fixed(error); }
    if (!secret || typeof secret.origin !== 'string' || typeof secret.password !== 'string' || typeof secret.username !== 'string') throw new BridgeError('bad_output');
    assertSameSite(secret.origin, origin); // released only on the site it was saved for
    return {origin: secret.origin, username: secret.username, password: secret.password};
  }
  async function getTotp(handle, {origin, signal} = {}) {
    const b = ownerOf(handle);
    if (typeof b.getTotp !== 'function') throw new BridgeError('unsupported');
    let result;
    try { result = await b.getTotp(handle, {origin, signal}); } catch (error) { throw fixed(error); }
    if (!result || typeof result.code !== 'string' || !/^\d{6,10}$/.test(result.code)) throw new BridgeError('bad_output');
    return {code: result.code};
  }

  function forget() { owner.clear(); for (const b of bridges) { try { b.forget && b.forget(); } catch { /* ignore */ } } }
  function dispose() { owner.clear(); for (const b of bridges) { try { b.dispose && b.dispose(); } catch { /* ignore */ } } }

  /**
   * Panel IPC (`vault.bridges`, panel only). Nothing in a reply is a secret.
   *   {action:'list'}                         -> {bridges:[{id,name,kind,installed,version?,state,connected,message?,connectNeeds,setupGuide}]}
   *   {action:'connect', bridge, input?}      -> that bridge's status
   *   {action:'disconnect', bridge}           -> status
   *   {action:'test', bridge}                 -> status + {found: n} for `url` when given (masked count only)
   *   {action:'copy', bridge, url}            -> {copied:true, origin, itemId?} after the caller's callback saved it (Windows Hello is its job)
   */
  async function ipc(payload, {copyToAcira, signal} = {}) {
    const request = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const action = request.action;
    if (action === 'list') return {bridges: await Promise.all(bridges.map(b => safeStatus(b, signal)))};
    const b = bridgeOf(request.bridge);
    if (action === 'connect') {
      if (typeof b.connect !== 'function') throw new BridgeError('unsupported');
      const input = request.input && typeof request.input === 'object' && !Array.isArray(request.input) ? request.input : {};
      try { await b.connect(input, {signal}); } catch (error) { throw fixed(error); }
      remembered.add(b.id);
      options[b.id] = cleanOptions(input);
      retryAfter.delete(b.id);
      persist();
      return safeStatus(b, signal);
    }
    if (action === 'disconnect') {
      // Optional switches the panel offers: also lock the manager (Bitwarden `bw lock`), also forget a saved connection (KeePassXC association). Top level or inside `input`.
      const input = request.input && typeof request.input === 'object' && !Array.isArray(request.input) ? request.input : {};
      const flag = key => request[key] === true || input[key] === true;
      try { await b.disconnect({signal, ...(flag('lock') ? {lock: true} : {}), ...(flag('forgetAssociations') ? {forgetAssociations: true} : {})}); } catch (error) { throw fixed(error); }
      remembered.delete(b.id);
      delete options[b.id];
      persist();
      return safeStatus(b, signal);
    }
    if (action === 'test') {
      const status = await safeStatus(b, signal);
      if (status.connected && typeof request.url === 'string' && request.url) {
        try { const rows = await b.findForOrigin(request.url, {signal}); return {...status, found: Array.isArray(rows) ? Math.min(rows.length, MAX_ITEMS) : 0}; } catch (error) { return {...status, message: fixed(error).message}; }
      }
      return status;
    }
    if (action === 'copy') {
      if (typeof copyToAcira !== 'function') throw new BridgeError('unsupported');
      if (typeof request.url !== 'string' || !request.url) throw new BridgeError('not_found');
      const {items} = await findForOrigin(request.url, {signal});
      const mine = items.filter(i => i.bridge === b.id);
      if (mine.length === 0) throw new BridgeError('not_found');
      if (mine.length > 1) throw new BridgeError('ambiguous');
      const secret = await getSecretForFill(mine[0].handle, {origin: request.url, signal});
      try { return await copyToAcira({origin: request.url, savedOrigin: secret.origin, username: secret.username, password: secret.password, source: b.name}); } finally { secret.password = ''; secret.username = ''; }
    }
    throw new BridgeError('unsupported');
  }

  return {bridges: () => bridges.slice(), list: () => bridges.map(describe), statusAll: signal => Promise.all(bridges.map(b => safeStatus(b, signal))), findForOrigin, owns, getSecretForFill, getTotp, forget, dispose, ipc, hasConnected: () => connected().length > 0, remembered: () => [...remembered], maskUsername};
}

/** One module per password manager, each exporting `create(options)`. The requires are literal so the release bundle carries them; one that cannot load is not offered. */
function createDefaultBridges(options = {}) {
  const modules = [
    () => require('./onepassword.cjs'), () => require('./bitwarden.cjs'), () => require('./keepassxc.cjs'), () => require('./protonpass.cjs'),
    () => require('./dashlane.cjs'), () => require('./lastpass.cjs'), () => require('./keeper.cjs'),
  ];
  const out = [];
  for (const load of modules) {
    let mod = null;
    try { mod = load(); } catch { /* a module that cannot load is skipped, never fatal */ }
    if (mod && typeof mod.create === 'function') { try { out.push(mod.create(options)); } catch { /* skipped */ } }
  }
  return out;
}

module.exports = {createBridgeManager, createDefaultBridges, createFileSettings};
