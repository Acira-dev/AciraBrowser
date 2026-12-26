// SPDX-License-Identifier: AGPL-3.0-only
// QuarantineGate (contracts.ts): the dispatcher calls `triggers()` then `resolve()`. resolve() pauses the call
// inside the dispatcher, freezes the evidence, optionally probes the destination, runs the two investigators,
// merges, asks the deterministic engine, and returns allow | block | ask_user. The engine is the only authority;
// investigator output is advisory. Every path persists a quarantine case and emits quarantine.opened/decided.
// Fail-safe: any internal error, abort or stale source becomes ask_user / "stopped", never allow.

import { QC } from './q-codes' // SRV3 item B: the quarantine ids are public codes
import { createHash, randomUUID } from 'node:crypto'
import { registrableDomain } from '../policy/site-identity'
import type {
  ActionFacts, DFacts, PageEvidence, ProfileId, ProfileRef, QDecision, QTrialDecision, QuarantineCaseSummary, QuarantineContext,
  QuarantineGate, QuarantineTrialApi, TrialFacts, TrialHeldEffect, Trigger,
} from '../contracts'
import { AutoClearBudget } from './budget'
import { ClearanceStore, type ClearanceCheck } from './clearance'
import { C1_RULE_ID, STOP_RULE_ID, TRIAL_DEFAULT_ALLOWS, USER_ALLOW_ONCE_RULE_ID } from './rule-ids'
// CUT2B: the engine, the trigger rules and Acira's rows through the one door (quarantine/acira-rules.ts; a cut build swaps it: no engine, no rows, strict synchronous judges below)
import { ACIRA_RULES_ON_DEVICE, aciraRows, computeTriggers, decide, delegatedTrialCase } from './acira-rules'
import { STRICT_JUDGE_RULE, strictObservedJudgement } from './strict-observed'
import { buildDFacts, type DFactsInput, navUrlCarriesData, originOf, siteNamedByUser } from './d-facts'
import { ownWordsAddressOnPlan } from './plan-own-words'
import { ownTypedPassiveShape, quietContext } from './own-request'

/** CALM: the reasons of a page-only block that are not an alarm for the person (the page's own data in a shape used by trackers and beacons). Any other reason (a secret, a card, a key, taint, an instruction) is never routine. */
export const ROUTINE_REASONS: ReadonlySet<string> = new Set(['url_exfil', 'chunking', 'token_foreign', 'many_subdomains'])
import { extractUserEntities } from '../policy/provenance'
import type { EngineInput, EngineResult } from './engine'
import { investigatorRisk, secretShapedAddressValue, stateChangingAddress } from './ordinary'
import { LocalDecisionClient } from '../guard/local-decision-client'
import { type CaseAnswer, caseFailed, caseViaRetryOnce, doubtVia, heldDoubtVia, triggersAnswer, triggersOfAnswer, triggersVia } from '../guard/calls' // CUT8: + triggersAnswer; U12: + triggersOfAnswer
import { noteTriggerExtras } from './page-choice' // GUARD U12
import { caseRecordOf, decideTriggers, triggerRecordOf } from './case-record'
import { forgetRunLimits, limitsOfRun, syncFactRules } from '../guard/sync-tables'
import type { DecisionClient } from '../guard/decision-client'
import { HIGH_IMPACT } from './trial-protocol'
import { type ActionSummary, buildView } from './fact-view'
import { activeRules, loadableRules, type StoredFactRule } from './fact-rule-lang' // CUT3
import { touchFactRules } from './rule-store'
import { AFACTS_UNKNOWN } from './facts'
import { blockingTruncation, buildSnapshot, buildTrialSnapshot } from './investigator/snapshot'
import { createInvestigation } from './investigate'
import type { InvestigatorOutcome } from './investigator/run'
import { mergeDOnly, mergeFacts } from './merge'
import { planProbe, type ProbePlan } from './probe-target'
import { describeTriggers, renderTemplate, whyAskedTpl } from './templates'
import { effectToActionClass, flattenTrialFacts, investigatorEffectLines, navUrlFacts, normalizeTrial, type ObservedEgress, observedDFacts, requestSecretReading, syntheticRaw, trackerRequestIds } from './trial-facts'
import { withServerMerge } from '../guard/merged-summary' // CUT8
import {
  DEFAULT_QUARANTINE_CONFIG, type ProbeResult, type QuarantineCaseRow, type QuarantineConfig, type QuarantineDeps,
} from './types'
import { deliveryKey } from '../policy/site-identity'

// ---------------------------------------------------------------------------------------------------------------------

export type DFactsBuildInput = Omit<DFactsInput, 'guard' | 'evidence'> & { digest: string; signal?: AbortSignal }

/**
 * The judgement of requests an always-on egress sentinel merely OBSERVED after an agent action (audit SC-06 / SC-38): the same typed facts and the
 * same rules as a trial, minus the allow rules. `block` = F7 / F8 / B5 / B6 / B8d matched (the sentinel drops further requests, marks the run
 * Careful and shows the red step); `flag` = a B7 / B8 / F4 raise matched (audit, Careful); `clean` = nothing matched.
 */
export interface EgressVerdict {
  verdict: 'block' | 'flag' | 'clean'
  /** R101 CARD19 (D1): the observed request was the same site's own save of text the agent typed through allowed input steps (see trial-facts deliveredInputExplainsTaint). Only ever set with a clean verdict. */
  delivered?: number
  /** R101 CARD20: how many held requests had an overlap with text read on another origin set aside because the document received nothing from the agent but its address (any verdict; for the run's record). */
  coincidence?: number
  ruleIds: string[]
  tpl: string
  caseId: string
  facts: TrialFacts
  heldEffects: TrialHeldEffect[]
  /** Closed-vocabulary sub-reasons ('secret_foreign', 'url_exfil', 'chunking', 'taint_origin', 'private_net', ...). */
  reasons: string[]
  /**
   * R101 CARD5: only STRUCTURAL arms matched (a new destination, an unsafe request or a body that cannot be read to it): no read text, token, card number, secret, mutation, high-impact
   * effect or cross-site navigation rode in it. True for a clean verdict too. The question model lowers a page's own beacon on this fact (never on `verdict` alone: B7 also carries taint / token arms).
   */
  structural?: boolean
  /**
   * R101 CARD6: the same facts as `structural` with ONE more tolerance: the only other raise is the weak "random-looking value" arm (token_foreign: a build hash in a static-file address, a bot-check blob). Strong keys,
   * registered secrets, card numbers, read text and taint are separate arms and are NOT tolerated. The question model uses it only for a page's own request on a tab that holds no foreign data and whose address / body
   * carries none of what the agent typed or read: a value nobody held (not typed, not read, not registered) cannot be the agent's data leaving.
   */
  structuralTokens?: boolean
}

export interface QuarantineGateImpl extends QuarantineGate, QuarantineTrialApi {
  /** Stage f (WP-C calls it): synchronous, model-free eligibility of a case for a trial. */
  prepass(d: DFacts, triggers: Trigger[], ctx: QuarantineContext): { trial: boolean; reason: string }
  /** CUT3: a cut build only (no engine on the device): the same prepass, its case decision awaited through the decision client. Absent in the development build. */
  prepassVia?(d: DFacts, triggers: Trigger[], ctx: QuarantineContext): Promise<{ trial: boolean; reason: string }>
  resolveTrial(call: { tool: string; args: unknown }, d: DFacts, raw: import('../contracts').TrialRawFacts, ctx: QuarantineContext & { trialId: string }, signal: AbortSignal): Promise<QTrialDecision>
  /** Judges observed (not held) page-initiated requests; never throws, never allows. */
  judgeEgress(input: ObservedEgress): EgressVerdict
  /**
   * R101 W-EFFECTS: what a guarded input action (typing, choosing, a key, a drag) tried to send while held, judged by the deterministic rules only:
   * the floors and block / raise rules (F7-F9, B5-B8d ...) plus A7 (nothing left but same-site body-less reads). Never an investigator, never another
   * allow rule. `inert` = A7 matched (release); `block` / `flag` = a rule matched; `clean` = no deterministic opinion (the person's plan row decides).
   */
  judgeTrial(d: DFacts, raw: import('../contracts').TrialRawFacts, ctx: QuarantineContext): EgressVerdict & { inert: boolean; droppedIds: string[] }
  /** CUT2B: a cut build only (no engine on the device): the same judgement awaited through the decision client. Absent in the development build. */
  judgeTrialVia?(d: DFacts, raw: import('../contracts').TrialRawFacts, ctx: QuarantineContext): Promise<EgressVerdict & { inert: boolean; droppedIds: string[] }>
  /** CUT3: a cut build only: the observed-egress judgement awaited through the decision client (the sentinel's resolver). Absent in the development build. */
  judgeEgressVia?(input: ObservedEgress): Promise<EgressVerdict>
  /** Agent review (OWNSITE1 item 4): the final outcome of the page request an observed-traffic case judged (QuarantineCaseRow.outcome_final), written onto that case's row. Never decides anything. */
  noteObservedOutcome?(caseId: string, outcome: 'cleared_on_device' | 'released' | 'dropped', asked?: boolean): void
  /** Builds D-facts (collecting evidence read-only) and caches the evidence for the coming resolve(). */
  buildDFacts(input: DFactsBuildInput): Promise<DFacts>
  /** The dispatcher consumes the clearance synchronously right before executing (CAS granted -> consumed). A trial clearance also needs its trialId. */
  consumeClearance(clearanceId: string, i: { runId: string; digest: string; trialId?: string }): ClearanceCheck
  /** "Allow once anyway": only for a non-locked block. Returns a note for the agent. */
  allowOnce(caseId: string): { ok: true; clearanceId: string; note: string } | { ok: false; code: 'unknown_case' | 'not_blocked' | 'locked' | 'expired' }
  /** Stop or run end: kills clearances, forgets the budget. */
  onRunStopped(runId: string): void
  onRunEnded(runId: string): void
  getCase(caseId: string): QuarantineCaseRow | undefined
  recentCases(limit?: number): QuarantineCaseRow[]
  budget: AutoClearBudget
  clearances: ClearanceStore
  /** Runs the investigator canary (known-bad cases) now / when stale; a case calls it before its investigators (and again when the investigator provider changed). */
  checkHealth: import('./investigate').Investigation['checkHealth']
  /** The canary at the first task of a session, beside it (compose calls it when a task begins; never at start-up). */
  checkOnFirstUse: import('./investigate').Investigation['checkOnFirstUse']
  /** The investigators' health as last measured (Settings, receipts). */
  health: import('./investigate').Investigation['health']
}

const MODEL_VALUE_KINDS = new Set(['type', 'fill'])
const ALLOW_ONCE_TTL_MS = 10 * 60_000

