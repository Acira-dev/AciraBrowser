'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// One-time codes (RFC 6238 TOTP over RFC 4226 HOTP) for the vault. Pure functions over node:crypto, no dependencies.
//  - Seeds come in as an otpauth://totp/... link, a raw base32 "setup key" (spaces, dashes and lower case are fine), or the legacy
//    KeePass/KeeOtp "key=...&step=30&size=6" text. Everything is normalised to {secret (upper-case base32, no padding), digits, period,
//    algorithm, issuer?}. HOTP (counter based), Steam Guard and other custom schemes are refused, never guessed.
//  - Errors carry a code and fixed text. They never include any part of the input: a seed that fails to parse must not reach a log.
//  - The seed and the code never leave the main process. Callers (vault.cjs, vault-fill.cjs) hand the code to the field only.
const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HASHES = { SHA1: 'sha1', SHA256: 'sha256', SHA512: 'sha512' };
const LIMITS = { input: 2048, minKeyBytes: 10, maxKeyBytes: 128, issuer: 120, account: 200 };
const DIGITS = new Set([6, 7, 8]);
const PERIOD = { min: 15, max: 120 };

class TotpError extends Error {
  constructor(code, message) { super(message); this.name = 'TotpError'; this.code = code; }
}
const fail = (code, message) => { throw new TotpError(code, message); };
const BAD = 'That is not a valid 2FA setup key. Paste the key shown next to the QR code, or the otpauth:// link.';

