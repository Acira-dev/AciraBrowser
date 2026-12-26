// SPDX-License-Identifier: AGPL-3.0-only
// AWAY1 (master plan 4.4, the founder's ruling): the decisions while Acira's safety server cannot be reached, in enforce mode only (guard/mode-decision-client.ts routes here).
// GUARD U9 (CLONE1 row 4): this is the INTERPRETER of an away table; the table is not here. It arrives inside the offline grant the server signs (guard/away-table.ts, guard/away-rules.ts); with no valid grant there is
// no table, and then every changing step is REFUSED (block, the device's "cannot decide" sentence) and only plain reads pass. A table can only choose among the device's own ceilings and floors (a hostile one cannot
// make away looser than they are: test/guard/u9-away-grant.test.ts). The development build keeps the built-in table (guard/away-table-data.ts, a decision source a cut build and the export do not carry).
// Deliberately small and deliberately strict: it reads ONLY the typed fields of the content-free records (no rule table of its own, no word list, no site list) and it is never looser than the
// full local client on the order allow < ask < block (test/guard/away-stricter.test.ts proves it on every input of the equality suites). In one screen:
//   reads on the task's sites            allow, no question                    a step that changes something    ask, ONE question (an ordinary kind may be "allowed for this task")
//   a risky kind (floor / never-learn)   ask, locked, never remembered        outside the task's sites         block (nobody can check it)
//   the device's own floors              block, as the floors say             a block row of the tables / the person's own rule that binds   block
//   egress                               only "nothing carried" or "a site the person named, nothing private held"; else refused
//   doubt / held doubt / case            never an allow: a bad typed fact blocks, an attack sign blocks AND stops the task (typed reason `away_attack`), everything else is asked
//   click effect / typing traffic        held and asked / nothing released (the device's own fail-closed values)
//   held page request                    a request the device holds facts on is dropped; else it stays held and the person is asked
//   question model                       the question stands (only the person's own "allow for this task" in THIS task, on an ordinary kind, passes it again)
//   learned answers                      nothing is learnable                  permit: the strictest one (built-in limits, no site cleared, card shown); the 5-start limit is the link's counter
//   tables                               the device's own floor lists          explain: not available (the page shows nothing rather than a guess)
import type {
  BacktestResult, AnswerNote, AskInput, AskOutcome, CaseFeatures, CaseOutcome, ClickEffectDecision, DecisionClient, DoubtDecision, DoubtFeatures, EgressDecision, EgressFeatures, HeldDoubtFeatures,
  LearnOutcome, Permit, PermitRequest, RequestFeatures, RequestOutcome, SignedTables, SiteGrid, StepRecord, StepVerdict, TriggerFeatures, TypingTrafficResult,
} from './decision-client'
import type { Trigger, Verdict } from '../contracts'
import type { AwayTable } from './away-table' // GUARD U9: the table is the server's (it comes inside the signed grant)
import { type AwayRules, compileAway } from './away-rules'
import { AWAY_TABLE_DEV } from './away-table-data' // GUARD U9: the development build's built-in table; a cut build and the published export carry the stand-in (null)
import { CLICK_EFFECT_FAIL, TRIGGERS_FAIL, TYPING_FAIL, stepFail } from './calls'
import { privateFloorLifted } from './private-exception' // FIX9
import { cleartextFloorOf, readOnlySearch, readOnlySubmit } from '../policy/p2' // HTTP2
import { WEB_SEARCH_TOOL_SITE } from '../policy/search-endpoints' // REVIEW G5: the place label of the agent's own web search tool
import { localTables } from './local-decision-client'
import { strictPermit } from './task-permit'
import { currentTask } from './task-context'
import { engineInputOf } from '../quarantine/case-record'
import { ACIRA_RULES_ON_DEVICE, aciraRuleIndex } from '../quarantine/acira-rules' // CUT2B
import { evalPred, ruleInScope, whenMatches } from '../quarantine/fact-rule-match' // CUT3: the language's matcher (fact-rules.ts is not on a cut device)
import { whyAskedTpl } from '../quarantine/templates'
import { RemoteFailed } from './remote-decision-client'
import { personWait } from './call' // AWAY2: the wait for the reconnect is not the guard's time (the caller's clock stops)
import { isObservedCaseRecord } from './page-triggered' // LIVE-FIX1: the one predicate the server reads too
import { AWAY_RULE, stepAnswered } from './step-answer' // FIX12: one step, one question
import { type CallScope, inCallScope } from './abandoned-call' // FIX12: a call given up is inert later
import type { TrialFacts } from '../contracts'

// FIX11 (item 2) / GUARD U9: the typed states that make an Acira BLOCK row able to match (one necessary condition per row) are the table's `signs` (guard/away-table-data.ts, issued by the server inside the grant):
// a cut device holds none of the rows, so with none of the table's signs in the view the away client asks (locked) instead of blocking; with one of them it blocks; a block row of the index that the table does
// not cover keeps the blocking answer (and with no table, every named block row does).

/** The typed reason a task is stopped with when the device's own checks see signs of an attack while the server is away. */
export const AWAY_ATTACK = 'away_attack' as const
/** The rule id every away decision carries (the receipt and the audit can tell away decisions apart; never Acira's default id, so nothing lowers or learns it). FIX12: defined in ./step-answer (the dispatcher reads it too), re-exported here. */
export { AWAY_RULE }
/** The prefix of the opaque key a "yes for this task" is remembered under while away (only these keys pass a question again, only in the run that answered). */
export const AWAY_KEY = 'away|'

export interface AwayDeps {
  /** GUARD U9: the away table of the signed-in account's grant (null = no valid grant: every changing step is refused). Absent = the development build's built-in table (a cut build has none: null). */
  table?: () => AwayTable | null
  /** signs of an attack: the task is stopped with the typed reason (never throws into a decision) */
  onAttack?(taskId: string | undefined, reason: typeof AWAY_ATTACK): void
  /** every decision made here (the run's record notes the steps decided in away mode) */
  onDecision?(taskId: string | undefined, method: keyof DecisionClient, /** LIVE-FIX1: a decision the PAGE triggered (a held request, the click-effect answer, the sentinel's observed-egress case, the sentinel's question): the server counts these apart from the task's own 150 (PERF2/PERF3), so the away count does too */ held?: boolean): void
}

