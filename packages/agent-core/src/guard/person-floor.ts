// SPDX-License-Identifier: AGPL-3.0-only
// GUARD FLOOR1 (RULED 10 Dec 2026 by the team): the PERSON FLOOR. A server's "allow" never stands ALONE for a step that may bear one of the effect families (money, sending, deleting,
// account changes, granting an app access, legal assent: guard/person-floor-signs.ts, read from the device's own reading). It stands only when the PERSON authorised that family on this
// step, which the device checks by itself from what it holds:
//   (a) a row of the task's card the person ran (a task rule of this run: from their words / an answer / a skill or schedule they set up) that allows a class of the family and binds this step;
//   (b) the person's own saved rule (user layer, made by them or by their "always" answer) that allows a class of the family and binds this step;
//   (d) RULED 10 Dec 2026: their posture "Act freely" (skip_confirmations) as the DEVICE holds it in the record after the company ceiling, for what that posture covers (sending; a subscription; a connector write, RULED for connectors), EXCEPT for a class the person's own words tightened in this task (FIX21: `tightens` below);
//   (e) RULED 10 Dec 2026: their own words asking for THIS kind of assent on a site they named, as the device's own collectors read them (StepFacts asr + tn);
//   (c) their answer to THIS step: the floor's answer is a LOCKED question, so the person answers it (and the device never lets a server's "pass" answer a locked question: runtime/ask-gate.ts).
// With none of them the allow becomes a locked Ask with the family's ordinary sentence (`why.default.<class>`), counted (`personFloorTally`) and logged once per run. The floor never creates an
// allow and never touches a block or an ask. It runs where a server's answer is floored (guard/cut/floors.cut.ts `floorStep`): a release build only; the development build decides itself.

import type { ActionClass, Verdict } from '../contracts'
import type { StepRecord, StepRule, StepVerdict } from './decision-client'
import { FAMILY_CLASSES, FAMILY_SHOWN, familyOfKey, signsOf, type PersonFamily, type SignKey } from './person-floor-signs'
import { TIER_OF } from '../policy/tags/rules-types'
import { currentTask } from './task-context'
import { VAULT_CARD_ROW_IDS } from '../policy/task-facts'

/** the rule id of every question this floor raises (never one of Acira's rule ids: nothing lowers, learns or remembers it) */
export const PERSON_FLOOR_RULE = 'guard.floor.person_required'

/**
 * The families the floor ENFORCES: those where the honest server never allows a step without (a) to (e) over the parity, security review and runtime tasks (the measurement: .scratch/builders/GUARD/FLOOR1.md).
 * Since the rulings (d), (e), (f) of 10 Dec 2026 that is every family. A family left out would be measured only (`personFloorTally().shadow`). A family is added here, never removed.
 */
export const PERSON_FLOOR_ENFORCED: ReadonlySet<PersonFamily> = new Set<PersonFamily>(['money', 'send', 'delete', 'account', 'grant', 'legal', 'connector', 'vault'])

/** the task rules a PERSON made: their card's rows (their words), their answers, the rules of a skill / schedule they set up, their own Block-site answer */
const PERSON_TASK_SOURCES: ReadonlySet<string> = new Set(['from_message', 'from_approval', 'user', 'skill'])
/** the saved rules a PERSON made: on the rules page, or with an "always on this site" answer */
const PERSON_SAVED_SOURCES: ReadonlySet<string> = new Set(['user', 'from_approval'])

/**
 * GUARD VAULT1 (RULED 11 Dec 2026 by the founder: "if a card doesn't show up, then I don't think we should give the agent access to the vault"): a fill from the vault (a saved login, a saved card, a sign-in
 * code from the person's mail) is the person's only through ONE thing: a row of the rules card they accepted IN THIS TASK that carries that fill for this site (the card's "Fill a saved login" / "Fill a saved
 * card" / "Fill sign-in codes from your mail" row, Allow; accepting the card is the consent). Never a saved rule, an "always" answer, a skill or schedule, the posture "Act freely", a learned answer, or the person's words.
 * The row is told by its id (the card builder's: policy/card.ts; a model's proposal and a schedule's rules never carry it), by the class of the step, and by the device's own binding to this site.
 */
