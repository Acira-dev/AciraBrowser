'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// ACCT-ID PHASE 2: the person's name and picture for the agent's account of ONE browser profile. Read once from the sign-in provider's own profile data (the account service's user record:
// Google, Microsoft, GitHub; an e-mail sign-up has none and shows initials), kept as a small file next to that profile's session, shown in the panel, removed on sign-out.
//  - The picture is fetched ONCE, only over https, never following a redirect to anything but https, at most 2 MB, content-type image/png|jpeg|webp AND the file's own first bytes must say the same;
//    it is then re-encoded by the browser's own image routine (`encode`, Electron nativeImage) to a small square, and kept only as a data URL that profile-picture.cjs accepts (64 KB, 256 px). Any failure
//    = no picture (initials). A link is never kept for display and never rendered live.
//  - The name is plain text: control characters removed, at most 80 characters.
const path = require('node:path');
const net = require('node:net');
const dns = require('node:dns');
const https = require('node:https');
const { profilePictureProblem } = require('../profile-picture.cjs');

const MAX_FETCH_BYTES = 2 * 1024 * 1024;
const FETCH_MS = 8000;
const NAME_MAX = 80;

// control characters AND the invisible ones (zero-width, direction marks and overrides, isolates, soft hyphen, line / paragraph separators, BOM): a name is shown to say WHICH account, so nothing may hide in it
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g
const cleanName = (v) => (typeof v === 'string' ? [...v.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX).join('') : '');
/** The provider's name and avatar address out of the account service's user record (GoTrue `user_metadata`); either may be missing. */
function fromUserRecord(user) {
  const meta = user && typeof user === 'object' && user.user_metadata && typeof user.user_metadata === 'object' ? user.user_metadata : {};
  const name = cleanName(meta.full_name || meta.name || meta.user_name || '');
  const link = typeof meta.avatar_url === 'string' ? meta.avatar_url : typeof meta.picture === 'string' ? meta.picture : '';
  let avatarUrl = '';
  try { const u = new URL(link); if (u.protocol === 'https:' && link.length <= 500 && !u.username && !u.password) avatarUrl = u.toString(); } catch { /* not an address */ }
  return { name, avatarUrl };
}

/** The first bytes of the file name its type; null when they are not an image we keep. */
function sniff(bytes) {
  if (bytes.length >= 8 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const MAX_SIDE = 4096; // a picture larger than this on either side is refused before anything decodes it

/** Is this a public, routable address? Private, loopback, link-local, unspecified, carrier-grade NAT, benchmarking, documentation, multicast and reserved ranges are not (IPv4 and IPv6, also IPv4 inside IPv6). */
function isPublicAddress(address) {
  const kind = net.isIP(address);
  if (kind === 4) {
    const [a, b, c] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (kind === 6) {
    const text = address.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
    const mapped = /^(?:0{0,4}:){0,5}(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(text) || /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (mapped) return isPublicAddress(mapped[1]);
    const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(text);
    if (hexMapped) { const hi = parseInt(hexMapped[1], 16), lo = parseInt(hexMapped[2], 16); return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
    if (text === '::' || text === '::1') return false;
    const first = parseInt(text.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00) return false;
    if (text.startsWith('2001:db8') || text.startsWith('64:ff9b') || text.startsWith('100:')) return false;
    return true;
  }
  return false;
}

/** The size in pixels from the file's own header (PNG IHDR, JPEG start-of-frame, WebP VP8 / VP8L / VP8X), or null when the header does not give one. Nothing is decoded. */
function dimensions(bytes) {
  try {
    const type = sniff(bytes);
    if (type === 'image/png') return bytes.length >= 24 ? { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) } : null;
    if (type === 'image/jpeg') {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) { i++; continue; }
        const marker = bytes[i + 1];
        if (marker === 0xff) { i++; continue; }
        if (marker >= 0xd0 && marker <= 0xd9 || marker === 0x01) { i += 2; continue; }
        const len = bytes.readUInt16BE(i + 2);
        if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { h: bytes.readUInt16BE(i + 5), w: bytes.readUInt16BE(i + 7) };
        i += 2 + len;
      }
      return null;
    }
    if (type === 'image/webp') {
      const kind = bytes.toString('latin1', 12, 16);
      if (kind === 'VP8X' && bytes.length >= 30) return { w: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), h: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) };
      if (kind === 'VP8 ' && bytes.length >= 30) return { w: bytes.readUInt16LE(26) & 0x3fff, h: bytes.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L' && bytes.length >= 25) { const b = bytes.readUInt32LE(21); return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) }; }
    }
  } catch { /* no size */ }
  return null;
}

/**
 * The real fetch: node's https with a `lookup` that REFUSES a non-public address, so the address that was checked is the address that is connected (nothing can change it between the check and the connection:
 * no DNS rebinding). Redirects are not followed here (the caller re-checks every hop). Resolves to the small response shape fetchAvatar reads.
 */
function safeFetch(url, { signal, headers } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublicAddress(host)) { reject(new Error('address refused')); return; }
    const lookup = (hostname, options, cb) => {
      const done = typeof options === 'function' ? options : cb;
      const opts = typeof options === 'function' ? {} : options || {};
      dns.lookup(hostname, { ...opts, all: true }, (err, list) => {
        if (err) return done(err);
        const all = Array.isArray(list) ? list : [{ address: list, family: net.isIP(list) }];
        if (!all.length || all.some((a) => !isPublicAddress(a.address))) return done(new Error('address refused'));
        if (opts.all) return done(null, all);
        done(null, all[0].address, all[0].family);
      });
    };
    const req = https.request(u, { method: 'GET', headers: { ...headers, 'user-agent': 'Acira' }, lookup, agent: false, signal }, (res) => {
      resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode,
        headers: { get: (k) => { const v = res.headers[String(k).toLowerCase()]; return Array.isArray(v) ? v[0] : v ?? null; } },
        async arrayBuffer() { const chunks = []; let size = 0; for await (const c of res) { size += c.length; if (size > MAX_FETCH_BYTES) { res.destroy(); throw new Error('too big'); } chunks.push(c); } const b = Buffer.concat(chunks); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); },
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function defaultResolve(host) { const list = await dns.promises.lookup(host, { all: true }); return list.map((a) => a.address); }
async function hostIsPublic(link, resolveHost) {
  try {
    const host = new URL(link).hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host)) return isPublicAddress(host);
    const addresses = await resolveHost(host);
    return Array.isArray(addresses) && addresses.length > 0 && addresses.every(isPublicAddress);
  } catch { return false; }
}

/**
 * The safe picture fetch. `encode(buffer, type) -> {mime:'image/png'|'image/jpeg', bytes:Buffer}|null` is the browser's own re-encoder (it also shrinks to the profile-picture limits).
 * Resolves to a data URL or null; never throws.
 */
async function fetchAvatar(url, { fetchImpl = safeFetch, resolveHost = defaultResolve, encode, timeoutMs = FETCH_MS, maxBytes = MAX_FETCH_BYTES } = {}) {
  try {
    if (typeof encode !== 'function') return null;
    let current = url;
    let res = null;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      for (let hop = 0; hop < 3; hop++) {
        if (!/^https:\/\//.test(current)) return null;
        if (!(await hostIsPublic(current, resolveHost))) return null; // every hop is checked, the first address and each redirect
        res = await fetchImpl(current, { redirect: 'manual', credentials: 'omit', signal: abort.signal, headers: { accept: 'image/png,image/jpeg,image/webp' } });
        if (res.status >= 300 && res.status < 400) { const next = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : null; if (!next) return null; current = new URL(next, current).toString(); continue; }
        break;
      }
      if (!res || !res.ok) return null;
      const type = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) return null;
      const declared = Number(res.headers && res.headers.get && res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) return null;
      const reader = res.body && res.body.getReader ? res.body.getReader() : null;
      let bytes;
      if (reader) {
        const chunks = []; let size = 0;
        for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > maxBytes) { await reader.cancel().catch(() => {}); return null; } chunks.push(Buffer.from(value)); }
        bytes = Buffer.concat(chunks);
      } else { bytes = Buffer.from(await res.arrayBuffer()); if (bytes.length > maxBytes) return null; }
      if (sniff(bytes) !== type) return null; // the bytes must say what the header says
      const size = dimensions(bytes);
      if (!size || !(size.w >= 1 && size.h >= 1) || size.w > MAX_SIDE || size.h > MAX_SIDE) return null; // too large (or no size in the header) is refused BEFORE anything decodes it
      const out = encode(bytes, type);
      if (!out || !out.bytes || !out.bytes.length) return null;
      const dataUrl = `data:${out.mime};base64,${Buffer.from(out.bytes).toString('base64')}`;
      return profilePictureProblem(dataUrl) ? null : dataUrl;
    } finally { clearTimeout(timer); }
  } catch { return null; }
}