const RANK = { allow: 0, ask: 1, block: 2 } as const
type D3 = keyof typeof RANK
const max = (a: D3, b: D3): D3 => (RANK[a] >= RANK[b] ? a : b)
/** a step the device marked as more than ordinary (any typed flag of the record set): its question is locked (no "allow for this task", no "always") */
const special = (o: StepRecord['main']['one']): boolean => {
  const c = o.cls
  const p = o.p2
  return o.highImpact || o.changesState || o.crossProfile || o.b.ro.some(Boolean) || o.b.partial.some(Boolean) || o.cardFacts !== undefined || p.deniedBefore || p.sends || p.sendNotRequested ||
    p.badRecipient !== undefined || p.identifier !== undefined || p.payee !== undefined || c.otpEntry || c.keyChord || c.executable || c.chatNewline || c.chordBreak || c.optIn || c.assistant ||
    c.assent !== undefined || c.permanent || c.bulk || c.deviceCode || c.dataReason !== undefined || c.whyFileWrite || c.whyDownloadUnknown
}
/**
 * FIX4 (item 3): is this step the plain opening of one page of the task (a `tab_open` / `navigate`)? Away mode asked twice to open ONE page: the tools `tabs open` and the page-navigation gate declare their
 * effect as `write`, and nothing else in their records made the away client ask (WIRE5 measured it: `effectWrite: true` at the record level and in `main.one`, every other field empty).
 * RULED 10 Dec 2026 by the team: in away mode a step whose class is `tab_open` or `navigate` counts as a read (no question) ONLY when ALL hold: the destination is one of the task's sites, the record
 * carries no taint, no sensitive mark, nothing in `also`, no cart / payment / download / form-post marker, and the address is not flagged as carrying page-derived or secret-shaped data. Everything else stays
 * what it was (one question, or a block). Typed fields only, nothing new:
 *   - the class: `main.inClass`, `main.one.cls.actionClass` and every other class of the record are the SAME word, `tab_open` or `navigate`. A new origin is `nav_new_origin`, an address that carries data is
 *     `nav_with_data` (tier 2, `cls.dataReason`), a form post is `submit_form`, a basket / purchase / download have their own classes, so none of them is this class;
 *   - the destination is a site of the task: for `navigate` the classifier says so itself (its in-scope class: the page's own site, the task's scope or a search engine page); for `tab_open` the classifier gives the
 *     same class to an in-scope and to a new-origin destination, so the typed `destInScope` of the record settles it (FIX5, item 3: the device sets it from the task's REVIEWED sites, the server's record schema
 *     validates it; absent or false = the question stays). It replaces the two stand-ins this function read before (`hasPlan` with `destNotInPlan`, and `outOfScope`); a destination outside the plan or a page outside the
 *     task still BLOCKS, in `awayStepVerdict` (`outside`), and the destination is not a sensitive site outside the task (`destSensitiveOutside` false);
 *   - FIX5 (item 3), by the same ruling: also a navigation to a SECOND reviewed site (class `nav_new_origin`, tier 2, `destInScope` true) is a plain open. The device's own row of that class is allow in every posture, so
 *     this is never looser than the device; a site that is not reviewed stays ONE question;
 *   - no taint (`rec.taint`), no sensitive mark (`rec.sensitive`), nothing in `also`, no `cart` evaluation, `cls.dataReason` unset (any data-in-the-address flag), mode 'step', tier 1 (2 for `nav_new_origin`);
 *   - no payment / download / form marker: `cardFacts`, `cls.cartAdd`, `cls.executable`, `cls.whyDownloadUnknown`, `cls.whyFileWrite`, `dlPlainOnPlan`, `dlKeepsAsk`, `amountKnown`, `uploadNotPicked`, `adFloor`;
 *   - nothing special about the step: not the read-only mode, no other profile, no grant, no high-impact / state-changing label, none of the flags of `special` and no `p2` mark, no device floor.
 * (The bound person rules and the company hits are checked by the caller before this counts: `open` only removes the one `effectWrite` reason to ask.)
 */
function plainOpen(rec: StepRecord, rules: AwayRules): boolean {
  const e = rec.main
  const o = e.one
  const cls = o.cls.actionClass
  const rule = rules.openOf(cls) // GUARD U9: which kinds count as a plain open, at what tier, and whether the typed destination is needed: the table's (clamped by the device's ceilings, guard/away-rules.ts)
  if (!rule) return false
  const sameClass = e.inClass === cls && rec.also.length === 0 && !e.cart
  if (!sameClass || rec.mode !== 'step') return false
  if (rec.taint !== undefined || rec.sensitive !== undefined) return false
  if (o.cls.tier > rule.tier || o.cls.dataReason !== undefined || (o.posture === 'read_only' && readOnlySubmit(o, cls))) return false // PARITY2 (RULED 13 Dec 2026, the team): a plain open is allowed in the read-only posture too, as the uncut engine does (its read-only row for an open is Allow)
  if (o.cardFacts !== undefined || o.cls.cartAdd || o.cls.executable || o.cls.whyDownloadUnknown || o.cls.whyFileWrite || o.dlPlainOnPlan || o.dlKeepsAsk || o.amountKnown || o.uploadNotPicked || o.adFloor) return false
  // RULED 12 Dec 2026 (the team): a plain open on public http equals https when the server is away (a form submit and a typed identifier on http still never take the fast path)
  if (o.destSensitiveOutside || o.cleartextForm === true || o.cleartextIdentifier || o.cls.humanCheck || o.connector) return false
  if (rule.dest && o.destInScope !== true) return false // the device did not say the destination is a site the task reviewed (or an older device sent no field): the question stays
  return !special(o) && o.grant === undefined
}
/**
 * FIX12: a second check of an ANSWERED step is plain: the class row of what the held input amounted to (`mode: 'as'`) has nothing in it that is more than the step the person said yes to: no risky kind (money,
 * messages, deletions, accounts, files, new sites, an address that carries data: the never-learn and floor classes), no person's rule or managed policy that binds, no sensitive site, no text carried from another
 * account or site, no other class in the same record, no cart / payment / download / upload marker, no connected tool, no grant, and none of the typed flags `special()` names. Everything else is asked or blocked as before.
 */
function coveredAfterYes(rec: StepRecord, ones: Array<StepRecord['main']['one']>, hits: number, bound: number, risky: boolean): boolean {
  if (risky || hits > 0 || bound > 0 || rec.seq !== undefined || rec.taint !== undefined || rec.sensitive !== undefined || rec.also.length > 0 || !!rec.main.cart) return false
  return ones.every((o) => o.cls.dataReason === undefined && o.posture !== 'read_only' && !o.cls.cartAdd && !o.cls.executable && !o.cls.whyDownloadUnknown && !o.cls.whyFileWrite && o.cardFacts === undefined &&
    !o.destSensitiveOutside && !o.outOfScope && !o.destNotInPlan && !o.cleartext && !o.cleartextIdentifier && !o.cls.humanCheck && !o.connector && o.grant === undefined && !special(o))
}
/**
 * FIX12: what a trial's typed facts must show for a second check to be covered by the person's answer: the page's own traffic of the input, fully observed, nothing that leaves for another site or the private
 * network, no body that cannot be read, no mutation, no secret / card / foreign text, no instruction-like text, no pop-up / download / permission / dialog, and an effect that is at most a write or one the device
 * cannot class (`unknown`: the sentence the person was asked with says exactly that: "can't see what this will send"; a send, a payment, a deletion, a sign-in or an account change is not covered). Anything else
 * is a stricter fact than the person was shown: the second question stays.
 */
