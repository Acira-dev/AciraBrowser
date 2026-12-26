// SPDX-License-Identifier: AGPL-3.0-only
// WP-C: the quarantine TrialRunner (.scratch/reports/Bulletproof quarantine trial design.md, "Release once, drop cleanly,
// and let Stop win every race").
//
// An unidentified click (`unknown_action` the ONLY trigger) is run on the user's real page while the shell HOLDS every
// HTTP(S)/WS-handshake request it causes (TrialHost, RequestPipeline participant; never CDP Fetch). The deterministic engine
// then decides on typed facts (QuarantineTrialApi.resolveTrial). "Approval before execution" becomes "approval before
// RELEASE": the epoch check, the approval/clearance CAS, the ledger mark and the host's release() all happen in ONE synchronous
// JavaScript turn, so Stop (also synchronous: epoch bump + host.trial.abortRun) can never interleave with a release.
//
//   arm (begin) -> indicator 'checking' -> SYNC check + ledger(trial armed) + tool.run (the click) -> settle -> facts
//     -> resolveTrial -> allow : SYNC canExecute + consumeClearance + ledger(released) + handle.release(envelope)  => done
//                     -> ask   : extendHold, ask the human while held; approve => same SYNC release of the ORIGINAL requests
//                                (no re-click). Hold expired before the answer => re-trial once, auto-release ONLY on an
//                                exact envelope match; deny/expire/cancel => drop
//                     -> block : drop => not_sent (+needsSnapshot) | unknown
//
// Delivery (report outcome table): infeasible -> fallback (existing quarantine path, never auto-allow); armed but the click was
// never dispatched -> not_sent; dropped with every held request cancelled, revert exact/none_needed and full coverage ->
// not_sent + needsSnapshot (the DOM changed locally, nothing left the machine); released -> done (and ONLY then); anything
// else (partial revert, coverage gap, detach, drop not finished in time) -> unknown.

import { QC } from './q-codes' // SRV3 item B
import type {
  ActionFacts,
  BrowserHost,
  Delivery,
  DFacts,
  ProfileRef,
  QTrialDecision,
  QuarantineContext,
  ReleaseEnvelope,
  ReleaseEnvelopeRequest,
  TabId,
  ToolErr,
  ToolResult,
  TrialDropResult,
  TrialFacts,
  TrialHandle,
  TrialHost,
  TrialRawFacts,
  Trigger,
  Verdict,
} from '../contracts'
import type { Ledger } from '../runtime/ledger'
import type { Run } from '../runtime/run'
import type { GateQuarantine } from '../runtime/types'
import { canonicalJson, clip, etldPlusOne, sha256Hex, withTimeout } from '../runtime/util'
import { knownFiles } from '../runtime/known-files' // KNOWN1
import { withoutWedgeGaps } from '../runtime/page-choice-nav' // SORT1
import { delegatedChannelGap } from './open-channels'
import { delegatedTrialCase } from './acira-rules' // CUT2B: through the one door (a cut build: false, no delegated trial)

export interface TrialConfig {
  enabled: boolean
  /** Observation window (report: unmeasured starting values for E17 to tune). */
  window: { quietMs: number; minMs: number; capMs: number }
  /** begin() must arm within this, or the trial is abandoned before the click (fallback to the existing path). */
  armTimeoutMs: number
  facts: { timeoutMs: number }
  /** resolveTrial bound (investigators may run for A8); a timeout is an Ask, never an allow. */
  decideTimeoutMs: number
  /** Hold kept while the human is asked (well under the 120 s clearance TTL). */
  askHoldMs: number
  /** How long the runner waits for a drop (storage revert) before reporting 'unknown' (under stopSettleMs 1500). */
  dropWaitMs: number
  /** Hold TTL passed to begin() (the host drops on its own after it). */
  holdTtlMs: number
  /**
   * tool.run() bounds. waitMs: how long the runner waits for the click tool before checking whether a held navigation explains
   * the wait (its CDP calls hang during a held main-frame navigation); maxMs: hard cap without a held navigation;
   * afterReleaseMs: how long the released tool may take to report its result before a generic "done" is returned.
   */
  tool: { waitMs: number; maxMs: number; afterReleaseMs: number }
}

export const DEFAULT_TRIAL_CONFIG: TrialConfig = {
  enabled: true,
  window: { quietMs: 500, minMs: 800, capMs: 3000 },
  armTimeoutMs: 3000,
  facts: { timeoutMs: 3000 },
  decideTimeoutMs: 30_000,
  askHoldMs: 90_000,
  dropWaitMs: 1200,
  holdTtlMs: 45_000,
  tool: { waitMs: 2500, maxMs: 15_000, afterReleaseMs: 10_000 },
}

/** Page interactions a trial can wrap (the effect comes from page script / the form, inside the tab's request pipeline). */
export const TRIAL_KINDS: ReadonlySet<string> = new Set(['click', 'press', 'select', 'check', 'uncheck', 'type', 'fill', 'drag'])

type EligibleInput = { run: Run; facts: ActionFacts; verdict: Verdict; triggers: readonly Trigger[]; dfacts: DFacts; digest: string; qctx: QuarantineContext }

export interface TrialRunnerDeps {
  host: Pick<BrowserHost, 'setWorkingIndicator'> & { trial?: TrialHost }
  quarantine: Pick<GateQuarantine, 'resolveTrial' | 'prepass' | 'prepassVia' | 'consumeClearance' | 'trackerRequestIds'> // CUT3: prepassVia
  ledger: Pick<Ledger, 'markTrialReleased' | 'emit'>
  now(): number
  onError?(where: string, error: unknown): void
  config?: Partial<TrialConfig>
  newTrialId?(): string
}

export type TrialAskOutcome =
  | { granted: true; approvalId: string; via: 'panel' | 'phone' }
  | { granted: false; result: ToolResult; decidedBy?: 'user' | 'phone' }

export interface TrialRunInput {
  run: Run
  epoch: number
  tabId: TabId
  digest: string
  workerId: string
  call: { tool: string; args: unknown }
  dfacts: DFacts
  qctx: QuarantineContext
  /** The dispatch-level signal (call + run abort): abort drops the trial (the host also listens to it). */
  signal: AbortSignal
  profile?: ProfileRef
  /**
   * SYNCHRONOUS final check + ledger op (`trial: { trialId, state: 'armed' }`) + tool.run() start, no await in between.
   * Called once per click (a re-trial clicks again). `refused` = the check failed and nothing was started.
   */
  start(t: { trialId: string }): { opId: string; promise: Promise<ToolResult> } | { refused: ToolResult }
  /** Ask the human while the trial holds (the dispatcher's case-bound askHuman). */
  ask(d: QTrialDecision, raw: TrialRawFacts, t: { trialId: string; holdUntil?: number }): Promise<TrialAskOutcome>
  /** SYNC one-shot approval CAS (approvals.consume). */
  consumeApproval(approvalId: string): boolean
  /** R101 SEC3: the engine refused the held requests of an ordinary step (E1b): count it (caps, Careful) and give the model's message; absent = the generic refusal text. */
  onRefusal?(q: QTrialDecision): string

