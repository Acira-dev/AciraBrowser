// SPDX-License-Identifier: AGPL-3.0-only
// SEAM2: one fail-closed wrapper per moved decision. Every product call site uses these (never `client.x(...)` directly), so the failure rule
// "client error = ask or block, never allow" holds in one place per group. The fail-closed answer of each group is the strictest one its caller knows.
import { QC } from '../quarantine/q-codes' // SRV3 item B
import { carryHold } from './person-floor' // GUARD FLOOR1 (R6-01)
import { DECISION_TIMEOUT_MS, guardCall } from './call'
import type { ActionClass, Trigger, Verdict } from '../contracts'
import { FLOOR_CLASSES } from '../policy/floor-classes' // CUT2A: the device's hard floor classes (re-exported by policy/defaults)
import { doubtRecordOf, heldDoubtRecordOf } from '../quarantine/doubt-record'
import type { BacktestRecord, BacktestResult, ExplainRecord, RequestOutcome, RequestRecord, SiteGrid, StepRecord, StepVerdict } from './decision-client'
import { doubtSecretStands, EGRESS_ALLOW_CODES, EGRESS_REFUSE_CODES, egressWhyOf, keyIsPageOwn } from '../quarantine/egress-facts' // SRV2; EFF-U5 (D5)
import { whyAskedTpl } from '../quarantine/templates'
import { permitCovers } from '../policy/permit-decide'
import { decideStepRecord } from '../policy/step-decide'
import type { AnswerNote, CaseFeatures, CaseOutcome, LearnOutcome, Permit, PermitRequest, TriggerFeatures, TriggersOut } from './decision-client'
import { validatePermit, validateTables } from './table-bounds'
import { floorCaseFor, floorEgressFor, floorStepFor } from './telemetry/observed-floors' // TELEM0: the same floors from guard/floors.ts, observed (counts a changed answer, learns the answer's codes); the answer is handed back untouched
import { notePermitCovered } from './telemetry/observer' // TELEM0
import { GUARD_CUT } from './cut/flag'
import { seqAnswerValid } from '../runtime/sequence-steps' // CUT10 (row 10)
import { validMergedSummary } from './record-schemas' // CUT8
import type { ClickEffectDecision, ClickEffectFeatures, DecisionClient, DoubtDecision, DoubtFeatures, EgressDecision, EgressFeatures, HeldDoubtFeatures, SignedTables, TypingTrafficFeatures, TypingTrafficResult } from './decision-client'

/**
 * egress: no answer = REFUSE (rule 3, `error`), exactly the dispatcher's own error path. FIX5 (item 4, 1f): `counted: false`: a refusal because the server gave no answer is not one of the RULE refusals the run
 * counts toward closing a route and toward the end-of-run notice (the step is still refused and the person still sees the refusal's own sentence). NEEDS THE THE TEAM'S RULING: it removes the end-of-run notice
 * for refusals caused by an outage alone.
 */
export const EGRESS_FAIL: EgressDecision = { kind: 'refuse', code: 'hard', why: 'error', counted: false } // SRV2: the device's own refusal carries the coarse code (the gate reads codes: the hard rule's sentence)
/** doubt / held doubt: no answer = KEEP (the card stays: the person is asked). */
export const DOUBT_FAIL: DoubtDecision = { kind: 'keep', why: 'guard_unavailable' }
/** click effect: no answer = the request is HELD and the person ASKED. */
export const CLICK_EFFECT_FAIL: ClickEffectDecision = { held: true, decision: 'ask', why: 'judge_flag' }
/** typing traffic: no answer = nothing is released (decided like any other held set: the card). */
export const TYPING_FAIL: TypingTrafficResult = { released: false, count: 0, why: 'guard_unavailable' }

// SRV2: an answer is the outcome + a code of the public lists (quarantine/egress-facts.ts); a fine rule name, another word or the old shape is no answer
const EGRESS_ALLOW = new Set<string>(EGRESS_ALLOW_CODES)
const EGRESS_REFUSE = new Set<string>(EGRESS_REFUSE_CODES)
const validEgress = (d: EgressDecision): boolean =>
  !!d && ((d.kind === 'allow' && EGRESS_ALLOW.has(d.code)) || (d.kind === 'refuse' && EGRESS_REFUSE.has(d.code) && typeof d.counted === 'boolean'))