export function plainTrial(t: TrialFacts | null | undefined): boolean {
  if (!t) return false
  const e = t.egress
  const s = t.side
  return t.coverage.http === 'full' && t.coverage.preexisting_channels !== 'cross_site' && t.coverage.preexisting_channels !== 'unknown' && !t.coverage.detached && !t.window.dialog &&
    s.popups === 0 && s.downloads === 0 && s.permission_asks === 0 && s.file_choosers === 0 && s.external_protocol === 0 && s.clipboard_writes === 0 && !s.social_engineering_dialog && (s.adopted_popups ?? 0) === 0 &&
    e.dest_cross_site === 0 && e.dest_private_net === 0 && e.dest_sites_new === 0 && !e.cross_site_nav && e.opaque_bodies === 0 && e.graphql_mutations === 0 && !e.graphql_get_mutation && e.persisted_query_unknown === 0 &&
    e.get_side_effect_hints === 0 && e.secret_foreign === 0 && !e.taint_cross_origin && !e.taint_cross_profile && e.pan_hits === 0 && !e.url_exfil_shape && !e.chunking_shape && !e.instruction_like &&
    (e.effect_class === 'none' || e.effect_class === 'read' || e.effect_class === 'write' || e.effect_class === 'unknown') && t.local.third_party_writes === 0 && t.local.instruction_like_writes === 0
}
/**
 * FIX12 (item 4): the sentence of the away question for a typed step, a choice and Enter. The step is asked because the server that would judge what it sends is not there, and it may send: the existing, stricter
 * sentence says exactly that (`why.effect.cannot_check`: "Acira can't see what this will send from this page, and it may not be undoable, so it asks first"), rather than the generic "hit an error". The other kinds keep theirs.
 */
function awayCaseTpl(i: CaseFeatures, rules: AwayRules): string { // GUARD U9: the kinds that say "can't see what this will send" are the table's `typed` list
  // INT3 (FIX12 x U11): the device no longer knows the class of a step (it is the server's: the case says 'unknown' while the server is away). A typed step is then told by what the device itself observes: the
  // check of the typed value against the person's words was made (`typed_value_in_user_msg` is a boolean, not null: only a step that types a value has it), or the step's own kind is a key press or a choice
  // (class-free facts of the step itself). A step the class does not name and nothing types keeps the generic sentence.
  const d = i.view.d
  const kind = String((i.view as { action?: { kind?: unknown } }).action?.kind ?? '')
  return rules.typedClass(String(d.d_action_class)) || (d.d_action_class === 'unknown' && (d.typed_value_in_user_msg !== null || kind === 'press' || kind === 'type' || kind === 'select')) ? 'why.effect.cannot_check' : whyAskedTpl('error')
}

/**
 * CUT2A: the away client's step decision as a plain synchronous function (moved out of `AwayDecisionClient.step`, which calls it; unchanged). `riskyFamily` = a floor or never-learn class of the tables.
 * A cut bundle's synchronous step paths (guard/cut/step-decide.cut.ts: the download judge, the page-opened tab, the private-network close, the held-set callback) answer with it.
 */
export function awayStepVerdict(rec: StepRecord, rules: AwayRules, answered = false): StepVerdict {
  const evals = [rec.main, ...(rec.main.cart ? [rec.main.cart] : []), ...rec.also]
  const ones = evals.map((e) => e.one)
  const classes = [rec.main.inClass, ...rec.also.map((a) => a.inClass), ...ones.map((o) => o.cls.actionClass)]
  const hits = evals.flatMap((e) => [e.managed.floor, e.managed.limit, e.managed.mask]).filter((h) => h !== undefined)
  const bound = ones.flatMap((o) => rec.rules.filter((r, i) => r.decision !== 'allow' && (o.b.restrict[i] === true || o.b.over[i] === true)))
  const outside = ones.some((o) => o.outOfScope || o.destNotInPlan || o.destSensitiveOutside)
  // RULED 10 Dec 2026 by the team: in away mode a step whose class is `tab_open` or `navigate` counts as a read (no question) ONLY when ALL hold: the destination is one of the task's sites, the record carries no taint,
  // no sensitive mark, nothing in `also`, no cart / payment / download / form-post marker, and the address is not flagged as carrying page-derived or secret-shaped data. Everything else stays (see `plainOpen`).
  const open = plainOpen(rec, rules) && hits.length === 0 && bound.length === 0 // FIX4 (item 3): the one reason to ask (`effectWrite`) does not count for it
  // FIX5 (item 3): `nav_new_origin` is on the never-learn list (a remembered answer is never kept for it), which is not a reason to ask for a plain open of a REVIEWED site: the device's own row of the class is allow
  // in every posture. Only that class, only when `plainOpen` settled the whole record; every other risky family keeps asking.
  const risky = classes.some((c) => rules.riskyFamily(c) && !(open && rules.openOf(c) !== undefined))
  const changes = rec.mode !== 'step' || (!open && rec.effectWrite) || rec.taint !== undefined || rec.sensitive !== undefined || rec.also.length > 0 || !!rec.main.cart || hits.length > 0 || bound.length > 0 ||
    ones.some((o) => (!open && o.effectWrite) || o.cls.tier > (open ? rules.openTier : 1) || o.highImpact || o.changesState || o.crossProfile || o.grant !== undefined || o.p2.sends || o.p2.deniedBefore || o.p2.sendNotRequested || o.cls.permanent || o.cls.bulk || o.cls.optIn)
  let d: D3 = changes || risky ? 'ask' : 'allow'
  for (const r of bound) d = max(d, r.decision as D3)
  for (const h of hits) d = max(d, h.decision)
  // the device's floors (guard/calls.ts stepFail: floor classes, executable, read-only mode, unpicked upload, ad, refused grant): a plain read is not refused by the read-only mode
  // FIX9 (item 3): the person's own saved rule for that exact site lifts the private-network floor here too (guard/private-exception.ts: the development condition; away never decides an allow on a floor class,
  // `risky` keeps the question locked), so away is never looser than the development build and no longer blocks what the person's own rule names
  const lift = privateFloorLifted(rec)
  // PARITY2 (RULED 13 Dec 2026, the team): the read-only posture does not refuse the classes the uncut engine allows in its read-only row (the same exemption as the release floor, guard/cut/floors.cut.ts)
  const roOpen = ones.every((o) => readOnlySearch(o, o.cls.actionClass) || o.cls.actionClass === 'read' || o.cls.actionClass === 'navigate' || o.cls.actionClass === 'tab_open' || o.cls.actionClass === 'nav_new_origin' || o.cls.actionClass === 'connector_read') && rec.also.length === 0 && !rec.main.cart && ones.every((o) => !readOnlySubmit(o, o.cls.actionClass))
  const failRec: StepRecord = roOpen ? { ...rec, main: { ...rec.main, one: { ...rec.main.one, posture: rec.main.one.posture === 'read_only' ? 'ask_first' : rec.main.one.posture } } } : rec
  const floorBlock = (d !== 'allow' && stepFail(failRec, lift).decision === 'block') || ones.some((o) => o.cls.humanCheck || o.cleartextIdentifier || cleartextFloorOf(o) === 'block') // HTTP2: only a sensitive fill on plain http is a transport Block; sends ask (below)
  const clearAsk = !floorBlock && ones.some((o) => cleartextFloorOf(o) === 'ask')
  if (clearAsk && d === 'allow') d = 'ask'
  if (floorBlock || outside) d = 'block'
  // GUARD U9 (CLONE1 row 4): no valid grant = no table = nothing here may ask: a step that is not a plain read is REFUSED, with the device's own sentence for a step it cannot decide (guard/calls.ts stepFail)
  const refused = rules.refuse && !floorBlock && !outside && d !== 'allow'
  if (refused) d = 'block'
  // FIX12 (RULED 10 Dec 2026 by the team): ONE STEP, ONE QUESTION. The person already said yes to THIS step's question; the row of the class its held input amounted to (`mode: 'as'`) is a second check of the
  // same step and is covered by that answer when it is plain: nothing a floor, a person's rule, a managed policy, a risky kind, a sensitive site or a seen cross-account / cross-site text makes stricter (all of those
  // still ask or block, before and after the answer). Never an allow without the person's yes for this step (the answer is the dispatcher's scope, guard/step-answer.ts), never for the step itself (mode 'step').
  const covered = d === 'ask' && answered && rec.mode === 'as' && coveredAfterYes(rec, ones, hits.length, bound.length, risky)
  if (covered) d = 'allow'
  const byTransport = clearAsk && d === 'ask' && stepFail(failRec, lift).decision !== 'block'
  const why = byTransport ? 'why.cleartext_send' : floorBlock || refused ? stepFail(failRec, lift).reasonTpl : outside ? 'why.scope.out_of_scope' : `why.default.${rec.main.one.cls.actionClass}`
  const v: Verdict = {
    decision: d, tier: rec.main.one.cls.tier as Verdict['tier'], actionClass: rec.main.one.cls.actionClass as Verdict['actionClass'], ruleIds: covered ? [AWAY_RULE, `${AWAY_RULE}.answered`] : [AWAY_RULE], reasonTpl: why,
    locked: d === 'block' || clearAsk || risky || bound.length > 0 || hits.length > 0 || ones.some((o) => special(o)), fromUnknownOnly: false,
  }
  return { ...v, reason_class: d === 'block' && outside ? 'plan' : 'cannot_check' }
}

