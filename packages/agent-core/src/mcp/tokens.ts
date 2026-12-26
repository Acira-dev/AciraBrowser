// SPDX-License-Identifier: AGPL-3.0-only
// Bearer tokens for external MCP agents: 32 random bytes (base64url), stored only as a SHA-256 digest,
// compared with timingSafeEqual over digests (never over the secret). Idea after neo `host_auth.rs`.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export function generateToken(): string {
  return randomBytes(32).toString('base64url')
}

/** SHA-256 digest as hex. This is the only form that is persisted. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function digestBytes(hex: string): Buffer {
  return Buffer.from(hex, 'hex')
}

/**
 * Finds the entry whose stored digest matches `presented`. Compares digest-to-digest in constant time and
 * visits every entry (no early exit) so timing does not reveal which pairing matched.
 */
export function matchToken<T extends { tokenHash: string }>(presented: string, entries: readonly T[]): T | undefined {
  const want = digestBytes(hashToken(presented))
  let found: T | undefined
  for (const e of entries) {
    const have = digestBytes(e.tokenHash)
    if (have.length === want.length && timingSafeEqual(have, want) && !found) found = e
  }
  return found
}

/** Never log a token. Use this when a value that might contain one must be mentioned. */
export function maskToken(token: string): string {
  return token.length <= 8 ? '********' : `${token.slice(0, 4)}...${token.slice(-2)}`
}
