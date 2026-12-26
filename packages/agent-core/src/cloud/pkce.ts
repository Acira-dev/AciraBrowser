// SPDX-License-Identifier: AGPL-3.0-only
// PKCE (RFC 7636) for the system-browser sign-in. Only Web Crypto: works in Electron main, Node and tests.

function base64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export interface PkcePair {
  verifier: string
  challenge: string
  method: 's256'
}

export function pkceRandomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)))
}

export async function pkceChallengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

/** A fresh verifier (43+ chars, 256 bits of entropy) and its S256 challenge. Never reused across attempts. */
export async function createPkcePair(): Promise<PkcePair> {
  const verifier = pkceRandomToken(48)
  return { verifier, challenge: await pkceChallengeFor(verifier), method: 's256' }
}