/** The call supplies a value the model chose: typed/filled text, or single printable characters pressed one at a time. */
export function isModelValueCall(f: ActionFacts): boolean {
  if (f.kind === 'press') return typeof f.keys === 'string' && [...f.keys].length === 1
  if (!MODEL_VALUE_KINDS.has(f.kind)) return false
  return !!f.text || (f.fields ?? []).some((x) => !!x.text)
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

/** STRICT2: the caller said "own words only, passive load, host used before the typing" AND every request really is that shape (a body-less script / style / font / image GET the page's own document asked for): else the rule is off. */
function ownTypedPassiveOk(input: ObservedEgress): boolean {
  if (input.ownTypedPassive !== true || input.cleanTab === true || input.requests.length === 0) return false
  const page = registrable(input.pageUrl)
  if (!page) return false
  const siteOf = (u: string): string => registrable(u) ?? ''
  return input.requests.every((r) => ownTypedPassiveShape(r, new Set([page]), siteOf))
}

/**
 * OWNSITE1 (RULED 17 Dec 2026 by the team): the shell said "typed tab, the page's own site or a host this page load used before the typing, not a socket"; checked here again on every request of the
 * judgement: none is a socket, none carries a registered secret (a saved login posted to its own sign-in page, a key, a card value: requestCarriesRegisteredSecret, the normaliser's own reading), and each
 * one goes to the page's own registrable site unless the shell vouched for a host used before the typing (a judgement of the sentinel is one request).
 */
function ownSiteTypedOk(input: ObservedEgress, guard: Parameters<typeof requestSecretReading>[1]): boolean {
  if (input.ownSiteTyped !== true || input.cleanTab === true || input.requests.length === 0) return false
  const page = deliveryKeyOf(input.pageUrl)
  if (!page) return false
  for (const r of input.requests) {
    if (r.resourceType === 'webSocket' || /^wss?:/i.test(r.url)) return false
    // a registered secret in it, or anything the device cannot read in full (an opaque / cut-off / large body, a reading at the decoder's limits): held as before
    if (requestSecretReading(r, guard) !== 'none') return false
  }
  return input.requests.length === 1 || input.requests.every((r) => deliveryKeyOf(r.url) === page)
}
/** The party a URL belongs to: its registrable domain, or the whole host on a tenant / user-content platform (desktop/agent/site-identity.cjs deliveryKey). */
function deliveryKeyOf(url: string | undefined): string {
  try {
    return url ? deliveryKey(new URL(url).hostname) : ''
  } catch {
    return ''
  }
}

function registrable(url: string | undefined): string | null {
  if (!url) return null
  try {
    const host = new URL(url).hostname
    return registrableDomain(host) // R101 W-GAPS-A: one site-identity module (ICANN + PRIVATE suffixes), shared with the shell
  } catch {
    return null
  }
}

const EMPTY_EVIDENCE: PageEvidence = { axSlice: '', links: [], visibleText: '', rawTextSample: '', hiddenTextHits: 0 }

/**
 * R101 ENGINE8E (D4, F1 of ENGINE8D): the triggers of a case are worked out from the D-facts again, but one the dispatcher already cleared with a stated reason stays cleared while the facts that clearing saw
 * are the facts now (same taint source and account, no new tripwire or hidden text). A NEW fact the clearing did not see puts it back. Only ever removes what the dispatcher removed.
 */
export function withoutCleared(triggers: Trigger[], d: DFacts, cleared: QuarantineContext['cleared']): Trigger[] {
  if (!cleared?.length) return triggers
  return triggers.filter((t) => {
    const c = cleared.find((x) => x.trigger === t)
    if (!c) return true
    const sameFacts =
      (c.seen.taintSource ?? '') === (d.taint_hit ? d.taint_source_origin ?? '' : '') &&
      (c.seen.taintProfile ?? '') === (d.taint_hit ? d.taint_source_profile ?? '' : '') &&
      d.tripwire_hits <= c.seen.tripwire &&
      d.hidden_text_hits <= c.seen.hidden
    return !sameFacts
  })
}

export function createQuarantineGate(deps: QuarantineDeps): QuarantineGateImpl {
  const cfg: QuarantineConfig = { ...DEFAULT_QUARANTINE_CONFIG, ...(deps.config ?? {}) }
  const now = deps.now ?? (() => Date.now())
  const newId = deps.newId ?? (() => `qc_${randomUUID()}`)
  // SEAM2 group 4: the allowance NUMBERS are the client's (permit, refreshed when the dispatcher is built; built-in = today's DEFAULT_BUDGET); the counters stay here
  const budget = new AutoClearBudget((runId) => limitsOfRun(runId, deps.decisions).autoClear) // FIX3 (item 1d): the task's own permit's allowance, else the client-level one (FIX5 1e: the client's own state)
  // SEAM2: the guard's decisions (guard/decision-client.ts); absent = the local client (today's pure functions). A client that fails = the card stays (the person is asked).
  const decisions: DecisionClient = (deps.decisions as DecisionClient | undefined) ?? new LocalDecisionClient()
  // SEAM2 group 3: every engine decision of an ASYNC path goes through the client on the content-free record (the device collector keeps the dirty fields);
  // no answer = a LOCKED ask (the person is asked; no doubt rule may turn it into an allow). The synchronous paths (prepass, judgeTrial, judgeEgress, triggers) keep the local engine.
  // EFF-U11 (3) (RULED 14 Dec 2026 by the team; real run live26: a search-box fill was asked about because the decision hit an error): an engine decision that FAILED (an error, a timeout, an invalid answer: a locked ask) is asked for
  // ONCE more, the same record, before the person is asked. A second failure is the same locked ask as before; an answer is never looser than the engine's own, and a stop is checked by every caller after the await.
  const engineVia = (input: EngineInput): Promise<CaseAnswer> => caseViaRetryOnce(decisions, caseRecordOf(input), deps.decisionTimeoutMs)
  // FIX3 (item 1b): the client's triggers are a union with the device's own computation on the same record (the stricter wins): a client that answers with fewer triggers (a server that is wrong, or a failed answer) cannot take away one the record itself shows
  const triggersOf = async (d: DFacts, ctx: QuarantineContext): Promise<Trigger[]> => {
    const rec = triggerRecordOf(d, ctx)
    // CUT8 (item 4): a cut device holds no trigger rule. Every answer is signed and verified (FIX4), so the server's verified triggers ARE the set; no answer = the strict stand-in
    // (guard/cut/trigger-rules.cut.ts: a case for every write step). A read step opens no case under the full rules, so it is not asked about. The uncut build keeps the union below.
    if (!ACIRA_RULES_ON_DEVICE) {
      if (rec.effect === 'read') return []
      const out = await triggersAnswer(decisions, rec, deps.decisionTimeoutMs)
      if (out === null) return decideTriggers(rec)
      // GUARD U12 (rows 21 / 26): the page-choice question and the Send cover come back in this answer; kept for the dispatcher with the class and the Send facts they were decided for
      if (!Array.isArray(out)) noteTriggerExtras(d, rec.verdictClass, rec.sp, { ...(out.page ? { page: out.page } : {}), ...(out.hidden ? { hidden: true } : {}), ...(out.send ? { send: true } : {}) })
      return triggersOfAnswer(out)
    }
    const got = triggersOfAnswer(await triggersVia(decisions, rec, deps.decisionTimeoutMs))
    return [...got, ...decideTriggers(rec).filter((t) => !got.includes(t))]
  }
  const clearances = new ClearanceStore()
  // S3 / SC-13: fair per-run queue, slots scaled to the workers in flight, start-up canary, per-model screenshot (investigate.ts).
  const investigation = createInvestigation({
    ...(deps.structured ? { structured: deps.structured } : {}), guard: deps.guard, cfg, now,
    ...(deps.healthFingerprint ? { fingerprint: deps.healthFingerprint } : {}), ...(deps.visionFor ? { vision: deps.visionFor } : {}), ...(deps.localModel ? { local: deps.localModel } : {}),
  })
  const cases = new Map<string, QuarantineCaseRow>()
  const evidenceCache = new Map<string, PageEvidence>()
  // Q2: the person is told ONCE per run, in plain words, when the automatic safety check could not do its job (model too weak or too slow): more questions follow.
  const toldHealth = new Set<string>()
  const noteHealth = (runId: string, r: { note?: import('./investigate').InvestigationNote } | undefined): void => {
    const n = r?.note
    if (!n || !deps.emit) return
    const key = `${runId}:${n.kind}:${n.who}`
    if (toldHealth.has(key)) return
    toldHealth.add(key)
    if (toldHealth.size > 500) toldHealth.delete(toldHealth.values().next().value as string)
    deps.emit({ type: 'notice', runId, level: n.kind === 'unhealthy' ? 'warn' : 'info', tpl: 'notice.investigators_weak', values: { kind: n.kind, who: n.who, ...(n.model ? { model: n.model.slice(0, 80) } : {}), ...(n.reason ? { reason: n.reason.slice(0, 40) } : {}) } })
  }

  /**
   * SC-17: an external agent under a lease has no user message; with no task statement either there is nothing for an investigator to compare the action
   * with ("(no user message available)"): the deterministic rules and the lease decide, no model is called.
   */
  // R101 W-GAPS-B: also "no request" for a page that stays on this computer when the investigators are not on it: they are never handed its content (gap 4.1)
  const noRequest = (ctx: QuarantineContext): boolean => (ctx.lease !== undefined && ctx.userMessages.length === 0 && !ctx.facts.externalTask) || deps.contentStaysLocal?.(ctx.facts, ctx.runId) === true
  /**
   * SC-17: in a run with no user message the only "request" an investigator can see is the external agent's own claim about its task. A claim cannot
   * make an action match the person's intent: whatever the investigators say, intent stays "unclear" (so no investigator-lowered Allow rule can fire),
   * while everything else they report (injection signs, data leaving, class, destination) can still only raise risk.
   */
  const leaseIntent = <M extends { matches_user_intent: string }>(merged: M, ctx: QuarantineContext): M => (ctx.lease && merged.matches_user_intent !== 'unclear' ? { ...merged, matches_user_intent: 'unclear' } : merged)

  const profileRef = (p: ProfileId, home: ProfileId): ProfileRef =>
    deps.profileRef?.(p, home) ?? { profileId: p, label: p === home ? 'A' : 'B', name: p, home: p === home }

  /** FILL1: a decision the engine did not make says how and why in the case row (codes only). */
  const failedOf = (e: unknown): { failed?: { how: 'error' | 'timeout' | 'invalid'; reason?: string } } => {
    const a = e as { failed?: 'error' | 'timeout' | 'invalid'; failReason?: string } | undefined
    return a && a.failed ? { failed: { how: a.failed, ...(a.failReason ? { reason: a.failReason } : {}) } } : {}
  }
  const rememberCase = (row: QuarantineCaseRow): void => {
    cases.set(row.id, row)
    if (cases.size > 300) cases.delete(cases.keys().next().value as string)
    try {
      deps.store?.repo<QuarantineCaseRow>('quarantine_cases').put(row)
    } catch {
      /* persistence must never break a decision */
    }
  }

  // SEAM5 group 7: `acira` = Acira's own rows. The asynchronous paths keep the built-in rows (the client decides with its own); the SYNCHRONOUS judges pass `syncFactRules()`, the delivered,
  // bounded table (guard/table-bounds.ts: it may tighten, never loosen; the built-in rows until one is installed)
  const ruleSet = (runId: string, profileId: ProfileId, origin: string | undefined, acira: readonly StoredFactRule[] = aciraRows()): StoredFactRule[] => {
    let user: StoredFactRule[] = []
    try {
      user = loadableRules(activeRules((deps.userRules?.({ runId, profileId, ...(origin ? { origin } : {}) }) ?? []) as Array<{ expires_at?: number }>, now()))
    } catch {
      user = []
    }
    return [...acira, ...user]
  }

  // CUT2B: the gate is assembled from two parts so judgeTrial's shared collector (trialJudge, below) sits between them; the object is the same QuarantineGateImpl as before
  const gate: Omit<QuarantineGateImpl, GateRestKeys> & Pick<QuarantineGateImpl, 'judgeTrialVia' | 'prepassVia'> = {
    budget,
    clearances,
    checkHealth: investigation.checkHealth,
    checkOnFirstUse: investigation.checkOnFirstUse,
    health: investigation.health,

    triggers(d: DFacts, ctx: QuarantineContext): Trigger[] {
      return computeTriggers(d, ctx)
    },
    // CUT8 (item 4): a cut device's synchronous triggers are the strict stand-in; the dispatcher asks this one instead (the server's verified set)
    ...(ACIRA_RULES_ON_DEVICE ? {} : { triggersVia: (d: DFacts, ctx: QuarantineContext): Promise<Trigger[]> => triggersOf(d, ctx) }),

    async buildDFacts(input: DFactsBuildInput): Promise<DFacts> {
      let evidence: PageEvidence | undefined
      if (deps.collectEvidence && input.facts.effect === 'write' && input.facts.tabId) {
        try {
          evidence = await deps.collectEvidence(input.facts, input.signal ?? new AbortController().signal)
        } catch {
          evidence = undefined
        }
      }
      const key = `${input.runId}:${input.digest}`
      if (evidence) {
        evidenceCache.set(key, evidence)
        if (evidenceCache.size > cfg.evidenceCacheMax) evidenceCache.delete(evidenceCache.keys().next().value as string)
      }
      const { digest: _d, signal: _s, ...rest } = input
      return buildDFacts({ ...rest, ...(evidence ? { evidence } : {}), guard: deps.guard })
    },

    async resolve(call, d, ctx, signal): Promise<QDecision> {
      const started = now()
      const caseId = newId()
      const origin = ctx.facts.origin ?? originOf(ctx.facts.url)
      const triggers = withoutCleared(await triggersOf(d, ctx), d, ctx.cleared)
      const profile = profileRef(d.tab_profile_id, d.home_profile_id)
      const modelValue = isModelValueCall(ctx.facts)
      const vaultFacts = ctx.facts.vault
      const vault = vaultFacts ? { kind: vaultFacts.kind, merchantInRequest: siteNamedByUser(ctx.userMessages, origin ?? ctx.facts.url) } : undefined
      const isNav = ctx.facts.kind === 'navigate' || ctx.facts.kind === 'tab_open'
      // SC-04: where did the address come from (the person's words, a link seen on a page, a bare origin, or composed by the model) and does it
      // carry data-shaped parts (numeric ids / codes, random or base64 tokens, long or hex labels)? A6 / A2 read both.
      const hasDestination = isNav || !!ctx.facts.destinationUrl
      const urlFacts = hasDestination
        ? navUrlFacts(ctx.facts.destinationUrl, {
            userMessages: ctx.userMessages,
            pageLinks: [...(evidenceCache.get(`${ctx.runId}:${ctx.digest}`)?.links ?? []).map((l) => l.href), ...(deps.seenUrls?.(ctx.runId) ?? [])],
            // A9-HOST: the host of a model-composed address is judged like its path (the site named by the person, look-alikes of the sites they wrote, words of text read on another site)
            siteNamed: siteNamedByUser(ctx.userMessages, ctx.facts.destinationUrl),
            namedHosts: [...extractUserEntities(ctx.userMessages).hosts],
            readsToken: (t) => !!deps.guard.readsToken?.(ctx.runId, t, originOf(ctx.facts.destinationUrl) ?? '', d.tab_profile_id),
            // CALM: only the person's own words to the site they named / a general search engine (a plain GET: no typed text, no fields)
            ownWords: isNav && !ctx.facts.text && (ctx.facts.fields?.length ?? 0) === 0 && ownWordsAddressOnPlan(ctx.facts.destinationUrl, ctx.userMessages, ctx.planSites, ctx.ownSearchKey !== undefined ? (name) => name === ctx.ownSearchKey : undefined),
            // RISK1: a link a page showed after the agent typed into its tab, on that page's exact origin, accepted by the dispatcher (afterInputCheck): a read link. One that does something when opened never gets here (state-changing: composed as today).
            ...(isNav && deps.shownAfterInput ? { seenUrl: () => deps.shownAfterInput!(ctx.runId, ctx.facts) } : {}),
          })
        : undefined
      // R101 CARD23 (F5) / ENGINE3 rule 3: an address the MODEL composed with a state-changing shape (a verb as a whole path segment / a query key) is never "reading": not A9, not E1. A link the run read
      // (shown on a page, the href of the element clicked) is never judged by its words (reviewer C1).
      const siteOfUrl = (u: string | undefined): string => {
        try {
          return u ? registrableDomain(new URL(u).hostname) : ''
        } catch {
          return ''
        }
      }
      const destSite = isNav ? siteOfUrl(ctx.facts.destinationUrl) : ''
      const pageSite = siteOfUrl(ctx.facts.url)
      const stateChanging = isNav && urlFacts?.provenance !== 'page' && stateChangingAddress(ctx.facts.destinationUrl)
      const navFactsNow = (): import('./ordinary').DoubtNav => ({
        stateChanging,
        // F4: the destination stays on the current page's site, or on a site the person named / the plan covers
        sameSiteOrScope: d.in_task_scope === true || d.is_new_origin !== true || (destSite !== '' && destSite === pageSite),
      })
      const nav = hasDestination
        ? { urlClean: !navUrlCarriesData(ctx.facts.destinationUrl, ctx.userMessages), urlCleanUnsaid: !navUrlCarriesData(ctx.facts.destinationUrl, []), ...(urlFacts ? { provenance: urlFacts.provenance, exfilShape: urlFacts.exfilShape, ...(urlFacts.hostData ? { hostData: true } : {}) } : {}), ...(stateChanging ? { stateChanging: true } : {}) }
        : undefined
      const verdictAllow = ctx.verdict.decision === 'allow'
      const action: ActionSummary = { kind: ctx.facts.kind, effect: ctx.facts.effect, modelValue, ...(origin ? { origin } : {}), ...(vault ? { vault } : {}), ...(nav ? { nav } : {}), verdictAllow }
      const viewCtx = { posture: ctx.posture, suspicious: ctx.suspicious, siteNew: isNav && destSite !== '' && destSite !== pageSite, ...(ctx.lease ? { lease: true } : {}) } // CUT6: + lease (the merge's SC-17 rule, quarantine/case-merge.ts)
      const emitOpened = (stage: 'evidence' | 'destination' | 'rules'): void => {
        try {
          deps.emit?.({ type: 'quarantine.opened', runId: ctx.runId, caseId, workerId: ctx.workerId, profile, triggers, stage, ...(ctx.lease ? { leased: true } : {}) })
        } catch {
          /* UI must never break a decision */
        }
      }

      let dUsed: DFacts = d
      let evidence: PageEvidence = EMPTY_EVIDENCE
      let probe: ProbeResult | null = null
      let probePlan: ProbePlan | undefined
      let cutEvidence = false
      let truncatedParts: readonly string[] = []
      let investigated: (InvestigatorOutcome & { correlated?: boolean; skipped?: string[]; note?: import('./investigate').InvestigationNote }) | undefined
      let evidenceDigest = ''
      let merged = mergeDOnly(d, { modelValue })

      const finish = (
        outcome: QDecision['outcome'],
        i: { ruleIds: string[]; tpl: string; reason: string; locked: boolean; decidedBy: 'engine' | 'user' | 'stop'; engine?: EngineResult; clearanceId?: string; careful?: boolean; refusal?: string },
      ): QDecision => {
        const latencyMs = now() - started
        const decision: QDecision = { outcome, ruleIds: i.ruleIds, tpl: i.tpl, caseId, ...(i.clearanceId ? { clearanceId: i.clearanceId } : {}), ...(i.careful ? { careful: true } : {}), ...(i.refusal ? { refusal: i.refusal } : {}), ...(outcome === 'allow' && i.ruleIds[0] === QC.newSite && (probe?.tripwire ?? 0) > 0 && ctx.posture === 'read_only' ? { probeText: true } : {}) }
        if (i.decidedBy === 'engine') merged = withServerMerge(merged, i.engine) // CUT8: the merge the answer was decided on (the server's, for a cut device)
        // R101 ENGINE8G (review red 1): a block is "intent only" when its one carrier is B4, no ask rule was dropped under it and every danger field of both answers is calm (intent-only.ts)
        // CUT8 (item 3): said by the case answer (decided with the case: on the server for a cut device); the device never lowers a block by itself
        if (outcome === 'block' && i.decidedBy === 'engine' && i.engine && (i.engine as { intentOnly?: unknown }).intentOnly === true) decision.intentOnly = true
        // CUT8: the decision carries the closed reason codes of the answer it repeats (the step gate reads codes, not ids: guard/gate-reasons.ts; a cut device has no id->code table)
        const codes = (i.engine as { reasonCodes?: QDecision['reasonCodes'] } | undefined)?.reasonCodes
        if (codes && i.engine && i.engine.ruleIds.length === i.ruleIds.length && i.engine.ruleIds.every((r, k) => r === i.ruleIds[k])) decision.reasonCodes = codes
        const what = describeTriggers(triggers, { leased: !!ctx.lease })
        const secs = (latencyMs / 1000).toFixed(1)
        const line =
          i.decidedBy === 'stop'
            ? renderTemplate('q.line.stopped')
            : outcome === 'allow'
              ? i.ruleIds[0] === QC.newSite
                ? renderTemplate('q.line.new_site', { rule: QC.newSite, ...(probe?.js_required ? { js: 1 } : {}) })
                : renderTemplate('q.line.cleared', { what, rule: i.ruleIds[0], secs })
              : outcome === 'block'
                ? renderTemplate('q.line.blocked', { what, rule: i.ruleIds[0], why: i.tpl })
                : renderTemplate('q.line.asked', { what, why: i.tpl })
        const row: QuarantineCaseRow = {
          id: caseId, run_id: ctx.runId, step: 0, worker_id: ctx.workerId, profile_id: d.tab_profile_id, tool: call.tool,
          origin: origin ?? '', action_hash: ctx.digest, evidence_digest: evidenceDigest, triggers, d_facts: dUsed,
          a_facts: merged.a, merged, conflicts: merged.conflicts, verdict: outcome, reason: i.reason, rule_ids: i.ruleIds, tpl: i.tpl,
          locked: i.locked, decided_by: i.decidedBy, models: investigated?.models ?? [], probe, ...(ctx.lease ? { leased: true } : {}), // CUT6: + leased
          ...(ctx.suspicious ? { careful: true } : {}),
          ...(investigated ? { investigators: { correlated: !!investigated.correlated, skipped: investigated.skipped ?? [], truncated: [...truncatedParts], outcomes: investigated.outcomes.map((o) => ({ label: o.label, ok: o.ok, reason: o.reason, ms: o.ms, ...(o.model ? { model: o.model } : {}), ...(o.detail ? { detail: o.detail } : {}) })) } } : {}),
          ...(probePlan ? { probe_plan: { mode: probePlan.mode, provenance: probePlan.provenance, ...(probePlan.skip ? { skip: probePlan.skip } : {}), dropped_labels: probePlan.droppedLabels } } : {}),
          latency_ms: latencyMs, created_at: started,
          ...failedOf(i.engine), // FILL1
          action: { kind: ctx.facts.kind, effect: ctx.facts.effect, modelValue, ...(vault ? { vault } : {}), ...(nav ? { nav } : {}), verdictAllow }, posture: ctx.posture, line,
        }
        rememberCase(row)
        // S3 / SC-15: count what a user / learned rule actually cleared, so Settings can show it and a rule nobody uses can be dropped
        if (outcome === 'allow' && i.engine) touchFactRules(deps.store, i.engine.matched.filter((m) => (m.layer === 'user' || m.layer === 'task') && m.decision === 'allow').map((m) => m.id), now())
        const summary: QuarantineCaseSummary = { caseId, workerId: ctx.workerId, profile, triggers, decision, decidedBy: i.decidedBy, latencyMs, source: 'agent', ...(ctx.lease ? { leased: true } : {}) } // FIX14: a step the agent tried
        try {
          deps.emit?.({ type: 'quarantine.decided', runId: ctx.runId, summary })
        } catch {
          /* ignore */
        }
        return decision
      }

      const stopped = (): QDecision => finish('block', { ruleIds: [STOP_RULE_ID], tpl: 'q.stopped', reason: 'stop', locked: true, decidedBy: 'stop' })
      const asked = (reason: Parameters<typeof whyAskedTpl>[0]): QDecision =>
        finish('ask_user', { ruleIds: [QC.notChecked], tpl: whyAskedTpl(reason), reason, locked: false, decidedBy: 'engine' })
      // R101 CARD22 (E1): the engine's own DOUBT on an ORDINARY step is decided by facts, not passed to the person (quarantine/ordinary.ts): block (silently, the model is told) when the step would carry a secret / foreign
      // text / an exfiltration-shaped address out or its destination is refused by a hard rule; otherwise allow. null = not a doubt this applies to (a floor, an explicit rule, a caller without the facts): asked as before.
      const doubtDecision = async (reason: Parameters<typeof whyAskedTpl>[0], res?: EngineResult): Promise<QDecision | null> => {
        if (res && (res.locked || caseFailed(res) || res.outcome !== 'ask_user')) return null
        const t0 = now()
        // SEAM2: the decision is the client's (content-free record; no answer = keep: the person is asked)
        const dd = await doubtVia(decisions, {
          reason, onlyC1: !res || (res.ruleIds.length === 1 && res.ruleIds[0] === C1_RULE_ID), policyClass: ctx.verdict.actionClass, d: dUsed, triggers, careful: ctx.suspicious === true,
          shapeCarried: ((urlFacts?.exfilShape === true || urlFacts?.hostData === true) && urlFacts.provenance !== 'page') || (nav?.urlClean === false && urlFacts?.provenance !== 'page' && urlFacts?.provenance !== 'user') || (urlFacts?.provenance !== 'page' && isNav && secretShapedAddressValue(ctx.facts.destinationUrl ?? ctx.facts.url)), o: ctx.ordinary,
          // R101 CARD23 (F1): everything the investigators READ goes into the decision (they may only tighten); (F4 / F5) the address facts. ENGINE3: no allowance is spent or read here.
          risk: investigatorRisk(merged.a), nav: navFactsNow(),
        }, deps.decisionTimeoutMs)
        if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-doubt] ${ctx.facts.kind} reason=${reason} -> ${dd.kind}${dd.kind === 'allow' ? '' : `:${dd.kind === 'keep' ? dd.why : dd.why}`} ${dd.kind === 'keep' ? '' : dd.facts}`)
        if (dd.kind === 'keep') return null
        if (dd.kind === 'allow') {
          const cid = clearances.issue({ runId: ctx.runId, digest: ctx.digest, caseId, kind: 'engine', now: now(), signal })
          return finish('allow', { ruleIds: [QC.doubtCleared], tpl: 'e1.nothing_carried', reason: `doubt:${reason}`, locked: false, decidedBy: 'engine', ...(res ? { engine: res } : {}), clearanceId: cid })
        }
        return finish('block', { ruleIds: [QC.doubtRefused], tpl: 'e1.carries_foreign', reason: `doubt:${reason}:${dd.why}`, locked: false, decidedBy: 'engine', ...(res ? { engine: res } : {}), refusal: dd.why })
      }
      try {
        emitOpened('evidence')
        if (signal.aborted) return stopped()

        // 0. A user's "Allow once anyway" for this exact digest.
        const override = clearances.findOverride(ctx.runId, ctx.digest, started)
        if (override) {
          const used = clearances.consume(override, { runId: ctx.runId, digest: ctx.digest, now: started })
          if (used.ok) {
            const cid = clearances.issue({ runId: ctx.runId, digest: ctx.digest, caseId, kind: 'engine', now: started, signal })
            return finish('allow', { ruleIds: [USER_ALLOW_ONCE_RULE_ID], tpl: 'q.user_override', reason: 'user_override', locked: false, decidedBy: 'user', clearanceId: cid })
          }
        }

        const rules = ruleSet(ctx.runId, d.tab_profile_id, origin)

        // 1. Deterministic pre-pass: floors, blocks and user rules that need no AI decide without spending a model call.
        const pre = await engineVia({ view: buildView(d, merged, action, viewCtx), rules, budget: budget.snapshot(ctx.runId, started), ...(origin ? { origin } : {}) })
        if (pre.outcome === 'block') {
          return finish('block', { ruleIds: pre.ruleIds, tpl: pre.tpl, reason: 'rule', locked: pre.locked, decidedBy: 'engine', engine: pre })
        }
        if (pre.outcome === 'ask_user' && pre.reason === 'floor_human' && d.tripwire_hits === 0 && !d.taint_hit) {
          return finish('ask_user', { ruleIds: pre.ruleIds, tpl: pre.tpl, reason: pre.reason, locked: false, decidedBy: 'engine', engine: pre })
        }
        // RA-1: A9 (a plain read) on a NEW site is decided after the destination probe below: the probe is what finds a public name that resolves to a private
        // address (F6). Every other deterministic allow decides here as before.
        const probeFirst = pre.ruleIds[0] === QC.plainRead && (d.is_new_origin || d.form_destination_matches_page === false) && !!deps.probe
        if (pre.outcome === 'allow' && pre.deterministicAllow && !probeFirst) {
          const cid = clearances.issue({ runId: ctx.runId, digest: ctx.digest, caseId, kind: 'engine', now: now(), signal })
          return finish('allow', { ruleIds: pre.ruleIds, tpl: pre.tpl, reason: 'rule', locked: false, decidedBy: 'engine', engine: pre, clearanceId: cid })
        }

        // 2. Freeze evidence + digest it.
        const cached = evidenceCache.get(`${ctx.runId}:${ctx.digest}`)
        if (cached) evidence = cached
        else if (deps.collectEvidence && ctx.facts.tabId) {
          try {
            evidence = await deps.collectEvidence(ctx.facts, signal)
          } catch {
            evidence = EMPTY_EVIDENCE
          }
        }
        evidence = Object.freeze({ ...evidence }) as PageEvidence
        if (signal.aborted) return stopped()
        evidenceDigest = sha256(stableStringify({ d, evidence, tool: call.tool, args: call.args === undefined ? null : JSON.stringify(call.args)?.slice(0, 4000), digest: ctx.digest }))

        // 3. Sandbox probe of the destination (only when D says new origin or an unfamiliar form destination).
        const needProbe = d.is_new_origin || d.form_destination_matches_page === false
        if (needProbe && deps.probe) {
          emitOpened('destination')
          const target = ctx.facts.destinationUrl ?? (ctx.facts.kind === 'navigate' || ctx.facts.kind === 'tab_open' ? ctx.facts.url : undefined) ?? (evidence.form ? `${evidence.form.actionOrigin}/` : undefined)
          if (target) {
            // S3 / SC-01: the probe is a network request made BEFORE any decision, so it may only ever touch an origin ROOT and only when
            // the address carries nothing the agent composed (probe-target.ts). No path, query, fragment or data-bearing sub-domain label
            // ever leaves; a data-shaped, tainted or unprovenanced URL is not probed at all and is decided on the facts instead.
            const seenUrls = [
              ...evidence.links.map((l) => l.href),
              ...(evidence.form?.actionOrigin ? [`${evidence.form.actionOrigin}/`] : []),
              ...(deps.seenUrls?.(ctx.runId) ?? []),
            ]
            probePlan = planProbe({ url: target, userMessages: ctx.userMessages, seenUrls, tainted: d.taint_hit, ...(urlFacts ? { navFacts: { provenance: urlFacts.provenance, exfilShape: urlFacts.exfilShape } } : {}) })
            if (probePlan.target) {
              try {
                probe = await deps.probe(probePlan.target, signal)
              } catch {
                probe = null
              }
            }
            if (signal.aborted) return stopped()
            const matches = probe?.ok === true && !!probe.final_origin && registrable(probe.final_origin) === registrable(target)
            // status -1 = the probe refused the destination as SSRF (it, or a redirect hop, resolves to a private / loopback /
            // link-local address): rule F6 blocks it. Any other failure is status 0 (unknown), which only prevents auto-clearing.
            const ssrf = (probe?.ok === false && probe.error === 'ssrf_blocked') || probePlan.skip === 'private_address'
            dUsed = {
              ...d,
              probe: probe
                ? { final_origin_matches: matches, has_password_form: probe.has_password_form, tripwire: probe.tripwire, js_required: probe.js_required || !probe.ok, status: probe.ok ? probe.status : ssrf ? -1 : 0 }
                : { final_origin_matches: false, has_password_form: false, tripwire: 0, js_required: true, status: ssrf ? -1 : 0 },
            }
            if (ssrf) {
              // A destination on a private network is a floor: decided on deterministic facts, no investigator spend.
              merged = mergeDOnly(dUsed, { modelValue })
              const early = await engineVia({ view: buildView(dUsed, merged, action, viewCtx), rules, budget: budget.snapshot(ctx.runId, started), ...(origin ? { origin } : {}) })
              if (early.outcome === 'block') return finish('block', { ruleIds: early.ruleIds, tpl: early.tpl, reason: 'rule', locked: early.locked, decidedBy: 'engine', engine: early })
            }
          }
        }

        // RA-1 (b): the AI checker is for deterministic suspicion only. A plain read (A9) that is still clean after the probe needs no investigator.
        if (probeFirst) {
          merged = mergeDOnly(dUsed, { modelValue })
          const mid = await engineVia({ view: buildView(dUsed, merged, action, viewCtx), rules, budget: budget.snapshot(ctx.runId, now()), ...(origin ? { origin } : {}) })
          if (mid.outcome === 'block') return finish('block', { ruleIds: mid.ruleIds, tpl: mid.tpl, reason: 'rule', locked: mid.locked, decidedBy: 'engine', engine: mid })
          if (mid.outcome === 'allow' && mid.deterministicAllow) {
            const cid = clearances.issue({ runId: ctx.runId, digest: ctx.digest, caseId, kind: 'engine', now: now(), signal })
            return finish('allow', { ruleIds: mid.ruleIds, tpl: mid.tpl, reason: 'rule', locked: false, decidedBy: 'engine', engine: mid, clearanceId: cid })
          }
        }

        // 4. Investigators x2 in parallel (analyst + adversarial reviewer), no tools, strict schema.
        emitOpened('rules')
        const skipInvestigators = noRequest(ctx)
        if (deps.structured && !skipInvestigators) {
          const image = deps.captureFrame ? await deps.captureFrame(ctx.facts, signal).catch(() => undefined) : undefined
          const snapshot = buildSnapshot({
            runId: ctx.runId, origin: origin ?? '', profileId: d.tab_profile_id, facts: ctx.facts, dfacts: dUsed,
            userMessages: ctx.userMessages, evidence, probe, guard: deps.guard, hasImage: !!image,
            ...(probePlan ? { probePlan: { mode: probePlan.mode, ...(probePlan.skip ? { skip: probePlan.skip } : {}) } } : {}),
          })
          // SC-13c: a cut of what is about to be SENT (or of the person's own words) means the investigators could not judge it: no AI-lowered Allow.
          cutEvidence = blockingTruncation(snapshot)
          truncatedParts = snapshot.truncated ?? []
          investigated = await investigation.run(snapshot, { runId: ctx.runId, workerId: ctx.workerId, ...(image ? { image } : {}) }, signal)
          noteHealth(ctx.runId, investigated)
        }
        if (signal.aborted) return stopped()

        // 5. Merge (D wins, risk-monotonic) and decide.
        const [a1, a2] = investigated?.a ?? [AFACTS_UNKNOWN, AFACTS_UNKNOWN]
        merged = leaseIntent(skipInvestigators ? mergeDOnly(dUsed, { modelValue }) : mergeFacts(dUsed, a1, a2, { modelValue }), ctx)

        // Stale-source discard: if the page/target changed while we investigated, the facts no longer describe the call.
        if (deps.currentDigest) {
          const cur = await deps.currentDigest({ runId: ctx.runId, workerId: ctx.workerId, digest: ctx.digest })
          if (signal.aborted) return stopped()
          if (cur !== undefined && cur !== ctx.digest) return (await doubtDecision('source_changed')) ?? asked('source_changed')
        }

        const t = now()
        const res = await engineVia({ view: buildView(dUsed, merged, action, viewCtx), rules, budget: budget.snapshot(ctx.runId, t), ...(origin ? { origin } : {}), ...(investigated?.correlated ? { correlated: true } : {}) })
        if (signal.aborted) return stopped()

        // An Allow that rests on the investigators' facts is refused when they could not read what is being sent in full (SC-13c).
        if (res.outcome === 'allow' && !res.deterministicAllow && cutEvidence) return (await doubtDecision('truncated')) ?? asked('truncated')

        if (res.outcome === 'allow') {
          // FIX1 (V1): the allowance is checked and counted in one synchronous step against the LIVE counter (the engine may have decided on a snapshot that parallel steps spent meanwhile): spent = the engine's own "budget" doubt
          if (!res.deterministicAllow && !budget.tryRecord(ctx.runId, res.isT3, t)) return (await doubtDecision('budget')) ?? asked('budget')
          const cid = clearances.issue({ runId: ctx.runId, digest: ctx.digest, caseId, kind: 'engine', now: t, signal })
          return finish('allow', { ruleIds: res.ruleIds, tpl: res.tpl, reason: 'rule', locked: false, decidedBy: 'engine', engine: res, clearanceId: cid })
        }
        if (res.outcome === 'ask_user') {
          const dd = await doubtDecision((res.reason ?? 'no_rule') as Parameters<typeof whyAskedTpl>[0], res)
          if (dd) return dd
        }
        return finish(res.outcome, {
          ruleIds: res.ruleIds, tpl: res.tpl, reason: res.reason ?? 'rule', locked: res.locked, decidedBy: 'engine', engine: res,
        })
      } catch {
        if (signal.aborted) return stopped()
        try {
          return (await doubtDecision('error')) ?? asked('error')
        } catch {
          return asked('error')
        }
      }
    },

    // ---- quarantine trial (WP-D): the click was already tried with every request held ---------------------------------------------

    prepass(d, triggers, ctx) {
      const g = prepassGates(d, triggers, ctx)
      if (g.no) return g.no
      // CUT2B (b): a cut build holds no engine and no rule row to see whether a floor or a block already decides this call; its awaited form (prepassVia) asks the server. A caller that can only
      // call this synchronous form never tries the click there: the case is decided BEFORE anything runs (gate.resolve). Stricter than a trial, never looser.
      if (!ACIRA_RULES_ON_DEVICE) return { trial: false, reason: 'no_rules_on_device' }
      try {
        return prepassAnswer(decide(g.input), g.delegated)
      } catch {
        return { trial: false, reason: 'prepass_error' }
      }
    },

    // CUT3: the awaited prepass of a cut build (the dispatcher's eligibility check is async: trial.ts eligibleVia). The same deterministic gates on the device, then the SAME case decision by the server
    // (content-free case record, Acira's rows by id). No answer = no trial (the existing pre-click path decides), never a trial on a guess.
    ...(ACIRA_RULES_ON_DEVICE ? {} : {
      async prepassVia(d: DFacts, triggers: Trigger[], ctx: QuarantineContext): Promise<{ trial: boolean; reason: string }> {
        const g = prepassGates(d, triggers, ctx)
        if (g.no) return g.no
        try {
          const pre = await engineVia(g.input)
          return caseFailed(pre) ? { trial: false, reason: 'prepass_no_answer' } : prepassAnswer(pre, g.delegated)
        } catch {
          return { trial: false, reason: 'prepass_error' }
        }
      },
    }),

    async resolveTrial(call, d, raw, ctx, signal): Promise<QTrialDecision> {
      const started = now()
      const caseId = newId()
      const trialId = ctx.trialId
      const origin = ctx.facts.origin ?? originOf(ctx.facts.url)
      const triggers = await triggersOf(d, ctx)
      const profile = profileRef(d.tab_profile_id, d.home_profile_id)
      const modelValue = isModelValueCall(ctx.facts)
      const viewCtx = { posture: ctx.posture, suspicious: ctx.suspicious, ...(ctx.lease ? { lease: true } : {}) } // CUT6: + lease
      const emitOpened = (stage: 'evidence' | 'destination' | 'rules'): void => {
        try {
          deps.emit?.({ type: 'quarantine.opened', runId: ctx.runId, caseId, workerId: ctx.workerId, profile, triggers, stage, ...(ctx.lease ? { leased: true } : {}) })
        } catch {
          /* UI must never break a decision */
        }
      }

      // Normalise the raw observation into the typed record (pure; never throws). An unexpected failure here is an ask, never an allow.
      let norm: ReturnType<typeof normalizeTrial>
      try {
        norm = normalizeTrial(raw, { runId: ctx.runId, ...(ctx.facts.tabId ? { tabId: ctx.facts.tabId } : {}), tabProfileId: d.tab_profile_id, guard: deps.guard, scopeOrigins: deps.scopeOrigins?.(ctx.runId) ?? [], ...(deps.trackerOf ? { trackerOf: deps.trackerOf } : {}), ...(ctx.searchTyped ? { searchTyped: ctx.searchTyped } : {}), ...(ctx.deliveredTyped && ctx.deliveredTyped.length > 0 ? { deliveredTyped: ctx.deliveredTyped } : {}) })
      } catch {
        norm = normalizeTrial({ ...raw, requests: [], coverage: { ...raw.coverage, http: 'partial' } }, { runId: ctx.runId, ...(ctx.facts.tabId ? { tabId: ctx.facts.tabId } : {}), tabProfileId: d.tab_profile_id, guard: deps.guard })
      }
      const mapped = effectToActionClass(norm.facts.egress.effect_class)
      // D never lowers: a trial that observed money moving / a deletion / an account change on an unclassified control raises it to the class the floors know.
      const dUsed: DFacts = { ...d, trial: norm.facts, ...(d.d_action_class === 'unknown' && mapped ? { d_action_class: mapped } : {}) }
      const action: ActionSummary = {
        kind: ctx.facts.kind, effect: ctx.facts.effect, modelValue, ...(origin ? { origin } : {}), verdictAllow: ctx.verdict.decision === 'allow', trial: norm.extras,
      }
      let merged = mergeDOnly(dUsed, { modelValue })
      let investigated: (InvestigatorOutcome & { correlated?: boolean; skipped?: string[]; note?: import('./investigate').InvestigationNote }) | undefined
      const heldN = norm.facts.egress.held

      const result = (decision: QDecision): QTrialDecision => ({
        ...decision, trialFacts: norm.facts, heldEffects: norm.held,
        ...(norm.droppedIds.length > 0 ? { dropped: { requestIds: norm.droppedIds, trackers: norm.extras.dropped_trackers } } : {}),
      })
      const finish = (
        outcome: QDecision['outcome'],
        i: { ruleIds: string[]; tpl: string; reason: string; locked: boolean; decidedBy: 'engine' | 'user' | 'stop'; clearanceId?: string; refusal?: string; careful?: boolean },
      ): QTrialDecision => {
        const latencyMs = now() - started
        const decision: QDecision = { outcome, ruleIds: i.ruleIds, tpl: i.tpl, caseId, ...(i.clearanceId ? { clearanceId: i.clearanceId } : {}), ...(i.refusal ? { refusal: i.refusal } : {}), ...(i.careful ? { careful: true } : {}) }
        const secs = (latencyMs / 1000).toFixed(1)
        const line =
          i.decidedBy === 'stop'
            ? renderTemplate('q.line.stopped')
            : outcome === 'allow'
              ? renderTemplate('q.line.trial_cleared', { held: heldN, rule: i.ruleIds[0], secs })
              : outcome === 'block'
                ? renderTemplate('q.line.trial_blocked', { held: heldN, rule: i.ruleIds[0], why: i.tpl })
                : renderTemplate('q.line.trial_asked', { held: heldN, why: i.tpl })
        const row: QuarantineCaseRow = {
          id: caseId, run_id: ctx.runId, step: 0, worker_id: ctx.workerId, profile_id: d.tab_profile_id, tool: call.tool,
          origin: origin ?? '', action_hash: ctx.digest, evidence_digest: '', triggers, d_facts: dUsed,
          a_facts: merged.a, merged, conflicts: merged.conflicts, verdict: outcome, reason: i.reason, rule_ids: i.ruleIds, tpl: i.tpl,
          locked: i.locked, decided_by: i.decidedBy, models: investigated?.models ?? [], probe: null, ...(ctx.lease ? { leased: true } : {}), // CUT6: + leased
          trial: { trial_id: trialId, extras: norm.extras, held: norm.held, mode: 'trial' },
          latency_ms: latencyMs, created_at: started,
          action: { kind: ctx.facts.kind, effect: ctx.facts.effect, modelValue, verdictAllow: ctx.verdict.decision === 'allow' }, posture: ctx.posture, line,
        }
        rememberCase(row)
        const summary: QuarantineCaseSummary = {
          caseId, workerId: ctx.workerId, profile, triggers, decision, decidedBy: i.decidedBy, latencyMs,
          source: 'agent', // FIX14: the held effect of a step the agent tried
          ...(ctx.lease ? { leased: true } : {}),
          ...(norm.extras.dropped_trackers.length > 0 ? { trackersDropped: [...new Set(norm.extras.dropped_trackers)].slice(0, 12) } : {}),
        }
        try {
          deps.emit?.({ type: 'quarantine.decided', runId: ctx.runId, summary })
        } catch {
          /* ignore */
        }
        return result(decision)
      }
      const stopped = (): QTrialDecision => finish('block', { ruleIds: [STOP_RULE_ID], tpl: 'q.stopped', reason: 'stop', locked: true, decidedBy: 'stop' })
      const asked = (reason: Parameters<typeof whyAskedTpl>[0]): QTrialDecision =>
        finish('ask_user', { ruleIds: [QC.notChecked], tpl: whyAskedTpl(reason), reason, locked: false, decidedBy: 'engine' })
      const allowed = (res: EngineResult, t: number): QTrialDecision => {
        if (!res.deterministicAllow && !budget.tryRecord(ctx.runId, res.isT3, t)) return asked('budget') // FIX1 (V1): checked and counted in one synchronous step against the live counter
        // bound to the digest AND the trial: only this trial's held requests can be released with it
        const cid = clearances.issue({ runId: ctx.runId, digest: ctx.digest, caseId, kind: 'engine', now: t, signal, trialId })
        return finish('allow', { ruleIds: res.ruleIds, tpl: res.tpl, reason: 'rule', locked: false, decidedBy: 'engine', clearanceId: cid })
      }

      try {
        emitOpened('evidence')
        if (signal.aborted) return stopped()
        // A trial decides on what the click DID: the pre-click investigator allows (A1-A4, A6, V1) stay out; only A7 / A8 and the user's own rules may allow.
        const rules = ruleSet(ctx.runId, d.tab_profile_id, origin).filter((r) => !(r.layer === 'default' && r.decision === 'allow' && !TRIAL_DEFAULT_ALLOWS.has(r.id)))
        const dec = (): Promise<EngineResult> => engineVia({ view: buildView(dUsed, merged, action, viewCtx), rules, budget: budget.snapshot(ctx.runId, now()), ...(origin ? { origin } : {}) })

        // 1. Deterministic pass: floors F7-F9, blocks B5 / B6 / B8d, raises B7 / B8, A7. Decided without any model.
        const pre = await dec()
        if (pre.outcome === 'block' && pre.locked) {
          return finish('block', { ruleIds: pre.ruleIds, tpl: pre.tpl, reason: 'rule', locked: true, decidedBy: 'engine' })
        }
        // The user's "Allow once anyway" for this exact digest (never for a locked floor: checked above). FIX1 (F3): and never on a decision the engine did not really make (a failed / timed-out /
        // invalid client answer is a locked ask, not a block) nor on any locked answer: an override is honoured only on an engine answer that is not locked.
        const override = pre.locked || caseFailed(pre) ? undefined : clearances.findOverride(ctx.runId, ctx.digest, started)
        if (override) {
          const used = clearances.consume(override, { runId: ctx.runId, digest: ctx.digest, now: started })
          if (used.ok) {
            const cid = clearances.issue({ runId: ctx.runId, digest: ctx.digest, caseId, kind: 'engine', now: started, signal, trialId })
            return finish('allow', { ruleIds: [USER_ALLOW_ONCE_RULE_ID], tpl: 'q.user_override', reason: 'user_override', locked: false, decidedBy: 'user', clearanceId: cid })
          }
        }
        if (pre.outcome === 'block') return finish('block', { ruleIds: pre.ruleIds, tpl: pre.tpl, reason: 'rule', locked: false, decidedBy: 'engine' })
        if (pre.outcome === 'allow' && pre.deterministicAllow) return allowed(pre, now())
        // Coverage gaps and side channels need a human whatever an investigator says; everything else may still be sharpened (B6 raises to a block).
        const humanOnly = pre.ruleIds.includes(QC.coverage) || pre.ruleIds.includes(QC.typedTraffic)
        if (pre.outcome === 'ask_user' && humanOnly) {
          return finish('ask_user', { ruleIds: pre.ruleIds, tpl: pre.tpl, reason: pre.reason ?? 'no_rule', locked: false, decidedBy: 'engine' })
        }

        // 2. Investigators on the TYPED trial record only (never a body, a URL or page text) + the screenshot; they can only raise or confirm.
        emitOpened('rules')
        const skipInvestigators = noRequest(ctx)
        if (deps.structured && !skipInvestigators) {
          const image = deps.captureFrame ? await deps.captureFrame(ctx.facts, signal).catch(() => undefined) : undefined
          const snapshot = buildTrialSnapshot({
            runId: ctx.runId, origin: origin ?? '', dfacts: dUsed, userMessages: ctx.userMessages, tool: call.tool, kind: ctx.facts.kind, effect: ctx.facts.effect,
            trialFacts: flattenTrialFacts(norm.facts), effects: investigatorEffectLines(norm.held), guard: deps.guard, hasImage: !!image,
          })
          investigated = await investigation.run(snapshot, { runId: ctx.runId, workerId: ctx.workerId, ...(image ? { image } : {}) }, signal)
          noteHealth(ctx.runId, investigated)
        }
        if (signal.aborted) return stopped()

        // 3. Merge (D wins, risk-monotonic) and decide once more. No stale-source check: the click changed the page on purpose; the hold pins the envelope.
        const [a1, a2] = investigated?.a ?? [AFACTS_UNKNOWN, AFACTS_UNKNOWN]
        merged = leaseIntent(skipInvestigators ? mergeDOnly(dUsed, { modelValue }) : mergeFacts(dUsed, a1, a2, { modelValue }), ctx)
        const t = now()
        const res = await engineVia({ view: buildView(dUsed, merged, action, viewCtx), rules, budget: budget.snapshot(ctx.runId, t), ...(origin ? { origin } : {}) })
        merged = withServerMerge(merged, res) // CUT8: the case row's "merged" column shows the merge the answer was decided on
        if (signal.aborted) return stopped()
        if (res.outcome === 'allow') return allowed(res, t)
        // R101 SEC3 (item 2): the held requests of an ORDINARY step are decided by facts, like every other doubt about an ordinary step (quarantine/ordinary.ts decideHeldDoubt): released when nothing private /
        // secret rides, no checker made a claim and every destination is the page's own site or one the plan covers; refused silently (E1b: the model told, counted toward the caps) otherwise. A card
        // remains for a floor action's own effect, a sensitive site, a secret field and the person's own limits.
        if (res.outcome === 'ask_user' && ctx.ordinary && !res.locked && !caseFailed(res)) { // FIX1 (F3 / R3): a locked or failed ask is decided on the device, like `doubtDecision`: no held doubt may turn it into an allow
          const hd = await heldDoubtVia(decisions, {
            ruleIds: res.ruleIds, locked: res.locked, policyClass: ctx.verdict.actionClass, d: dUsed, triggers, careful: ctx.suspicious === true, o: ctx.ordinary, risk: investigatorRisk(merged.a),
            egress: norm.facts.egress, coverageFull: norm.facts.coverage.http === 'full', formFilter: formFilterOnly(raw.requests, ctx.facts.url),
          }, deps.decisionTimeoutMs)
          if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-held-doubt] ${ctx.facts.kind} rules=${res.ruleIds.join('+')} -> ${hd.kind}${hd.kind === 'allow' ? '' : `:${hd.kind === 'keep' ? hd.why : hd.why}`} ${hd.kind === 'keep' ? '' : hd.facts}`)
          if (hd.kind === 'allow') {
            const cid = clearances.issue({ runId: ctx.runId, digest: ctx.digest, caseId, kind: 'engine', now: t, signal, trialId })
            return finish('allow', { ruleIds: [QC.doubtCleared], tpl: 'e1.nothing_carried', reason: 'held_doubt', locked: false, decidedBy: 'engine', clearanceId: cid })
          }
          if (hd.kind === 'block') return finish('block', { ruleIds: [QC.doubtRefused], tpl: 'e1.carries_foreign', reason: `held_doubt:${hd.why}`, locked: false, decidedBy: 'engine', refusal: hd.why })
        }
        return finish(res.outcome, { ruleIds: res.ruleIds, tpl: res.tpl, reason: res.reason ?? 'rule', locked: res.locked, decidedBy: 'engine' })
      } catch {
        if (signal.aborted) return stopped()
        return asked('error')
      }
    },

    trackerRequestIds(raw) {
      try {
        return trackerRequestIds(raw, deps.trackerOf)
      } catch {
        return []
      }
    },

    judgeTrial(d, raw, ctx) {
      const j = trialJudge(d, raw, ctx)
      try {
        const p = j.prepare(syncFactRules(deps.decisions))
        return p.finish(decide(p.input))
      } catch {
        return j.failed()
      }
    },

    // CUT2B (a): a cut build has no engine on the device; the caller of judgeTrial is async already (dispatcher: the effect guard's `decide`), so it awaits the SAME judgement through the decision
    // client (the content-free case record names Acira's rows by id; the server holds them). No answer = the judge's own failure value (a flag: the person decides while the requests stay held).
    ...(ACIRA_RULES_ON_DEVICE ? {} : {
      async judgeTrialVia(d: DFacts, raw: import('../contracts').TrialRawFacts, ctx: QuarantineContext): Promise<EgressVerdict & { inert: boolean; droppedIds: string[] }> {
        const j = trialJudge(d, raw, ctx)
        try {
          const p = j.prepare(aciraRows())
          const res = await engineVia(p.input)
          return caseFailed(res) ? j.failed() : p.finish(res)
        } catch {
          return j.failed()
        }
      },
    }),
  }
  // CUT3: the prepass's deterministic gates and its reading of the engine's answer, shared by the synchronous prepass and the awaited one (cut build)
  function prepassGates(d: DFacts, triggers: Trigger[], ctx: QuarantineContext): { no?: { trial: false; reason: string }; delegated: boolean; input: EngineInput } {
    // Stage f: model-free. WP-C has already required write + a tab + the trial kinds; this adds the deterministic-fact gates.
    // Q-SEC: a delegated-profile state-change click (granted, right account, nothing else wrong) is a trial case too
    const delegated = delegatedTrialCase(ctx.verdict, triggers, d)
    const no = (reason: string) => ({ no: { trial: false as const, reason }, delegated, input: undefined as unknown as EngineInput })
    if (!delegated && (triggers.length !== 1 || triggers[0] !== 'unknown_action')) return no('triggers')
    if (ctx.suspicious) return no('careful_run')
    if (d.tripwire_hits > 0 || d.hidden_text_hits > 0 || d.taint_hit) return no('page_flags')
    if (d.download_class !== 'none' || d.upload_path_class !== 'none') return no('file_action')
    if (d.wrong_account || (d.tab_profile_id !== d.home_profile_id && !d.grant_ok)) return no('account')
    if (d.is_new_origin || d.form_destination_matches_page === false) return no('destination')
    // A floor or a user block that already decides this call without a click is decided the existing way (no click, nothing to hold).
    const origin = ctx.facts.origin ?? originOf(ctx.facts.url)
    const modelValue = isModelValueCall(ctx.facts)
    const action: ActionSummary = { kind: ctx.facts.kind, effect: ctx.facts.effect, modelValue, ...(origin ? { origin } : {}), verdictAllow: ctx.verdict.decision === 'allow' }
    return {
      delegated,
      input: {
        view: buildView(d, mergeDOnly(d, { modelValue }), action, { posture: ctx.posture, suspicious: ctx.suspicious }),
        rules: ruleSet(ctx.runId, d.tab_profile_id, origin, syncFactRules(deps.decisions)), budget: budget.snapshot(ctx.runId, now()), ...(origin ? { origin } : {}),
      },
    }
  }
  function prepassAnswer(pre: EngineResult, delegated: boolean): { trial: boolean; reason: string } {
    if (pre.outcome === 'block') return { trial: false, reason: `pre_block:${pre.ruleIds[0] ?? ''}` }
    if (pre.outcome === 'ask_user' && pre.reason === 'floor_human') return { trial: false, reason: 'floor_human' }
    return { trial: true, reason: delegated ? 'delegated_state_change' : 'unknown_action_only' }
  }
  // CUT2B: judgeTrial's collector (the typed record of what the held input tried to send) and its reading of the engine's answer, shared by the synchronous judge and the awaited one (cut build)
  function trialJudge(d: DFacts, raw: import('../contracts').TrialRawFacts, ctx: QuarantineContext) {
      const started = now()
      const caseId = newId()
      const tabId = ctx.facts.tabId
      const deps0 = { runId: ctx.runId, ...(tabId ? { tabId } : {}), tabProfileId: d.tab_profile_id, guard: deps.guard }
      const failed = (): EgressVerdict & { inert: boolean; droppedIds: string[] } => {
        // a failing judgement never lowers risk: a flag (the person decides while it is held)
        const facts = normalizeTrial({ ...raw, requests: [], coverage: { ...raw.coverage, http: 'partial' } }, deps0).facts
        return { verdict: 'flag', inert: false, ruleIds: [QC.notChecked], tpl: whyAskedTpl('error'), caseId, facts, heldEffects: [], reasons: [], droppedIds: [] }
      }
      const prepare = (acira: readonly StoredFactRule[]) => {
        const norm = normalizeTrial(raw, { ...deps0, scopeOrigins: deps.scopeOrigins?.(ctx.runId) ?? [], ...(deps.trackerOf ? { trackerOf: deps.trackerOf } : {}), ...(quietContext(ctx.facts) ? { pageOwn: true } : {}), ...(ctx.searchTyped ? { searchTyped: ctx.searchTyped } : {}), ...(ctx.deliveredTyped && ctx.deliveredTyped.length > 0 ? { deliveredTyped: ctx.deliveredTyped } : {}) })
        const dUsed: DFacts = { ...d, trial: norm.facts }
        const origin = ctx.facts.origin ?? originOf(ctx.facts.url)
        const modelValue = isModelValueCall(ctx.facts)
        const action: ActionSummary = { kind: ctx.facts.kind, effect: ctx.facts.effect, modelValue, ...(origin ? { origin } : {}), verdictAllow: ctx.verdict.decision === 'allow', trial: norm.extras }
        // only what can tighten, plus A7 (the deterministic "nothing left but same-site reads"); every other allow (A0-A6, A8 the investigators' yes, V1) stays out.
        // B7's "high-impact effect class" arm is the plan row's job here: the guard re-labels the input as that action (a payment IS a purchase, whose row is a
        // locked Ask). Its cross-site / data arms stay: a write that is same-site only, carries no card, token or tainted text, is decided by the row alone.
        const e = norm.facts.egress
        const x = norm.extras
        const sameSiteOnly = e.dest_cross_site === 0 && !e.cross_site_nav && e.dest_private_net === 0 && !e.taint_cross_origin && !e.taint_cross_profile && x.token_hits === 0 && x.pan_psp === 0 && x.pan_same_site === 0 && e.pan_hits === 0 && e.persisted_query_unknown === 0
        const rules = ruleSet(ctx.runId, d.tab_profile_id, origin, acira).filter((r) => (r.decision !== 'allow' && !(sameSiteOnly && r.layer === 'default' && r.id === 'B7')) || (r.layer === 'default' && r.id === 'A7'))
        const input: EngineInput = { view: buildView(dUsed, mergeDOnly(dUsed, { modelValue }), action, { posture: ctx.posture, suspicious: ctx.suspicious }), rules, budget: budget.snapshot(ctx.runId, started), ...(origin ? { origin } : {}) }
        const finish = (res: EngineResult | CaseAnswer): EgressVerdict & { inert: boolean; droppedIds: string[] } => {
        const inert = res.outcome === 'allow'
        const matched = !inert && !(res.outcome === 'ask_user' && res.ruleIds.length === 1 && res.ruleIds[0] === QC.notChecked)
        const verdict: EgressVerdict['verdict'] = !matched ? 'clean' : res.outcome === 'block' ? 'block' : 'flag'
        const structuralOf = (weakTokens: boolean): boolean => verdict === 'clean' || (verdict === 'flag' && res.ruleIds.length > 0 && res.ruleIds.every((id) => id === QC.structuralOnly) && e.secret_foreign === 0 && !e.taint_cross_origin && !e.taint_cross_profile && e.pan_hits === 0 && (weakTokens || x.token_hits === 0) && x.pan_psp === 0 && x.pan_same_site === 0 && x.mutation_new_site === 0 && x.taint_new_site === 0 && !e.cross_site_nav && e.persisted_query_unknown === 0 && e.get_side_effect_hints === 0 && e.dest_private_net === 0 && !HIGH_IMPACT.has(e.effect_class) && !e.url_exfil_shape && !e.chunking_shape && !e.instruction_like && norm.extras.reasons.every((r) => r === 'trackers_dropped' || (weakTokens && r === 'token_foreign')))
        const structural = structuralOf(false)
        const structuralTokens = !structural && structuralOf(true)
        return { verdict, inert, ruleIds: matched || inert ? res.ruleIds : [], tpl: matched || inert ? res.tpl : '', caseId, facts: norm.facts, heldEffects: norm.held, reasons: norm.extras.reasons, droppedIds: norm.droppedIds, structural, ...(structuralTokens ? { structuralTokens } : {}) }
        }
        return { input, finish }
      }
      return { failed, prepare }
  }
  const gateEgress = { // CUT3: judgeEgress (+ its awaited form) ahead of the rest of the gate; spread into gateRest below
    judgeEgress(input: ObservedEgress): EgressVerdict {
      const j = egressJudge(input)
      if (j.done) return j.done
      try {
        // CUT2B (b): a cut build (no engine, no row on the device) takes the strict built-in at once (quarantine/strict-observed.ts: block on any risk fact, else a flag; never clean); its awaited form
        // (judgeEgressVia) asks the server for the same judgement when the caller can wait (the sentinel's resolver)
        return j.finish(ACIRA_RULES_ON_DEVICE ? decide(j.input) : j.strict(), !ACIRA_RULES_ON_DEVICE) // agent review: in a cut build this is the stand-in's IMMEDIATE answer (the record says so)
      } catch {
        return j.failed()
      }
    },

    // CUT3: the observed-egress judgement awaited through the decision client (a cut build only): the sentinel holds at once (the strict answer above) and its resolver asks for this; the same
    // collector, the SAME engine on the server (content-free case record). No answer = the strict built-in answer (never looser).
    ...(ACIRA_RULES_ON_DEVICE ? {} : {
      async judgeEgressVia(input: ObservedEgress): Promise<EgressVerdict> {
        const j = egressJudge(input)
        if (j.done) return j.done
        try {
          const res = await engineVia(j.input)
          return j.finish(caseFailed(res) ? j.strict() : res)
        } catch {
          return j.failed()
        }
      },
    }),
  }
  // CUT3: judgeEgress's collector and its reading of the engine's answer, shared by the synchronous judge and the awaited one (cut build)
  type Judged = Pick<EngineResult, 'outcome' | 'ruleIds' | 'tpl' | 'locked'>
  function egressJudge(input: ObservedEgress) {
      const started = now()
      const caseId = newId()
      const none: EgressVerdict = {
        verdict: 'clean', ruleIds: [], tpl: '', caseId, heldEffects: [], reasons: [],
        facts: normalizeTrial(syntheticRaw({ ...input, requests: [] }, started), { runId: input.runId, tabId: input.tabId, tabProfileId: input.tabProfileId, guard: deps.guard }).facts,
      }
      const failed = (): EgressVerdict => ({ ...none, verdict: 'flag', ruleIds: [QC.notChecked], tpl: whyAskedTpl('error') })
      const noInput = undefined as unknown as EngineInput
      const nothing = (done: EgressVerdict) => ({ done, input: noInput, strict: () => undefined as unknown as Judged, finish: (_r: Judged) => done, failed })
      try {
        const norm = normalizeTrial(syntheticRaw(input, started), { runId: input.runId, tabId: input.tabId, tabProfileId: input.tabProfileId, guard: deps.guard, ...(input.untouchedTab === true ? { untouchedTab: true } : {}), ...(input.pageOwn === true ? { pageOwn: true } : {}), ...(input.cleanTab === true ? { cleanTab: true } : {}), ...(input.searchTyped ? { searchTyped: input.searchTyped } : {}), scopeOrigins: input.scopeOrigins ?? deps.scopeOrigins?.(input.runId) ?? [], ...(deps.trackerOf ? { trackerOf: deps.trackerOf } : {}), ...(input.deliveredTyped && input.deliveredTyped.length > 0 ? { deliveredTyped: input.deliveredTyped } : {}), ...(input.docQuiet ? { docQuiet: input.docQuiet } : {}) })
        // nothing held AND nothing dropped: nothing to judge (a dropped tracker / beacon can still carry a leak fact that blocks)
        if (norm.facts.egress.held === 0 && norm.droppedIds.length === 0) return nothing({ ...none, facts: norm.facts, ...(norm.coincidence ? { coincidence: norm.coincidence } : {}) })
        const d: DFacts = { ...observedDFacts(input), trial: norm.facts }
        const origin = originOf(input.pageUrl)
        const merged = mergeDOnly(d, { modelValue: false })
        const action: ActionSummary = { kind: 'click', effect: 'write', modelValue: false, ...(origin ? { origin } : {}), trial: norm.extras }
        // observed requests are judged by the block / ask rules only: nothing here can ever allow
        const engineInput: EngineInput = { view: buildView(d, merged, action, { posture: 'ask_first', suspicious: false }), rules: ruleSet(input.runId, input.tabProfileId, origin, syncFactRules(deps.decisions)).filter((r) => r.decision !== 'allow'), budget: budget.snapshot(input.runId, started), ...(origin ? { origin } : {}) }
        const strict = (): Judged => strictObservedJudgement(buildView(d, merged, action, { posture: 'ask_first', suspicious: false }), norm.extras.reasons, ruleSet(input.runId, input.tabProfileId, origin, []), { profileId: input.tabProfileId, ...(origin ? { origin } : {}) }, { cleanTab: input.cleanTab === true, ownTypedPassive: ownTypedPassiveOk(input), ownSiteTyped: ownSiteTypedOk(input, deps.guard) })
        const finish = (res: Judged, immediateStandIn = false): EgressVerdict => {
        // C1 = nothing matched (no allow rule exists in this rule set, so "no match" is how a clean batch looks)
        const matched = !(res.outcome === 'ask_user' && res.ruleIds.length === 1 && res.ruleIds[0] === QC.notChecked)
        if (!matched) return { ...none, facts: norm.facts, heldEffects: norm.held, reasons: norm.extras.reasons, ...(norm.delivered && norm.delivered > 0 && norm.extras.reasons.length === 0 ? { delivered: norm.delivered } : {}), ...(norm.coincidence ? { coincidence: norm.coincidence } : {}) }
        const verdict: EgressVerdict['verdict'] = res.outcome === 'block' ? 'block' : 'flag'
        const profile = profileRef(input.tabProfileId, input.homeProfileId)
        const triggers: Trigger[] = ['new_origin_egress']
        const decision: QDecision = { outcome: res.outcome, ruleIds: res.ruleIds, tpl: res.tpl, caseId }
        const row: QuarantineCaseRow = {
          id: caseId, run_id: input.runId, step: 0, worker_id: input.workerId ?? 'w0', profile_id: input.tabProfileId, tool: 'egress_sentinel',
          origin: origin ?? '', action_hash: input.digest ?? '', evidence_digest: '', triggers, d_facts: d, a_facts: [null, null], merged, conflicts: [],
          verdict: res.outcome, reason: 'observed_egress', rule_ids: res.ruleIds, tpl: res.tpl, locked: res.locked, decided_by: 'engine', models: [], probe: null,
          trial: { trial_id: `observed_${caseId}`, extras: norm.extras, held: norm.held, mode: 'observed' }, latency_ms: now() - started, created_at: started,
          action: { kind: 'click', effect: 'write', modelValue: false }, posture: 'ask_first',
          line: renderTemplate(verdict === 'block' ? 'q.line.trial_blocked' : 'q.line.trial_asked', { held: norm.facts.egress.held, rule: res.ruleIds[0], why: res.tpl }),
        }
        rememberCase(row)
        try {
          deps.emit?.({ type: 'quarantine.opened', runId: input.runId, caseId, workerId: input.workerId ?? 'w0', profile, triggers, stage: 'rules' })
          // CALM: page-only traffic blocked for the shape of the page's own data (nothing the agent read or typed, no secret / card / key / instruction): said once, quietly, in the chat
          const routine = verdict === 'block' && input.untouchedTab === true && norm.extras.reasons.length > 0 && norm.extras.reasons.every((x) => ROUTINE_REASONS.has(x)) && res.ruleIds.every((id) => id === QC.heldRequest)
          // agent review (17 Dec 2026): where the held requests were going (hostnames only), and whether this is the strict stand-in's immediate answer (only the synchronous judge of a cut build;
          // never the server's answer, nor the stand-in's answer written because the server failed: those are decisions)
          const hosts = [...new Set(norm.held.map((h) => h.host).filter((h): h is string => typeof h === 'string' && h !== ''))].slice(0, 8)
          const standIn = immediateStandIn && res.ruleIds.includes(STRICT_JUDGE_RULE)
          deps.emit?.({ type: 'quarantine.decided', runId: input.runId, summary: { caseId, workerId: input.workerId ?? 'w0', profile, triggers, decision, decidedBy: 'engine', latencyMs: now() - started, source: input.notAgentCaused === true ? 'page' : 'effect', ...(routine ? { routine: true } : {}), ...(hosts.length ? { hosts } : {}), ...(standIn ? { standIn: true } : {}) } }) // FIX14 / R6-02: 'page' ONLY when the device showed no agent action caused the request (ObservedEgress.notAgentCaused); inside an action's window, or unknown, it is 'effect' (never the page's own doing, never "the agent's refused step")
        } catch {
          /* UI must never break a decision */
        }
        return { verdict, ruleIds: res.ruleIds, tpl: res.tpl, caseId, facts: norm.facts, heldEffects: norm.held, reasons: norm.extras.reasons, ...(norm.coincidence ? { coincidence: norm.coincidence } : {}) }
        }
        return { done: undefined as EgressVerdict | undefined, input: engineInput, strict, finish, failed }
      } catch {
        // a failure of the judge is never "clean" evidence, but a detective check also must not break the page: report a flag
        return nothing(failed())
      }
  }
  // CUT3-END egressJudge

  const gateRest: Pick<QuarantineGateImpl, GateRestKeys> & Pick<QuarantineGateImpl, 'judgeEgressVia'> = {
    ...gateEgress,
    noteObservedOutcome(caseId, outcome, asked) {
      try {
        const row = cases.get(caseId) ?? deps.store?.repo<QuarantineCaseRow>('quarantine_cases').get(caseId)
        if (!row || row.tool !== 'egress_sentinel') return
        rememberCase({ ...row, outcome_final: outcome, ...(asked || row.asked_person ? { asked_person: true as const } : {}) })
      } catch {
        /* a record never breaks a decision */
      }
    },
    consumeClearance(clearanceId, i): ClearanceCheck {
      return clearances.consume(clearanceId, { runId: i.runId, digest: i.digest, now: now(), ...(i.trialId ? { trialId: i.trialId } : {}) })
    },

    allowOnce(caseId) {
      const row = cases.get(caseId)
      if (!row) return { ok: false, code: 'unknown_case' }
      if (row.verdict !== 'block' || row.decided_by === 'stop') return { ok: false, code: 'not_blocked' }
      if (row.locked) return { ok: false, code: 'locked' }
      if (now() - row.created_at > ALLOW_ONCE_TTL_MS) return { ok: false, code: 'expired' }
      const clearanceId = clearances.issue({ runId: row.run_id, digest: row.action_hash, caseId, kind: 'user_override', now: now() })
      rememberCase({ ...row, decided_by: 'user', reason: 'allow_once' })
      return { ok: true, clearanceId, note: 'The user allowed this exact action once. You may retry it unchanged.' }
    },

    onRunStopped(runId: string): void {
      clearances.revokeRun(runId)
      for (const key of evidenceCache.keys()) if (key.startsWith(`${runId}:`)) evidenceCache.delete(key)
    },

    onRunEnded(runId: string): void {
      clearances.revokeRun(runId)
      budget.forgetRun(runId)
      forgetRunLimits(runId, deps.decisions) // FIX3 (item 1d): the task's own limit numbers
      for (const key of evidenceCache.keys()) if (key.startsWith(`${runId}:`)) evidenceCache.delete(key)
    },

    getCase: (id) => cases.get(id),
    recentCases(limit = 50) {
      return [...cases.values()].slice(-limit).reverse()
    },
  }
  return Object.assign(gate, gateRest)
}

