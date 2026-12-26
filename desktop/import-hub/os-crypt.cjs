'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Reading the values another Chromium-family browser sealed with its OS-crypt key (saved passwords, cookies), for the person who is signed in to
// THIS Windows account, and nothing else.
//
// Mechanism (the same one every Chromium importer uses; this file is a clean re-implementation, informed by the layout BrowserOS documents in
// packages/browseros/chromium_patches/chrome/utility/importer/browseros/chrome_decryptor_win.cc, AGPL-3.0-or-later, and by Chromium's os_crypt):
//   Windows: `Local State` > os_crypt.encrypted_key is base64("DPAPI" + DPAPI blob). Unprotecting the blob for the CURRENT Windows user gives a 32-byte AES-256-GCM key.
//            A value is "v10"/"v11" + 12-byte nonce + ciphertext + 16-byte tag. A value that starts with the DPAPI magic (01 00 00 00 D0 8C 9D DF) is an old-style blob that is
//            unprotected directly. The unprotect step is done by Acira's own signed Windows helper (dpapi-helper.cjs); there is NO script-host fallback of any kind.
//   Chrome 127+ "v20" values use APP-BOUND encryption: the key is sealed by Chrome's own SYSTEM elevation service and only that browser can open it.
//            They are NOT read: no injecting into the browser, no elevation-service calls, no remote-debugging of the default profile, no copying a profile
//            into a debugged browser. They are counted so the person is told plainly, and the honest alternative is a CSV export from that browser.
//   macOS:   the key is PBKDF2-HMAC-SHA1(<Browser> Safe Storage keychain password, "saltysalt", 1003 rounds, 16 bytes); a value is "v10" + AES-128-CBC
//            (IV = 16 spaces). The keychain password comes from the `security` tool, which makes macOS ask the person for permission first.
//   Linux:   "v10" values use a fixed password ("peanuts"); "v11" values need the desktop keyring and are reported as unreadable.
// Nothing here sends data anywhere, nothing is logged, and nothing is read unless the person pressed Import.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dpapiHelper = require('./dpapi-helper.cjs');

const DPAPI_MAGIC = Buffer.from('01000000d08c9ddf', 'hex');
const GCM_NONCE = 12, GCM_TAG = 16;
const MAX_VALUES = 60000;

/** DPAPI Unprotect for the current Windows user through Acira's signed helper, under the import's `grant`: Buffer[] in, (Buffer|null)[] out (null where Windows refused that blob).
 *  Throws HelperUnavailable without the helper or without a live grant. `options.unprotect` stands in for the helper in tests. */
async function dpapiUnprotectMany(blobs, options = {}) {
  if (!blobs.length) return [];
  if (typeof options.unprotect === 'function') return options.unprotect(blobs);
  return dpapiHelper.unprotectMany(blobs, { helper: options.helper, grant: options.grant });
}

/** Can this machine unwrap a Chromium key right now? Windows needs the helper; macOS asks the keychain when needed; Linux's fixed-password family needs nothing. */
function canUnwrap({ platform = process.platform, unprotect, helper } = {}) {
  if (platform !== 'win32') return true;
  return typeof unprotect === 'function' || dpapiHelper.available(helper ? { helper } : {});
}

const readJson = file => { const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, ''); if (text.length > 32e6) throw new Error('too large'); return JSON.parse(text); };

/** What `Local State` says about the OS-crypt keys: the DPAPI-wrapped key (Buffer) and whether the browser also uses app-bound encryption. */
function readLocalStateKeys(userDataRoot) {
  try {
    const crypt = readJson(path.join(userDataRoot, 'Local State')).os_crypt || {};
    let encryptedKey = null;
    if (typeof crypt.encrypted_key === 'string') {
      const raw = Buffer.from(crypt.encrypted_key, 'base64');
      if (raw.length > 5 && raw.subarray(0, 5).toString('latin1') === 'DPAPI') encryptedKey = raw.subarray(5);
    }
    return { encryptedKey, appBoundKey: typeof crypt.app_bound_encrypted_key === 'string' && crypt.app_bound_encrypted_key.length > 0 };
  } catch {
    return { encryptedKey: null, appBoundKey: false };
  }
}