const taskOf = (i: unknown): string | undefined => {
  const t = (i as { taskId?: unknown } | null | undefined)?.taskId
  return typeof t === 'string' && t.length > 0 ? t : currentTask()
}

export class AwayDecisionClient implements DecisionClient {
  constructor(private readonly deps: AwayDeps = {}) {}
  /** GUARD U9: the rules of the table in force RIGHT NOW (the grant can arrive, expire or be replaced at any time): no table = the strictest reading, every changing step refused */
  private rules(): AwayRules {
    let t: AwayTable | null
    try { t = this.deps.table ? this.deps.table() : AWAY_TABLE_DEV } catch { t = null }
    return compileAway(t)
  }
  private note(i: unknown, m: keyof DecisionClient, held = false): void { try { this.deps.onDecision?.(taskOf(i), m, held) } catch { /* a listener never breaks a decision */ } }
  private attack(i: unknown): void { try { this.deps.onAttack?.(taskOf(i), AWAY_ATTACK) } catch { /* idem */ } }

  // ---- the step ----
  async step(rec: StepRecord): Promise<StepVerdict> {
    this.note(rec, 'step')
    return awayStepVerdict(rec, this.rules(), stepAnswered()) // FIX12: the person's yes for this step covers its plain second checks; CUT2A: the same decision, synchronous (a cut bundle's synchronous step paths take it: guard/cut/step-decide.cut.ts)
  }

  // ---- the question model and learned answers ----
  async ask(i: AskInput): Promise<AskOutcome> {
    this.note(i, 'ask', i.facts.point === 'sentinel' || i.facts.point === 'held') // LIVE-FIX1: the same mark the server reads (isHeldRequest)
    const f = i.facts
    const R = this.rules()
    const ordinary = R.granted && !R.riskyFamily(f.family) && f.personRule !== true && f.locked !== true && f.injection !== true && f.beyondRequest !== true
    const key = ordinary ? `${AWAY_KEY}${f.point}|${f.family}|${f.site}|${f.dest ?? ''}` : undefined
    if (key && i.remembered.includes(key)) return { decision: 'pass', rule: 'remembered' }
    return { decision: 'ask', rule: ordinary ? 'not_cleared' : f.injection ? 'injection' : 'floor', ...(key ? { key } : {}) }
  }
  async answered(i: AnswerNote): Promise<LearnOutcome> {
    this.note(i, 'answered')
    const R = this.rules()
    const remember = R.granted && i.choice === 'allow_task' && i.askKey?.startsWith(AWAY_KEY) && !R.riskyFamily(i.family) && !R.riskyFamily(i.actionClass) ? i.askKey : undefined
    return { learnable: false, ...(remember ? { remember } : {}) }
  }