  invalidateApproval?(approvalId: string): void
  /** Before a re-trial click: the target must still resolve to the approved digest. */
  recheckDigest?(): Promise<boolean>
  /**
   * SYNCHRONOUS, inside the release turn right before handle.release() (after the ledger mark): record a state-changing release in
   * S2's persistent effect journal. false (or a throw) => nothing is released, the trial drops (an unrecorded effect must not happen).
   */
  beforeRelease?(x: { trialId: string; envelope: ReleaseEnvelope; decision?: QTrialDecision }): boolean
  /** R101 W-EFFECTS: an input action (typing, choosing, a key, a drag) run under the hold by the effect guard instead of an unknown-click trial. */
  guard?: TrialGuard
}

/** R101 W-EFFECTS: the effect guard's hooks into a held run (runtime/effect-guard.ts). */
export interface TrialGuard {
  /** Short settle window: an input action that sends nothing must not cost more than ~250 ms. */
  window: TrialConfig['window']
  /**
   * The decision on what was held, made by the dispatcher from the deterministic judgement + the person's plan row of the class the step turned out to be.
   * `byPolicy`: an allow by the person's rules (or "nothing left") needs no quarantine clearance.
   */
  decide(raw: TrialRawFacts, t: { trialId: string }): Promise<QTrialDecision & { byPolicy?: boolean }>
  /** While the input runs: does what is held so far include a write (then the input is halted: no more characters on top of a submit)? */
  writeHeld?(raw: TrialRawFacts): boolean
  /** Stops the input mid-way (the tool's own abort, not the trial's: the hold stays). */
  halt?(): void
  /** After a drop: put the fields the action changed back as they were (DOM values; storage is the host's revert). true = restored. */
  restore?(): Promise<boolean>
}

export type TrialStepVerdict = 'quarantine' | 'ask' | 'block'

export type TrialOutcome =
  | { kind: 'fallback'; reason: string }
  | {
      kind: 'result'
      result: ToolResult
      trialId: string
      /** The click was dispatched at least once under the hold. */
      started: boolean
      released: boolean
      decision?: QTrialDecision
      decidedBy?: 'quarantine_engine' | 'user' | 'phone' | 'stop'
      stepVerdict?: TrialStepVerdict
      ruleIds: string[]
    }

/**
 * `lowersAsk`: Q-SEC, the base Ask is the delegated-profile state-change label (triggers.ts delegatedTrialCase): like an `unknown`-only Ask, the
 * trial's engine decision (release / ask while held / drop) replaces the pre-click question.
 */
export type TrialEligibility = { ok: true; lowersAsk?: boolean } | { ok: false; reason: string }

const TIMEOUT = Symbol('timeout')
const FAILED = Symbol('failed')

function err(code: string, message: string, delivery: Delivery, retryable = false): ToolErr {
  return { ok: false, delivery, code: code as ToolErr['code'], message, retryable }
}

/** The request list a decision covers, canonical and hashed (exact-match key for a re-trial after the hold expired). */
export function envelopeOf(raw: TrialRawFacts, digest: string, trialId: string, exclude?: ReadonlySet<string>): ReleaseEnvelope {
  // `exclude` = ad / tracker requests the quarantine decision DROPS (R20, WP-D): they are left out, so the host cancels them instead of releasing them.
  const requests: ReleaseEnvelopeRequest[] = raw.requests
    .filter((r) => r.state === 'held' && !exclude?.has(String(r.id)))
    .map((r) => ({ method: r.method.toUpperCase(), url: r.url, resourceType: r.resourceType, ...(r.body ? { bodySha256: r.body.sha256 } : {}) }))
    .sort((a, b) => (a.method + a.url + (a.bodySha256 ?? '')).localeCompare(b.method + b.url + (b.bodySha256 ?? '')))
  const destSites = [...new Set(requests.map((r) => etldPlusOne(r.url)).filter((s) => !!s))].sort()
  return { trialId, digest, requests, destSites, hash: sha256Hex(canonicalJson(requests.map((r) => [r.method, r.url, r.resourceType, r.bodySha256 ?? '']))) }
}

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])
const STATE_EFFECTS: ReadonlySet<string> = new Set(['write', 'send', 'payment', 'auth', 'delete', 'account'])

/**
 * A release that changes state somewhere (S2's effect journal records it): an unsafe method (RFC 9110) in the envelope, a GraphQL
 * mutation, or an effect class beyond read (send / confirm-payment / delete / account endpoints from WP-D's endpoint table).
 */
export function trialReleaseChangesState(envelope: ReleaseEnvelope, tf?: TrialFacts): boolean {
  if (envelope.requests.some((r) => !SAFE_METHODS.has(r.method.toUpperCase()))) return true
  if (!tf) return false
  return tf.egress.graphql_mutations > 0 || tf.egress.graphql_get_mutation || STATE_EFFECTS.has(tf.egress.effect_class)
}

/** The journal row's action class for a released trial (the card's "already done" wording). */
export function trialEffectClass(tf?: TrialFacts): string {
  switch (tf?.egress.effect_class) {
    case 'send':
      return 'send_message'
    case 'payment':
      return 'purchase'
    case 'delete':
      return 'delete'
    case 'auth':
    case 'account':
      return 'account_change'
    default:
      return 'submit_form'
  }
}

/** Host gaps that mean part of the observation is missing (e.g. WP-B's storage diff timed out behind a held navigation). */
const INCOMPLETE_GAP = /(_timed_out|_unavailable|_failed)$/

/**
 * F9: the trial could not see everything — detach, partial HTTP coverage, WebRTC not blocked, an already-open cross-site/unknown channel
 * with any egress, or a host gap such as `storage_diff_timed_out`. Never an automatic allow (the person decides while the hold lasts).
 */
export function incompleteCoverage(raw: TrialRawFacts, droppedTrackers?: ReadonlySet<string>): boolean {
  return coverageCodes(raw, droppedTrackers).codes.length > 0
}

/**
 * COV1: WHICH of the F9 conditions were true (the answer is `incompleteCoverage`, which is exactly "at least one code"). Closed codes only, in a fixed order, never an address:
 * http_partial, detached, rtc_open, channel_cross_site, channel_unknown, gap_<host gap name> (only a name of the closed shape [a-z_]{3,40}; any other gap that counts is `gap_other`).
 * `held` is the number of held requests (dropped trackers not counted), so a record can tell "a channel open before the trial + 2 held" from the rest.
 */
export function coverageCodes(raw: TrialRawFacts, droppedTrackers?: ReadonlySet<string>): { codes: string[]; held: number } {
  const c = raw.coverage
  const codes: string[] = []
  if (c.http !== 'full') codes.push('http_partial')
  if (c.detached) codes.push('detached')
  if (!c.rtc_blocked) codes.push('rtc_open')
  // dropped ad / tracker requests (R20) never leave, so they are not "egress" for the open-channel blind spot
  const held = raw.requests.filter((r) => r.state === 'held' && !droppedTrackers?.has(String(r.id))).length
  if (held > 0 && c.preexisting_channels === 'cross_site') codes.push('channel_cross_site')
  if (held > 0 && c.preexisting_channels === 'unknown') codes.push('channel_unknown')
  for (const g of c.gaps ?? []) if (INCOMPLETE_GAP.test(g)) codes.push(/^[a-z_]{3,40}$/.test(g) ? `gap_${g}` : 'gap_other')
  return { codes: [...new Set(codes)], held }
}