export function vaultCardRow(rec: StepRecord, i: number, r: StepRule | undefined = rec.rules[i]): boolean {
  if (!r || r.decision !== 'allow' || r.readOnly === true || r.hasAllowOnly || r.autoApplied === true) return false
  if (!(rec.task.includes(i) && r.layer === 'task' && r.runOk === true && (r.pAny || r.pTab))) return false
  if (typeof r.expiresAt === 'number' && r.expiresAt <= rec.now) return false
  if (!VAULT_CARD_ROW_IDS.some((x) => r.id.includes(x))) return false
  const evals = [rec.main, ...(rec.main.cart ? [rec.main.cart] : []), ...rec.also]
  return evals.some((e) => e.one.cls.actionClass === r.actionClass && e.one.b.lower[i] === true) && !evals.some((e) => e.one.b.over[i] === true)
}

/** True when rule `i` of the record is the person's own allow of a class of `family` that binds this step (site, path / element, profile, run, not expired, under its spending cap). */
function covers(rec: StepRecord, i: number, family: PersonFamily): boolean {
  const r: StepRule | undefined = rec.rules[i]
  if (!r || r.decision !== 'allow' || r.readOnly === true) return false
  if (!(FAMILY_CLASSES[family] as readonly string[]).includes(r.actionClass)) return false
  if (typeof r.expiresAt === 'number' && r.expiresAt <= rec.now) return false
  if (family === 'vault') return vaultCardRow(rec, i, r)
  const task = rec.task.includes(i) && r.layer === 'task' && r.runOk === true && (r.pAny || r.pTab) && PERSON_TASK_SOURCES.has(r.source ?? '')
  const saved = rec.saved.includes(i) && r.layer === 'user' && (r.pAny || r.pHome || r.pTab) && PERSON_SAVED_SOURCES.has(r.source ?? '')
  if (!task && !saved) return false
  // the device's own binding of the rule to this step (eval-collect.ts `matches`, mode lower: the class, the site, the path or element) and the person's spending cap
  const evals = [rec.main, ...(rec.main.cart ? [rec.main.cart] : []), ...rec.also]
  return evals.some((e) => e.one.b.lower[i] === true) && !evals.some((e) => e.one.b.over[i] === true)
}

/**
 * (d) RULED 10 Dec 2026: the signs the person's "Act freely" posture covers: sending / posting, and a money step that is a subscription only (any other payment sign stays the person's).
 * Read from the record's posture, which the DEVICE sets after the company ceiling (policy/managed-floor.ts clampInput): a ceiling that forbids the posture has already lowered it.
 */
const POSTURE_COVERS: Readonly<Record<string, ReadonlySet<SignKey>>> = { skip_confirmations: new Set<SignKey>(['send', 'subscribe', 'connector']) }
function postureCovers(rec: StepRecord, keys: readonly SignKey[], family: PersonFamily): boolean {
  const covered = POSTURE_COVERS[rec.main?.one?.posture ?? '']
  // RULED 10 Dec 2026 by the team (FIX21): the posture "Act freely" never covers a class the person's OWN words tightened in this task ("..., but ask me before you send"): that is their instruction for the class,
  // so even a server that says allow (or one that lowers / clears the question) cannot skip the question. One question per such step; the answer covers that step only; nothing else about the posture changes.
  return !!covered && keys.every((k) => covered.has(k)) && !rec.rules.some((_, i) => tightens(rec, i, family))
}
/** True when rule `i` of the record is the person's own Ask / Block of a class of `family` (or of everything) for THIS task that binds this step: their worded limit, their card row, their answer. Never a saved rule, never the server's. */
function tightens(rec: StepRecord, i: number, family: PersonFamily): boolean {
  const r: StepRule | undefined = rec.rules[i]
  if (!r || r.decision === 'allow' || r.readOnly === true || r.hasAllowOnly) return false
  if (r.actionClass === '*' ? r.decision !== 'ask' : !(FAMILY_CLASSES[family] as readonly string[]).includes(r.actionClass)) return false
  if (typeof r.expiresAt === 'number' && r.expiresAt <= rec.now) return false
  if (!(rec.task.includes(i) && r.layer === 'task' && r.runOk === true && (r.pAny || r.pTab) && PERSON_TASK_SOURCES.has(r.source ?? ''))) return false
  const evals = [rec.main, ...(rec.main.cart ? [rec.main.cart] : []), ...rec.also]
  return evals.some((e) => e.one.b.lower[i] === true || e.one.b.restrict[i] === true)
}
/** (e) RULED 10 Dec 2026: every assent the step may be is of a kind the person's own words ask for, on a site they named (the device's collectors: StepFacts asr + tn); a bare legal sign never */
function wordsCover(rec: StepRecord, keys: readonly SignKey[]): boolean {
  const F = rec.fr
  if (!F || F.tn !== true) return false
  return keys.every((k) => k.startsWith('assent:') && Number.isInteger(Number(k.slice(7))) && Number(k.slice(7)) > 0 && (F.asr & (1 << (Number(k.slice(7)) - 1))) !== 0)
}

