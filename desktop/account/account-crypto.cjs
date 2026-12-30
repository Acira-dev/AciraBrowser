'use strict';
// Launch plan, optional accounts: the keys of an Acira account. Pure Node (no Electron), so the browser, the tests and the end-to-end script all use the same code.
//
// The password NEVER leaves the computer. It is stretched once (scrypt, the same cost as a profile file, desktop/transfer/profile-file.cjs) and two independent keys are derived from the result:
//   authKey  what the sign-in service sees as the "password" (base64url): the ONLY thing that is sent;
//   wrapKey  locks the account's data key (AES-256-GCM); it never leaves the computer.
// The data key (32 random bytes, made once per account on the first computer) is what a later sync feature encrypts with. The service stores it only locked under wrapKey (`wrapped`) beside a short
// check value, so a second computer that knows the password can unlock the same key, and the service can read neither.
//   email      = trim, lower case, NFKC
//   salt       = first 16 bytes of SHA-256("acira-account-v1/salt\n" + email)
//   stretched  = scrypt(NFKC(password), salt, N 2^17, r 8, p 1, 64 bytes)
//   authKey    = HKDF-SHA256(stretched, salt "", info "acira-account-v1/auth", 32 bytes), base64url
//   wrapKey    = HKDF-SHA256(stretched, salt "", info "acira-account-v1/wrap", 32 bytes)
//   wrapped    = base64url("AK1" | nonce(12) | AES-256-GCM(wrapKey, dataKey, AAD "acira-account-v1/key/password") | tag(16))
//   keyCheck   = base64url(first 16 bytes of HMAC-SHA256(dataKey, "acira-account-v1/check"))
//   ownProof   = base64url(HMAC-SHA256(dataKey, "acira-account-v1/own")), 15.1: sent once, when an account that had no Acira password gets one (account_kept_lock): only who holds the data key can make it
// (A `password-next` row is wrapped the same way, under the NEW password's wrapKey, with the same AAD: it is the same kind of lock; a password change writes it first and promotes it last.)
//   recovery   the optional recovery key (security round): 16 random bytes shown as 12 BIP-39 words (the transfer feature's list, 128 bits and the standard 4-bit check); recoveryKey =
//              HKDF-SHA256(bytes, salt "", info "acira-account-v1/recovery", 32 bytes) locks a SECOND copy of the data key the same way as the password's wrapKey (kind `recovery`).
//   label      the name of a computer (security round, "Your computers"): JSON {n: name, p: platform} sealed with HKDF-SHA256(dataKey, info "acira-account-v1/device-label") in AES-256-GCM,
//              AAD "acira-account-v1/device", base64url("AD1" | nonce(12) | ciphertext | tag(16)); the server holds only that text.
//   kdf        the version of the stretching above. 1 is scrypt 2^17 as written. Every key row and the local account file carry it; a version this code does not know is never used, never guessed and
//              never overwritten (the caller answers `failed` and changes nothing).
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const WORDS = require('../transfer/words.json');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = Object.freeze({ N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
/** The stretching versions this code knows (`kdf`). Only 1 exists. */
const KDF = Object.freeze({ 1: SCRYPT }), KDF_CURRENT = 1;
const kdfKnown = (version) => Number.isInteger(version) && Object.hasOwn(KDF, version);
const MAGIC = Buffer.from('AK1'), NONCE = 12, TAG = 16, DATA_KEY = 32;
const AAD = Buffer.from('acira-account-v1/key/password');
const SALT_PREFIX = 'acira-account-v1/salt\n', INFO_AUTH = 'acira-account-v1/auth', INFO_WRAP = 'acira-account-v1/wrap', CHECK_LABEL = 'acira-account-v1/check', OWN_LABEL = 'acira-account-v1/own';
const MIN_LENGTH = 10, MAX_PASSWORD = 1024;

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const normalizeEmail = (email) => String(email ?? '').trim().toLowerCase().normalize('NFKC');
const normalizePassword = (password) => String(password ?? '').normalize('NFKC');
/** The SAME rule as the sign-up function's (supabase-insider/.../account-signup/handler.mjs): a plain ASCII address (after trim, lower case and NFKC), at most 254 characters, a local part of letters, digits and
 * . _ % + ' - (no leading, trailing or doubled dot), at least one dot in the domain, labels of letters, digits and inner hyphens. Anything else is `invalid_email` here, before a request is made. */
const EMAIL_SHAPE = /^(?!\.)(?!.*\.\.)[a-z0-9._%+'-]{1,64}(?<!\.)@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const validEmail = (email) => { const value = normalizeEmail(email); return value.length <= 254 && EMAIL_SHAPE.test(value); };

/** A small list of the passwords people choose most, from 10 characters up (shorter ones are refused by length anyway). Compared in lower case with spaces, dashes and underscores removed. */
const COMMON = new Set([
  'password123', 'password1234', 'passw0rd123', 'qwertyuiop', 'qwerty1234', 'qwerty12345', 'qwertyuiop1', 'qwertyuiop123', '1234567890', '12345678910', '123456789012', '0123456789', '0987654321',
  '1q2w3e4r5t', '1qaz2wsx3edc', '1qazxsw23edc', 'iloveyou123', 'iloveyou12', 'letmein123', 'welcome123', 'welcome1234', 'admin12345', 'administrator', 'abcdefghij', 'abcd123456', 'abc1234567',
  'asdfghjkl1', 'asdfghjkl123', 'zxcvbnm123', 'zxcvbnm1234', 'trustno1234', 'changeme123', 'monkey12345', 'dragon12345', 'football123', 'baseball123', 'superman123', 'princess123', 'sunshine123',
  'passwordpassword', 'passwordpass', 'password12', 'password11', 'password10', 'password01', 'password00', 'p@ssw0rd123', 'p@ssword123', 'qazwsxedcrfv', 'aaaaaaaaaa', 'a1b2c3d4e5', 'acirabrowser',
  'acira12345', 'acirabrowser1', 'abcdef123456', 'abcdefghijk', 'qwertyasdfgh', 'qwertyuiopasdf', 'mypassword1', 'mypassword123', 'letmeinplease', 'iloveyou1234', 'internet123', 'computer123',
]);
const squash = (value) => value.toLowerCase().replace(/[\s_-]+/g, '');

/** null when the password is acceptable, else 'short' | 'email' | 'common' | 'long'. Length counts characters (code points) after NFKC. */
function passwordProblem(password, email = '') {
  if (typeof password !== 'string') return 'short';
  const value = normalizePassword(password);
  if ([...value].length < MIN_LENGTH) return 'short';
  if (value.length > MAX_PASSWORD) return 'long';
  const mail = normalizeEmail(email), lower = value.trim().toLowerCase();
  if (mail && (lower === mail || lower === mail.split('@')[0])) return 'email';
  if (COMMON.has(squash(value))) return 'common';
  if (new Set([...value]).size <= 2) return 'common';
  return null;
}

const saltOf = (email) => crypto.createHash('sha256').update(`${SALT_PREFIX}${normalizeEmail(email)}`).digest().subarray(0, 16);
const hkdf = (secret, info) => Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.alloc(0), Buffer.from(info), 32));

/** {authKey, wrapKey}: authKey a base64url string (what the service gets), wrapKey a 32-byte Buffer (never sent, never written). The caller `fill(0)`s the wrapKey when done.
 * `kdf` is the version of the stretching (default: the current one); an unknown version throws {code:'kdf'} and derives nothing. */
async function deriveKeys(password, email, kdf = KDF_CURRENT) {
  if (!kdfKnown(kdf)) throw Object.assign(new Error('Unknown key derivation version.'), { code: 'kdf' });
  const stretched = await scrypt(Buffer.from(normalizePassword(password), 'utf8'), saltOf(email), 64, KDF[kdf]);
  try { return { authKey: b64u(hkdf(stretched, INFO_AUTH)), wrapKey: hkdf(stretched, INFO_WRAP) }; } finally { stretched.fill(0); }
}

const newDataKey = (random = crypto.randomBytes) => random(DATA_KEY);

/** The locked data key (base64url text). */
function wrapDataKey(wrapKey, dataKey, random = crypto.randomBytes) {
  if (!Buffer.isBuffer(wrapKey) || wrapKey.length !== 32 || !Buffer.isBuffer(dataKey) || dataKey.length !== DATA_KEY) throw new Error('Keys must be 32 bytes.');
  const nonce = random(NONCE), cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, nonce, { authTagLength: TAG });
  cipher.setAAD(AAD);
  const sealed = Buffer.concat([cipher.update(dataKey), cipher.final()]);
  return b64u(Buffer.concat([MAGIC, nonce, sealed, cipher.getAuthTag()]));
}