/** How a stored value is sealed, from its first bytes alone (no key, no Windows call): 'v10' | 'v11' | 'v20' | 'dpapi' | 'empty' | 'unknown'. */
function classify(buffer) {
  if (!buffer || !buffer.length) return 'empty';
  const head = buffer.subarray(0, 3).toString('latin1');
  if (head === 'v10' || head === 'v11' || head === 'v20') return head;
  if (buffer.length > DPAPI_MAGIC.length && buffer.subarray(0, DPAPI_MAGIC.length).equals(DPAPI_MAGIC)) return 'dpapi';
  return 'unknown';
}

/** Counts by sealing kind, without decrypting anything: what a preview can say before a single secret is touched. */
function classifyAll(buffers) {
  const counts = { v10: 0, v11: 0, v20: 0, dpapi: 0, unknown: 0, empty: 0 };
  for (const buffer of buffers) counts[classify(buffer)]++;
  return counts;
}

function gcmOpen(key, buffer) {
  if (!key || key.length !== 32 || buffer.length < 3 + GCM_NONCE + GCM_TAG) return null;
  try {
    const nonce = buffer.subarray(3, 3 + GCM_NONCE), tag = buffer.subarray(buffer.length - GCM_TAG), body = buffer.subarray(3 + GCM_NONCE, buffer.length - GCM_TAG);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch { return null; }
}

/** The inverse, for tests: a v10 value sealed under `key` with a random nonce. */
function gcmSeal(key, plain, prefix = 'v10') {
  const nonce = crypto.randomBytes(GCM_NONCE), cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from(prefix, 'latin1'), nonce, body, cipher.getAuthTag()]);
}

function cbcOpen(key, buffer) {
  if (!key || buffer.length < 3 + 16) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
    return Buffer.concat([decipher.update(buffer.subarray(3)), decipher.final()]);
  } catch { return null; }
}

const pbkdf2Key = (password, rounds) => crypto.pbkdf2Sync(password, 'saltysalt', rounds, 16, 'sha1');

/** macOS: the "<Browser> Safe Storage" keychain item. `security` makes macOS ask the person; the answer never leaves this function except as the derived key. */
function keychainPassword(service, account, { run } = {}) {
  const runner = run || ((command, args) => require('node:child_process').execFileSync(command, args, { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'ignore'] }));
  try {
    const out = runner('security', ['find-generic-password', '-w', '-s', service, ...(account ? ['-a', account] : [])]);
    return typeof out === 'string' && out.trim() ? out.trim() : null;
  } catch { return null; }
}

const KEYCHAIN_NAMES = {
  Chrome: ['Chrome Safe Storage', 'Chrome'], Edge: ['Microsoft Edge Safe Storage', 'Microsoft Edge'], Brave: ['Brave Safe Storage', 'Brave'],
  Vivaldi: ['Vivaldi Safe Storage', 'Vivaldi'], Opera: ['Opera Safe Storage', 'Opera'], 'Opera GX': ['Opera Safe Storage', 'Opera'], Arc: ['Arc Safe Storage', 'Arc'],
  Comet: ['Comet Safe Storage', 'Comet'], Dia: ['Dia Safe Storage', 'Dia'], Helium: ['Helium Safe Storage', 'Helium'], BrowserOS: ['BrowserOS Safe Storage', 'BrowserOS'], Aside: ['Aside Safe Storage', 'Aside'],
};

