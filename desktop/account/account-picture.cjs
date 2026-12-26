'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The picture a provider keeps for the person, for a profile that has none: fetched ONCE after they signed in with that provider, on the profile's own session (so a proxy they chose is used; no cookies, no referrer, no redirects), only
// from the providers' own picture hosts, at most 1 MB and 2048 px a side, an image by its header AND by its first bytes; then made small by the browser's own image routine (`encode`) and kept only as what a profile picture may be
// (profile-picture.cjs: at most 64 KB and 256 px). Anything else is no picture. The address is never kept and never shown live.
const { pictureSize, profilePictureProblem } = require('../profile-picture.cjs');

const HOSTS = [/^(?:[a-z0-9-]+\.)*googleusercontent\.com$/, /^avatars\.githubusercontent\.com$/], MAX_BYTES = 1024 * 1024, TIMEOUT_MS = 8000, MAX_SOURCE_SIDE = 2048;
const TYPES = { 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/jpeg': [0xff, 0xd8, 0xff], 'image/webp': [0x52, 0x49, 0x46, 0x46] };

/** The address when it is one of the providers' own, else null. */
function pictureAddress(link) {
  try { const url = new URL(link); return url.protocol === 'https:' && !url.port && !url.username && !url.password && HOSTS.some((host) => host.test(url.hostname)) ? url.toString() : null; } catch { return null; }
}

/** `session.fetch` is the profile's; `encode(bytes)` -> a data URL or null. Resolves a data URL or null; never throws. */
async function fetchPicture(link, { session, encode, timeoutMs = TIMEOUT_MS }) {
  const address = pictureAddress(link);
  if (!address || typeof encode !== 'function' || typeof session?.fetch !== 'function') return null;
  try {
    const response = await session.fetch(address, { credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', headers: { Accept: 'image/png,image/jpeg,image/webp' }, signal: AbortSignal.timeout(timeoutMs) });
    const type = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!response.ok || !Object.hasOwn(TYPES, type) || Number(response.headers.get('content-length')) > MAX_BYTES) return null;
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.byteLength; if (size > MAX_BYTES) return null; chunks.push(Buffer.from(chunk)); }
    const bytes = Buffer.concat(chunks);
    if (!TYPES[type].every((byte, at) => bytes[at] === byte)) return null;
    // its size by its header, before anything is decoded: a small file can say it is enormous
    const sides = pictureSize(bytes);
    if (!sides || sides.width < 1 || sides.height < 1 || sides.width > MAX_SOURCE_SIDE || sides.height > MAX_SOURCE_SIDE) return null;
    const picture = encode(bytes);
    return typeof picture === 'string' && !profilePictureProblem(picture) ? picture : null;
  } catch { return null; }
}

module.exports = { fetchPicture, pictureAddress, MAX_BYTES, MAX_SOURCE_SIDE };