/** The data key (a 32-byte Buffer), or null when the text is damaged, was changed by a single byte, or was locked under another key. */
function unwrapDataKey(wrapKey, wrapped) {
  try {
    if (typeof wrapped !== 'string' || !/^[A-Za-z0-9_-]+$/.test(wrapped) || !Buffer.isBuffer(wrapKey) || wrapKey.length !== 32) return null;
    const bytes = Buffer.from(wrapped, 'base64url');
    if (bytes.length !== MAGIC.length + NONCE + DATA_KEY + TAG || b64u(bytes) !== wrapped || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) return null; // the text must be the canonical form of its bytes
    const decipher = crypto.createDecipheriv('aes-256-gcm', wrapKey, bytes.subarray(MAGIC.length, MAGIC.length + NONCE), { authTagLength: TAG });
    decipher.setAAD(AAD);
    decipher.setAuthTag(bytes.subarray(bytes.length - TAG));
    const key = Buffer.concat([decipher.update(bytes.subarray(MAGIC.length + NONCE, bytes.length - TAG)), decipher.final()]);
    return key.length === DATA_KEY ? key : null;
  } catch { return null; }
}

/** The check value kept beside the locked key: it tells two computers they hold the same data key, and says nothing that helps to find it. */
const keyCheck = (dataKey) => b64u(crypto.createHmac('sha256', dataKey).update(CHECK_LABEL).digest().subarray(0, 16));
/** 15.1: what only a holder of the data key can say (base64url, all 32 bytes). The service asks for it before it gives up the key it keeps for an account (account_kept_lock). Never shown, never stored. */
const ownProof = (dataKey) => b64u(crypto.createHmac('sha256', dataKey).update(OWN_LABEL).digest());
function checkMatches(dataKey, check) {
  try { const a = Buffer.from(keyCheck(dataKey)), b = Buffer.from(String(check)); return a.length === b.length && crypto.timingSafeEqual(a, b); } catch { return false; }
}

