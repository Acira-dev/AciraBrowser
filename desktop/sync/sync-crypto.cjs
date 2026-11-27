'use strict';
// Launch plan, sync: how one package is sealed and opened. Pure Node (no Electron), so the browser, the tests and the end-to-end script all use the same code.
//
//   sectionKey = HKDF-SHA256(dataKey, salt "", info "acira-sync-v1/" + section, 32 bytes)           one key per section, made from the account's data key
//   package    = base64url( "AS1" | nonce(12) | AES-256-GCM(sectionKey, brotli(JSON), AAD) | tag(16) )   unpadded base64url
//   AAD        = userId "\n" section "\n" part "\n" version                                             the version being WRITTEN
//
// The data key never leaves the computer and is never written by this file. The AAD makes a package belong to ONE account, ONE section, ONE part and ONE version: a package moved to another
// section, another part, another account or passed off as a newer or older version fails to open. (The server cannot read a package; it can only keep, replace or lose one. A computer also remembers
// the highest version it has seen of each package and refuses a lower one, sync-service.cjs.)
// `size` of a package row is the exact byte length of the sealed bytes (unpadded base64url decodes to floor(length * 3 / 4) bytes), which is what the server's size rule asks for.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');

const brotliCompress = promisify(zlib.brotliCompress), brotliDecompress = promisify(zlib.brotliDecompress);
const MAGIC = Buffer.from('AS1'), NONCE = 12, TAG = 16;
/** The most one package may hold, in bytes (the server's own limit on `size`). */
const MAX_PACKAGE_BYTES = 4194304;
/** The most a package may inflate to: far more than any real section, and a guard against a bomb (a package only opens with the data key, so this is belt and braces). */
const MAX_INFLATED = 64 * 1024 * 1024;
const SECTION = /^[a-z-]{1,24}$/;
const INFO_PREFIX = 'acira-sync-v1/';

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const fail = (code, message) => Object.assign(new Error(message), { code });

/** The section's key: a 32-byte Buffer. The caller zeroes it when done. */
function sectionKey(dataKey, section) {
  if (!Buffer.isBuffer(dataKey) || dataKey.length !== 32) throw fail('key', 'The data key must be 32 bytes.');
  if (typeof section !== 'string' || !SECTION.test(section)) throw fail('section', 'Unknown section name.');
  return Buffer.from(crypto.hkdfSync('sha256', dataKey, Buffer.alloc(0), Buffer.from(INFO_PREFIX + section), 32));
}

/** The additional authenticated data, as bytes. `version` is a positive integer (the version being written). */
function aadOf({ userId, section, part = '', version }) {
  if (typeof userId !== 'string' || !userId || typeof section !== 'string' || typeof part !== 'string') throw fail('aad', 'Bad package address.');
  if (!Number.isSafeInteger(version) || version < 1) throw fail('aad', 'Bad package version.');
  return Buffer.from(`${userId}\n${section}\n${part}\n${version}`, 'utf8');
}

/** The sealed bytes of ALREADY-COMPRESSED data (the lowest level, so a fixed vector does not depend on a Brotli build). */
function sealBytes(key, aad, compressed, random = crypto.randomBytes) {
  const nonce = random(NONCE), cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG });
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(compressed), cipher.final()]);
  return Buffer.concat([MAGIC, nonce, body, cipher.getAuthTag()]);
}

/** The compressed bytes inside sealed bytes, or null when anything is wrong (damaged, another key, another address, another version). */
function openBytes(key, aad, bytes) {
  try {
    if (!Buffer.isBuffer(bytes) || bytes.length < MAGIC.length + NONCE + TAG || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(MAGIC.length, MAGIC.length + NONCE), { authTagLength: TAG });
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(bytes.length - TAG));
    return Buffer.concat([decipher.update(bytes.subarray(MAGIC.length + NONCE, bytes.length - TAG)), decipher.final()]);
  } catch { return null; }
}

/**
 * Seals a JSON value. `address`: {userId, section, part, version} (the version being written). Returns {sealed (base64url text), size (the exact byte length of the sealed bytes)}.
 * Throws {code:'too-large'} past 4 MB. `random` is for tests (the nonce).
 */
async function seal(dataKey, address, value, { random = crypto.randomBytes, quality = 9 } = {}) {
  const aad = aadOf(address), key = sectionKey(dataKey, address.section);
  try {
    const json = Buffer.from(JSON.stringify(value), 'utf8');
    if (json.length > MAX_INFLATED) throw fail('too-large', 'This section is too large to sync.');
    const compressed = await brotliCompress(json, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: json.length } });
    const bytes = sealBytes(key, aad, compressed, random);
    if (bytes.length > MAX_PACKAGE_BYTES) throw fail('too-large', 'This section is too large to sync.');
    return { sealed: b64u(bytes), size: bytes.length };
  } finally { key.fill(0); }
}

/** The text of a package must be the canonical unpadded base64url form of its bytes (no padding, no other alphabet, no spare bits). */
const canonicalBytes = (text) => {
  if (typeof text !== 'string' || !text || text.length > 5600000 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64url');
  return b64u(bytes) === text ? bytes : null;
};

/** The JSON value inside a package, or null when it does not open: damaged by one byte, a wrong section, part, version or account, another data key, or not a package at all. Never throws. */
async function open(dataKey, address, sealed) {
  let key = null;
  try {
    const aad = aadOf(address), bytes = canonicalBytes(sealed);
    if (!bytes) return null;
    key = sectionKey(dataKey, address.section);
    const compressed = openBytes(key, aad, bytes);
    if (!compressed) return null;
    const json = await brotliDecompress(compressed, { maxOutputLength: MAX_INFLATED });
    return { value: JSON.parse(json.toString('utf8')) };
  } catch { return null; } finally { if (key) key.fill(0); }
}

module.exports = { sectionKey, aadOf, sealBytes, openBytes, seal, open, canonicalBytes, MAX_PACKAGE_BYTES, MAX_INFLATED, SECTION };
