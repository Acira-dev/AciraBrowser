// SPDX-License-Identifier: AGPL-3.0-only
// Pending-call registry: a held MCP call that outlived its 50 s window keeps running inside the dispatcher;
// the agent collects the final result with `acira_await_approval`. Keyed by approvalId (or a call id when
// the call is merely slow). Entries belong to one pairing and expire if never collected.

import type { ToolResult } from '../contracts'
import { systemClock, type Clock } from './ports'

export const PENDING_TTL_MS = 15 * 60 * 1000

export interface PendingCall {
  id: string
  pairingId: string
  runId: string
  tool: string
  /** Settles with the dispatcher's final result (or `cancelled` when the run is stopped). Never rejects. */
  promise: Promise<ToolResult>
  createdAt: number
}

export class PendingRegistry {
  private readonly entries = new Map<string, PendingCall>()

  constructor(private readonly clock: Clock = systemClock) {}

  register(entry: Omit<PendingCall, 'createdAt'>): void {
    this.sweep()
    this.entries.set(entry.id, { ...entry, createdAt: this.clock.now() })
  }

  /** Only the owning pairing can see or collect an entry. */
  get(id: string, pairingId: string): PendingCall | undefined {
    const e = this.entries.get(id)
    return e && e.pairingId === pairingId ? e : undefined
  }

  /** Remove after the final result was handed to the agent. */
  take(id: string): void {
    this.entries.delete(id)
  }

  forPairing(pairingId: string): PendingCall[] {
    return [...this.entries.values()].filter((e) => e.pairingId === pairingId)
  }

  dropRun(runId: string): void {
    for (const [id, e] of this.entries) if (e.runId === runId) this.entries.delete(id)
  }

  private sweep(): void {
    const now = this.clock.now()
    for (const [id, e] of this.entries) if (now - e.createdAt > PENDING_TTL_MS) this.entries.delete(id)
  }
}