// ---- the recovery key ------------------------------------------------------------------------------------------------------------------------------------------------------------------------
const RECOVERY_BYTES = 16, RECOVERY_WORDS = 12, INFO_RECOVERY = 'acira-account-v1/recovery';
const WORD_INDEX = new Map(WORDS.map((word, at) => [word, at]));
/** 16 fresh random bytes (the caller wipes them when done). */
const newRecoveryBytes = (random = crypto.randomBytes) => random(RECOVERY_BYTES);
/** The 12 words of 16 bytes: 128 bits of entropy plus the first 4 bits of SHA-256 of them as the check (BIP-39), cut into twelve 11-bit numbers. */
function recoveryWords(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== RECOVERY_BYTES) throw new Error('A recovery key is 16 bytes.');
  const check = crypto.createHash('sha256').update(bytes).digest()[0] >> 4;
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  bits += check.toString(2).padStart(4, '0');
  const out = [];
  for (let at = 0; at < RECOVERY_WORDS; at++) out.push(WORDS[parseInt(bits.slice(at * 11, at * 11 + 11), 2)]);
  return out;
}
/** The words a person typed (an array, or text with spaces, dashes, commas or new lines between words) -> the 16 bytes, or null unless there are exactly 12 listed words whose check bits are right. */
function recoveryFromWords(input) {
  const list = Array.isArray(input) ? input : String(input ?? '').normalize('NFKC').toLowerCase().split(/[\s\-_.,\u00b7]+/).filter(Boolean);
  if (list.length !== RECOVERY_WORDS) return null;
  let bits = '';
  for (const word of list) {
    const at = WORD_INDEX.get(String(word).toLowerCase());
    if (at === undefined) return null;
    bits += at.toString(2).padStart(11, '0');
  }
  const bytes = Buffer.alloc(RECOVERY_BYTES);
  for (let index = 0; index < RECOVERY_BYTES; index++) bytes[index] = parseInt(bits.slice(index * 8, index * 8 + 8), 2);
  const check = parseInt(bits.slice(128, 132), 2);
  return crypto.createHash('sha256').update(bytes).digest()[0] >> 4 === check ? bytes : (bytes.fill(0), null);
}
/** The key that locks the recovery copy of the data key (32 bytes; the caller wipes it). */
const recoveryKey = (bytes) => hkdf(bytes, INFO_RECOVERY);
/** The listed word a typed piece stands for (the word itself), else null. */
const recoveryWord = (piece) => { const word = String(piece ?? '').normalize('NFKC').trim().toLowerCase(); return WORD_INDEX.has(word) ? word : null; };