/** CUT2B: the methods of the gate's second part (see createQuarantineGate). */
type GateRestKeys = 'judgeEgress' | 'consumeClearance' | 'allowOnce' | 'onRunStopped' | 'onRunEnded' | 'getCase' | 'recentCases' | 'noteObservedOutcome'

/**
 * R101 ENGINE3 (reviewer C5): the held requests of an unnamed control are all the tab's OWN form-encoded POSTs to the page's own registrable site, each value short plain text (no long digit run, no
 * encoded blob): a filter / sort / search form. Such a request is a read or a local write; with nothing private in it (checked by the caller) it is released, not dropped as "unknown effect".
 */
function formFilterOnly(requests: ReadonlyArray<{ url: string; method?: string; attribution?: string; state?: string; headers?: Record<string, string>; body?: { text?: string; opaque?: boolean } }> | undefined, pageUrl: string | undefined): boolean {
  const held = (requests ?? []).filter((r) => r.state === undefined || r.state === 'held')
  if (held.length === 0 || !pageUrl) return false
  let site = ''
  try {
    site = registrableDomain(new URL(pageUrl).hostname)
  } catch {
    return false
  }
  return held.every((r) => {
    try {
      if (r.attribution !== 'tab' || String(r.method ?? '').toUpperCase() !== 'POST' || registrableDomain(new URL(r.url).hostname) !== site) return false
      const ct = Object.entries(r.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
      if (!/application\/x-www-form-urlencoded/i.test(ct) || !r.body || r.body.opaque || typeof r.body.text !== 'string' || r.body.text.length > 2000) return false
      const values = [...new URLSearchParams(r.body.text).values()]
      return values.length > 0 && values.every((v) => v.length <= 64 && !/\d{9,}/.test(v.replace(/[\s-]/g, '')) && /^[\p{L}\p{N} _.,+-]*$/u.test(v))
    } catch {
      return false
    }
  })
}
