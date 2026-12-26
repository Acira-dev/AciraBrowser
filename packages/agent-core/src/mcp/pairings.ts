// SPDX-License-Identifier: AGPL-3.0-only
// Pairings: one record per external client configuration (token id). Table `mcp_pairings`.
// The row carries the token's SHA-256 digest; every other surface (IPC, events, logs) gets the sanitized
// `McpPairing` without it.

import { randomUUID } from 'node:crypto'
import type { McpPairing, Store } from '../contracts'
import { systemClock, type Clock } from './ports'
import { generateToken, hashToken, matchToken } from './tokens'

export interface McpPairingRow extends McpPairing {
  tokenHash: string
}

const TOUCH_EVERY_MS = 30_000

function sanitize(row: McpPairingRow): McpPairing {
  const { tokenHash: _omit, ...rest } = row
  return rest
}

export class PairingStore {
  private readonly lastTouch = new Map<string, number>()

  constructor(
    private readonly store: Store,
    private readonly clock: Clock = systemClock,
  ) {}

  private rows(): McpPairingRow[] {
    return this.store.repo<McpPairingRow>('mcp_pairings').list()
  }

  /** Creates a pairing and returns the token ONCE. Only its digest is stored. */
  create(client: string, opts: { hosted?: boolean } = {}): { pairing: McpPairing; token: string } {
    const token = generateToken()
    const row: McpPairingRow = {
      id: `pair_${randomUUID()}`,
      client: client.trim().slice(0, 64) || 'Other',
      createdAt: this.clock.now(),
      tokenHash: hashToken(token),
      ...(opts.hosted ? { hosted: true } : {}),
    }
    this.store.repo<McpPairingRow>('mcp_pairings').put(row)
    return { pairing: sanitize(row), token }
  }

  /** New token for the same pairing; the old one stops working immediately. */
  rotate(id: string): { pairing: McpPairing; token: string } | undefined {
    const repo = this.store.repo<McpPairingRow>('mcp_pairings')
    const row = repo.get(id)
    if (!row || row.revokedAt) return undefined
    const token = generateToken()
    const next: McpPairingRow = { ...row, tokenHash: hashToken(token) }
    repo.put(next)
    return { pairing: sanitize(next), token }
  }

  revoke(id: string): boolean {
    const repo = this.store.repo<McpPairingRow>('mcp_pairings')
    const row = repo.get(id)
    if (!row || row.revokedAt) return false
    repo.put({ ...row, revokedAt: this.clock.now() })
    return true
  }

  /** The active pairing the presented bearer token belongs to. Revoked pairings never authenticate. */
  authenticate(presented: string): McpPairing | undefined {
    const active = this.rows().filter((r) => !r.revokedAt)
    const hit = matchToken(presented, active)
    if (!hit) return undefined
    const now = this.clock.now()
    if (now - (this.lastTouch.get(hit.id) ?? 0) >= TOUCH_EVERY_MS) {
      this.lastTouch.set(hit.id, now)
      const next = { ...hit, lastUsedAt: now }
      this.store.repo<McpPairingRow>('mcp_pairings').put(next)
      return sanitize(next)
    }
    return sanitize(hit)
  }

  /** Does this token authenticate an active pairing? No side effects (used by the Connect rescan). */
  peek(presented: string): boolean {
    return matchToken(presented, this.rows().filter((r) => !r.revokedAt)) !== undefined
  }

  get(id: string): McpPairing | undefined {
    const row = this.store.repo<McpPairingRow>('mcp_pairings').get(id)
    return row ? sanitize(row) : undefined
  }

  list(): McpPairing[] {
    return this.rows().map(sanitize)
  }

  /** Most recent active pairing for a client label (used by one-click Connect to rotate instead of piling up). */
  activeForClient(client: string): McpPairing | undefined {
    const mine = this.rows()
      // Q-SEC (security board #8a): a pairing of a HOSTED coding-agent task is never the person's own connection, whatever its label
      .filter((r) => !r.revokedAt && !r.hosted && r.client === client)
      .sort((a, b) => b.createdAt - a.createdAt)
    return mine[0] ? sanitize(mine[0]) : undefined
  }
}