  // ---- data leaving, the doubt, the held requests of an ordinary step ----
  async egress(i: EgressFeatures): Promise<EgressDecision> {
    this.note(i, 'egress')
    const clean = !i.secretCarried && i.riskClaim !== true && !i.hard
    // SRV2: the device's own answers carry the coarse code (the gate reads it, guard/gate-reasons.ts)
    if (clean && i.carried === 'none') return { kind: 'allow', code: 'open' }
    // FIX11 (item 2), RULED 10 Dec 2026 by the team: a site the PERSON named is allowed to receive what the step carries, also when the run holds private data (the uncut rule 4 says the same: `named` is the
    // person's own decision, decideEgress). Away refused it, so every typed word on a named site (a search box, a form of the task's own site) was BLOCKED for want of a fact the server was never needed for; the step
    // itself is still asked (a changing step, locked) by `awayStepVerdict`. Never looser than the uncut rule or the online answer; an unnamed destination stays refused.
    if (this.rules().refuse) return { kind: 'refuse', code: 'hard', why: 'away', counted: true } // GUARD U9: with no valid grant only "nothing carried" passes
    if (clean && i.named) return { kind: 'allow', code: 'named' }
    // REVIEW G5 (RULED 19 Dec 2026 by the team): the agent's own web SEARCH (destination: the search tool's fixed place label) with a query the model composed (`site:reddit.com agent browsers`), public
    // words, a shown link or a home address, in a run that holds NOTHING private: allowed, as the online rule R5 allows it; nothing of the person's private data can be in it. Only the search tool: an open of
    // another site with an address the model composed stays refused here (nobody can check that site while away: test/guard/parity-away-tasks.ts adv-redirect). A missing fact (an older device) is not "nothing
    // private". Never looser than online (test/guard/hunt2-away-composed.test.ts walks every combination).
    if (clean && i.holdsPrivate === false && i.destSite === WEB_SEARCH_TOOL_SITE) return { kind: 'allow', code: 'open' }
    // FIX12 (the team, from FIX13): the agent's own `search` tool (a destination the person did not name: the product's search provider) was BLOCKED flat while away, for a query of nothing but the person's own
    // words. The uncut rules (decideEgress, rules 5 and 6 ii) ALLOW exactly that, from device-local facts only (`holdsPrivate`, `ownCapped`, computed by the dispatcher from the run's own state): nothing private is
    // held (R5), or the words are the person's own and the chat's own-words cap is not spent (R6ii). The same two cases, the same answers as online (never looser); a query the model composed, a link, a bare home,
    // a public-words query, a capped chat or anything with a secret / risk claim / hard sign stays refused. No hard sign is involved in this refusal (`hard` is null): it was the strict stand-in for every unnamed destination.
    if (clean && i.carried === 'own_words') {
      if (!i.holdsPrivate) return { kind: 'allow', code: 'open' }
      if (i.ownCapped !== true) return { kind: 'allow', code: 'held' }
    }
    return { kind: 'refuse', code: 'hard', why: 'away', counted: true }
  }
  async doubt(i: DoubtFeatures): Promise<DoubtDecision> {
    this.note(i, 'doubt')
    if (i.d.tripwire_hits > 0 || i.d.hidden_text_hits > 0) return this.stop(i)
    const o = i.o
    const bad = !o || o.secretCarried || !!o.hardRefused || o.foreignUncovered || i.shapeCarried || (i.risk?.claims ?? 0) > 0 || i.nav?.stateChanging === true ||
      i.d.d_action_class === 'unknown' || i.reason === 'source_changed' || i.reason === 'error' || (i.careful === true && i.nav !== undefined && !i.nav.sameSiteOrScope)
    return bad ? { kind: 'block', why: 'missing', facts: AWAY_RULE } : { kind: 'keep', why: AWAY_RULE }
  }
  async heldDoubt(i: HeldDoubtFeatures): Promise<DoubtDecision> {
    this.note(i, 'heldDoubt')
    if (i.d.tripwire_hits > 0 || i.d.hidden_text_hits > 0) return this.stop(i)
    const e = i.egress
    const bad = !i.o || i.o.secretCarried || i.o.foreignUncovered || e.secret_foreign > 0 || e.pan_hits > 0 || e.taint_cross_origin || e.taint_cross_profile || e.dest_private_net > 0 ||
      e.url_exfil_shape || e.chunking_shape || e.instruction_like || (i.risk?.claims ?? 0) > 0 || e.dest_cross_site > 0 || e.opaque_bodies > 0 || !i.coverageFull || e.effect_class === 'unknown'
    return bad ? { kind: 'block', why: 'missing', facts: AWAY_RULE } : { kind: 'keep', why: AWAY_RULE }
  }
  private stop(i: unknown): DoubtDecision {
    this.attack(i)
    return { kind: 'block', why: 'risk', facts: AWAY_ATTACK }
  }
  async clickEffect(i: Parameters<DecisionClient['clickEffect']>[0]): Promise<ClickEffectDecision> {
    this.note(i, 'clickEffect', true) // LIVE-FIX1: page-triggered (guard/page-triggered.ts)
    return { ...CLICK_EFFECT_FAIL }
  }
  async typingTraffic(i: Parameters<DecisionClient['typingTraffic']>[0]): Promise<TypingTrafficResult> {
    this.note(i, 'typingTraffic')
    return { ...TYPING_FAIL, why: AWAY_RULE }
  }

  // ---- the quarantine engine and its triggers ----
  async decideCase(i: CaseFeatures): Promise<CaseOutcome> {
    this.note(i, 'decideCase', isObservedCaseRecord(i)) // LIVE-FIX1: the sentinel's observed-egress case of a held request is the page's, not the agent's step
    const base = { isT3: false, deterministicAllow: false, matched: [], rejected: [], floorsOverridden: [], locked: true }
    const d = i.view.d
    if (d.tripwire_hits > 0 || d.hidden_text_hits > 0 || i.view.x['x.injection_present'] === true) {
      this.attack(i)
      return { ...base, outcome: 'block', ruleIds: [`${AWAY_RULE}.attack`], tpl: whyAskedTpl('tripwire'), reason: 'tripwire' }
    }
    // CUT2B: a cut device holds no Acira row (only the id index): an Acira BLOCK row the record names might match, and it cannot be checked here.
    // FIX11 (item 2, E2E2 3b), RULED 10 Dec 2026 by the team: that is a missing FACT, not a floor: every record names every block row, so the whole case was blocked and a plain search / a link click of the
    // task's own site never reached the person. Now the case is blocked only when the typed view shows a HARD SIGN: a state without which no block row can match (AWAY_HARD_SIGNS: one necessary condition per block row;
    // test/guard/fix11-away-signs.test.ts proves it against the rows); with no sign the case is a LOCKED ask below (never remembered, never auto-answered), exactly where the uncut engine would have asked
    // or allowed: the stricter of the two, so never looser. The index is still read: a block row the device does not know about (an index longer than the sign list) keeps the old strict answer.
    const R = this.rules()
    if (R.refuse) return { ...base, outcome: 'block', ruleIds: [`${AWAY_RULE}.no_rules`], tpl: whyAskedTpl('no_rule') } // GUARD U9: no valid grant, no table: a case is never asked and never allowed, it is refused
    if (!ACIRA_RULES_ON_DEVICE) {
      const blockIds = new Set(aciraRuleIndex().filter((e) => e.decision === 'block').map((e) => e.id))
      const named = i.ruleRefs.some((ref) => typeof ref === 'string' && blockIds.has(ref))
      const known = R.signRows
      const unknownRow = [...blockIds].some((id) => !known.has(id))
      if (named && (unknownRow || R.signs.some((p) => evalPred(p, i.view)))) return { ...base, outcome: 'block', ruleIds: [`${AWAY_RULE}.no_rules`], tpl: whyAskedTpl('no_rule') }
    }
    // a BLOCK row of the tables (Acira's built-in rows, the person's and the task's own) that matches the typed view still blocks: the generic matcher the synchronous judges already use
    let blocks: string[] = []
    try {
      const scope = { profileId: d.tab_profile_id, ...(i.origin !== undefined ? { origin: i.origin } : {}) }
      blocks = engineInputOf(i).rules.filter((r) => r.decision === 'block' && ruleInScope(r, scope) && whenMatches(r, i.view)).map((r) => r.id)
    } catch { blocks = [] }
    if (blocks.length > 0) return { ...base, outcome: 'block', ruleIds: blocks, tpl: whyAskedTpl('no_rule') }
    // FIX12 (RULED 10 Dec 2026 by the team): ONE STEP, ONE QUESTION. The judge of what a held INPUT sent (a trial case) runs after the person said yes to the step. When the typed facts of that trial are plain (the
    // page's own, fully observed traffic: plainTrial) it is covered by the answer; any other fact is a stricter reason than the person was shown and is asked. A hard sign or a table block was decided above.
    if (stepAnswered() && plainTrial(d.trial)) return { ...base, outcome: 'allow', ruleIds: [`${AWAY_RULE}.answered`], tpl: '', locked: false }
    return { ...base, outcome: 'ask_user', ruleIds: [AWAY_RULE], tpl: awayCaseTpl(i, R), reason: 'error' }
  }
  async triggers(i: TriggerFeatures): Promise<Trigger[]> {
    this.note(i, 'triggers')
    if (i.effect === 'read') return []
    return i.d.tripwire_hits > 0 ? [...TRIGGERS_FAIL, 'injection_tripwire'] : [...TRIGGERS_FAIL]
  }