// ---- the name of a computer ---------------------------------------------------------------------------------------------------------------------------------------------------------------
const LABEL_MAGIC = Buffer.from('AD1'), LABEL_AAD = Buffer.from('acira-account-v1/device'), LABEL_INFO = 'acira-account-v1/device-label', LABEL_PLATFORMS = ['mac', 'windows', 'linux', 'other'];
/** The sealed text for the server: {name (at most 60 characters), platform}. */
function sealLabel(dataKey, { name, platform }, random = crypto.randomBytes) {
  if (!Buffer.isBuffer(dataKey) || dataKey.length !== DATA_KEY) throw new Error('The data key must be 32 bytes.');
  const clean = [...String(name ?? '').normalize('NFKC').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim()].slice(0, 60).join('');
  const plain = Buffer.from(JSON.stringify({ n: clean || 'Computer', p: LABEL_PLATFORMS.includes(platform) ? platform : 'other' }), 'utf8');
  const key = hkdf(dataKey, LABEL_INFO), nonce = random(NONCE), cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG });
  try {
    cipher.setAAD(LABEL_AAD);
    const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
    return b64u(Buffer.concat([LABEL_MAGIC, nonce, sealed, cipher.getAuthTag()]));
  } finally { key.fill(0); }
}
/** {name, platform} or null (damaged, changed by a byte, or sealed with another data key). */
function openLabel(dataKey, sealed) {
  let key = null;
  try {
    if (typeof sealed !== 'string' || !/^[A-Za-z0-9_-]{20,600}$/.test(sealed) || !Buffer.isBuffer(dataKey) || dataKey.length !== DATA_KEY) return null;
    const bytes = Buffer.from(sealed, 'base64url');
    if (b64u(bytes) !== sealed || bytes.length < LABEL_MAGIC.length + NONCE + TAG + 2 || !bytes.subarray(0, LABEL_MAGIC.length).equals(LABEL_MAGIC)) return null;
    key = hkdf(dataKey, LABEL_INFO);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(LABEL_MAGIC.length, LABEL_MAGIC.length + NONCE), { authTagLength: TAG });
    decipher.setAAD(LABEL_AAD);
    decipher.setAuthTag(bytes.subarray(bytes.length - TAG));
    const plain = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(LABEL_MAGIC.length + NONCE, bytes.length - TAG)), decipher.final()]).toString('utf8'));
    return typeof plain.n === 'string' && plain.n ? { name: plain.n.slice(0, 60), platform: LABEL_PLATFORMS.includes(plain.p) ? plain.p : 'other' } : null;
  } catch { return null; } finally { key?.fill(0); }
}

module.exports = {
  newRecoveryBytes, recoveryWords, recoveryFromWords, recoveryKey, recoveryWord, sealLabel, openLabel, RECOVERY_WORDS, normalizeEmail, normalizePassword, validEmail, passwordProblem, deriveKeys, saltOf, newDataKey, wrapDataKey, unwrapDataKey, keyCheck, ownProof, checkMatches, SCRYPT, KDF, KDF_CURRENT, kdfKnown, MIN_LENGTH };