/**
 * One profile's identity file: {v:1, userId, name, picture}. `read(userId)` answers only for the account that is signed in now (another account's leftovers are never shown).
 */
function createIdentityStore({ file, fsApi, write, remove }) {
  let cache;
  return {
    read(userId) {
      if (cache === undefined) { try { cache = JSON.parse(fsApi.readFileSync(file, 'utf8')); } catch { cache = null; } }
      const v = cache;
      return v && v.v === 1 && v.userId === userId ? { name: typeof v.name === 'string' ? v.name : '', picture: typeof v.picture === 'string' && !profilePictureProblem(v.picture) ? v.picture : '' } : null;
    },
    /** ACCT-ID7: what the browser profile was given at sign-in ({picture, email, name, prevName}); kept to take back only that. Not tied to who is signed in: the sign-out reads it after the account is gone. */
    filled() {
      if (cache === undefined) { try { cache = JSON.parse(fsApi.readFileSync(file, 'utf8')); } catch { cache = null; } }
      return cache && cache.v === 1 && cache.filled && typeof cache.filled === 'object' ? cache.filled : null;
    },
    save(value) { cache = { v: 1, ...value }; write(file, cache, fsApi); },
    clear() { cache = null; remove(file, fsApi); },
  };
}
const identityFileOf = (dir, encodedProfile) => path.join(dir, 'cloud-session', `${encodedProfile}.identity.json`);

module.exports = { INVISIBLE, isPublicAddress, dimensions, safeFetch, MAX_SIDE, fromUserRecord, fetchAvatar, sniff, cleanName, createIdentityStore, identityFileOf, MAX_FETCH_BYTES };