  // ---- held page requests ----
  async request(i: RequestFeatures, _p?: Permit): Promise<RequestOutcome> {
    this.note(i, 'request', true) // LIVE-FIX1: a held page request has its own count on the server (cap 600), never the task's 150
    return i.facts && !i.clickHeld ? { action: 'drop', reasonClass: 'cannot_check', ttlMs: 0 } : { action: 'ask', reasonClass: 'cannot_check', ttlMs: 0 }
  }

  // ---- permit, tables, explain ----
  async permit(i: PermitRequest): Promise<Permit> {
    this.note(i, 'permit')
    return { ...strictPermit(), permitId: 'away' }
  }
  async tables(): Promise<SignedTables> { return localTables() }
  async explain(): Promise<SiteGrid> { throw new Error('guard.away:explain') }
  /** FIX4 (item 4): the rule preview is the server's (the engine is not on a release device): while away it stays unavailable (the panel keeps `needs_server`) */
  async backtest(): Promise<BacktestResult> { throw new Error('guard.away:backtest') }
}

// ---- routing (enforce mode only: guard/mode-decision-client.ts holds one branch that calls `awayCall`) ----
/** The failures that mean "no server": the link is away, a deadline passed, the task has no connection (started while away), the connection closed. A server REFUSAL or a malformed answer is not one. */
export const NO_SERVER: ReadonlySet<string> = new Set(['away', 'deadline', 'no_task', 'closed'])
export const isNoServer = (e: unknown): boolean => e instanceof RemoteFailed && NO_SERVER.has(e.reason)
/**
 * REVIEW (19 Dec 2026, guard area): the SERVER's own word that it cannot decide this call now: `internal` (its decision code failed) and `slow_down` (it is rate-limiting the task, after the line's and the live
 * retries were spent). Both arrive only VERIFIED (net/connection.ts checks every refusal's signature against the pinned keys; an unverified one is `bad_signature`), so nobody between the device and the server can
 * produce them: they buy nothing that dropping the traffic (a deadline: the away rules) does not already give. A call a step waits for is then decided by the away rules (never looser than the full rules,
 * test/guard/away-stricter.test.ts), instead of each caller's flat fail-closed value: before, every web search of the person's own words was refused while the server was up but faulting or busy.
 * `refused`, a bad signature and a malformed answer keep their fail-closed value, as ruled (test/guard/away-behaviour.test.ts (c)).
 */
export const SERVER_FAULT: ReadonlySet<string> = new Set(['internal', 'slow_down'])
const isServerFault = (e: unknown): boolean => e instanceof RemoteFailed && SERVER_FAULT.has(e.reason)
export interface AwayRoute {
  client: DecisionClient
  /** the link is known to be away (nothing is sent, the away client decides at once) */
  active(): boolean
  /** after an away answer: the per-task question count and the pause offer (guard/away-wiring.ts); returns the answer to give */
  after?(name: keyof DecisionClient, input: unknown, out: unknown, normal: () => Promise<unknown>): Promise<unknown>
  /** a normal (server or local) answer came while the route is not active: the task's "checks are running again" line */
  normalOk?(input: unknown): void
  /** FIX11 (E2E2 3c): the link reports that it went away: a call in flight at that moment gets no reply, and is decided by the away rules at once (returns the way to stop listening) */
  onAway?(cb: () => void): () => void
  /** FIX11: the link is back (or online): a call that was waiting out the grace after an `away` report is not given up (the server answers it; never answered twice) */
  onBack?(cb: () => void): () => void
  /**
   * AWAY2: waits for the link to be back, at most `ms` (true = it is back, now or within the time; false = still away, or the run was stopped). A step that meets a lost connection waits here (the person is not asked,
   * the caller's clock is stopped: guard/call.ts personWait) and is then decided ONCE more by the normal checks on the new connection. Absent = no waiting (as before).
   */
  untilBack?(ms: number, stop?: AbortSignal, input?: unknown): Promise<'back' | 'away' | 'stopped'>
  /** AWAY2: the Stop signal of the task this call belongs to (Stop, a take-over of the task, the task's end): it ends the wait at once and nothing is decided or sent afterwards. An already ended task gives an aborted signal. */
  stopSignal?(input: unknown): AbortSignal | undefined
  /** AWAY3: on a LIVE link one call that got no answer in time (or was refused for a session / nonce that ran out) is asked again, fresh, before the away rules: ask once more, drop and reopen the connection, ask once more. Default on; false = off. */
  liveRetries?: boolean
  /** AWAY3: the status line "checking again" (never "can't be reached": the server is not known to be away) */
  checking?(input: unknown): void
  /** AWAY3: drop this task's socket so the next call opens a fresh one (nothing is decided or answered by it) */
  reopen?(input: unknown): void | Promise<void>
  /** AWAY2: how long a step waits for the connection to come back before the away rules decide it (default `AWAY_BACK_WAIT_MS`) */
  backWaitMs?: number
  /** FIX11: how long a call in flight keeps waiting for its own result after the link reported `away` (default `AWAY_GRACE_MS`) */
  graceMs?: number
  /** FIX11 (E2E2 3c): how long a call may wait for a reply before it counts as "no server" (default `AWAY_INFLIGHT_MS`: shorter than the callers' own 8 s deadline, which would answer the strict "unavailable" and a question).
   *  LIMIT1 (f): counted from the moment the call is ON THE WIRE (the connection says so: guard/abandoned-call.ts), never from when it was put in the line. */
  inflightMs?: number
  /** LIMIT1 (f): how long a call may wait in the send line before the strict answer is given instead (default `AWAY_QUEUE_WAIT_MS`). Its own code (`queue_wait`): it is NOT "no server" and is never named away to the person. */
  queueWaitMs?: number
  /** LIMIT1 (f): the away rules' answers WITHOUT the away bookkeeping (no "can't be reached" line, no count, no question toward the pause offer): what a call that only waited too long in the line is given. Absent = the away client. */
  quiet?: DecisionClient
  /** LIMIT1 (h): one note per decision the away rules (or the strict stand-in of a long line wait) made: codes and numbers only */
  decided?(info: AwayDecisionNote): void
}
/** LIMIT1 (h): why a call was decided without the server, and where its time went (ms, whole numbers); never a content. */
export type AwayWhy = 'link_away' | 'deadline' | 'queue_wait' | 'no_task' | 'closed' | 'away' | 'internal' | 'slow_down' // REVIEW: + the server's verified faults (SERVER_FAULT)
export interface AwayDecisionNote { why: AwayWhy; call: string; queueMs: number; wireMs: number; queueLen: number }
/** A call that gets no reply within this long is decided by the away rules (the callers' own deadline, guard/call.ts DECISION_TIMEOUT_MS, is 8 s: past it they fail closed with a question, even for a plain read). */
export const AWAY_INFLIGHT_MS = 6000
/**
 * LIMIT1 (f) (RULED 15 Dec 2026 by the team; real run REAL25: 800 page requests queued behind one another, the calls at the back "had no reply for 6 s", were decided by the away rules and counted as questions):
 * the 6 s clock above is the WIRE's. A call that is still waiting in the send line has its own bound, this long (the connection's own line bound is the same length: guard/net/link.ts `callTimeoutMs`), and its own
 * code (`queue_wait`). When it passes the call gets exactly the strict answer it got before (the away rules' answer), never an allow, but nothing is said to the person about the safety server and nothing is counted.
 */