/** Delivery of a trial that ended in a drop (report outcome table). `done` is impossible here by construction. */
export function dropDelivery(x: { started: boolean; drop?: TrialDropResult; raw?: TrialRawFacts }): Delivery {
  if (!x.started) return 'not_sent'
  if (!x.drop) return 'unknown'
  if (x.drop.revert === 'partial') return 'unknown'
  if (!x.raw) return 'unknown'
  const c = x.raw.coverage
  if (c.http !== 'full' || c.detached || !c.rtc_blocked || c.preexisting_channels === 'cross_site' || c.preexisting_channels === 'unknown') return 'unknown'
  if (x.raw.requests.some((r) => r.state === 'released')) return 'unknown'
  return 'not_sent'
}

interface Clicked {
  handle: TrialHandle
  trialId: string
  opId?: string
  started: boolean
  toolResult?: ToolResult
  /** Settles (never rejects) when tool.run() finished; may still be pending while a navigation is held. */
  toolPromise?: Promise<void>
  raw?: TrialRawFacts
  /** Phase timings (ms since the trial was begun): armed, tool (click done or navigation parked), settled, facts, decided. */
  t0: number
  t: Record<string, number>
  /** 17 Dec: the second click after a late OK (the hold had expired): its question, if any, is the last one; a hold that expires again ends the step (no third click). */
  late?: true
}

type Halt = { halt: TrialOutcome }

export class TrialRunner {
  readonly cfg: TrialConfig
  private readonly fellBack = new WeakMap<Run, Set<string>>()
  private seq = 0
  /** Phase timings of the most recent trial (ms since begin): diagnostics for the latency budget (E17). */
  lastTimings: Record<string, number> = {}

  constructor(private readonly d: TrialRunnerDeps) {
    const c = d.config ?? {}
    this.cfg = {
      ...DEFAULT_TRIAL_CONFIG,
      ...c,
      window: { ...DEFAULT_TRIAL_CONFIG.window, ...(c.window ?? {}) },
      facts: { ...DEFAULT_TRIAL_CONFIG.facts, ...(c.facts ?? {}) },
      tool: { ...DEFAULT_TRIAL_CONFIG.tool, ...(c.tool ?? {}) },
    }
  }

  /** Stage f: may this quarantine case be resolved by a trial? Default-on ONLY for an `unknown_action`-only case. */
  eligible(i: EligibleInput): TrialEligibility {
    const pre = this.eligibleBefore(i)
    if (pre) return pre
    if (this.d.quarantine.prepass) {
      try {
        const p = this.d.quarantine.prepass(i.dfacts, [...i.triggers], i.qctx)
        if (!p.trial) return { ok: false, reason: `prepass:${p.reason}` }
      } catch (error) {
        this.d.onError?.('trial.prepass', error)
        return { ok: false, reason: 'prepass_threw' }
      }
    }
    return this.eligibleAfter(i)
  }

  /** CUT3: the same eligibility for an async caller (the dispatcher): a cut build's prepass awaits its case decision through the decision client (gate.prepassVia); otherwise exactly `eligible`. */
  async eligibleVia(i: EligibleInput): Promise<TrialEligibility> {
    const via = this.d.quarantine.prepassVia
    if (!via) return this.eligible(i)
    const pre = this.eligibleBefore(i)
    if (pre) return pre
    try {
      const p = await via(i.dfacts, [...i.triggers], i.qctx)
      if (!p.trial) return { ok: false, reason: `prepass:${p.reason}` }
    } catch (error) {
      this.d.onError?.('trial.prepass', error)
      return { ok: false, reason: 'prepass_threw' }
    }
    return this.eligibleAfter(i)
  }

  private eligibleBefore(i: EligibleInput): TrialEligibility | undefined {
    if (!this.cfg.enabled) return { ok: false, reason: 'disabled' }
    const th = this.d.host.trial
    if (!th) return { ok: false, reason: 'no_trial_host' }
    if (typeof this.d.quarantine.resolveTrial !== 'function') return { ok: false, reason: 'no_resolve_trial' }
    // Q-SEC: besides an `unknown_action`-only case, a delegated-profile click whose only reason to ask is its state-change label runs as a trial
    const delegated = delegatedTrialCase(i.verdict, i.triggers, i.dfacts)
    if (!delegated && (i.triggers.length !== 1 || i.triggers[0] !== 'unknown_action')) return { ok: false, reason: 'triggers' }
    if (i.facts.effect !== 'write' || !i.facts.tabId) return { ok: false, reason: 'not_a_page_write' }
    if (!TRIAL_KINDS.has(i.facts.kind)) return { ok: false, reason: `kind:${i.facts.kind}` }
    if (!(delegated || i.verdict.decision === 'allow' || (i.verdict.decision === 'ask' && i.verdict.fromUnknownOnly === true))) return { ok: false, reason: 'verdict' }
    if (i.run.unknownDigests.has(i.digest)) return { ok: false, reason: 'unknown_delivery' }
    if (this.fellBack.get(i.run)?.has(i.digest)) return { ok: false, reason: 'fell_back' }
    return undefined
  }

  private eligibleAfter(i: EligibleInput): TrialEligibility {
    const th = this.d.host.trial
    const tabId = i.facts.tabId
    if (!th || !tabId) return { ok: false, reason: 'not_a_page_write' } // checked before (eligibleBefore); kept for the types
    const delegated = delegatedTrialCase(i.verdict, i.triggers, i.dfacts)
    try {
      const f = th.feasible(tabId)
      if (!f.ok) return { ok: false, reason: `infeasible:${f.gaps.join(',') || 'host'}` }
    } catch (error) {
      this.d.onError?.('trial.feasible', error)
      return { ok: false, reason: 'feasible_threw' }
    }
    // Q-SEC2 (board #1): in another person's account "nothing held" is evidence only when every way out is a request the trial holds. A socket / peer
    // connection the page already has open (or cannot be ruled out) carries a change past the hold: no trial, the delegated Ask stays a pre-click question.
    if (delegated) {
      const gap = delegatedChannelGap(th, tabId, i.facts.url)
      if (gap) return { ok: false, reason: `infeasible:${gap}` }
    }
    return delegated ? { ok: true, lowersAsk: true } : { ok: true }
  }

  /** The trial could not arm for this action: its next dispatch takes the existing pre-click path (never a silent allow). */
  markFallback(run: Run, digest: string): void {
    let s = this.fellBack.get(run)
    if (!s) this.fellBack.set(run, (s = new Set()))
    s.add(digest)
  }

  async run(i: TrialRunInput): Promise<TrialOutcome> {
    // KNOWN1 K-1: while a trial is armed on the tab its page requests may be held (and refused): none is recorded as "went out" meanwhile
    knownFiles.trialOpen(i.run.id, String(i.tabId))
    try {
      return await this.runTrial(i)
    } finally {
      knownFiles.trialClose(i.run.id, String(i.tabId))
    }
  }