/**
 * GUARD RULES2 (RULED 11 Dec 2026 by the founder: "if the user has set a limit of $200 ... and the agent wanted to do like pay $300, it will not be allowed"): the task's OWN spending cap (the limit the person typed in their message,
 * a task rule marked `taskCap`, policy/task-cap.ts) holds for every step that may spend money, WHATEVER the server answered and whatever else covers the step: a total that is over the cap (with what this task already
 * spent), in another currency, or that could not be read is not allowed by it. The device computes the same `over` bit the decision reads (policy/task-cap.ts `capIsOver`), so a hostile "allow" cannot lift it.
 */
function capBreached(rec: StepRecord): boolean {
  const evals = [rec.main, ...(rec.main.cart ? [rec.main.cart] : []), ...rec.also]
  return rec.rules.some((r, i) => r.taskCap === true && r.layer === 'task' && r.runOk === true && (r.pAny || r.pTab) && rec.task.includes(i) && typeof r.amountCapMinor === 'number' && evals.some((e) => e.one.b.over[i] === true || !e.one.amountKnown))
}

/** The families of the step the person did NOT authorise (empty: the server's allow may stand). */
export function uncoveredFamilies(rec: StepRecord): PersonFamily[] {
  const keys = [...signsOf(rec)]
  if (keys.length === 0) return []
  const fams = [...new Set(keys.map(familyOfKey))]
  return fams.filter((f) => {
    if (f === 'money' && capBreached(rec)) return true // GUARD RULES2: the task's spending cap is a ceiling nothing lifts
    if (rec.rules.some((_, i) => covers(rec, i, f))) return false
    const mine = keys.filter((k) => familyOfKey(k) === f)
    return !postureCovers(rec, mine, f) && !(f === 'legal' && wordsCover(rec, mine))
  })
}

// ---- the count the decision-data collector reads, and the loud line once per run -------------------------------------------------------------------------------------------------------------
/** `held`: allows turned into the person's question (per enforced family); `shadow`: allows of a measured-only family that WOULD have been asked (counts only: no site, no class, no rule id) */
export interface PersonFloorTally { held: number; byFamily: Record<PersonFamily, number>; shadow: Record<PersonFamily, number> }
const zero = (): Record<PersonFamily, number> => ({ money: 0, send: 0, delete: 0, account: 0, grant: 0, legal: 0, connector: 0, vault: 0 })
const TALLY: PersonFloorTally = { held: 0, byFamily: zero(), shadow: zero() }
const LOGGED = new Set<string>()
export const personFloorTally = (): PersonFloorTally => ({ held: TALLY.held, byFamily: { ...TALLY.byFamily }, shadow: { ...TALLY.shadow } })
export function resetPersonFloorTally(): void {
  TALLY.held = 0
  TALLY.byFamily = zero()
  TALLY.shadow = zero()
  LOGGED.clear()
}
function note(families: readonly PersonFamily[]): void {
  TALLY.held++
  for (const f of families) TALLY.byFamily[f]++
  const run = currentTask() ?? '-'
  if (LOGGED.has(run)) return
  if (LOGGED.size > 500) LOGGED.clear()
  LOGGED.add(run)
  // content-free: the counter name and the families (no site, no class of the server, no rule id, no value)
  console.warn(`[acira-guard] guard.floor.person_required: a server allow was not taken without the person for: ${families.join(',')} (asked instead; logged once per run)`)
}

