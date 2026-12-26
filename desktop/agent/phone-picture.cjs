'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C2 (gap 7.3): the highlighted screenshot of an approval on the paired phone. The picture is sealed end to end with the device's own pairing secret
// before it leaves this program, so the internet relay (Acira Cloud's realtime channel) and anyone on the Wi-Fi carry bytes they cannot read, and it is bound to
// ONE approval (id + digest): a picture sealed for another step does not open on this card. Only the phone page and this file hold the secret.
//
//   encKey = HMAC(k, "acira-phone-picture/enc/v1")      macKey = HMAC(k, "acira-phone-picture/mac/v1")
//   keystream block i = HMAC(encKey, nonce(16) || u32be(i))        ct = jpeg XOR keystream        (HMAC-SHA256 as a PRF in counter mode)
//   mac = hex HMAC(macKey, "P1|" id "|" digest "|" nonce "|" hex(sha256(ct)))                    (encrypt-then-MAC, id/digest bound)
//
// The phone page cannot use WebCrypto (plain http on the LAN is not a secure context), so this uses only HMAC-SHA256, which @noble/hashes also provides there:
// apps/agent-panel/phone/picture.ts is the byte-identical mirror (tests/vault/phone-picture.test.ts opens one side's output with the other).
// What the picture is, is decided by approval-image.cjs + the recorder: the stored frame (masked / painted by the browser at capture; a sealed "protected" frame of a
// sensitive page never opens here) with the red box drawn on it. This file never sees an unmasked frame and never reads one itself.

const crypto = require('node:crypto');

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const hmacHex = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');
const sha256hex = data => crypto.createHash('sha256').update(data).digest('hex');
const ENC = 'acira-phone-picture/enc/v1';
const MAC = 'acira-phone-picture/mac/v1';
const MAX_BYTES = 160 * 1024; // what one signed message may carry (the relay's message size): a bigger picture is rendered smaller before it is sealed

function keystream(encKey, nonce, length) {
  const out = Buffer.alloc(length);
  const counter = Buffer.alloc(4);
  for (let block = 0, at = 0; at < length; block++, at += 32) {
    counter.writeUInt32BE(block, 0);
    hmac(encKey, Buffer.concat([nonce, counter])).copy(out, at, 0, Math.min(32, length - at));
  }
  return out;
}

const macText = (id, digest, nonceB64, ct) => `P1|${id}|${digest}|${nonceB64}|${sha256hex(ct)}`;

/** seal({key (Buffer, the 32-byte pairing secret), id, digest, jpeg, nonce?}) -> {v:1, nonce, ct, mac} (base64url strings). */
function sealPicture({key, id, digest, jpeg, nonce = crypto.randomBytes(16)}) {
  const plain = Buffer.from(jpeg);
  const encKey = hmac(key, ENC), macKey = hmac(key, MAC);
  const ks = keystream(encKey, nonce, plain.length);
  const ct = Buffer.alloc(plain.length);
  for (let i = 0; i < plain.length; i++) ct[i] = plain[i] ^ ks[i];
  const nonceB64 = nonce.toString('base64url');
  return {v: 1, nonce: nonceB64, ct: ct.toString('base64url'), mac: hmacHex(macKey, macText(id, digest, nonceB64, ct))};
}

/** The inverse (tests and the phone mirror): the jpeg bytes, or null when the seal was made for another id/digest/key or was altered. */
function openPicture({key, id, digest, sealed}) {
  try {
    if (!sealed || sealed.v !== 1 || typeof sealed.nonce !== 'string' || typeof sealed.ct !== 'string' || typeof sealed.mac !== 'string') return null;
    const encKey = hmac(key, ENC), macKey = hmac(key, MAC);
    const ct = Buffer.from(sealed.ct, 'base64url'), nonce = Buffer.from(sealed.nonce, 'base64url');
    if (nonce.length !== 16) return null;
    const want = Buffer.from(hmacHex(macKey, macText(id, digest, sealed.nonce, ct)), 'hex'), got = Buffer.from(String(sealed.mac), 'hex');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    const ks = keystream(encKey, nonce, ct.length);
    const out = Buffer.alloc(ct.length);
    for (let i = 0; i < ct.length; i++) out[i] = ct[i] ^ ks[i];
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

/**
 * What the phone's card may show of the approval's picture, from the request alone (no pixels): 'available' (a recorded frame exists and it is not one the browser withheld or
 * sealed), 'sensitive' (a protected page: the picture stays on this computer), 'withheld' (a saved login or card is on screen), 'none'.
 */
function pictureState(request) {
  if (!request || !Number.isInteger(request.frameSeq)) return request && request.frameNote === 'withheld' ? 'withheld' : 'none';
  if (request.frameNote === 'sensitive') return 'sensitive';
  if (request.frameNote === 'withheld') return 'withheld';
  return 'available';
}

module.exports = {sealPicture, openPicture, pictureState, MAX_BYTES};
