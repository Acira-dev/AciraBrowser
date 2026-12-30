'use strict';
// Launch plan, optional accounts: what one profile keeps on this computer about its account, ONE small file per profile in <userData>/account/ (<profile>.account.json):
//   email, user id, `kdf` (the version of the key derivation the data key's lock was made with) and `twoStep` (true when the account has a verified second step: a cached answer of the sign-in
//   service, used by the sync engine's passwords gate; absent = false) in the clear (nothing secret), and the refresh token and the data key wrapped by the operating system's
//   protected storage (Electron safeStorage; a stand-in in tests).
// KEYLESS: an account that was kept without an Acira password (a provider sign-in to an account that holds nothing) has no data key: `dataKey` is empty, `read` says `keyless`, `secrets` gives nothing, and there is no sync. `refresh` is
//   empty too when the session was handed to the agent.
// `kept` (15.1): the account has no Acira password; its data key came from the account service, which keeps it for the person (supabase-insider 20261228000000_account_kept_key.sql). Here it is an account like any other: the key is wrapped the
//   same way and syncs the same way. Only what asks for a password asks these people for none. Absent = false.
// A file without `kdf` is version 1 (the only one there has been).
// NO PLAINTEXT FALLBACK: without protected storage nothing is written and `write` throws {code:'storage'} (the service then refuses to sign in). The password, the authKey and the wrapKey are
// never written. The file is written whole and atomically. A file that cannot be read (damaged, or not ours) is reported as `unreadable` (the service treats that as signed out and removes it); one that
// cannot be opened (the operating system's storage changed) has no secrets and is never silently replaced.
const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('../atomic-file.cjs');

/** Errors of a read that say nothing about the file: the system holds it or is short of something for a moment. Any other error (a folder where the file should be, a name too long) is not "busy". */
const TRANSIENT = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EIO', 'EAGAIN', 'ETIMEDOUT']);
const VERSION = 1, SAFE_PROFILE = /^[A-Za-z0-9_.:-]{1,120}$/, MAX_BYTES = 64 * 1024;

/** SIGNED OUT, FILE STILL HERE. The system may refuse to delete an account file for a moment (on Windows a scanner or the indexer holds it). The sign-out counts all the same: a small mark beside it names exactly that file (its size, time and
 *  number), every read of a marked file says `none` and tries the deletion again, so it is finished at the latest at the next start. A file written later is another file: no mark is about it. */
const storageError = () => Object.assign(new Error('Protected storage is not available.'), { code: 'storage' });