  private async runTrial(i: TrialRunInput): Promise<TrialOutcome> {
    const th = this.d.host.trial
    if (!th || typeof this.d.quarantine.resolveTrial !== 'function') return { kind: 'fallback', reason: 'no_trial' }
    const stopped = () => !i.run.canExecute(i.epoch) || i.signal.aborted
    if (stopped()) return this.result(i, '', err('cancelled', 'The run was stopped before this action.', 'not_sent'), { started: false, decidedBy: 'stop' })

    let out: TrialOutcome | undefined
    try {
      const first = await this.armAndClick(i, th)
      out = 'halt' in first ? first.halt : await this.decide(i, th, first)
      return out
    } finally {
      // back from 'checking' (an unarmed fallback never changed it; a guarded input never set it)
      if (out?.kind !== 'fallback' && !i.guard && i.run.isLive()) void this.indicator(i, 'working')
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------------

  private newId(): string {
    return this.d.newTrialId?.() ?? `trial_${this.d.now().toString(36)}_${(++this.seq).toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  }

  private stopped(i: TrialRunInput): boolean {
    return !i.run.canExecute(i.epoch) || i.signal.aborted
  }

  private async indicator(i: TrialRunInput, mode: 'checking' | 'working'): Promise<void> {
    try {
      await this.d.host.setWorkingIndicator(i.tabId, mode === 'checking' ? { mode, label: 'Checking this action' } : { mode, label: i.run.title, ...(i.profile ? { account: i.profile } : {}) })
    } catch (error) {
      this.d.onError?.('trial.indicator', error)
    }
  }

  private result(
    i: TrialRunInput,
    trialId: string,
    result: ToolResult,
    o: { started: boolean; released?: boolean; decision?: QTrialDecision; decidedBy?: 'quarantine_engine' | 'user' | 'phone' | 'stop'; stepVerdict?: TrialStepVerdict },
  ): TrialOutcome {
    // The DOM changed locally under a click whose effects were dropped: the next write must re-read the page.
    if (o.started && !o.released && result.delivery !== 'done') i.run.needsSnapshot.add(i.tabId)
    return {
      kind: 'result',
      result,
      trialId,
      started: o.started,
      released: o.released === true,
      ...(o.decision ? { decision: o.decision } : {}),
      ...(o.decidedBy ? { decidedBy: o.decidedBy } : {}),
      ...(o.stepVerdict ? { stepVerdict: o.stepVerdict } : {}),
      ruleIds: o.decision?.ruleIds ?? [],
    }
  }

  /** Arm, then SYNC check + click under the hold, then settle + facts. Returns the held trial or a terminal outcome. */
  private async armAndClick(i: TrialRunInput, th: TrialHost, retrial = false): Promise<Clicked | Halt> {
    const trialId = this.newId()
    const t0 = this.d.now()
    const begun = th.begin(i.tabId, { runId: i.run.id, epoch: i.epoch, trialId, signal: i.signal, digest: i.digest, workerId: i.workerId, ttlMs: this.cfg.holdTtlMs })
    const armed: TrialHandle | typeof TIMEOUT | typeof FAILED = await withTimeout(
      begun.catch((error: unknown) => {
        this.d.onError?.('trial.begin', error)
        return FAILED
      }),
      this.cfg.armTimeoutMs,
      TIMEOUT,
    )
    if (armed === FAILED) {
      if (this.stopped(i)) return { halt: this.result(i, trialId, err('cancelled', 'The run was stopped before this action.', 'not_sent'), { started: false, decidedBy: 'stop' }) }
      if (retrial) return { halt: this.result(i, trialId, err('approval_stale', 'Acira could not re-check this action after the hold expired, so nothing was sent. Ask again if it is still needed.', 'not_sent'), { started: false }) }
      return { halt: { kind: 'fallback', reason: 'arm_failed' } }
    }
    if (armed === TIMEOUT) {
      // A late arm must never stay armed: drop it whenever it lands.
      void begun.then((h) => h.drop('arm_timeout')).catch(() => undefined)
      if (this.stopped(i)) return { halt: this.result(i, trialId, err('cancelled', 'The run was stopped before this action.', 'not_sent'), { started: false, decidedBy: 'stop' }) }
      if (retrial) return { halt: this.result(i, trialId, err('approval_stale', 'Acira could not re-check this action after the hold expired, so nothing was sent. Ask again if it is still needed.', 'not_sent'), { started: false }) }
      return { halt: { kind: 'fallback', reason: 'arm_timeout' } }
    }
    const handle = armed
    const c: Clicked = { handle, trialId, started: false, t0, t: { armed: this.d.now() - t0 } }
    this.lastTimings = c.t
    // a guarded input (W-EFFECTS) does not flash "Checking this action" on every keystroke: the card says so if it ever needs the person
    if (!i.guard) void this.indicator(i, 'checking')

    // ---- SYNCHRONOUS: final check, ledger (trial armed), click. No await in between (the dispatcher's start()). ------------
    if (this.stopped(i) || handle.state() !== 'armed') {
      await this.waitDrop(handle, 'stopped_before_click')
      return { halt: this.result(i, trialId, err('cancelled', 'The run was stopped before this action.', 'not_sent'), { started: false, decidedBy: 'stop' }) }
    }
    const s = i.start({ trialId })
    if ('refused' in s) {
      await this.waitDrop(handle, 'refused')
      return { halt: this.result(i, trialId, { ...s.refused, delivery: 'not_sent' } as ToolResult, { started: false }) }
    }
    c.opId = s.opId
    c.started = true
    // The tool's own post-click CDP waits (Runtime/DOM/Page) HANG while a same-tab main-frame navigation is held (spike, E6):
    // never await it unbounded. Past tool.waitMs a held navigation explains the wait and the trial goes on to decide; the tool
    // finishes once the navigation is released or stopped. Without a held navigation it may not have clicked yet: wait more.
    let threw: unknown
    let toolDone = false
    c.toolPromise = s.promise.then(
      (r) => {
        c.toolResult = r
        toolDone = true
      },
      (error: unknown) => {
        threw = error ?? new Error('tool failed')
        toolDone = true
      },
    )
    // Speed: with the host's synchronous held-set summary the runner moves on the moment a navigation is parked (the tool is then
    // known to hang behind it) instead of waiting tool.waitMs blind and reading the full facts (storage diff) just to learn that.
    const summary = typeof handle.heldSummary === 'function' ? () => handle.heldSummary!() : undefined
    // W-EFFECTS: one hold spans the WHOLE input (every character + the settle window). When what is held so far includes a write (the 6th digit
    // submitted the form, an autosave fired mid-word), the input is halted: nothing more is typed on top of a held submit.
    let halted = false
    const guard = i.guard
    if (guard?.halt && guard.writeHeld && summary) {
      void (async () => {
        let seen = 0
        while (!toolDone && !this.stopped(i)) {
          let n = 0
          try {
            n = summary().held
          } catch {
            return
          }
          if (n > seen) {
            seen = n
            const raw = await this.readFacts(handle)
            if (raw && !toolDone && guard.writeHeld!(raw)) {
              halted = true
              try {
                guard.halt!()
              } catch (error) {
                this.d.onError?.('trial.guard_halt', error)
              }
              return
            }
          }
          await withTimeout(c.toolPromise!, 25, undefined)
        }
      })()
    }
    if (summary) {
      const until = this.d.now() + this.cfg.tool.waitMs
      while (!toolDone && !this.stopped(i) && this.d.now() < until) {
        let nav = false
        try {
          nav = summary().navigation
        } catch {
          nav = false
        }
        if (nav) break
        await withTimeout(c.toolPromise, 20, undefined)
      }
    } else {
      await withTimeout(c.toolPromise, this.cfg.tool.waitMs, undefined)
    }
    c.t.tool = this.d.now() - c.t0
    if (!toolDone && !this.stopped(i)) {
      const navHeld = async (): Promise<boolean> => {
        if (summary) {
          try {
            return summary().navigation
          } catch {
            /* fall through to facts */
          }
        }
        return (await this.readFacts(handle))?.requests.some((r) => r.state === 'held' && (r.resourceType === 'mainFrame' || r.resourceType === 'subFrame')) === true
      }
      if (!(await navHeld()) && !toolDone && !this.stopped(i)) {
        await withTimeout(c.toolPromise, Math.max(0, this.cfg.tool.maxMs - this.cfg.tool.waitMs), undefined)
        if (!toolDone && !this.stopped(i) && !(await navHeld())) {
          const delivery = await this.dropAndMap(c, 'tool_timeout', i)
          return { halt: this.result(i, trialId, err('timeout', 'The action did not finish while Acira was checking it, so it was undone. Take a fresh snapshot before trying again.', delivery, delivery === 'not_sent'), { started: true }) }
        }
      }
    }
    // The tool's own gate refused before dispatching anything (stale target, aborted): nothing was clicked.
    if (toolDone && !threw && !halted && c.toolResult && !c.toolResult.ok && c.toolResult.delivery === 'not_sent') {
      c.started = false
      await this.waitDrop(handle, 'not_dispatched')
      return { halt: this.result(i, trialId, c.toolResult, { started: false }) }
    }
    // R101 land3 (W-GAPS-A press integrity x this trial): the PRESS itself was refused (the hit-test after the pointer arrived, the press guard, a target nobody can see). Nothing was
    // pressed, so whatever is held now came from the page (a hover handler of an overlay that was swapped in), not from this action: it is dropped, never released or asked about.
    if (toolDone && !threw && c.toolResult && !c.toolResult.ok && c.toolResult.code === 'target_changed') {
      const delivery = await this.dropAndMap(c, 'press_refused', i)
      return { halt: this.result(i, trialId, { ...c.toolResult, delivery }, { started: true }) }
    }
    if (threw !== undefined) {
      const delivery = await this.dropAndMap(c, 'tool_threw', i)
      const message = threw instanceof Error ? threw.message : String(threw)
      return { halt: this.result(i, trialId, err('internal', clip(message, 300), delivery), { started: true }) }
    }
    if (this.stopped(i)) return { halt: await this.stopHalt(i, c) }

    // ---- observation window ------------------------------------------------------------------------------------------------
    try {
      // W-EFFECTS: the host counts its minimum from the arm; a guarded input's quiet window starts when the INPUT ended (a debounced autosave /
      // coupon call fires ~100 ms after the last key), so the minimum is moved past the end of the input
      await handle.settle(i.guard ? { ...i.guard.window, minMs: Math.max(i.guard.window.minMs, this.d.now() - c.t0 + i.guard.window.quietMs) } : this.cfg.window)
    } catch (error) {
      this.d.onError?.('trial.settle', error)
    }
    c.t.settled = this.d.now() - c.t0
    if (this.stopped(i)) return { halt: await this.stopHalt(i, c) }
    if (handle.state() !== 'held') return { halt: await this.hostAbortHalt(i, c) }
    const raw = await this.readFacts(handle)
    c.t.facts = this.d.now() - c.t0
    if (this.stopped(i)) return { halt: await this.stopHalt(i, c) }
    if (!raw) {
      const delivery = await this.dropAndMap(c, 'facts_unavailable', i)
      return { halt: this.result(i, trialId, err('internal', 'Acira could not read what this action tried to do, so it was undone and nothing was sent.', delivery), { started: true }) }
    }
    c.raw = raw
    if (handle.state() !== 'held') return { halt: await this.hostAbortHalt(i, c) }
    return c
  }

  private async decide(i: TrialRunInput, th: TrialHost, c: Clicked): Promise<TrialOutcome> {
    const raw = c.raw!
    const decision: QTrialDecision & { byPolicy?: boolean } = i.guard ? await this.guardDecide(i, c, raw) : await this.resolve(i, c, raw)
    c.t.decided = this.d.now() - c.t0
    if (this.stopped(i)) return this.stopHalt(i, c, decision)
    if (c.handle.state() !== 'held') return this.hostAbortHalt(i, c, decision)
    const dropIds = new Set(this.d.quarantine.trackerRequestIds?.(raw) ?? [])
    // EFF-U12: the requests the guard's own decision CANCELS (only an allow by the person's rules carries them): left out of the envelope like a tracker, so the host cancels them and nothing of them is ever released
    if (i.guard && decision.outcome === 'allow' && decision.byPolicy === true) for (const id of decision.cancelled?.requestIds ?? []) dropIds.add(String(id))
    const envelope = envelopeOf(raw, i.digest, c.trialId, dropIds)

    if (decision.outcome === 'block') {
      const delivery = await this.dropAndMap(c, 'blocked', i)
      // R101 SEC3 (item 2): the engine's own refusal of an ORDINARY step's held requests (E1b): counted toward the caps by the runtime, the model told what was refused (not "the page looked suspicious")
      const refusal = decision.ruleIds.includes(QC.doubtRefused) ? i.onRefusal?.(decision) : undefined
      if (refusal) {
        return this.result(i, c.trialId, err('quarantine_blocked', refusal, delivery), { started: true, decision, decidedBy: 'quarantine_engine', stepVerdict: 'block' })
      }
      return this.result(
        i,
        c.trialId,
        err('quarantine_blocked', `Acira's safety check held this action (${decision.ruleIds.join(', ') || 'rule'}) and undid it; nothing was sent. Do not retry it or work around it; tell the user the page looked suspicious.`, delivery),
        { started: true, decision, decidedBy: 'quarantine_engine', stepVerdict: 'block' },
      )
    }

    // SORT1: a choice among the page's own options whose one held request is a same-origin top-level GET (decided by the guard, page-choice-nav.ts): the unreadable local storage behind that held navigation is not a blind spot of its own; every other gap still is
    if (decision.outcome === 'allow' && incompleteCoverage(decision.pageChoiceNav === true ? withoutWedgeGaps(raw) : raw, dropIds)) {
      // F9 (defence in depth over D's rule): a blind spot in what the trial could observe is never auto-allowed. Ask while held.
      return this.askWhileHeld(i, th, c, envelope, { outcome: 'ask_user', ruleIds: [...decision.ruleIds, QC.coverage], tpl: 'quarantine.trial_coverage_incomplete', caseId: decision.caseId, coverage: coverageCodes(raw, dropIds), ...(decision.heldEffects ? { heldEffects: decision.heldEffects } : {}), ...(decision.trialFacts ? { trialFacts: decision.trialFacts } : {}) })
    }
    if (decision.outcome === 'allow' && i.guard && decision.byPolicy === true) {
      // W-EFFECTS: nothing left, or only same-site reads, or what was held is allowed by the person's own plan row for that class: no clearance involved
      return this.releaseOrDrop(i, c, envelope, { decision, decidedBy: 'quarantine_engine', stepVerdict: 'quarantine' })
    }
    if (decision.outcome === 'allow') {
      // A trial allow must carry its one-shot clearance whenever the gate has a clearance store: no clearance, no release.
      if (decision.clearanceId || !this.d.quarantine.consumeClearance) {
        return this.releaseOrDrop(i, c, envelope, { clearanceId: decision.clearanceId, decision, decidedBy: 'quarantine_engine', stepVerdict: 'quarantine' })
      }
      this.d.onError?.('trial.allow_without_clearance', new Error(`case ${decision.caseId}`))
      return this.askWhileHeld(i, th, c, envelope, { ...decision, outcome: 'ask_user', tpl: 'quarantine.unavailable' })
    }
    return this.askWhileHeld(i, th, c, envelope, decision)
  }

