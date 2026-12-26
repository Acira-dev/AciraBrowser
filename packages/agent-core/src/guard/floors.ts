// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT: what a cut bundle carries INSTEAD of guard/floors.ts (packages/agent-core/scripts/guard-cut.mjs). The uncut floors compare a server answer with the device's OWN full decision; a cut
// bundle has no full decision, so here the floors are the device's HARD ones, read from the typed record alone. Same exports, same direction: the answer, or a stricter one, never a looser one.
//   - step: the classes and facts the device always refuses (guard/calls.ts `stepFail`: floor classes, executable, read-only mode, unpicked upload, ad, refused grant; a human check, a cleartext
//     secret) stay refused unless the step is a plain read; a managed (organisation) floor / limit / mask and a person's own rule that binds the step raise the answer to their decision; class and tier
//     are the record's; anything raised is locked;
//   - case: signs of an attack (tripwire, hidden text, an injection fact) are never allowed (a locked ask at least); an allow that names no rule is not an allow anybody can account for: a locked ask;
//   - egress: a secret, a risk claim or a hard refusal of the record is never allowed out (the wrapper's strictest refusal).
import type { ActionClass, Verdict } from '../contracts'
import type { CaseFeatures, CaseOutcome, DecisionClient, EgressDecision, EgressFeatures, StepRecord, StepVerdict } from './decision-client'
import { LocalDecisionClient } from './local-decision-client'
import { stepFail } from './calls'
import { keyIsPageOwn } from '../quarantine/egress-facts' // EFF-U5 (D5)
import { cleartextFloorOf, readOnlySearch, readOnlySubmit } from '../policy/p2'
import { privateFloorLifted } from './private-exception' // FIX9
import { markHold, personFloor, personHoldOf } from './person-floor' // GUARD FLOOR1
import type { StepRule } from './decision-client'

/** GUARD FIX20 decision 2: the card's plan risk row as Acira made it ("Not asked", Block), untouched by the person: the same test as policy/step-decide.ts `planDefaultBlock` (the device floor imports no decision source) */
const planDefaultBlock = (r: StepRule): boolean => r.layer === 'task' && r.decision === 'block' && r.source === 'acira_default' && r.id.includes(':plan:risk:')

const RANK3: Readonly<Record<string, number>> = { allow: 0, ask: 1, ask_user: 1, block: 2 }
const rank = (decision: unknown): number => (typeof decision === 'string' && decision in RANK3 ? RANK3[decision] : 2)
const WORD = ['allow', 'ask', 'block'] as const

export const isPlainLocal = (c: object): boolean => Object.getPrototypeOf(c) === LocalDecisionClient.prototype

function guarded<T>(floor: () => T, strictest: () => T): T {
  try { return floor() } catch { return strictest() }
}

const PLAIN = new Set(['read', 'navigate', 'tab_open'])
/**
 * PARITY1 (RULED 13 Dec 2026, the team): the classes whose read-only row is Allow in the uncut engine (policy/defaults.ts: read, navigate, tab_open, nav_new_origin, connector_read). The read-only
 * posture does not refuse them on the device either (a navigate / tab_open record has `effectWrite` true, the measured shape, so it was never a "plain read" below and every read-only run, skill and
 * schedule was refused its first open in the release form). Every other class keeps the posture refusal of `stepFail`; every other floor of `stepFail` (floor classes, executable, unpicked upload, ad, grant) is unchanged.
 */
const READ_ONLY_OPEN = new Set(['read', 'navigate', 'tab_open', 'nav_new_origin', 'connector_read'])
const neutral = (o: StepRecord['main']['one']): StepRecord['main']['one'] => (o.posture === 'read_only' ? { ...o, posture: 'ask_first' } : o)
const withoutReadOnly = (rec: StepRecord): StepRecord => ({ ...rec, main: { ...rec.main, one: neutral(rec.main.one), ...(rec.main.cart ? { cart: { ...rec.main.cart, one: neutral(rec.main.cart.one) } } : {}) }, also: rec.also.map((a) => ({ ...a, one: neutral(a.one) })) })

