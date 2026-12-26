// SPDX-License-Identifier: AGPL-3.0-only
// Append-only event ledger (F30/F31). Every RunEvent is persisted via the Store and pushed to the panel through
// emit(). The Receipt is computed from events only, so the "no passwords or card numbers sent to the AI, nothing
// sent without your OK" line is a function of what was recorded, never of what the model said.
// Delivery-state idea (not_sent | done | unknown) from BrowserOS neo operation_guard.rs (ideas only).

import { evidenceOf, evidenceOfTimeline, evidenceWithLoadFailure, refusedSites } from './evidence'
import { timelineOf } from './step-verdicts'
import type { ApprovalChoice, ProfileRef, Receipt, RunEvent, StepEvent, Store } from '../contracts'
import { buildLeaves, type RunLeaks, sentWithoutOk } from './leaks'
import type { InflightOp, Run } from './run'

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type RunEventPayload = DistributiveOmit<RunEvent, 'runId' | 'chatId' | 'seq' | 'at'>

const GRANTED_CHOICES: ReadonlySet<string> = new Set<ApprovalChoice>(['allow_once', 'allow_task', 'always_site', 'edit', 'repeat_once'])

/** VAULT2: a copy of `value` with every string leaf passed through `fn`; the same object when nothing changed. Long strings (images) are left alone. */
export function scrubDeep<T>(value: T, fn: (text: string) => string, depth = 0): T {
  if (typeof value === 'string') return (value.length > 50_000 ? value : (fn(value) as unknown)) as T
  if (depth > 12 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    let changed = false
    const out = value.map((v) => {
      const n = scrubDeep(v, fn, depth + 1)
      if (n !== v) changed = true
      return n
    })
    return (changed ? out : value) as unknown as T
  }
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const n = scrubDeep(v, fn, depth + 1)
    if (n !== v) changed = true
    out[k] = n
  }
  return (changed ? out : value) as T
}

export class Ledger {
  /** Called when the set of in-flight ops of a run changes (the run manager persists the run row). */
  onOpsChange?: (run: Run) => void
  /** VAULT2: hides what the vault typed in every event before it is stored or shown (a page can copy a filled value into a button's name, a title, a label). */
  sanitizer?: { active(): boolean; scrub(text: string): string }

  constructor(
    private readonly store: Store,
    private readonly push: (event: RunEvent) => void,
    private readonly now: () => number,
    private readonly onError?: (where: string, error: unknown) => void,
  ) {}

  /** Stamp, persist and publish one event. Persist failures are reported but never thrown. */
  emit(run: Run, payload: RunEventPayload): RunEvent {
    if (this.sanitizer?.active()) payload = scrubDeep(payload, (t) => this.sanitizer!.scrub(t))
    const event = { ...payload, runId: run.id, chatId: run.chatId, seq: ++run.seq, at: this.now() } as RunEvent
    try {
      this.store.appendEvent(event)
    } catch (error) {
      this.onError?.('ledger.append', error)
    }
    try {
      this.push(event)
    } catch (error) {
      this.onError?.('ledger.push', error)
    }
    return event
  }

  /**
   * Registers an op as sent. Fail-closed: returns false when the ledger cannot record it, and the dispatcher
   * then refuses to run the tool (an unauditable write is a write that must not happen).
   * Synchronous on purpose: it sits between the final Stop check and tool.run() with no await.
   */
  markSent(run: Run, op: InflightOp): boolean {
    try {
      run.inflight.set(op.opId, op)
      if (op.effect === 'write') run.writesStarted += 1
      // UX3 a2: a write sent on a tab may have changed it (a cart, a form): moving to an address and tab bookkeeping are the two writes that change nothing on the page
      if (op.effect === 'write' && op.tabId && op.tool !== 'navigate' && op.tool !== 'tabs') run.changedTabs?.add(op.tabId)
      this.onOpsChange?.(run)
      return true
    } catch (error) {
      run.inflight.delete(op.opId)
      this.onError?.('ledger.markSent', error)
      return false
    }
  }