/** `keys` is {available(), wrap(buffer), unwrap(blob)} (passwords/vault.cjs safeStorageKeys). */
function createAccountStore({ dir, keys = null, fileSystem = fs }) {
  const fileOf = (profileId) => { if (typeof profileId !== 'string' || !SAFE_PROFILE.test(profileId)) throw new Error('Unknown profile.'); return path.join(dir, `${profileId}.account.json`); };
  const protects = () => { try { return Boolean(keys?.available()); } catch { return false; } };

  /** {state:'none'} | {state:'unreadable'} | {state:'busy'} (the system refused the read: nothing is known) | {state:'ready', email, userId, kdf, twoStep, raw}. The secrets are not opened here. */
  const markOf = (profileId) => fileOf(profileId).replace(/\.account\.json$/, '.signed-out.json');
  const sameFile = (profileId) => { try { const stat = fileSystem.statSync(fileOf(profileId)); return `${stat.size}:${stat.mtimeMs}:${stat.ino}`; } catch { return null; } };
  const unmark = (profileId) => { try { fileSystem.rmSync(markOf(profileId), { force: true }); } catch { /* it names a file that is gone */ } };
  const marked = (profileId) => { try { const mark = JSON.parse(fileSystem.readFileSync(markOf(profileId), 'utf8')); return typeof mark.file === 'string' && mark.file === sameFile(profileId); } catch { return false; } };
  /** Deletes the account file: 'gone', 'marked' (still there, and signed out all the same) or 'here' (neither worked: nothing was changed). */
  function erase(profileId) {
    for (const name of [fileOf(profileId), `${fileOf(profileId)}.bak`]) { try { fileSystem.rmSync(name, { force: true }); } catch { /* looked at below */ } }
    const left = sameFile(profileId);
    if (left === null) { unmark(profileId); return 'gone'; }
    try { writeFileAtomic(markOf(profileId), JSON.stringify({ v: 1, file: left }), { mode: 0o600, fileSystem }); return 'marked'; } catch { return 'here'; } // the folder is held too, or the disk takes no writes
  }

  function read(profileId) {
    if (marked(profileId) && erase(profileId) !== 'gone') return { state: 'none' };
    let blob;
    try {
      const text = fileSystem.readFileSync(fileOf(profileId), 'utf8');
      if (text.length > MAX_BYTES) return { state: 'unreadable' };
      blob = JSON.parse(text);
    } catch (error) {
      // Only a file that WAS read and is not ours (not JSON, the wrong shape) is `unreadable`. A read the system refused (EBUSY, EPERM, EACCES while a scanner or a rename holds the file, EMFILE, EIO) says nothing about the file: `busy`,
      // and the service neither signs out nor removes anything on it. A text that was read but does not parse is a damaged file (the SyntaxError of JSON.parse has no code).
      if (error?.code === 'ENOENT') return { state: 'none' };
      return { state: TRANSIENT.has(error?.code) ? 'busy' : 'unreadable' };
    }
    if (!blob || blob.v !== VERSION || typeof blob.email !== 'string' || !blob.email || typeof blob.refresh !== 'string' || typeof blob.dataKey !== 'string') return { state: 'unreadable' };
    if (blob.kdf !== undefined && !(Number.isInteger(blob.kdf) && blob.kdf >= 1)) return { state: 'unreadable' };
    return { state: 'ready', email: blob.email, userId: typeof blob.userId === 'string' ? blob.userId : null, kdf: blob.kdf === undefined ? 1 : blob.kdf, twoStep: blob.twoStep === true, kept: blob.kept === true && blob.dataKey !== '', keyless: blob.dataKey === '', raw: blob };
  }

  /** One true/false mark of the file, the rest as it is. */
  function mark(profileId, name, value) {
    const found = read(profileId);
    if (found.state !== 'ready') return false;
    if (found[name] === value) return true;
    const secrets = api.secrets(profileId);
    if (!secrets) return false;
    try {
      api.write(profileId, { email: found.email, userId: found.userId, kdf: found.kdf, twoStep: found.twoStep, kept: found.kept, refreshToken: secrets.refreshToken, dataKey: secrets.dataKey, [name]: value });
      return true;
    } catch { return false; } finally { secrets.dataKey.fill(0); }
  }

  const api = {
    read(profileId) { const found = read(profileId); return found.state === 'ready' ? { state: 'ready', email: found.email, userId: found.userId, kdf: found.kdf, twoStep: found.twoStep, ...(found.keyless ? { keyless: true } : {}), ...(found.kept ? { kept: true } : {}) } : found; },
    exists(profileId) { return read(profileId).state !== 'none'; },
    protects,
    /** {refreshToken: string, dataKey: Buffer} opened with the protected storage, or null when there is no file or it cannot be opened. */
    secrets(profileId) {
      const found = read(profileId);
      if (found.state !== 'ready' || found.keyless) return null;
      try {
        const refreshToken = Buffer.from(keys.unwrap(Buffer.from(found.raw.refresh, 'base64'))).toString('utf8');
        const dataKey = Buffer.from(keys.unwrap(Buffer.from(found.raw.dataKey, 'base64')));
        return refreshToken && dataKey.length === 32 ? { refreshToken, dataKey } : null;
      } catch { return null; }
    },
    /** Writes the whole file. Throws {code:'storage'} when the operating system's protection is missing (nothing is written then). */
    write(profileId, { email, userId = null, kdf = 1, refreshToken, dataKey, twoStep = false, kept = false }) {
      if (!protects()) throw storageError();
      let blob;
      try {
        blob = { v: VERSION, email, userId, kdf, ...(twoStep === true ? { twoStep: true } : {}), ...(kept === true ? { kept: true } : {}), refresh: Buffer.from(keys.wrap(Buffer.from(refreshToken, 'utf8'))).toString('base64'), dataKey: Buffer.from(keys.wrap(Buffer.from(dataKey))).toString('base64') };
      } catch { throw storageError(); }
      fileSystem.mkdirSync(dir, { recursive: true });
      writeFileAtomic(fileOf(profileId), JSON.stringify(blob), { mode: 0o600, fileSystem }); unmark(profileId);
    },
    /** Writes an account with no data key (see KEYLESS). Throws {code:'storage'} like `write`. */
    writeKeyless(profileId, { email, userId, kdf = 1, refreshToken = '' }) {
      if (!protects()) throw storageError();
      let refresh = '';
      if (refreshToken) { try { refresh = Buffer.from(keys.wrap(Buffer.from(refreshToken, 'utf8'))).toString('base64'); } catch { throw storageError(); } }
      fileSystem.mkdirSync(dir, { recursive: true });
      writeFileAtomic(fileOf(profileId), JSON.stringify({ v: VERSION, email, userId, kdf, refresh, dataKey: '' }), { mode: 0o600, fileSystem }); unmark(profileId);
    },
    /** A refresh token the service rotated: the rest of the file stays. false when the file could not be opened. */
    setRefreshToken(profileId, refreshToken) {
      const found = read(profileId), secrets = api.secrets(profileId);
      if (found.state !== 'ready' || !secrets) return false;
      try { api.write(profileId, { email: found.email, userId: found.userId, kdf: found.kdf, twoStep: found.twoStep, kept: found.kept, refreshToken, dataKey: secrets.dataKey }); return true; } finally { secrets.dataKey.fill(0); }
    },
    /** The cached "this account has a second step" answer: the rest of the file stays. false when the file could not be opened. */
    setTwoStep: (profileId, twoStep) => mark(profileId, 'twoStep', twoStep === true),
    /** The account has a password of its own by now (chosen on another computer): `kept` goes, the rest of the file stays. */
    setKept: (profileId, kept) => mark(profileId, 'kept', kept === true),
    /** The profile is signed out: the file is gone, or marked. False when neither worked: it is still signed in. */
    remove(profileId) { return erase(profileId) !== 'here'; },
    /** Beta 15 (security review H6): a create whose mailed code was taken but whose password was not set yet. Only the ADDRESS is written (no key, no token): if Acira stops in between, the next start says
     *  "finish making your account" and leads to Forgot password, which sets the password and makes the first key. */
    markUnfinished(profileId, email) { try { fileSystem.mkdirSync(dir, { recursive: true }); writeFileAtomic(fileOf(profileId).replace(/\.account\.json$/, '.unfinished.json'), JSON.stringify({ v: 1, email: String(email) }), { mode: 0o600, fileSystem }); return true; } catch { return false; } },
    unfinished(profileId) { try { const raw = JSON.parse(fileSystem.readFileSync(fileOf(profileId).replace(/\.account\.json$/, '.unfinished.json'), 'utf8')); return raw && raw.v === 1 && typeof raw.email === 'string' && raw.email.length <= 320 ? raw.email : null; } catch { return null; } },
    clearUnfinished(profileId) { try { fileSystem.rmSync(fileOf(profileId).replace(/\.account\.json$/, '.unfinished.json'), { force: true }); } catch { /* looked at again on the next start */ } },
    list() { try { return fileSystem.readdirSync(dir).filter((name) => name.endsWith('.account.json')).map((name) => name.slice(0, -'.account.json'.length)); } catch { return []; } },
  };
  return api;
}

module.exports = { createAccountStore, storageError };
