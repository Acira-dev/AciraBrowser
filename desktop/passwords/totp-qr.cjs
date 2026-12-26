'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Scans a 2FA QR code from an image file the person picks or from a screenshot on the clipboard, and accepts ONLY an otpauth://totp/... link.
// The QR is decoded with jsQR (Apache-2.0, pure JS; see THIRD_PARTY_NOTICES.md) over the pixels Electron's nativeImage decodes (PNG, JPEG, GIF, BMP, WebP):
// no image library of our own and nothing leaves this process. The decoded text is returned to the caller in main only; the panel never sees the seed.
//   scanImage(image)          image: an Electron NativeImage (or anything with isEmpty/getSize/toBitmap/resize) -> {uri, totp}
//   scanFile(path, deps)      deps.nativeImage.createFromPath
//   scanClipboard(deps)       async: deps.clipboard (Electron 44: has + read + getType, there is no synchronous readImage) and deps.nativeImage.createFromBuffer
const fs = require('node:fs');
const path = require('node:path');
const {parseOtpauth, TotpError} = require('./totp.cjs');

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp']);
const SIDES = [1800, 1000, 600]; // decode at the original size (capped), then smaller: blurry or very large screenshots decode better scaled down

class QrError extends Error {
  constructor(code, message) { super(message); this.name = 'QrError'; this.code = code; }
}
const fail = (code, message) => { throw new QrError(code, message); };
const NOT_FOUND = 'No QR code was found in that image. Use a clear, full QR code, or paste the setup key instead.';

let jsQR = null;
function decoder() {
  if (!jsQR) {
    try { jsQR = require('jsqr'); } catch { fail('unavailable', 'QR scanning is not available in this build. Paste the setup key instead.'); }
    if (typeof jsQR !== 'function' && jsQR && typeof jsQR.default === 'function') jsQR = jsQR.default;
  }
  return jsQR;
}

/** RGBA pixels -> the QR's text, or null. */
function decodeRgba(data, width, height) {
  const clamped = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  const found = decoder()(clamped, width, height, {inversionAttempts: 'attemptBoth'});
  return found && typeof found.data === 'string' ? found.data : null;
}
/** Electron's toBitmap is BGRA; jsQR wants RGBA. */
function bgraToRgba(bitmap) {
  const out = Buffer.allocUnsafe(bitmap.length);
  for (let i = 0; i + 3 < bitmap.length; i += 4) { out[i] = bitmap[i + 2]; out[i + 1] = bitmap[i + 1]; out[i + 2] = bitmap[i]; out[i + 3] = bitmap[i + 3]; }
  return out;
}

/** The text of the first QR code found in a NativeImage, or null. */
function qrTextOfImage(image) {
  if (!image || typeof image.isEmpty !== 'function' || image.isEmpty()) return null;
  const size = image.getSize();
  const longest = Math.max(size.width, size.height);
  if (!(longest > 0)) return null;
  const sides = [Math.min(longest, SIDES[0])];
  for (const side of SIDES.slice(1)) if (side < sides[0]) sides.push(side);
  for (const side of sides) {
    let work = image;
    let w = size.width, h = size.height;
    if (longest > side) {
      const scale = side / longest;
      w = Math.max(1, Math.round(size.width * scale));
      h = Math.max(1, Math.round(size.height * scale));
      work = image.resize({width: w, height: h, quality: 'good'});
    }
    const real = work.getSize();
    const text = decodeRgba(bgraToRgba(work.toBitmap()), real.width || w, real.height || h);
    if (text) return text;
  }
  return null;
}

/** Only an otpauth://totp link is accepted; anything else a QR can carry (URLs, Wi-Fi, other text) is refused without being echoed. */
function acceptText(text) {
  if (typeof text !== 'string' || !/^otpauth:\/\//i.test(text.trim())) {
    if (typeof text === 'string' && /^otpauth-migration:\/\//i.test(text.trim())) fail('unsupported', 'That is a Google Authenticator export code, which Acira does not read. Use the QR code or setup key the website itself shows.');
    fail('not_otpauth', 'That QR code is not a 2FA setup code (it does not start with otpauth://).');
  }
  try {
    const totp = parseOtpauth(text);
    return {uri: text.trim(), totp};
  } catch (error) {
    if (error instanceof TotpError) fail(error.code, error.message);
    fail('invalid-totp', 'That is not a valid 2FA setup code.');
  }
}

function scanImage(image) {
  const text = qrTextOfImage(image);
  if (!text) fail('not_found', NOT_FOUND);
  return acceptText(text);
}

function scanFile(file, {nativeImage} = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !IMAGE_EXT.has(path.extname(file).toLowerCase())) fail('bad_file', 'Choose a PNG, JPG, GIF, BMP or WebP image.');
  let size;
  try { size = fs.statSync(file).size; } catch { fail('bad_file', 'That image could not be read.'); }
  if (size < 16 || size > MAX_FILE_BYTES) fail('bad_file', 'That image is too large or empty.');
  if (!nativeImage || typeof nativeImage.createFromPath !== 'function') fail('unavailable', 'QR scanning is not available here.');
  return scanImage(nativeImage.createFromPath(file));
}

/** Electron 44's main-process clipboard is asynchronous only (no readImage): the screenshot is the image/png item (beta 14 final7, desktop/easy-files.cjs reads it the same way). */
async function scanClipboard({clipboard, nativeImage} = {}) {
  if (!clipboard || typeof clipboard.read !== 'function' || !nativeImage || typeof nativeImage.createFromBuffer !== 'function') fail('unavailable', 'QR scanning is not available here.');
  let image = null;
  try {
    if (typeof clipboard.has !== 'function' || await clipboard.has('image/png')) {
      for (const item of await clipboard.read()) {
        if (!Array.from(item.types || []).includes('image/png')) continue;
        image = nativeImage.createFromBuffer(Buffer.from(await (await item.getType('image/png')).arrayBuffer()));
        break;
      }
    }
  } catch { image = null; }
  if (!image || image.isEmpty()) fail('no_image', 'There is no image on the clipboard. Take a screenshot of the QR code (Win+Shift+S) and try again.');
  return scanImage(image);
}

module.exports = {scanImage, scanFile, scanClipboard, qrTextOfImage, decodeRgba, acceptText, bgraToRgba, QrError, IMAGE_EXT};