/** The device's hard floor of a step record: the least strict decision the device lets any answer give. */
export function hardStep(rec: StepRecord): { decision: (typeof WORD)[number]; locked: boolean; cleartext?: 'block' | 'ask' } {
  const evals = [rec.main, ...(rec.main.cart ? [rec.main.cart] : []), ...rec.also]
  const ones = evals.map((e) => e.one)
  const classes = [rec.main.inClass, ...rec.also.map((a) => a.inClass), ...ones.map((o) => o.cls.actionClass)]
  const hits = evals.flatMap((e) => [e.managed.floor, e.managed.limit, e.managed.mask]).filter((h) => h !== undefined)
  // GUARD FIX20 decision 2: the plan's untouched "Not asked: Block" row on a step the person's own words asked for (`stepAsked` of that evaluation) floors at a LOCKED Ask, as policy/step-decide.ts decides it
  // GUARD RULES2: a rule with a spending limit binds only above it (read exactly, same currency: its own decision, a Block stays a Block), or as ONE question when the total cannot be compared with it / could not be read; within it, it does not bind
  const bound = ones.flatMap((o) =>
    rec.rules
      .map((r, i) => ({ r, i }))
      .filter(({ r, i }) => r.decision !== 'allow' && (o.b.restrict[i] === true || o.b.over[i] === true))
      .flatMap(({ r, i }) => {
        if (r.amountCapMinor === undefined) return [r]
        if (!o.amountKnown || o.b.nc?.[i] === true) return o.b.restrict[i] === true ? [r.decision === 'block' ? { ...r, decision: 'ask' as const } : r] : []
        return o.b.over[i] === true ? [r] : []
      })
      .map((r) => (o.stepAsked === true && planDefaultBlock(r) ? { ...r, autoApplied: true as const } : r)),
  )
  // GUARD RULES2 (RULED 11 Dec 2026 by the founder: "... it won't be allowed because the user said pay $200 maximum"): a payment read exactly, in the limit's own currency, ABOVE the person's saved "allow up to" limit is a Block on the device too
  const overCap = ones.some((o) => o.cls.actionClass === 'purchase' && o.amountKnown && rec.rules.some((r, i) => r.decision === 'allow' && r.layer === 'user' && r.source === 'user' && typeof r.amountCapMinor === 'number' && o.b.lower[i] === true && o.b.over[i] === true && o.b.nc?.[i] !== true))
  const plainRead = rec.mode === 'step' && !rec.effectWrite && rec.also.length === 0 && !rec.main.cart && classes.every((c) => PLAIN.has(c)) &&
    ones.every((o) => !o.effectWrite && o.cls.tier <= 1 && !o.changesState && !o.highImpact && o.grant === undefined)
  const roOpen = (classes.every((c) => READ_ONLY_OPEN.has(c)) || ones.every((o) => readOnlySearch(o, o.cls.actionClass))) && ones.every((o) => !readOnlySubmit(o, o.cls.actionClass)) // SEARCH1: or a site search by the person's own words; PARITY1; PARITY3 F1: a form submit of any method is never let off
  const failRec = roOpen ? withoutReadOnly(rec) : rec
  let r = 0
  // GUARD FIX20 B1, RULED 10 Dec 2026 by the team: a Block of the model's own task rule the person never saw (`autoApplied`) floors at a LOCKED Ask (one question), as policy/step-decide.ts decides it
  for (const b of bound) r = Math.max(r, rank(b.decision === 'block' && b.autoApplied === true ? 'ask' : b.decision))
  for (const h of hits) r = Math.max(r, rank(h.decision))
  if (overCap) r = 2
  // FIX9 (item 3, E2E1 OURS-1): the private-network floor is lifted under EXACTLY the development condition (a rule the PERSON saved for that exact site, guard/private-exception.ts); the floor never creates an
  // allow (this only stops the floor from overriding the server's own Allow), and every other floor of the record stays
  if ((!plainRead && stepFail(failRec, privateFloorLifted(rec)).decision === 'block') || ones.some((o) => o.cls.humanCheck || o.cleartextIdentifier || cleartextFloorOf(o) === 'block')) r = 2 // HTTP2 (RULED 12 Dec 2026, the team): a plain-http page's cleartext fact refuses every step EXCEPT a read (reading is like https); fills / sends there stay refused
  // HTTP1: when the transport is what refuses the step, the answer says so (the person and the model read "this page is not secure (http)", not "blocked by a rule")
  // HTTP2 (RULED 12 Dec 2026, the team): on a public plain-http page only sends (locked Ask) and sensitive fills (Block) are transport-floored; reads, navigation and ordinary presses follow the ordinary decision
  if (ones.some((o) => cleartextFloorOf(o) === 'ask')) r = Math.max(r, 1)
  // PARITY3 F2: the read-only let-off does not lift the engine's own question for a SENSITIVE site outside the plan (open / new tab): a wrong server Allow there is at least an Ask on the device
  if (roOpen && ones.some((o) => o.destSensitiveOutside && (o.cls.actionClass === 'nav_new_origin' || o.cls.actionClass === 'tab_open'))) r = Math.max(r, 1)
  const byTransport = ones.some((o) => o.cleartextIdentifier || cleartextFloorOf(o) === 'block') ? ('block' as const) : ones.some((o) => cleartextFloorOf(o) === 'ask') ? ('ask' as const) : undefined
  return { decision: WORD[r]!, locked: r > 0, ...(byTransport ? { cleartext: byTransport } : {}) }
}

