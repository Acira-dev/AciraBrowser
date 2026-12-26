// SPDX-License-Identifier: AGPL-3.0-only
// The phone's end of the approval picture (W-GAPS-C2, gap 7.3). The PC seals the highlighted screenshot with this device's pairing secret and binds it to ONE approval
// (id + digest); the relay and the Wi-Fi carry bytes they cannot read, and a picture sealed for another step does not open on this card.
// Must stay byte-identical with desktop/agent/phone-picture.cjs (HMAC-SHA256 only: this page is plain http on the LAN, so there is no WebCrypto):
//   encKey = HMAC(k, "acira-phone-picture/enc/v1")   macKey = HMAC(k, "acira-phone-picture/mac/v1")
//   keystream block i = HMAC(encKey, nonce(16) || u32be(i))   ct = jpeg XOR keystream
//   mac = hex HMAC(macKey, "P1|" id "|" digest "|" nonce "|" hex(sha256(ct)))

import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { base64urlToBytes, safeEqualHex } from './sign'

export interface SealedPicture {
  v: 1
  nonce: string
  ct: string
  mac: string
}

const ENC = 'acira-phone-picture/enc/v1'
const MAC = 'acira-phone-picture/mac/v1'

function keystream(encKey: Uint8Array, nonce: Uint8Array, length: number): Uint8Array {
  const out = new Uint8Array(length)
  const counter = new Uint8Array(4)
  const view = new DataView(counter.buffer)
  for (let block = 0, at = 0; at < length; block++, at += 32) {
    view.setUint32(0, block, false)
    out.set(hmac(sha256, encKey, concatBytes(nonce, counter)).subarray(0, Math.min(32, length - at)), at)
  }
  return out
}

/** The jpeg bytes, or null when the seal was made for another approval (id/digest) or another key, or was altered on the way. */
export function openPicture(key: Uint8Array, id: string, digest: string, sealed: unknown): Uint8Array | null {
  try {
    const s = sealed as Partial<SealedPicture> | null
    if (!s || s.v !== 1 || typeof s.nonce !== 'string' || typeof s.ct !== 'string' || typeof s.mac !== 'string') return null
    const nonce = base64urlToBytes(s.nonce)
    if (nonce.length !== 16) return null
    const ct = base64urlToBytes(s.ct)
    const macKey = hmac(sha256, key, utf8ToBytes(MAC))
    const want = bytesToHex(hmac(sha256, macKey, utf8ToBytes(`P1|${id}|${digest}|${s.nonce}|${bytesToHex(sha256(ct))}`)))
    if (!safeEqualHex(s.mac, want)) return null
    const ks = keystream(hmac(sha256, key, utf8ToBytes(ENC)), nonce, ct.length)
    const out = new Uint8Array(ct.length)
    for (let i = 0; i < ct.length; i++) out[i] = ct[i]! ^ ks[i]!
    return out
  } catch {
    return null
  }
}

/** A data: URL for an <img> (the page's CSP allows img-src 'self' data:). */
export function pictureDataUrl(jpeg: Uint8Array, mime = 'image/jpeg'): string {
  let binary = ''
  for (let i = 0; i < jpeg.length; i += 0x2000) binary += String.fromCharCode(...jpeg.subarray(i, i + 0x2000))
  return `data:${/^image\/(jpeg|png)$/.test(mime) ? mime : 'image/jpeg'};base64,${btoa(binary)}`
}
