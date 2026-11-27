'use strict';
// Launch plan, optional accounts: what one profile keeps on this computer about its account, ONE small file per profile in <userData>/account/ (<profile>.account.json):
//   email, user id, `kdf` (the version of the key derivation the data key's lock was made with) and `twoStep` (true when the account has a verified second step: a cached answer of the sign-in
//   service, used by the sync engine's passwords gate; absent = false) in the clear (nothing secret), and the refresh token and the data key wrapped by the operating system's
//   protected storage (Electron safeStorage; a stand-in in tests). A file without `kdf` is version 1 (the only one there has been).
// NO PLAINTEXT FALLBACK: without protected storage nothing is written and `write` throws {code:'storage'} (the service then refuses to sign in). The password, the authKey and the wrapKey are
// never written. The file is written whole and atomically. A file that cannot be read (damaged, or not ours) is reported as `unreadable` (the service treats that as signed out and removes it); one that
// cannot be opened (the operating system's storage changed) has no secrets and is never silently replaced.
const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('../atomic-file.cjs');

const VERSION = 1, SAFE_PROFILE = /^[A-Za-z0-9_.:-]{1,120}$/, MAX_BYTES = 64 * 1024;

const storageError = () => Object.assign(new Error('Protected storage is not available.'), { code: 'storage' });

/** `keys` is {available(), wrap(buffer), unwrap(blob)} (passwords/vault.cjs safeStorageKeys). */
function createAccountStore({ dir, keys = null, fileSystem = fs }) {
  const fileOf = (profileId) => { if (typeof profileId !== 'string' || !SAFE_PROFILE.test(profileId)) throw new Error('Unknown profile.'); return path.join(dir, `${profileId}.account.json`); };
  const protects = () => { try { return Boolean(keys?.available()); } catch { return false; } };

  /** {state:'none'} | {state:'unreadable'} | {state:'ready', email, userId, kdf, twoStep, raw}. The secrets are not opened here. */
  function read(profileId) {
    let blob;
    try {
      const text = fileSystem.readFileSync(fileOf(profileId), 'utf8');
      if (text.length > MAX_BYTES) return { state: 'unreadable' };
      blob = JSON.parse(text);
    } catch (error) { return error?.code === 'ENOENT' ? { state: 'none' } : { state: 'unreadable' }; }
    if (!blob || blob.v !== VERSION || typeof blob.email !== 'string' || !blob.email || typeof blob.refresh !== 'string' || typeof blob.dataKey !== 'string') return { state: 'unreadable' };
    if (blob.kdf !== undefined && !(Number.isInteger(blob.kdf) && blob.kdf >= 1)) return { state: 'unreadable' };
    return { state: 'ready', email: blob.email, userId: typeof blob.userId === 'string' ? blob.userId : null, kdf: blob.kdf === undefined ? 1 : blob.kdf, twoStep: blob.twoStep === true, raw: blob };
  }

  const api = {
    read(profileId) { const found = read(profileId); return found.state === 'ready' ? { state: 'ready', email: found.email, userId: found.userId, kdf: found.kdf, twoStep: found.twoStep } : found; },
    exists(profileId) { return read(profileId).state !== 'none'; },
    protects,
    /** {refreshToken: string, dataKey: Buffer} opened with the protected storage, or null when there is no file or it cannot be opened. */
    secrets(profileId) {
      const found = read(profileId);
      if (found.state !== 'ready') return null;
      try {
        const refreshToken = Buffer.from(keys.unwrap(Buffer.from(found.raw.refresh, 'base64'))).toString('utf8');
        const dataKey = Buffer.from(keys.unwrap(Buffer.from(found.raw.dataKey, 'base64')));
        return refreshToken && dataKey.length === 32 ? { refreshToken, dataKey } : null;
      } catch { return null; }
    },
    /** Writes the whole file. Throws {code:'storage'} when the operating system's protection is missing (nothing is written then). */
    write(profileId, { email, userId = null, kdf = 1, refreshToken, dataKey, twoStep = false }) {
      if (!protects()) throw storageError();
      let blob;
      try {
        blob = { v: VERSION, email, userId, kdf, ...(twoStep === true ? { twoStep: true } : {}), refresh: Buffer.from(keys.wrap(Buffer.from(refreshToken, 'utf8'))).toString('base64'), dataKey: Buffer.from(keys.wrap(Buffer.from(dataKey))).toString('base64') };
      } catch { throw storageError(); }
      fileSystem.mkdirSync(dir, { recursive: true });
      writeFileAtomic(fileOf(profileId), JSON.stringify(blob), { mode: 0o600, fileSystem });
    },
    /** A refresh token the service rotated: the rest of the file stays. false when the file could not be opened. */
    setRefreshToken(profileId, refreshToken) {
      const found = read(profileId), secrets = api.secrets(profileId);
      if (found.state !== 'ready' || !secrets) return false;
      try { api.write(profileId, { email: found.email, userId: found.userId, kdf: found.kdf, twoStep: found.twoStep, refreshToken, dataKey: secrets.dataKey }); return true; } finally { secrets.dataKey.fill(0); }
    },
    /** The cached "this account has a second step" answer: the rest of the file stays. false when the file could not be opened. */
    setTwoStep(profileId, twoStep) {
      const found = read(profileId);
      if (found.state !== 'ready') return false;
      if (found.twoStep === (twoStep === true)) return true;
      const secrets = api.secrets(profileId);
      if (!secrets) return false;
      try {
        api.write(profileId, { email: found.email, userId: found.userId, kdf: found.kdf, twoStep: twoStep === true, refreshToken: secrets.refreshToken, dataKey: secrets.dataKey });
        return true;
      } catch { return false; } finally { secrets.dataKey.fill(0); }
    },
    remove(profileId) { for (const name of [fileOf(profileId), `${fileOf(profileId)}.bak`]) { try { fileSystem.rmSync(name, { force: true }); } catch { /* gone is the goal */ } } },
    list() { try { return fileSystem.readdirSync(dir).filter((name) => name.endsWith('.account.json')).map((name) => name.slice(0, -'.account.json'.length)); } catch { return []; } },
  };
  return api;
}

module.exports = { createAccountStore, storageError };