/** Strict base32 (RFC 4648). Whitespace, dashes and trailing '=' are ignored; any other character makes the whole text invalid -> null. */
function base32Decode(text) {
  const clean = String(text == null ? '' : text).replace(/[\s-]+/g, '').replace(/=+$/, '').toUpperCase();
  if (!clean) return null;
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const index = ALPHABET.indexOf(ch);
    if (index < 0) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
function base32Encode(buffer) {
  let bits = 0, value = 0, out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

const cut = (value, max) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, '').trim().slice(0, max);

/** Validates parts and builds the stored form. Throws TotpError('invalid-totp'|'unsupported-totp'). */
function normalize({ secret, digits = 6, period = 30, algorithm = 'SHA1', issuer = '', account = '' }) {
  const key = base32Decode(secret);
  if (!key || key.length < LIMITS.minKeyBytes || key.length > LIMITS.maxKeyBytes) fail('invalid-totp', BAD);
  const bytes = key.length;
  key.fill(0);
  if (bytes < LIMITS.minKeyBytes) fail('invalid-totp', BAD);
  const algo = String(algorithm || 'SHA1').toUpperCase().replace(/^HMAC-?/, '').replace(/-/g, '');
  if (!HASHES[algo]) fail('unsupported-totp', 'This 2FA setup uses a method Acira cannot generate codes for.');
  const d = Number(digits), p = Number(period);
  if (!Number.isInteger(d) || !DIGITS.has(d)) fail('unsupported-totp', 'This 2FA setup uses a method Acira cannot generate codes for.');
  if (!Number.isInteger(p) || p < PERIOD.min || p > PERIOD.max) fail('unsupported-totp', 'This 2FA setup uses a method Acira cannot generate codes for.');
  const out = { secret: String(secret).replace(/[\s=-]+/g, '').toUpperCase(), digits: d, period: p, algorithm: algo };
  const i = cut(issuer, LIMITS.issuer);
  if (i) out.issuer = i;
  return out;
}

/** otpauth://totp/Issuer:account?secret=...&issuer=...&algorithm=SHA1&digits=6&period=30 -> normalised. */
function parseOtpauth(uri) {
  const text = String(uri == null ? '' : uri).trim();
  if (!/^otpauth:\/\//i.test(text) || text.length > LIMITS.input) fail('invalid-totp', BAD);
  let url;
  try { url = new URL(text); } catch { fail('invalid-totp', BAD); }
  const kind = String(url.hostname || '').toLowerCase();
  if (kind === 'hotp') fail('unsupported-totp', 'Counter-based (HOTP) codes are not supported. Use a time-based (TOTP) setup key.');
  if (kind !== 'totp') fail('invalid-totp', BAD);
  const q = url.searchParams;
  const secret = q.get('secret');
  if (!secret) fail('invalid-totp', BAD);
  let label = '';
  try { label = decodeURIComponent(url.pathname.replace(/^\/+/, '')); } catch { label = ''; }
  const colon = label.indexOf(':');
  const labelIssuer = colon > 0 ? label.slice(0, colon) : '';
  const account = colon > 0 ? label.slice(colon + 1) : label;
  const issuer = q.get('issuer') || labelIssuer;
  if (/^steam$/i.test(issuer) || q.get('encoder') === 'steam') fail('unsupported-totp', 'Steam Guard codes are not supported.');
  return normalize({ secret, digits: q.get('digits') || 6, period: q.get('period') || 30, algorithm: q.get('algorithm') || 'SHA1', issuer, account });
}

/** Legacy KeePass / KeeOtp text: "key=BASE32&step=30&size=6&otpalgo=HMAC-SHA-1" (also ';' separated). */
function parseKeyValueText(text) {
  const params = new Map();
  for (const part of String(text).split(/[;&]/)) {
    const eq = part.indexOf('=');
    if (eq > 0) params.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
  }
  const secret = params.get('key') || params.get('secret');
  if (!secret) return null;
  return normalize({ secret, digits: params.get('size') || params.get('digits') || 6, period: params.get('step') || params.get('period') || 30, algorithm: params.get('otpalgo') || params.get('algorithm') || 'SHA1' });
}

/** What a person (or an export file) hands over: otpauth link, base32 key, or KeeOtp text. Throws TotpError, never echoing the input. */
function parseInput(input) {
  if (input && typeof input === 'object' && !Array.isArray(input)) return normalize(input);
  if (typeof input !== 'string') fail('invalid-totp', BAD);
  const text = input.trim();
  if (!text || text.length > LIMITS.input) fail('invalid-totp', BAD);
  if (/^otpauth:\/\//i.test(text)) return parseOtpauth(text);
  if (/^otpauth-migration:\/\//i.test(text)) fail('unsupported-totp', 'Google Authenticator export links are not supported. Use the setup key or QR code shown by the website.');
  if (/(^|[;&])\s*(key|secret)\s*=/i.test(text)) { const parsed = parseKeyValueText(text); if (parsed) return parsed; }
  return normalize({ secret: text });
}

/** HOTP (RFC 4226) over a Buffer key. */
function hotp(key, counter, digits, algorithm) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac(HASHES[algorithm] || 'sha1', key).update(message).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The current code for a stored seed at `timeMs`: {code, validForMs}. The caller decides what to do with the code (type it, never show it). */
function generate(totp, timeMs = Date.now()) {
  const params = totp && typeof totp === 'object' ? totp : fail('invalid-totp', BAD);
  const { digits = 6, period = 30, algorithm = 'SHA1' } = params;
  const key = base32Decode(params.secret);
  if (!key || !DIGITS.has(digits) || !HASHES[String(algorithm).toUpperCase()] || !Number.isInteger(period) || period < 1) fail('invalid-totp', BAD);
  try {
    const seconds = Math.floor(timeMs / 1000);
    const counter = Math.floor(seconds / period);
    return { code: hotp(key, counter, digits, String(algorithm).toUpperCase()), validForMs: (period - (seconds % period)) * 1000 - (timeMs % 1000) };
  } finally {
    key.fill(0);
  }
}

/** Non-secret description for the UI and the model: nothing derived from the seed. */
const describe = totp => (totp ? { digits: totp.digits, period: totp.period, algorithm: totp.algorithm, ...(totp.issuer ? { issuer: totp.issuer } : {}) } : null);
const same = (a, b) => Boolean(a) && Boolean(b) && a.secret === b.secret && a.digits === b.digits && a.period === b.period && a.algorithm === b.algorithm;

module.exports = { parseInput, parseOtpauth, normalize, generate, hotp, base32Decode, base32Encode, describe, same, TotpError, LIMITS };