/**
 * Opens a decryptor for one browser's user-data folder. `values` (Buffer[]) are decrypted in one batch.
 * Returns {state:'ready'|'no-key'|'helper-unavailable'|'dpapi-failed'|'keychain-denied', results:[{status:'ok'|'app-bound'|'failed'|'empty', value?:Buffer}]}.
 *  - 'ok': decrypted for this user.  - 'app-bound': Chrome 127+ v20, deliberately not read.  - 'failed': a v10 value that did not open, or an unreadable key.
 *  - state 'helper-unavailable': Acira's Windows helper could not be asked (missing, too old, blocked): nothing was read.
 */
async function decryptValues({ userDataRoot, values, browser = 'Chrome', platform = process.platform, unprotect, helper, grant, keychain, linuxKey } = {}) {
  const input = Array.isArray(values) ? values.slice(0, MAX_VALUES) : [];
  const results = input.map(buffer => (classify(buffer) === 'empty' ? { status: 'empty' } : classify(buffer) === 'v20' ? { status: 'app-bound' } : null));
  const need = input.map((buffer, index) => (results[index] ? -1 : index)).filter(index => index >= 0);
  if (!need.length) return { state: 'ready', results: results.map(item => item || { status: 'failed' }) };
  const fail = state => ({ state, results: results.map(item => item || { status: 'failed' }) });

  if (platform === 'win32') {
    const keys = readLocalStateKeys(userDataRoot);
    const legacy = need.filter(index => classify(input[index]) === 'dpapi');
    const wantsKey = need.some(index => ['v10', 'v11'].includes(classify(input[index])));
    if (wantsKey && !keys.encryptedKey) return fail('no-key');
    const toUnprotect = [...(wantsKey ? [keys.encryptedKey] : []), ...legacy.map(index => input[index])];
    let opened;
    try { opened = await dpapiUnprotectMany(toUnprotect, { unprotect, helper, grant }); } catch (error) { return fail(error && error.name === 'HelperUnavailable' ? 'helper-unavailable' : 'dpapi-failed'); }
    const key = wantsKey ? opened[0] : null;
    if (wantsKey && !key) return fail('dpapi-failed');
    legacy.forEach((index, order) => { const plain = opened[(wantsKey ? 1 : 0) + order]; results[index] = plain ? { status: 'ok', value: plain } : { status: 'failed' }; });
    for (const index of need) {
      if (results[index]) continue;
      const plain = ['v10', 'v11'].includes(classify(input[index])) ? gcmOpen(key, input[index]) : null;
      results[index] = plain ? { status: 'ok', value: plain } : { status: 'failed' };
    }
    if (key) key.fill(0); // the AES key is not kept: the values are open, or they never will be
    return { state: 'ready', results };
  }

  if (platform === 'darwin') {
    const names = KEYCHAIN_NAMES[browser] || [`${browser} Safe Storage`, browser];
    const secret = typeof keychain === 'function' ? keychain(names[0], names[1]) : keychainPassword(names[0], names[1]);
    if (!secret) return fail('keychain-denied');
    const key = pbkdf2Key(secret, 1003);
    for (const index of need) { const plain = ['v10'].includes(classify(input[index])) ? cbcOpen(key, input[index]) : null; results[index] = plain ? { status: 'ok', value: plain } : { status: 'failed' }; }
    return { state: 'ready', results };
  }

  // Linux: only the fixed-password "v10" family can be opened without the desktop keyring.
  const key = linuxKey || pbkdf2Key('peanuts', 1);
  for (const index of need) { const plain = classify(input[index]) === 'v10' ? cbcOpen(key, input[index]) : null; results[index] = plain ? { status: 'ok', value: plain } : { status: 'failed' }; }
  return { state: 'ready', results };
}

module.exports = { decryptValues, canUnwrap, authorize: dpapiHelper.authorize, revoke: dpapiHelper.revoke, classify, classifyAll, readLocalStateKeys, dpapiUnprotectMany, gcmSeal, gcmOpen, cbcOpen, pbkdf2Key, keychainPassword, DPAPI_MAGIC };