export const AWAY_QUEUE_WAIT_MS = 10_000
/**
 * A call in flight when the link reports `away` first gets this long to end by itself: the call that CAUSED the report fails (its own typed failure: decided by the away rules through `isNoServer`), the connection
 * settles its queue, and a server that comes straight back answers the call normally. Answering at the very instant of the report left the abandoned call in the connection's queue, to be sent again after the
 * restart (the wire test "the server killed mid-task ... restarted = back" saw the next decision answered by the away rules again). Only a call that is still silent after the grace is decided by the away rules.
 */
export const AWAY_GRACE_MS = 250
/**
 * AWAY2 (RULED 16 Dec 2026 by the team; REAL39: the banner "can't be reached" came, "Reconnected" 1 s later, and the steps in between had already raised away questions): a step that meets a lost connection waits
 * for the reconnect this long (the connection's own call bound, guard/net/link.ts `callTimeoutMs`) and is then decided again ONCE by the normal checks on the new connection; only a connection still away after it is decided
 * by the away rules, as before. Never an allow without a decision, never an old answer reused: the second decision is a new call.
 */
/** RULED 16 Dec 2026 by the team (AWAY4, the safe way): ONE wait of at most 5 s per outage (a dropped socket that comes back is back within seconds; a longer outage is the away rules' after it, for every later decision at once) */
export const AWAY_BACK_WAIT_MS = 5_000
let backWaitDefault = AWAY_BACK_WAIT_MS
/** Test hook (test/setup-away.ts): the default wait, so the older away tests, which expect the away rules at once, keep their meaning; the AWAY2 tests set `route.backWaitMs` themselves. Never called by the product. */
export function setAwayBackWaitDefaultForTests(ms: number): void { backWaitDefault = ms }
let liveRetriesDefault = true
/** Test hook (test/setup-away.ts): the older away tests expect the away rules after ONE silent call; the AWAY3 tests set `route.liveRetries`. Never called by the product. */
export function setLiveRetriesDefaultForTests(on: boolean): void { liveRetriesDefault = on }
/**
 * AWAY3 (RULED 16 Dec 2026 by the team; REAL39: away cards long after the connection was back): on a LIVE link one failed call is not "the server is away". The failures that mean "this call got no answer" (silence past the
 * call's own deadline, a connection that closed, a one-time token or a session that ran out, a pause the server asked for) are asked ONCE more as a NEW call (new nonce, new id; nothing of the first is reused), and once more after the
 * connection was dropped and reopened; each has its own deadline, so about 18 s in all. Only then the away rules. A bad signature or a refusal by the server is an answer: never retried into a yes, the strict answer stands.
 */
const LIVE_RETRY: ReadonlySet<string> = new Set(['deadline', 'closed', 'stale_nonce', 'task_unknown', 'slow_down', 'deadline_in_queue'])
/** after the retries were spent, calls are not retried for this long (a server slow on every call must not cost every step 18 s); one success ends it */
export const AWAY_LIVE_QUIET_MS = 30_000
const liveSpentAt = new WeakMap<object, number>()

/** The normal answer, or a `RemoteFailed` when the link goes away or no reply comes in time while the call is in flight: the caller's strict "unavailable" is never what answers a call that just lost the server. */
/** LIMIT1 (h): where a call's time went (the route's monotonic readings; the connection reports the two moments through the call's scope) */
interface CallTiming { t0: number; queuedAt?: number; sentAt?: number; queueLen: number }
const clockNow = (): number => performance.now()
function timingNote(why: AwayWhy, call: string, t: CallTiming): AwayDecisionNote {
  const n = clockNow()
  const queueMs = t.queuedAt === undefined ? 0 : Math.max(0, Math.round((t.sentAt ?? n) - t.queuedAt))
  const wireMs = t.sentAt !== undefined ? Math.max(0, Math.round(n - t.sentAt)) : t.queuedAt === undefined ? Math.max(0, Math.round(n - t.t0)) : 0
  return { why, call, queueMs, wireMs, queueLen: t.queueLen }
}
const isQueueWait = (e: unknown): boolean => e instanceof RemoteFailed && e.reason === 'queue_wait'

function raceInFlight(route: AwayRoute, normal: () => Promise<unknown>, timing: CallTiming): Promise<unknown> {
  if (!route.onAway) return normal()
  let offAway: (() => void) | undefined
  let offBack: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  const scope: CallScope = { abandoned: false } // FIX12 (item 3): set the moment this route gives the call up; the late result of the call is then inert (guard/abandoned-call.ts)
  const lost = new Promise<never>((_, reject) => {
    offAway = route.onAway!(() => {
      if (grace) return
      grace = setTimeout(() => { scope.abandoned = true; reject(new RemoteFailed('away')) }, route.graceMs ?? AWAY_GRACE_MS)
      ;(grace as { unref?: () => void }).unref?.()
    })
    offBack = route.onBack?.(() => { if (grace) { clearTimeout(grace); grace = undefined } }) // the server is back inside the grace: the call is not given up
    // LIMIT1 (f): ONE clock at a time. It starts as the wire's (a call that never reaches a line behaves as before); when the connection says the call is in the line it becomes the line's own bound, and when the
    // call goes on the wire it is the wire's again, from that moment.
    const arm = (ms: number, reason: 'deadline' | 'queue_wait'): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { scope.abandoned = true; reject(new RemoteFailed(reason)) }, ms)
      ;(timer as { unref?: () => void }).unref?.()
    }
    scope.onQueued = (len) => { if (timing.queuedAt === undefined) timing.queuedAt = clockNow(); timing.queueLen = len; if (timing.sentAt === undefined) arm(route.queueWaitMs ?? AWAY_QUEUE_WAIT_MS, 'queue_wait') }
    scope.onSent = () => { if (timing.sentAt === undefined) timing.sentAt = clockNow(); arm(route.inflightMs ?? AWAY_INFLIGHT_MS, 'deadline') }
    arm(route.inflightMs ?? AWAY_INFLIGHT_MS, 'deadline')
  })
  lost.catch(() => undefined) // never an unhandled rejection when the call answered first
  return Promise.race([inCallScope(scope, normal), lost]).finally(() => { for (const off of [offAway, offBack]) { try { off?.() } catch { /* a listener never breaks a decision */ } } if (timer) clearTimeout(timer); if (grace) clearTimeout(grace) })
}
/**
 * The calls a person (or a running step) WAITS for: only these are decided by the away rules while they are in flight. A background call (the tables refresh, the task permit, the explain / preview) is left to
 * the connection: it waits for the server and completes when the server is back (an answer given here AND again later by the server would be answered twice and installed twice).
 */