  /**
   * Quarantine trial (WP-C): the op registered by markSent with `trial.state 'armed'` (click ran under a full egress hold) is about
   * to have its held requests released. Synchronous and fail-closed like markSent: false => the trial must drop, never release.
   * `revert` puts it back to 'armed' when the host refused the release in the same turn (Stop won the CAS).
   */
  markTrialReleased(run: Run, opId: string, revert = false): boolean {
    const op = run.inflight.get(opId)
    if (!op?.trial) return false
    const from = revert ? 'released' : 'armed'
    if (op.trial.state !== from) return false
    const previous = op.trial
    try {
      op.trial = { ...previous, state: revert ? 'armed' : 'released' }
      this.onOpsChange?.(run)
      return true
    } catch (error) {
      op.trial = previous
      this.onError?.('ledger.markTrialReleased', error)
      return false
    }
  }

  markSettled(run: Run, opId: string): void {
    if (run.inflight.delete(opId)) this.onOpsChange?.(run)
  }

  events(runId: string): RunEvent[] {
    return this.store.events(runId)
  }

  /** SEC-REAL-1 r2: what the run actually did so far (pages read, actions, steps not done), from its own events. */
  evidence(runId: string): import('../contracts').Evidence {
    return evidenceOf(this.store.events(runId))
  }
  receipt(runId: string, extra?: ReceiptExtra): Receipt {
    return computeReceipt(this.store.events(runId), extra)
  }
}

/** What a receipt needs besides the events: the run's live counters and the model that served it. */
export interface ReceiptExtra {
  leaks?: RunLeaks
  model?: { provider?: string; local?: boolean | null }
  /** P1: the engine's check of the answer (runtime/answer-inspector.ts), computed by the run manager from the final text. */
  answerCheck?: import('../contracts').AnswerCheck
}

/** Pure: Receipt from a run's events (and, for the model-side numbers, the run's counters). Nothing here is a constant. */
export function computeReceipt(events: ReadonlyArray<RunEvent>, extra: ReceiptExtra = {}): Receipt {
  let steps = 0
  let approvals = 0
  let blocked = 0
  let autoCleared = 0
  let asked = 0
  let unknownOutcomes = 0
  let trackersDropped = 0
  const trackerHosts = new Set<string>()
  const stepEvents: StepEvent[] = []
  const profiles = new Map<string, ProfileRef>()
  let first: number | undefined
  let last: number | undefined

  for (const e of events) {
    first = first === undefined ? e.at : Math.min(first, e.at)
    last = last === undefined ? e.at : Math.max(last, e.at)
    switch (e.type) {
      case 'step': {
        const s = e.step
        stepEvents.push(s)
        if (s.delivery !== 'not_sent') steps += 1
        if (s.delivery === 'unknown') unknownOutcomes += 1
        if (s.verdict === 'block') blocked += 1
        if (s.profile && s.delivery !== 'not_sent') profiles.set(s.profile.profileId, s.profile)
        break
      }
      case 'approval.requested':
        asked += 1
        break
      case 'approval.resolved':
        if (GRANTED_CHOICES.has(e.choice)) approvals += 1
        break
      case 'quarantine.decided':
        // A quarantine block also writes a blocked step, so only clears are counted here.
        if (e.summary.decision.outcome === 'allow') autoCleared += 1
        // R20 (WP-D): ad / tracker requests and telemetry beacons a trial dropped (never sent)
        for (const host of e.summary.trackersDropped ?? []) {
          trackersDropped += 1
          trackerHosts.add(host)
        }
        break
      default:
        break
    }
  }

  const leaves = buildLeaves(events, extra.leaks, extra.model)
  const evidence = evidenceWithLoadFailure(evidenceOfTimeline(timelineOf(events), refusedSites(events)), events)
  return {
    durationMs: first !== undefined && last !== undefined ? last - first : 0,
    steps,
    approvals,
    blocked,
    autoCleared,
    asked,
    profilesUsed: [...profiles.values()],
    secretsToAi: leaves.secrets.toModel,
    sentWithoutOk: sentWithoutOk(stepEvents),
    unknownOutcomes,
    secretsMasked: leaves.secrets.masked,
    leaves,
    ...(evidence.pages.length || evidence.actions || evidence.notDone ? { evidence } : {}),
    ...(extra.answerCheck ? { answerCheck: extra.answerCheck } : {}),
    ...(trackersDropped > 0 ? { trackersDropped: { count: trackersDropped, hosts: [...trackerHosts].slice(0, 12) } } : {}),
  }
}