/**
 * The person floor over an answer that already passed the device's hard floor. Only an ALLOW can change: it becomes a locked Ask when the step may bear a family the person did not authorise.
 * The step keeps its class (the cut floors never change it); the sentence is the step's own when its class is of that family, else the family's (so the question says what the step may do); the tier never goes down.
 */
export function personFloor(rec: StepRecord, answer: StepVerdict): StepVerdict {
  if (answer.decision !== 'allow') return answer
  const all = uncoveredFamilies(rec)
  for (const f of all) if (!PERSON_FLOOR_ENFORCED.has(f)) TALLY.shadow[f]++
  const open = all.filter((f) => PERSON_FLOOR_ENFORCED.has(f))
  if (open.length === 0) return answer
  note(open)
  const own = answer.actionClass as ActionClass
  const shown: ActionClass = open.some((f) => (FAMILY_CLASSES[f] as readonly string[]).includes(own)) ? own : FAMILY_SHOWN[open[0]!]
  const tier = Math.max(answer.tier, TIER_OF[shown] ?? 3) as Verdict['tier']
  const { reasonCodes: _codes, reason_class: _rc, ...rest } = answer
  return { ...rest, decision: 'ask', locked: true, tier, ruleIds: [PERSON_FLOOR_RULE], reasonTpl: `why.default.${shown}`, fromUnknownOnly: false, reasonCodes: ['other'] }
}

/**
 * GUARD FLOOR1 (R6-01): the person floor is a property of the STEP, not of one answer shape: whatever the server answered (an allow, an ask it later lowers or clears), the device marks the step
 * `personHold` (the sentence class) when its own signs bear an enforced family with none of the person's authorisations; the dispatcher then never runs it without the person.
 */
export function personHoldOf(rec: StepRecord, answer: Pick<Verdict, 'actionClass'>): ActionClass | undefined {
  const open = uncoveredFamilies(rec).filter((f) => PERSON_FLOOR_ENFORCED.has(f))
  if (open.length === 0) return undefined
  const own = answer.actionClass as ActionClass
  return open.some((f) => (FAMILY_CLASSES[f] as readonly string[]).includes(own)) ? own : FAMILY_SHOWN[open[0]!]
}
/**
 * The device's own record of the hold, OUTSIDE the verdict (a server answer cannot carry, set or clear it; the verdict keeps its shape): set by the cut floor on the verdict object it returns,
 * carried by `stepVia` to the finished verdict and by the dispatcher's own merges; read once by the dispatcher right after the step decision.
 */
const HOLDS = new WeakMap<object, ActionClass>()
export const markHold = (v: object, cls: ActionClass): void => void HOLDS.set(v, cls)
export const holdOf = (v: object | undefined): ActionClass | undefined => (v ? HOLDS.get(v) : undefined)
export function carryHold<T extends object>(from: object | undefined, to: T): T {
  const h = holdOf(from)
  if (h !== undefined && to && typeof to === 'object') HOLDS.set(to, h)
  return to
}
/** the question the dispatcher raises for a held step that a lowering / clearing path would have run (counted like the floor's own) */
export function personHoldQuestion(cls: ActionClass): { reasonTpl: string; ruleIds: string[] } {
  TALLY.held++
  return { reasonTpl: `why.default.${cls}`, ruleIds: [PERSON_FLOOR_RULE] }
}

/** a held step a measured-only path ran (counted under `shadow`, no question) */
export function personHoldShadow(f: PersonFamily): void {
  TALLY.shadow[f]++
}

/** True when a verdict is this floor's question (a trial or a question model never turns it into an allow: runtime/dispatcher.ts). */
export const personFloorHeld = (v: Pick<Verdict, 'ruleIds'> | undefined): boolean => !!v && Array.isArray(v.ruleIds) && v.ruleIds.includes(PERSON_FLOOR_RULE)
