// SPDX-License-Identifier: AGPL-3.0-only
// Request signing for the phone page. The page is served over plain http://<lan-ip>, which is NOT a secure context: crypto.subtle does not
// exist there, so the HMAC comes from the bundled @noble/hashes (MIT). Must stay byte-identical with desktop/agent/phone-server.cjs:
//   mac = hex( HMAC-SHA256( k, METHOD "|" path "|" ts "|" nonce "|" hex(sha256(body)) ) )
// k is the 32-byte pairing secret from the QR code fragment. crypto.getRandomValues is available on insecure origins and is used for nonces.

import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

export interface SignedHeaders {
  'x-acira-device': string
  'x-acira-ts': string
  'x-acira-nonce': string
  'x-acira-mac': string
}

export function base64urlToBytes(value: string): Uint8Array {
  const pad = '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + pad)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export function bytesToBase64url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function signingString(method: string, path: string, ts: string, nonce: string, body: string): string {
  return `${method.toUpperCase()}|${path}|${ts}|${nonce}|${bytesToHex(sha256(utf8ToBytes(body)))}`
}

export function hmacHex(key: Uint8Array, message: string): string {
  return bytesToHex(hmac(sha256, key, utf8ToBytes(message)))
}

// ---------------------------------------------------------------------------------------------
// Internet relay (Acira Cloud, Supabase Realtime broadcast): the same signed requests, plus signed answers from the PC
// ---------------------------------------------------------------------------------------------

/** Channel both ends derive from the pairing secret; the relay never sees the secret. Mirrors phone-relay.cjs channelNameFor. */
export function relayChannelName(key: Uint8Array): string {
  return `acira-phone-${hmacHex(key, 'acira-phone-relay-channel/v1').slice(0, 40)}`
}

export interface HostParts {
  device: string
  kind: 'res' | 'evt'
  /** Request id for a response, event name for an event. */
  ref: string
  status?: number | string
  seq: string
  ts: string
  payload: string
}

/** What the PC signs for every message it sends to a phone. Mirrors phone-relay.cjs hostSigningString. */
export function hostSigningString(p: HostParts): string {
  return `H|${p.device}|${p.kind}|${p.ref}|${p.status ?? ''}|${p.seq}|${p.ts}|${bytesToHex(sha256(utf8ToBytes(p.payload)))}`
}

export function hostMac(key: Uint8Array, p: HostParts): string {
  return hmacHex(key, hostSigningString(p))
}

/** Constant-time comparison of two hex strings of equal length. */
export function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[0-9a-f]+$/.test(a) || !/^[0-9a-f]+$/.test(b)) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export interface SignOptions {
  key: Uint8Array
  deviceId: string
  method: string
  path: string
  body?: string
  now?: number
  /** Nonce source; defaults to 16 random bytes from crypto.getRandomValues. */
  nonce?: string
}

function randomNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return bytesToBase64url(bytes)
}

export function signRequest(opts: SignOptions): SignedHeaders {
  const ts = String(opts.now ?? Date.now())
  const nonce = opts.nonce ?? randomNonce()
  const body = opts.body ?? ''
  return {
    'x-acira-device': opts.deviceId,
    'x-acira-ts': ts,
    'x-acira-nonce': nonce,
    'x-acira-mac': hmacHex(opts.key, signingString(opts.method, opts.path, ts, nonce, body)),
  }
}
