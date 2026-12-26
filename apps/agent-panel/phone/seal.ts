// SPDX-License-Identifier: AGPL-3.0-only
// PHONE1: end-to-end encryption of the relay messages (message version 2). Mirrors seal()/open() in desktop/agent/phone-relay.cjs.
//   key   HKDF-SHA-256(ikm = pairing secret k, salt = empty, info = "acira-phone-relay/v2/enc") -> 32 bytes, used only for AES-256-GCM.
//         (the MAC key of the LAN transport, and of the signed messages inside the box, is still k itself.)
//   box   a fresh random 96-bit nonce per message (crypto.getRandomValues, never a counter), associated data
//         "acira-phone-relay/v2|<channel>|<from>|<device>|<kind>".
// AES-GCM comes from Web Crypto (crypto.subtle), which browsers only offer on a SECURE context (https or localhost). The https page Acira Cloud
// hosts is one. A page served by the PC over plain http://<lan-ip> is not: there the relay is refused (RelayInsecureError) instead of falling
// back to unencrypted messages; the LAN transport keeps working there.

import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import { base64urlToBytes, bytesToBase64url, relayChannelName } from './sign'

export const ENC_INFO = 'acira-phone-relay/v2/enc'
export const PROTOCOL = 2

export class RelayInsecureError extends Error {
  constructor() {
    super('relay_insecure')
  }
}

export type Kind = 'req' | 'res' | 'evt'
export interface Envelope {
  v: 2
  from: 'phone' | 'host'
  device: string
  kind: Kind
  n: string
  c: string
}

export function encKeyBytes(key: Uint8Array): Uint8Array {
  return hkdf(sha256, key, new Uint8Array(0), utf8ToBytes(ENC_INFO), 32)
}

export function aadFor(key: Uint8Array, from: string, device: string, kind: string): Uint8Array {
  return utf8ToBytes(`acira-phone-relay/v2|${relayChannelName(key)}|${from}|${device}|${kind}`)
}

const subtle = (): SubtleCrypto => {
  const s = globalThis.crypto?.subtle
  if (!s) throw new RelayInsecureError()
  return s
}
const asBuf = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer

export function relaySecure(): boolean {
  return Boolean(globalThis.crypto?.subtle)
}

// Bucket sizes (bytes of padded plaintext) per kind. Mirrors BUCKETS in desktop/agent/phone-relay.cjs: the box never shows the length of the message.
export const BUCKETS: Record<Kind, number[]> = { req: [1024, 4096, 16384], res: [1024, 4096, 16384, 65536], evt: [1024, 4096, 16384, 65536] }
export function bucketFor(kind: Kind, need: number): number {
  const list = BUCKETS[kind]
  for (const size of list) if (need <= size) return size
  const last = list[list.length - 1]!
  return Math.ceil(need / last) * last
}
function validBucket(kind: Kind, total: number): boolean {
  const list = BUCKETS[kind]
  const last = list[list.length - 1]!
  return list.includes(total) || (total > last && total % last === 0)
}
function pad(kind: Kind, json: string): Uint8Array {
  const body = utf8ToBytes(json)
  const out = new Uint8Array(bucketFor(kind, body.length + 4))
  new DataView(out.buffer).setUint32(0, body.length)
  out.set(body, 4)
  return out
}
function unpad(kind: Kind, plain: Uint8Array): string | null {
  if (!validBucket(kind, plain.length)) return null
  const n = new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(0)
  if (n > plain.length - 4) return null
  for (let i = 4 + n; i < plain.length; i++) if (plain[i] !== 0) return null
  return new TextDecoder().decode(plain.subarray(4, 4 + n))
}

export async function sealMessage(key: Uint8Array, from: 'phone' | 'host', device: string, kind: Kind, inner: unknown): Promise<Envelope> {
  const s = subtle()
  const nonce = new Uint8Array(12)
  crypto.getRandomValues(nonce)
  const k = await s.importKey('raw', asBuf(encKeyBytes(key)), 'AES-GCM', false, ['encrypt'])
  const box = await s.encrypt({ name: 'AES-GCM', iv: asBuf(nonce), additionalData: asBuf(aadFor(key, from, device, kind)), tagLength: 128 }, k, asBuf(pad(kind, JSON.stringify(inner))))
  return { v: 2, from, device, kind, n: bytesToBase64url(nonce), c: bytesToBase64url(new Uint8Array(box)) }
}

/** The plaintext message, or null (wrong key, tampered box or associated data, wrong shape, no secure context). */
export async function openMessage(key: Uint8Array, e: any, expectFrom: 'phone' | 'host', device: string): Promise<any | null> {
  try {
    if (!e || typeof e !== 'object' || e.v !== PROTOCOL || e.from !== expectFrom || e.device !== device) return null
    if (e.kind !== 'req' && e.kind !== 'res' && e.kind !== 'evt') return null
    if (typeof e.n !== 'string' || typeof e.c !== 'string' || e.c.length > 140000) return null
    const nonce = base64urlToBytes(e.n)
    const c = base64urlToBytes(e.c)
    if (nonce.length !== 12 || c.length < 17) return null
    const k = await subtle().importKey('raw', asBuf(encKeyBytes(key)), 'AES-GCM', false, ['decrypt'])
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: asBuf(nonce), additionalData: asBuf(aadFor(key, e.from, e.device, e.kind)), tagLength: 128 }, k, asBuf(c))
    const text = unpad(e.kind, new Uint8Array(plain))
    if (text === null) return null
    const inner = JSON.parse(text)
    return inner && typeof inner === 'object' ? inner : null
  } catch {
    return null
  }
}