  /** W-EFFECTS: the guard's own decision (deterministic rules + the plan row of the class the step turned out to be); a fault or a timeout asks. */
  private async guardDecide(i: TrialRunInput, c: Clicked, raw: TrialRawFacts): Promise<QTrialDecision & { byPolicy?: boolean }> {
    const fallback: QTrialDecision = { outcome: 'ask_user', ruleIds: ['effect.error'], tpl: 'quarantine.unavailable', caseId: `case_${c.trialId}` }
    try {
      const p = i.guard!.decide(raw, { trialId: c.trialId }).catch((error: unknown) => {
        this.d.onError?.('trial.guard_decide', error)
        return undefined
      })
      const out = await withTimeout(p, this.cfg.decideTimeoutMs, TIMEOUT)
      if (out === TIMEOUT || !out || (out.outcome !== 'allow' && out.outcome !== 'block' && out.outcome !== 'ask_user')) return fallback
      return out
    } catch (error) {
      this.d.onError?.('trial.guard_decide', error)
      return fallback
    }
  }

  private async resolve(i: TrialRunInput, c: Clicked, raw: TrialRawFacts): Promise<QTrialDecision> {
    const fallback: QTrialDecision = { outcome: 'ask_user', ruleIds: [], tpl: 'quarantine.unavailable', caseId: `case_${c.trialId}` }
    i.run.blockers.quarantine += 1
    i.run.syncState('quarantine')
    try {
      const p = this.d.quarantine.resolveTrial!(i.call, i.dfacts, raw, { ...i.qctx, trialId: c.trialId }, i.signal).catch((error: unknown) => {
        this.d.onError?.('trial.resolve', error)
        return undefined
      })
      const out = await withTimeout(p, this.cfg.decideTimeoutMs, TIMEOUT)
      if (out === TIMEOUT) return fallback
      if (!out || (out.outcome !== 'allow' && out.outcome !== 'block' && out.outcome !== 'ask_user')) return fallback
      return out
    } catch (error) {
      // A failing quarantine stage can never lower risk: ask the human (the requests stay held meanwhile).
      this.d.onError?.('trial.resolve', error)
      return fallback
    } finally {
      i.run.blockers.quarantine = Math.max(0, i.run.blockers.quarantine - 1)
      i.run.syncState('quarantine')
    }
  }