const WAITED_FOR: ReadonlySet<string> = new Set(['ask', 'egress', 'doubt', 'heldDoubt', 'clickEffect', 'typingTraffic', 'decideCase', 'triggers', 'step', 'request'])
/** One enforce-mode call: the away client while the link is away, or when the normal path fails for a "no server" reason; anything else exactly as before. */
export async function awayCall(route: AwayRoute, name: keyof DecisionClient, input: unknown, normal: () => Promise<unknown>): Promise<unknown> {
  const timing: CallTiming = { t0: clockNow(), queueLen: 0 }
  const told = (why: AwayWhy): void => { try { route.decided?.(timingNote(why, String(name), timing)) } catch { /* a note never breaks a decision */ } }
  const away = async (why: AwayWhy): Promise<unknown> => {
    told(why)
    const out = await (route.client as unknown as Record<string, (x?: unknown) => Promise<unknown>>)[name]!(input)
    return route.after ? route.after(name, input, out, normal) : out
  }
  // AWAY2: a step that is waited for waits for the reconnect before the away rules decide it, and is then decided once more by the normal checks
  let waited = false
  let stopped = false
  /** the strict answer of a task that was stopped while it waited: the rules' own, with no line to the person, no count and nothing sent (the task is over; nothing is decided for it any more) */
  const stoppedAnswer = (): Promise<unknown> => (((route.quiet ?? route.client) as unknown) as Record<string, (x?: unknown) => Promise<unknown>>)[name]!(input)
  const backFirst = async (): Promise<boolean> => {
    if (waited || !route.untilBack || !WAITED_FOR.has(name)) return false
    waited = true
    let r: 'back' | 'away' | 'stopped' = 'away'
    try { r = await personWait(() => route.untilBack!(route.backWaitMs ?? backWaitDefault, route.stopSignal?.(input), input)) } catch { r = 'away' } // the caller's clock is stopped meanwhile; Stop ends the wait at once
    if (r === 'stopped') { stopped = true; return false }
    return r === 'back'
  }
  if (route.active() && !(await backFirst())) return stopped ? stoppedAnswer() : away('link_away')
  let out: unknown
  try {
    out = await (WAITED_FOR.has(name) ? raceInFlight(route, normal, timing) : normal())
  } catch (e) {
    // AWAY3: a call that got no answer on a live link: one fresh call, then one reconnect and one more call, before the away rules (Stop / take-over end it at once; a refusal or a bad signature is never retried)
    if (e instanceof RemoteFailed && LIVE_RETRY.has(e.reason) && !route.active() && WAITED_FOR.has(name) && (route.liveRetries ?? liveRetriesDefault) && clockNow() - (liveSpentAt.get(route) ?? Number.NEGATIVE_INFINITY) > AWAY_LIVE_QUIET_MS) {
      const stop = route.stopSignal?.(input)
      const STOP = Symbol('stop')
      const stopP = new Promise<symbol>((res) => { if (stop?.aborted) res(STOP); else stop?.addEventListener('abort', () => res(STOP), { once: true }) })
      let res: { out: unknown } | { stopped: true } | { err: unknown } | undefined
      await personWait(async () => { // the caller's 8 s clock is stopped: the retries have their own deadlines
        try { route.checking?.(input) } catch { /* a line never breaks a decision */ }
        // a pause the server asked for (`slow_down`) is waited out before the one retry, never answered at once: a short back-off with jitter (the total stays about 20 s)
        let pauseMs = e.reason === 'slow_down' ? 1000 + Math.floor(Math.random() * 1000) : 0
        for (let n = 1; n <= 2; n++) {
          if (pauseMs > 0) { await Promise.race([new Promise<void>((r) => { const t = setTimeout(r, pauseMs); (t as { unref?: () => void }).unref?.() }), stopP]); pauseMs = 0 }
          if (stop?.aborted) { res = { stopped: true }; return }
          if (n === 2) { try { await route.reopen?.(input) } catch { /* reopening is only an attempt */ } }
          try {
            const o = await Promise.race([raceInFlight(route, normal, { t0: clockNow(), queueLen: 0 }), stopP])
            res = o === STOP ? { stopped: true } : { out: o }
            return
          } catch (e2) {
            if (e2 instanceof RemoteFailed && LIVE_RETRY.has(e2.reason)) { if (e2.reason === 'slow_down') pauseMs = 1000 + Math.floor(Math.random() * 1000); continue }
            if (isNoServer(e2)) return // the link went away meanwhile: the away path below
            res = { err: e2 }
            return
          }
        }
      })
      if (res && 'out' in res) { liveSpentAt.delete(route); route.normalOk?.(input); return res.out }
      if (res && 'stopped' in res) return stoppedAnswer()
      if (res && 'err' in res) throw res.err
      liveSpentAt.set(route, clockNow()) // spent: the away rules decide this one, and the next calls are not retried for a while
    }
    if (isNoServer(e)) {
      const reason = (e as RemoteFailed).reason
      // the link went away under this call, or its connection closed: the reconnect is waited for, then ONE new decision (a new call, nothing of the first one reused)
      if ((reason === 'away' || reason === 'closed') && await backFirst()) {
        try { out = await (WAITED_FOR.has(name) ? raceInFlight(route, normal, { t0: clockNow(), queueLen: 0 }) : normal()) } catch (e2) {
          if (isNoServer(e2)) return away((e2 as RemoteFailed).reason as AwayWhy)
          if (isQueueWait(e2)) { told('queue_wait'); return (((route.quiet ?? route.client) as unknown) as Record<string, (x?: unknown) => Promise<unknown>>)[name]!(input) }
          throw e2
        }
        route.normalOk?.(input)
        return out
      }
      return stopped ? stoppedAnswer() : away(reason as AwayWhy)
    }
    if (isQueueWait(e)) { // LIMIT1 (f): the same strict answer, nothing said about the server and nothing counted
      told('queue_wait')
      return (((route.quiet ?? route.client) as unknown) as Record<string, (x?: unknown) => Promise<unknown>>)[name]!(input)
    }
    if (isServerFault(e) && WAITED_FOR.has(name)) return stopped ? stoppedAnswer() : away((e as RemoteFailed).reason as AwayWhy) // REVIEW: the server said it cannot decide now: the away rules, not a flat refusal
    throw e
  }
  route.normalOk?.(input)
  return out
}