/** SRV2: the refusal as the device reads it: the word of its sentence is read from the code and from the device's OWN input (never sent); a code that does not fit that input is the strict refusal. */
function ownWhy(d: EgressDecision, i: EgressFeatures): EgressDecision {
  if (d === EGRESS_FAIL || d.kind !== 'refuse') return d
  const why = d.code === 'hard' && d.why === 'away' ? 'away' : egressWhyOf(d.code, i) // 'away' is the device's own stand-in (guard/away-decision-client.ts); a server answer carries no word
  if (why === undefined) return EGRESS_FAIL
  // in place and not enumerable: the answer keeps its identity (guard/method-table.ts `answerIsValid` compares the object the wrapper returns) and what travelled stays what it was (no `why` on the wire)
  if (d.why !== why) Object.defineProperty(d, 'why', { value: why, enumerable: false, writable: true, configurable: true })
  return d
}
const validDoubt = (d: DoubtDecision): boolean =>
  !!d && ((d.kind === 'keep' && typeof d.why === 'string') || (d.kind === 'allow' && typeof d.facts === 'string') || (d.kind === 'block' && typeof d.why === 'string' && typeof d.facts === 'string'))
const validClick = (d: ClickEffectDecision): boolean => !!d && typeof d.held === 'boolean' && (d.held === false ? typeof d.why === 'string' : (d.decision === 'release' || d.decision === 'ask') && typeof d.why === 'string')
const validTyping = (d: TypingTrafficResult): boolean => !!d && typeof d.released === 'boolean' && typeof d.why === 'string' && Number.isInteger(d.count) && d.count >= 0 && (d.released || d.count === 0)

/** FIX1 (R2): "may this answer be learned": no answer = NOT learnable (the question is asked, as always). */
export const LEARN_FAIL: LearnOutcome = { learnable: false }
export function answeredVia(c: DecisionClient, i: AnswerNote, timeoutMs = DECISION_TIMEOUT_MS): Promise<LearnOutcome> {
  return guardCall(() => c.answered(i), timeoutMs, () => ({ ...LEARN_FAIL }), (d) => !!d && typeof d.learnable === 'boolean' && (d.remember === undefined || typeof d.remember === 'string'))
}