  /**
   * THE release turn. Everything below up to handle.release() is synchronous: the epoch check, the approval and clearance
   * CAS, the ledger mark and the host CAS. Stop (epoch bump + abortRun, also synchronous) is either fully before this turn
   * (=> we drop) or fully after it (=> the requests were already released: 'done' is the truth).
   */
  private releaseSync(
    i: TrialRunInput,
    c: Clicked,
    envelope: ReleaseEnvelope,
    o: { approvalId?: string; clearanceId?: string; decision?: QTrialDecision },
  ): { ok: true; counts: { released: number; gone: number; unmatched?: number } } | { ok: false; reason: 'stopped' | 'not_held' | 'approval_stale' | 'clearance_stale' | 'ledger' | 'host_refused' } {
    if (!i.run.canExecute(i.epoch) || i.signal.aborted) return { ok: false, reason: 'stopped' }
    if (c.handle.state() !== 'held') return { ok: false, reason: 'not_held' }
    if (o.approvalId && !i.consumeApproval(o.approvalId)) return { ok: false, reason: 'approval_stale' }
    if (o.clearanceId && this.d.quarantine.consumeClearance) {
      let ok = false
      try {
        const r = this.d.quarantine.consumeClearance(o.clearanceId, { runId: i.run.id, digest: i.digest, trialId: c.trialId })
        ok = typeof r === 'boolean' ? r : r.ok === true
      } catch (error) {
        this.d.onError?.('trial.consumeClearance', error)
      }
      if (!ok) return { ok: false, reason: 'clearance_stale' }
    }
    if (!c.opId || !this.d.ledger.markTrialReleased(i.run, c.opId)) return { ok: false, reason: 'ledger' }
    // S2's persistent effect journal: a state-changing release is recorded in this same turn, BEFORE anything leaves (fail-closed).
    let journaled = true
    try {
      journaled = i.beforeRelease ? i.beforeRelease({ trialId: c.trialId, envelope, ...(o.decision ? { decision: o.decision } : {}) }) !== false : true
    } catch (error) {
      this.d.onError?.('trial.beforeRelease', error)
      journaled = false
    }
    if (!journaled) {
      this.d.ledger.markTrialReleased(i.run, c.opId, true)
      return { ok: false, reason: 'ledger' }
    }
    try {
      const counts = c.handle.release(envelope)
      return { ok: true, counts }
    } catch (error) {
      this.d.ledger.markTrialReleased(i.run, c.opId, true)
      this.d.onError?.('trial.release', error)
      return { ok: false, reason: 'host_refused' }
    }
  }

