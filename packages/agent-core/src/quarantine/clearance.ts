// SPDX-License-Identifier: AGPL-3.0-only
// One-shot clearances (21 §1.8 item 7). A clearance is bound to the action digest, expires in two minutes,
// dies with the run's Stop epoch (its AbortSignal) and can be consumed exactly once (CAS granted -> consumed).
// The dispatcher consumes it synchronously, right before executing, in the same step as its own re-check.

import { randomUUID } from 'node:crypto'

export const CLEARANCE_TTL_MS = 120_000

export type ClearanceKind = 'engine' | 'user_override'
export type ClearanceFail = 'unknown' | 'consumed' | 'expired' | 'digest_mismatch' | 'run_mismatch' | 'stopped' | 'revoked' | 'trial_mismatch'
export type ClearanceCheck = { ok: true; caseId: string; kind: ClearanceKind; trialId?: string } | { ok: false; code: ClearanceFail }

interface Row {
  id: string
  runId: string
  digest: string
  caseId: string
  kind: ClearanceKind
  state: 'granted' | 'consumed' | 'revoked'
  expiresAt: number
  signal?: AbortSignal
  /** A clearance issued by a quarantine trial is bound to that trial too: only its own held requests can be released with it. */
  trialId?: string
}

export class ClearanceStore {
  private readonly rows = new Map<string, Row>()

  constructor(private readonly ttlMs = CLEARANCE_TTL_MS, private readonly newId: () => string = () => `clr_${randomUUID()}`) {}

  issue(i: { runId: string; digest: string; caseId: string; kind: ClearanceKind; now: number; signal?: AbortSignal; trialId?: string }): string {
    this.sweep(i.now)
    const id = this.newId()
    this.rows.set(id, {
      id, runId: i.runId, digest: i.digest, caseId: i.caseId, kind: i.kind, state: 'granted',
      expiresAt: i.now + this.ttlMs, ...(i.signal ? { signal: i.signal } : {}), ...(i.trialId ? { trialId: i.trialId } : {}),
    })
    return id
  }

  /** Validates without consuming (used for UI state and tests). */
  peek(id: string, i: { runId: string; digest: string; now: number; trialId?: string }): ClearanceCheck {
    const r = this.rows.get(id)
    return r ? this.validate(r, i) : { ok: false, code: 'unknown' }
  }

  /** Atomic check-and-mark: the first caller wins, every later caller sees `consumed`. A trial clearance must be consumed WITH its trialId. */
  consume(id: string, i: { runId: string; digest: string; now: number; trialId?: string }): ClearanceCheck {
    const r = this.rows.get(id)
    if (!r) return { ok: false, code: 'unknown' }
    const check = this.validate(r, i)
    if (!check.ok) return check
    r.state = 'consumed'
    return check
  }

  /** The unconsumed user override ("Allow once anyway") for this exact digest, if one exists. */
  findOverride(runId: string, digest: string, now: number): string | undefined {
    for (const r of this.rows.values()) {
      if (r.kind === 'user_override' && r.runId === runId && r.digest === digest && r.state === 'granted' && r.expiresAt > now && !r.signal?.aborted) return r.id
    }
    return undefined
  }

  /** Stop / run end: every clearance of the run dies. */
  revokeRun(runId: string): number {
    let n = 0
    for (const r of this.rows.values()) {
      if (r.runId === runId && r.state === 'granted') {
        r.state = 'revoked'
        n++
      }
    }
    return n
  }

  size(): number {
    return this.rows.size
  }

  private validate(r: Row, i: { runId: string; digest: string; now: number; trialId?: string }): ClearanceCheck {
    if (r.state === 'consumed') return { ok: false, code: 'consumed' }
    if (r.state === 'revoked') return { ok: false, code: 'revoked' }
    if (r.signal?.aborted) return { ok: false, code: 'stopped' }
    if (i.now >= r.expiresAt) return { ok: false, code: 'expired' }
    if (r.runId !== i.runId) return { ok: false, code: 'run_mismatch' }
    if (r.digest !== i.digest) return { ok: false, code: 'digest_mismatch' }
    // bound to the trial both ways: a trial clearance cannot release another trial's requests, and a pre-click clearance cannot release held ones
    if ((r.trialId ?? '') !== (i.trialId ?? '')) return { ok: false, code: 'trial_mismatch' }
    return { ok: true, caseId: r.caseId, kind: r.kind, ...(r.trialId ? { trialId: r.trialId } : {}) }
  }

  private sweep(now: number): void {
    if (this.rows.size < 256) return
    for (const [id, r] of this.rows) if (r.state !== 'granted' || r.expiresAt <= now) this.rows.delete(id)
  }
}