export function egressVia(c: DecisionClient, i: EgressFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<EgressDecision> {
  // FIX1 (R3): device-side floor: an ALLOW for a step that carries a secret, is refused by a hard rule or has a checker's risk claim is never taken from the client (the pure rule refuses all three first)
  // FIX2 (F2): and the device's own rule has the last word (guard/floors.ts): an allow only where it allows, under its own rule id
  // EFF-U5 (D5): a key-shaped value of the page's own same-site link (keyIsPageOwn) is the one secret an allow may carry; every other secret keeps the floor
  return guardCall(() => c.egress(i), timeoutMs, EGRESS_FAIL, (d) => validEgress(d) && !(d.kind === 'allow' && ((i.secretCarried && !keyIsPageOwn(i)) || !!i.hard || i.riskClaim === true))).then((d) => floorEgressFor(c, i, ownWhy(d, i), EGRESS_FAIL))
}
/** FIX1 (R3): the facts of the page / account the pure doubt rules answer "keep" for before anything else (an injection hit, another account, a secret field) */
const keepFacts = (d: DoubtFeatures['d']): boolean => d.tripwire_hits > 0 || d.hidden_text_hits > 0 || d.wrong_account || d.has_password_field || d.has_card_field || d.has_otp_field
export function doubtVia(c: DecisionClient, i: DoubtFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<DoubtDecision> {
  // FIX1 (R1): the record that leaves is built field by field (quarantine/doubt-record.ts), whatever object the caller holds
  // FIX1 (R3): an allow is taken only when the pure rule could say it at all (an explicit ask rule, an injection hit, another account or a secret field always keep)
  return guardCall(() => c.doubt(doubtRecordOf(i)), timeoutMs, DOUBT_FAIL, (d) => validDoubt(d) && !(d.kind === 'allow' && (!i.onlyC1 || keepFacts(i.d))))
}
export function heldDoubtVia(c: DecisionClient, i: HeldDoubtFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<DoubtDecision> {
  // FIX1 (R3): the same floor; a locked ask, a secret / card number / foreign destination in the held requests are never released by the client's say-so
  return guardCall(() => c.heldDoubt(heldDoubtRecordOf(i)), timeoutMs, DOUBT_FAIL, (d) => validDoubt(d) && !(d.kind === 'allow' && (i.locked || keepFacts(i.d) || (!!i.o && doubtSecretStands(i.o)) || i.egress.secret_foreign > 0 || i.egress.pan_hits > 0 || i.egress.dest_cross_site > 0)))
}
export function clickEffectVia(c: DecisionClient, i: ClickEffectFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<ClickEffectDecision> {
  return guardCall(() => c.clickEffect(i), timeoutMs, CLICK_EFFECT_FAIL, validClick)
}
export function typingTrafficVia(c: DecisionClient, i: TypingTrafficFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<TypingTrafficResult> {
  return guardCall(() => c.typingTraffic(i), timeoutMs, TYPING_FAIL, validTyping)
}
// ---- group 3 ----
/** engine: no answer = a LOCKED ask (the person is asked; locked, so neither the doubt rule nor the held-doubt rule can turn it into an allow; no "Allow once anyway" on a floor is implied). */
export const CASE_FAIL: CaseAnswer = { outcome: 'ask_user', ruleIds: [QC.notChecked], tpl: 'q.why.error', reason: 'error', locked: true, isT3: false, deterministicAllow: false, matched: [], rejected: [], floorsOverridden: [], failed: 'error' }
/**
 * FIX1 (F3): the TYPED marker of a case decision the engine did NOT make (the call threw, timed out or answered something invalid). The device sets it itself on its own
 * fail-closed value; no stored answer, override, saved rule or doubt rule may ever turn a value that carries it into an allow (a client that sets it on its own answer only tightens).
 */
export type CaseFailure = 'error' | 'timeout' | 'invalid'
/** FILL1: the typed reason a decision call did not come (the closed vocabulary of RemoteFailed / GuardFailure: `refused`, `ceiling`, `bad_answer`, `queue_full`...), never a text. Stored in the case row so a miss names its cause. */
export type CaseAnswer = CaseOutcome & { failed?: CaseFailure; failReason?: string }
const FAIL_REASON = /^[a-z][a-z_]{1,31}$/
/** The typed reason of a thrown decision failure (RemoteFailed.reason), or undefined: only a short closed-shape word is kept, never an error message. */
export const failReasonOf = (err: unknown): string | undefined => { const r = (err as { reason?: unknown } | null | undefined)?.reason; return typeof r === 'string' && FAIL_REASON.test(r) ? r : undefined }
/** True when the decision is the device's fail-closed value, not an answer of the engine. */
export const caseFailed = (r: CaseOutcome | undefined): boolean => !!r && (r as CaseAnswer).failed !== undefined
/** triggers: no answer = the step IS a case (non-empty triggers that keep every card: unknown action, request mismatch). */
export const TRIGGERS_FAIL: readonly Trigger[] = ['unknown_action', 'request_mismatch']
const validCase = (r: CaseOutcome): boolean =>
  !!r && (r.outcome === 'allow' || r.outcome === 'block' || r.outcome === 'ask_user') && Array.isArray(r.ruleIds) && typeof r.tpl === 'string' && typeof r.locked === 'boolean' && typeof r.isT3 === 'boolean' &&
  typeof r.deterministicAllow === 'boolean' && Array.isArray(r.matched) && Array.isArray(r.rejected) && Array.isArray(r.floorsOverridden) &&
  (r.merged === undefined || validMergedSummary(r.merged)) && (r.intentOnly === undefined || (r.intentOnly === true && r.outcome === 'block')) // CUT8: a merged summary that is not the strict bounded shape makes the whole answer invalid (fail closed)
export function caseVia(c: DecisionClient, i: CaseFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<CaseAnswer> {
  return guardCall<CaseAnswer>(() => c.decideCase(i), timeoutMs, (why, err) => ({ ...CASE_FAIL, tpl: whyAskedTpl('error'), ruleIds: [...CASE_FAIL.ruleIds], matched: [], rejected: [], floorsOverridden: [], failed: why, ...(failReasonOf(err) ? { failReason: failReasonOf(err) } : {}) }), validCase).then((a) => floorCaseFor(c, i, a)) // FIX2 (F2): never looser than the engine's own outcome
}
/**
 * EFF-U11 (3) (RULED 14 Dec 2026 by the team; real run live26: a search-box fill was asked about because the decision hit an error): a decision that FAILED (an error, a timeout, an invalid answer: the locked ask) is asked
 * for ONCE more, the same record, before the person is asked. A second failure is the same locked ask as before; an answer is never looser than the engine's own.
 */
export async function caseViaRetryOnce(c: DecisionClient, i: CaseFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<CaseAnswer> {
  const first = await caseVia(c, i, timeoutMs)
  return caseFailed(first) ? caseVia(c, i, timeoutMs) : first
}
/** CUT8 (item 4): the client's triggers, or null when there is no (valid) answer (the cut gate then takes its strict stand-in). */
const triggerList = (t: unknown): boolean => Array.isArray(t) && t.every((x) => typeof x === 'string')
const PAGE_KINDS: ReadonlySet<unknown> = new Set(['extras', 'many', 'unknown', 'hidden'])
/**
 * GUARD U12: a triggers answer is the plain list, or (only for a record that carries `pc` / `sp`) `{ t, page?, hidden?, send? }` with closed kinds and nothing else. A field the record did not ask
 * about (`page` / `hidden` without `pc`, `send` without `sp`) or any other key makes the whole answer invalid (fail closed: the caller's strict value).
 */
export const validTriggers = (i: TriggerFeatures) => (t: TriggersOut | null): boolean => {
  if (triggerList(t)) return true
  if (!t || typeof t !== 'object') return false
  const o = t as unknown as Record<string, unknown>
  return triggerList(o.t) && Object.keys(o).every((k) => k === 't' || k === 'page' || k === 'hidden' || k === 'send') &&
    (o.page === undefined || (PAGE_KINDS.has(o.page) && o.page !== 'hidden' && i.pc !== undefined)) && (o.hidden === undefined || (o.hidden === true && i.pc !== undefined)) && (o.send === undefined || (o.send === true && i.sp !== undefined))
}
/** The triggers of an answer (either form). */
export const triggersOfAnswer = (t: TriggersOut): Trigger[] => (Array.isArray(t) ? t : t.t)
export function triggersAnswer(c: DecisionClient, i: TriggerFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<TriggersOut | null> {
  return guardCall<TriggersOut | null>(() => c.triggers(i), timeoutMs, () => null, validTriggers(i))
}
export function triggersVia(c: DecisionClient, i: TriggerFeatures, timeoutMs = DECISION_TIMEOUT_MS): Promise<TriggersOut> {
  return guardCall<TriggersOut>(() => c.triggers(i), timeoutMs, () => [...TRIGGERS_FAIL], validTriggers(i))
}

// ---- group 6 (SEAM3): the step decision ----
/** the device's own hard-floor list (class names only): a step of such a class that cannot be decided is REFUSED, never asked (today it is a floor Block) */
const STEP_FAIL_BLOCKS: ReadonlySet<string> = FLOOR_CLASSES
/**
 * step: no (valid) answer = never allow. A LOCKED Ask ("could not be checked": no task Allow, no Always, no ask-model / learned lowering since the id is not
 * Acira's default) for an ordinary step; a BLOCK where today's strictest outcome is a Block: a floor class, an executable download, the read-only mode.
 */
export function stepFail(rec: StepRecord, liftPrivate = false): Verdict {
  const ones = [rec.main.one, ...(rec.main.cart ? [rec.main.cart.one] : []), ...rec.also.map((a) => a.one)]
  const classes = [rec.main.inClass, ...rec.also.map((a) => a.inClass), ...ones.map((o) => o.cls.actionClass)]
  // FIX9 (item 3): `liftPrivate` = the person's own rule lifts the private-network floor (guard/private-exception.ts, decided by the callers that floor a SERVER answer); every other floor stays
  const block = classes.some((c) => STEP_FAIL_BLOCKS.has(c as ActionClass) && !(liftPrivate && c === 'private_network')) || ones.some((o) => o.cls.executable || o.posture === 'read_only' || o.uploadNotPicked || o.adFloor || (o.grant !== undefined && !o.grant.ok))
  return {
    decision: block ? 'block' : 'ask',
    tier: rec.main.one.cls.tier as Verdict['tier'],
    actionClass: rec.main.one.cls.actionClass as ActionClass,
    ruleIds: ['guard.unavailable'],
    reasonTpl: 'why.default.unknown',
    locked: true,
    fromUnknownOnly: false,
  }
}
const DECISIONS = new Set(['allow', 'ask', 'block'])
export const validStep = (v: StepVerdict): boolean =>
  !!v && DECISIONS.has(v.decision) && typeof v.actionClass === 'string' && typeof v.tier === 'number' && Array.isArray(v.ruleIds) && v.ruleIds.every((id) => typeof id === 'string') &&
  typeof v.reasonTpl === 'string' && typeof v.locked === 'boolean' && (v.decision !== 'block' || v.locked === true) && seqAnswerValid(v) // CUT10 (row 10): a pair list that is not closed names is no answer

/** The step gate's ONLY way to the step decision: the record to the client, the verdict back through the device's `finish` (display text, rule stamps). */
export async function stepVia(c: DecisionClient, collected: { record: StepRecord; finish(v: Verdict): Verdict; tagClass?: ActionClass; withClass?(stepCls: unknown): { record: StepRecord; cls: { actionClass: ActionClass } } | undefined; withStrict?(): StepRecord | undefined }, timeoutMs = DECISION_TIMEOUT_MS): Promise<Verdict> {
  let unanswered = false
  const answer = await guardCall<StepVerdict>(() => c.step(collected.record), timeoutMs, () => { unanswered = true; return stepFail(collected.record) }, validStep)
  // GUARD U11: a record with class-free facts (a device without the step reader's rules): the device's floors are made on ITS OWN record for the class the server computed (believed only
  // when it is one the step's structure allows), else on the strict record it sent (policy/engine-core.ts `withClass`)
  const own = collected.withClass && (answer as StepVerdict | undefined)?.stepCls !== undefined ? collected.withClass((answer as StepVerdict).stepCls) : undefined
  // GUARD SRV4 (R6-07): an ANSWER that names no class the step allows (none, malformed, outside the structure's set) is the strict record strictened by the claims of the device's own reading (guard/own-class.ts); a call that got no answer is the outage's strict record, as before
  const strict = own === undefined && !unanswered ? collected.withStrict?.() : undefined
  const rec = own?.record ?? strict ?? collected.record
  const v = floorStepFor(c, rec, answer, () => stepFail(rec)) // FIX2 (F2): never looser than the device's own verdict
  // the coarse class is not read by the gate yet (group 9): the verdict keeps today's shape
  // FIX4 (item 2): the codes arrive with the answer (`v.reasonCodes`) and travel on with the verdict; the gate keeps using rule ids for now (another builder switches the dispatcher)
  // GUARD CUT9: the server's class of the record's reading is SHADOW only: compared with the device's own class, never used, never passed on
  const { reason_class: _rc, tagClass, stepCls: _sc, ...verdict } = v as StepVerdict
  noteTagClass(collected.record.tags !== undefined ? own?.cls.actionClass ?? collected.tagClass : undefined, tagClass) // GUARD U11: a device without the rules compares the class it took from the answer (a refused one leaves its strict class)
  return carryHold(v, collected.finish(verdict as Verdict)) // GUARD FLOOR1 (R6-01): the device's hold of the step travels with the finished verdict
}

/** GUARD CUT9: the shadow tally of the step reader's class: the server's (`tagClass` of the answer) against the device's own, for every step whose record carried a reading. Counts only (no class, no site). */
export interface TagClassShadow { compared: number; same: number; differs: number; unanswered: number }
const TAG_SHADOW: TagClassShadow = { compared: 0, same: 0, differs: 0, unanswered: 0 }
function noteTagClass(device: ActionClass | undefined, server: unknown): void {
  if (device === undefined) return
  if (typeof server !== 'string') { TAG_SHADOW.unanswered++; return }
  TAG_SHADOW.compared++
  if (server === device) TAG_SHADOW.same++
  else TAG_SHADOW.differs++
}
export const tagClassShadow = (): TagClassShadow => ({ ...TAG_SHADOW })
export function resetTagClassShadow(): void { TAG_SHADOW.compared = TAG_SHADOW.same = TAG_SHADOW.differs = TAG_SHADOW.unanswered = 0 }

/**
 * SEAM5 part 3: the main step decision with the task permit's own check first (policy/permit-decide.ts `permitCovers`: pure set membership). It can only SKIP a round trip, never decide
 * anything new: the call is skipped only for a step that leaves nothing (`effectWrite` false, an evaluation of one class with no batch entries and no basket judgement) of a kind of action on a
 * site the permit covers (site cleared, grid cell Allow and unlocked, permit not failed, not expired) AND whose record the device's own step decision (the same function the local client runs)
 * answers with an unlocked Allow. Then that verdict is the one the local client would have given. Every other step (a write, an uncovered site, a failed / expired / absent permit, a local Ask or
 * Block) goes to the client exactly as before; a covered step is never made looser than the device's own decision of it.
 */
export async function stepViaPermit(c: DecisionClient, collected: { record: StepRecord; finish(v: Verdict): Verdict }, cover: { permit: Permit | undefined; site: string; now: number }, timeoutMs = DECISION_TIMEOUT_MS): Promise<Verdict> {
  const r = collected.record
  const cls = r.main.one.cls.actionClass
  // GUARD CUT: a cut bundle has no step decision of its own to confirm the skip with: every step goes to the client
  if (!GUARD_CUT && cover.permit && cover.site !== '' && r.mode === 'step' && !r.effectWrite && r.also.length === 0 && !r.main.cart && r.main.inClass === cls && permitCovers(cover.permit, { site: cover.site, actionClass: cls }, cover.now)) {
    const own = decideStepRecord(r)
    if (own.decision === 'allow' && !own.locked) { notePermitCovered(); return collected.finish(own) } // TELEM0: counted (O12), nothing else changes
  }
  return stepVia(c, collected, timeoutMs)
}

/** explain: no (valid) answer = undefined (the caller shows nothing rather than a guess). */
export function explainVia(c: DecisionClient, rec: ExplainRecord, timeoutMs = DECISION_TIMEOUT_MS): Promise<SiteGrid | undefined> {
  return guardCall<SiteGrid | undefined>(() => c.explain(rec), timeoutMs, undefined, (g) => !!g && Array.isArray(g.rows) && g.rows.length === rec.rows.length && g.rows.every((r) => DECISIONS.has(r.verdict) && typeof r.locked === 'boolean' && Array.isArray(r.ruleIds)))
}

/** SEAM5 part 2: the effective-rules view of a site through the client: the policy collects the record and builds the page's view from the client's rows; no (valid) answer = undefined. */
export async function explainSiteVia<I, E>(c: DecisionClient, policy: { explainCollect(i: I): { record: ExplainRecord; finish(g: SiteGrid): E } }, i: I, timeoutMs = DECISION_TIMEOUT_MS): Promise<E | undefined> {
  const collected = policy.explainCollect(i)
  const grid = await explainVia(c, collected.record, timeoutMs)
  return grid ? collected.finish(grid) : undefined
}

// ---- group 7 (SEAM5): a held page request ----
/** held request: no (valid) answer = it STAYS HELD and the person is ASKED (never released, never `pass`), with the typed failure marker so nothing later turns it into a release. */
export const REQUEST_FAIL: RequestOutcome = Object.freeze({ action: 'ask', reasonClass: 'cannot_check', ttlMs: 0, failed: 'error' })
const REQUEST_ACTIONS = new Set(['drop', 'ask', 'hold'])
export const validRequest = (o: RequestOutcome): boolean =>
  !!o && REQUEST_ACTIONS.has(o.action) && typeof o.reasonClass === 'string' && typeof o.ttlMs === 'number' && Number.isFinite(o.ttlMs) && o.ttlMs >= 0 && o.failed === undefined
/** True when the outcome is the device's fail-closed value (the client did not decide). */
export const requestFailed = (o: RequestOutcome | undefined): boolean => !!o && o.failed !== undefined
/** The held branch's ONLY way to the request decision. `hold` reads as `ask` (it stays held for the person); `pass` from a client is refused (only the person releases a held request). */
export async function requestVia(c: DecisionClient, i: RequestRecord, timeoutMs = DECISION_TIMEOUT_MS): Promise<RequestOutcome> {
  const o = await guardCall<RequestOutcome>(() => c.request(i), timeoutMs, (why) => ({ ...REQUEST_FAIL, failed: why }), validRequest)
  return o.action === 'hold' ? { ...o, action: 'ask' } : o
}

// ---- FIX4 (item 4): the "make this a rule" preview ----
/** preview: no (valid) answer = "nothing was replayed" (the preview shows no list; saving the rule is a separate step the person takes, never decided by this answer). */
export const BACKTEST_FAIL: BacktestResult = Object.freeze({ considered: 0, wouldClear: 0, blockedMatched: 0, blockedWouldClear: 0, clearedCaseIds: [], cleared: [] }) as BacktestResult
const nat = (n: unknown, max: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max
/** the answer must be consistent with the record it answers: as many cases considered as were sent, the counts agree with the lists, the cleared cases are cases that were sent */
export const validBacktest = (r: BacktestResult, i: BacktestRecord): boolean => {
  if (!r || !nat(r.considered, i.cases.length) || r.considered !== i.cases.length || !nat(r.wouldClear, r.considered) || !nat(r.blockedMatched, r.considered) || !nat(r.blockedWouldClear, r.wouldClear)) return false
  if (!Array.isArray(r.clearedCaseIds) || !Array.isArray(r.cleared) || r.clearedCaseIds.length !== r.wouldClear || r.cleared.length !== r.wouldClear) return false
  const sent = new Set(i.cases.map((c) => c.id))
  return r.cleared.every((c, n) => !!c && c.id === r.clearedCaseIds[n] && sent.has(c.id) && typeof c.at === 'number' && typeof c.site === 'string' && typeof c.actionClass === 'string' && (c.was === 'ask' || c.was === 'block'))
}
/** The preview's ONLY way to the replay: the record to the client, the validated result back (the empty result when there is none). */
export function backtestVia(c: DecisionClient, i: BacktestRecord, timeoutMs = DECISION_TIMEOUT_MS): Promise<BacktestResult> {
  return guardCall<BacktestResult>(() => c.backtest(i), timeoutMs, () => ({ ...BACKTEST_FAIL, clearedCaseIds: [], cleared: [] }), (r) => validBacktest(r, i))
}

// ---- group 4 ----
/**
 * FIX1 (F1 + F2): the outcome of a refresh of a process-wide table / permit. `ok`: a strictly validated, BOUNDED, frozen copy (guard/table-bounds.ts). `refused`: the client ANSWERED but the answer
 * is malformed or out of bounds (looser than the built-in value): refused as a whole, the caller installs the BUILT-IN values. `failed`: it threw or timed out: the caller keeps the last good values.
 */
export type Refresh<T> = { kind: 'ok'; value: T } | { kind: 'refused' } | { kind: 'failed' }
const refreshVia = <T>(call: () => Promise<unknown>, check: (v: unknown) => T | undefined, timeoutMs: number): Promise<Refresh<T>> =>
  guardCall<Refresh<T>>(async () => {
    const v = check(await call())
    return v === undefined ? { kind: 'refused' } : { kind: 'ok', value: v }
  }, timeoutMs, (why) => ({ kind: why === 'invalid' ? 'refused' : 'failed' }))
export const permitRefresh = (c: DecisionClient, i: PermitRequest, timeoutMs = DECISION_TIMEOUT_MS): Promise<Refresh<Permit>> => refreshVia(() => c.permit(i), validatePermit, timeoutMs)
export const tablesRefresh = (c: DecisionClient, timeoutMs = DECISION_TIMEOUT_MS): Promise<Refresh<SignedTables>> => refreshVia(() => c.tables(), validateTables, timeoutMs)

/** permit: no (valid, in-bounds) answer = undefined: the caller keeps / installs the built-in numbers (a refreshed permit may tighten, never loosen: guard/table-bounds.ts). */
export async function permitVia(c: DecisionClient, i: PermitRequest, timeoutMs = DECISION_TIMEOUT_MS): Promise<Permit | undefined> {
  const r = await permitRefresh(c, i, timeoutMs)
  return r.kind === 'ok' ? r.value : undefined
}

/** tables: no (valid, in-bounds) answer = undefined: the caller keeps / installs the built-in tables (a refreshed table may tighten, never loosen: guard/table-bounds.ts). */
export async function tablesVia(c: DecisionClient, timeoutMs = DECISION_TIMEOUT_MS): Promise<SignedTables | undefined> {
  const r = await tablesRefresh(c, timeoutMs)
  return r.kind === 'ok' ? r.value : undefined
}