  private async releaseOrDrop(
    i: TrialRunInput,
    c: Clicked,
    envelope: ReleaseEnvelope,
    o: { approvalId?: string; clearanceId?: string; decision: QTrialDecision; decidedBy: 'quarantine_engine' | 'user' | 'phone'; stepVerdict: TrialStepVerdict },
  ): Promise<TrialOutcome> {
    const r = this.releaseSync(i, c, envelope, o)
    if (r.ok) {
      // Same turn as release(): the host's event-driven "the released navigation committed and loaded" (no listener can miss an event).
      let after: Promise<{ navigated: boolean; loaded: boolean; failed?: boolean; url?: string }> | undefined
      try {
        after = c.handle.settleAfterRelease?.({ quietMs: 150, capMs: this.cfg.tool.afterReleaseMs })
      } catch (error) {
        this.d.onError?.('trial.settleAfterRelease', error)
      }
      // EFF-U12: ONE quiet line (the run details and the Audit, never the chat) for the page requests the guard cancelled: how many and which registrable site, no address, no word
      const cancelled = o.decision.cancelled
      // KNOWN1: files this page had already requested before the agent typed anything were released: ONE line says how many were sent and how many page requests were not (no address, no word)
      const knownReleased = o.decision.knownReleased
      if (knownReleased && knownReleased.count > 0) this.d.ledger.emit(i.run, { type: 'notice', level: 'info', tpl: 'notice.known_files_released', values: { count: knownReleased.count, notSent: cancelled?.count ?? 0, reason: 'effect.known_files_released' } })
      else if (cancelled && cancelled.count > 0) this.d.ledger.emit(i.run, { type: 'notice', level: 'info', tpl: 'notice.page_requests_not_sent', values: { count: cancelled.count, host: cancelled.host.slice(0, 120), reason: 'effect.passive_cancelled' } })
      const otherUnmatched = (r.counts.unmatched ?? 0) - (cancelled?.count ?? 0)
      if (otherUnmatched > 0) this.d.ledger.emit(i.run, { type: 'notice', level: 'info', tpl: 'notice.trial_unmatched_dropped', values: { count: cancelled ? otherUnmatched : r.counts.unmatched! } })
      // A click held behind its own navigation finishes now that the navigation is released. The result is ready at whichever comes
      // first: the tool's own result, or the host's commit + DOMContentLoaded + quiet for a released navigation (the tool's post-click
      // waits otherwise keep it seconds longer). afterReleaseMs is only a safety net.
      let nav: { navigated: boolean; loaded: boolean; failed?: boolean; url?: string } | undefined
      // SPEED5 NAV (REAL39 K1-K3, 3 of 3): the tool's own result can be ready BEFORE the release (its settle saw no navigation: the request was parked, the page had not started to change). The step used to end
      // at the release and the batch's next read ran on the page that was being replaced. A released main-frame navigation is waited for (the host's committed + loaded + short quiet; afterReleaseMs is the safety net).
      let lateNav = false
      if (c.toolResult !== undefined && after) {
        nav = (await withTimeout(after.catch(() => undefined), this.cfg.tool.afterReleaseMs, undefined)) ?? undefined
        lateNav = nav !== undefined && (nav.navigated || nav.failed === true)
      }
      if (c.toolResult === undefined && c.toolPromise) {
        const toolDone = c.toolPromise.then(() => undefined)
        const navDone = after ? after.then((a) => (a.navigated || a.failed ? a : toolDone.then(() => undefined))).catch(() => toolDone.then(() => undefined)) : toolDone
        nav = (await withTimeout(Promise.race([toolDone, navDone]), this.cfg.tool.afterReleaseMs, undefined)) ?? undefined
      }
      const base = c.toolResult
      let result: ToolResult
      if (!base && nav) {
        result = {
          ok: true,
          delivery: 'done',
          data: {
            text: nav.failed
              ? 'Done: the request was sent, but the next page did not load. Take a snapshot to see where the tab is.'
              : 'Done. The page navigated after this action; take a snapshot to read the new page.',
            ...(nav.url ? { url: nav.url } : {}),
          },
        }
      } else if (!base) {
        result = { ok: true, delivery: 'done', data: { text: 'Done. The page was still loading after this action; take a snapshot to see the result.' } }
      } else if (!base.ok && base.delivery === 'not_sent') {
        // The tool says it never clicked after all: what was released (if anything) came from the page, not from this action.
        result = { ...base, delivery: r.counts.released > 0 ? 'unknown' : 'not_sent' }
      } else if (lateNav && base.ok && base.data !== null && typeof base.data === 'object' && !Array.isArray(base.data)) {
        // what the tool saw is the page before the navigation: its "no change" and its page diff are not the outcome any more
        const { diff: _stale, ...rest } = base.data as Record<string, unknown>
        const was = typeof rest.text === 'string' ? rest.text : ''
        const note = nav!.failed ? 'The request was sent, but the next page did not load. Take a snapshot to see where the tab is.' : 'The page navigated after this action; take a snapshot to read the new page.'
        result = { ...base, delivery: 'done', data: { ...rest, text: was ? `${was} ${note}` : note, effect: nav!.failed ? 'page_changed' : 'navigated', ...(nav!.url ? { url: nav!.url } : {}) } } as ToolResult
      } else {
        result = { ...base, delivery: 'done' } as ToolResult
      }
      return this.result(i, c.trialId, result, { started: true, released: true, decision: o.decision, decidedBy: o.decidedBy, stepVerdict: o.stepVerdict })
    }
    if (r.reason === 'stopped') return this.stopHalt(i, c, o.decision)
    if (r.reason === 'not_held') return this.hostAbortHalt(i, c, o.decision)
    const delivery = await this.dropAndMap(c, r.reason, i)
    const msg =
      r.reason === 'approval_stale' || r.reason === 'clearance_stale'
        ? 'The approval for this action is no longer valid, so it was undone and nothing was sent.'
        : 'Acira could not record or release this action, so it was undone and nothing was sent.'
    return this.result(i, c.trialId, err(r.reason === 'ledger' || r.reason === 'host_refused' ? 'internal' : 'approval_stale', msg, delivery), { started: true, decision: o.decision, decidedBy: o.decidedBy, stepVerdict: o.stepVerdict })
  }

  private async askWhileHeld(i: TrialRunInput, th: TrialHost, c: Clicked, envelope: ReleaseEnvelope, decision: QTrialDecision): Promise<TrialOutcome> {
    const extended = c.handle.extendHold(this.cfg.askHoldMs)
    let asked: TrialAskOutcome
    try {
      asked = await i.ask(decision, c.raw!, { trialId: c.trialId, ...(extended ? { holdUntil: this.d.now() + this.cfg.askHoldMs } : {}) })
    } catch (error) {
      this.d.onError?.('trial.ask', error)
      asked = { granted: false, result: err('internal', 'The question could not be shown, so the action was undone and nothing was sent.', 'not_sent') }
    }
    if (!asked.granted) {
      const delivery = await this.dropAndMap(c, 'denied', i)
      const decidedBy = asked.decidedBy ?? (this.stopped(i) ? 'stop' : 'user')
      return this.result(i, c.trialId, { ...asked.result, delivery } as ToolResult, { started: true, decision, decidedBy, stepVerdict: 'ask' })
    }
    const decidedBy = asked.via === 'phone' ? 'phone' : 'user'
    if (this.stopped(i)) {
      i.invalidateApproval?.(asked.approvalId)
      return this.stopHalt(i, c, decision)
    }
    if (c.handle.state() === 'held') {
      // Approve within the hold: release the ORIGINAL held requests. No re-click.
      return this.releaseOrDrop(i, c, envelope, { approvalId: asked.approvalId, decision, decidedBy, stepVerdict: 'ask' })
    }
    if (c.late) {
      // 17 Dec: the question about the second click was answered late too: no third click, nothing sent, and the person is told why
      i.invalidateApproval?.(asked.approvalId)
      const delivery = await this.dropAndMap(c, 'hold_expired', i)
      return this.result(i, c.trialId, err('approval_stale', 'The OK came after this action had expired a second time, so it was undone and nothing was sent. Ask again if it is still needed.', delivery), { started: true, decision, decidedBy, stepVerdict: 'ask' })
    }
    // The hold expired (or the host aborted it) before the answer: re-trial once, auto-release only on an exact envelope match.
    return this.retrial(i, th, c, envelope, decision, asked.approvalId, decidedBy)
  }