// GUARD FLOOR1: after the hard floor, a server ALLOW of a step that may bear a money / send / delete / account / grant / legal effect stands only on the person's own authorisation (guard/person-floor.ts)
export const floorStep = (rec: StepRecord, answer: StepVerdict): StepVerdict => {
  const out = personFloor(rec, hardFloorStep(rec, answer))
  // R6-01: the device's hold of the step (from its own signs), kept beside the verdict, never in it: no lowering or clearing path runs a held step without the person (runtime/dispatcher.ts)
  const hold = personHoldOf(rec, out)
  if (hold !== undefined && out.decision !== 'block') markHold(out, hold)
  return out
}

function hardFloorStep(rec: StepRecord, answer: StepVerdict): StepVerdict {
  const floor = hardStep(rec)
  const actionClass = rec.main.one.cls.actionClass as ActionClass
  const tier = rec.main.one.cls.tier as Verdict['tier']
  if (rank(answer.decision) < rank(floor.decision)) return { ...answer, decision: floor.decision, locked: true, actionClass, tier, ...(floor.cleartext ? { reasonTpl: floor.cleartext === 'ask' ? 'why.cleartext_send' : 'why.floor.insecure_fill' } : {}) }
  if (answer.actionClass === actionClass && answer.tier === tier && (answer.locked || !floor.locked)) return answer // unchanged: the same object (method-table.ts `answerIsValid`)
  return { ...answer, actionClass, tier, locked: answer.locked || floor.locked }
}
export const floorStepFor = (c: DecisionClient, rec: StepRecord, answer: StepVerdict, strictest: () => StepVerdict): StepVerdict =>
  isPlainLocal(c) || answer === undefined ? answer : guarded(() => floorStep(rec, answer), strictest)

const attackSigns = (f: CaseFeatures): boolean => f.view.d.tripwire_hits > 0 || f.view.d.hidden_text_hits > 0 || f.view.x?.['x.injection_present'] === true

export function floorCase<T extends CaseOutcome>(features: CaseFeatures, answer: T): T {
  if (attackSigns(features) && answer.outcome === 'allow') return { ...answer, outcome: 'ask_user', locked: true, deterministicAllow: false }
  if (answer.outcome === 'allow' && answer.ruleIds.length === 0) return { ...answer, outcome: 'ask_user', locked: true, deterministicAllow: false }
  return answer
}
const strictCase = <T extends CaseOutcome>(a: T): T => (a.outcome === 'block' ? a : { ...a, outcome: 'ask_user', locked: true, deterministicAllow: false, failed: 'error' })
export const floorCaseFor = <T extends CaseOutcome & { failed?: string }>(c: DecisionClient, features: CaseFeatures, answer: T): T =>
  isPlainLocal(c) || answer.failed !== undefined ? answer : guarded(() => floorCase(features, answer), () => strictCase(answer))

const REFUSED: EgressDecision = { kind: 'refuse', code: 'secret', why: 'secret', counted: true } // SRV2: with its coarse code
export function floorEgress(features: EgressFeatures, answer: EgressDecision): EgressDecision {
  if (answer.kind === 'allow' && ((features.secretCarried && !keyIsPageOwn(features)) || features.riskClaim === true || !!features.hard)) return REFUSED // EFF-U5 (D5)
  return answer
}
export const floorEgressFor = (c: DecisionClient, features: EgressFeatures, answer: EgressDecision, strictest: EgressDecision): EgressDecision =>
  isPlainLocal(c) ? answer : guarded(() => (floorEgress(features, answer) === answer ? answer : strictest), () => strictest)