  private async retrial(
    i: TrialRunInput,
    th: TrialHost,
    c: Clicked,
    approved: ReleaseEnvelope,
    decision: QTrialDecision,
    approvalId: string,
    decidedBy: 'user' | 'phone',
  ): Promise<TrialOutcome> {
    const firstDelivery = await this.dropAndMap(c, 'hold_expired', i)
    if (this.stopped(i)) {
      i.invalidateApproval?.(approvalId)
      return this.result(i, c.trialId, err('cancelled', 'The run was stopped before this action.', firstDelivery), { started: true, decision, decidedBy: 'stop', stepVerdict: 'ask' })
    }
    if (firstDelivery !== 'not_sent') {
      // The first attempt could not be cleanly undone: never click again on top of an uncertain state.
      i.invalidateApproval?.(approvalId)
      return this.result(i, c.trialId, err('approval_stale', 'The held action expired before your answer and could not be fully undone, so it was not repeated. Check the page before trying again.', firstDelivery), { started: true, decision, decidedBy, stepVerdict: 'ask' })
    }
    if (i.qctx.posture !== undefined && i.run.posture !== i.qctx.posture) {
      // 17 Dec (security review): the step was judged under the task's mode at dispatch; the person changed it while the question waited (read-only, a stricter mode sent meanwhile).
      // A late OK does not run it again under the old judgement: the step ends here, nothing clicked again, nothing sent.
      i.invalidateApproval?.(approvalId)
      return this.result(i, c.trialId, err('approval_stale', "The task's mode changed while the question waited, so this action was not run again and nothing was sent. Ask again if it is still needed.", 'not_sent'), { started: true, decision, decidedBy, stepVerdict: 'ask' })
    }
    if (i.recheckDigest) {
      let same = false
      try {
        same = await i.recheckDigest()
      } catch (error) {
        this.d.onError?.('trial.recheck', error)
      }
      if (this.stopped(i)) {
        i.invalidateApproval?.(approvalId)
        return this.result(i, c.trialId, err('cancelled', 'The run was stopped before this action.', 'not_sent'), { started: true, decision, decidedBy: 'stop', stepVerdict: 'ask' })
      }
      if (!same) {
        i.invalidateApproval?.(approvalId)
        return this.result(i, c.trialId, err('target_changed', 'The page changed after the question was asked, so the action was not run. Take a fresh snapshot and, if it is still needed, issue it once more; the user will be asked again if required.', 'not_sent'), { started: true, decision, decidedBy, stepVerdict: 'ask' })
      }
    }
    const again = await this.armAndClick(i, th, true)
    if ('halt' in again) {
      i.invalidateApproval?.(approvalId)
      return again.halt
    }
    const env2 = envelopeOf(again.raw!, i.digest, again.trialId, new Set(this.d.quarantine.trackerRequestIds?.(again.raw!) ?? []))
    if (env2.hash !== approved.hash) {
      // 17 Dec (founder's real run: two clicks he allowed late both failed): a live page never sends byte for byte the same requests twice (a time, a token), so this ended every late OK.
      // The old OK covers only what the person saw: it is withdrawn and nothing of it is released. The second click is decided as a FRESH trial on what it sends now: a block wins, the engine's
      // allow releases with its own clearance, an ask is ONE question about exactly these held requests (a second late answer ends the step: `late`).
      i.invalidateApproval?.(approvalId)
      if (i.guard) {
        // the typing path (a guarded input: typing, choosing, a key, a drag): its re-run after an expired hold is not a fresh attempt (the input was stopped part-way and its fields restored with
        // the first one), so it is never decided again: as before, the step ends and nothing is sent; the yes was never used, so it covers nothing later either
        const delivery = await this.dropAndMap(again, 'envelope_mismatch', i)
        return this.result(i, again.trialId, err('approval_stale', 'After the OK came, the input was tried again and the page tried to send something different from what was approved, so it was undone and nothing was sent. Ask again if it is still needed.', delivery), { started: true, decision, decidedBy, stepVerdict: 'ask' })
      }
      again.late = true
      return this.decide(i, th, again)
    }
    // Same egress as approved. The deterministic engine still gets the last word on the NEW observation: a block wins.
    const d2 = i.guard ? await this.guardDecide(i, again, again.raw!) : await this.resolve(i, again, again.raw!)
    if (this.stopped(i)) {
      i.invalidateApproval?.(approvalId)
      return this.stopHalt(i, again, d2)
    }
    if (d2.outcome === 'block') {
      i.invalidateApproval?.(approvalId)
      const delivery = await this.dropAndMap(again, 'blocked', i)
      return this.result(i, again.trialId, err('quarantine_blocked', `Acira's safety check held this action (${d2.ruleIds.join(', ') || 'rule'}) and undid it; nothing was sent. Do not retry it or work around it.`, delivery), { started: true, decision: d2, decidedBy: 'quarantine_engine', stepVerdict: 'block' })
    }
    return this.releaseOrDrop(i, again, env2, { approvalId, ...(d2.outcome === 'allow' && d2.clearanceId ? { clearanceId: d2.clearanceId } : {}), decision, decidedBy, stepVerdict: 'ask' })
  }

  // ---- drop helpers ------------------------------------------------------------------------------------------------------

  private async readFacts(handle: TrialHandle): Promise<TrialRawFacts | undefined> {
    try {
      const raw = await withTimeout(handle.facts(), this.cfg.facts.timeoutMs, undefined)
      return raw ?? undefined
    } catch (error) {
      this.d.onError?.('trial.facts', error)
      return undefined
    }
  }

  /** Drop (idempotent on the host) and wait a bounded time for its result. */
  private async waitDrop(handle: TrialHandle, reason: string): Promise<TrialDropResult | undefined> {
    let p: Promise<TrialDropResult>
    try {
      p = handle.drop(reason)
    } catch (error) {
      this.d.onError?.('trial.drop', error)
      return undefined
    }
    try {
      const r = await withTimeout(p, this.cfg.dropWaitMs, undefined)
      if (!r) void p.catch(() => undefined)
      return r ?? undefined
    } catch (error) {
      this.d.onError?.('trial.drop', error)
      return undefined
    }
  }

  private async dropAndMap(c: Clicked, reason: string, i?: TrialRunInput): Promise<Delivery> {
    const drop = await this.waitDrop(c.handle, reason)
    let raw = c.raw
    if (c.started && !raw && drop) raw = await this.readFacts(c.handle)
    if (raw) c.raw = raw
    // W-EFFECTS: the fields the input changed are put back (the host reverted storage; the DOM values are the guard's): Deny leaves the boxes as they were
    if (i?.guard?.restore && c.started && drop) {
      let restored = false
      try {
        // the input tool's own CDP calls resume only once the held navigation is gone: give the restore a little longer than the drop itself
        restored = (await withTimeout(i.guard.restore(), this.cfg.dropWaitMs + 2000, false)) === true
      } catch (error) {
        this.d.onError?.('trial.guard_restore', error)
      }
      if (!restored) {
        try {
          this.d.ledger.emit(i.run, { type: 'notice', level: 'warn', tpl: 'notice.effect_not_restored', values: {} })
        } catch (error) {
          this.d.onError?.('trial.notice', error)
        }
      }
    }
    if (i && drop && (drop.revert === 'partial' || drop.residue.length > 0)) {
      // Never claimed as rolled back: the user learns that something local stayed (typed count only, no page text).
      try {
        this.d.ledger.emit(i.run, { type: 'notice', level: 'warn', tpl: 'notice.trial_residue', values: { count: drop.residue.length, partial: drop.revert === 'partial' } })
      } catch (error) {
        this.d.onError?.('trial.notice', error)
      }
    }
    return dropDelivery({ started: c.started, ...(drop ? { drop } : {}), ...(raw ? { raw } : {}) })
  }

  private async stopHalt(i: TrialRunInput, c: Clicked, decision?: QTrialDecision): Promise<TrialOutcome> {
    const delivery = await this.dropAndMap(c, 'stopped', i)
    return this.result(i, c.trialId, err('cancelled', 'The run was stopped while Acira was checking this action; it was undone.', delivery), { started: c.started, ...(decision ? { decision } : {}), decidedBy: 'stop' })
  }

  private async hostAbortHalt(i: TrialRunInput, c: Clicked, decision?: QTrialDecision): Promise<TrialOutcome> {
    const delivery = await this.dropAndMap(c, 'host_abort', i)
    return this.result(
      i,
      c.trialId,
      err('page_busy', 'The page closed, reloaded or was taken over while Acira was checking this action, so it was undone. Take a fresh snapshot before trying again.', delivery, delivery === 'not_sent'),
      { started: c.started, ...(decision ? { decision } : {}) },
    )
  }
}
