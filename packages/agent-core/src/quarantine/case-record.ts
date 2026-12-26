// SPDX-License-Identifier: AGPL-3.0-only
// SEAM2 group 3: the DEVICE-SIDE collectors of a quarantine case. They turn today's engine input (the fact view built from the page's facts, the rules,
// the budget) and today's trigger input (DFacts + the step's facts) into CONTENT-FREE records the decision client decides on:
//   - the five dirty fields of DFacts (recipient addresses, page extras text, the hidden recipient field's name, the account hash, the target fingerprint) and the
//     amount (d_amount_minor, the investigators' money_amount_minor) never leave: a condition of the person's own fact rule on one of them is evaluated HERE and
//     travels as a bound boolean (`x.bound.<n>`), so the engine gives the same verdict without the value;
//   - Acira's own rules are not sent (the client holds them); only the person's / the task's fact rules (their own data, typed rows) are.
// The engine itself, the triggers, the merge order and the budget numbers are the client's.
import type { DFacts, QuarantineContext, Trigger } from '../contracts'
import type { BudgetLimits, BudgetSnapshot } from './budget'
import { aciraRows } from './acira-rules' // CUT2B: Acira's rows through the one door (a cut build: id references)
import type { EngineInput } from './engine'
import type { StoredFactRule } from './fact-rule-lang' // CUT3
import { evalPred } from './fact-rule-match'
import type { FactView } from './fact-view'
import { leaseCovers } from './lease-cover'
import { INTENT_DIRTY_CALM, intentDirtyCalm } from './intent-dirty' // CUT8
import { pageChoiceFactsOf, type PageChoiceFacts, type SendFacts } from './page-choice' // GUARD U12

/** DFacts fields that hold content (or a value / hash of one) and never go into a record. */
export const DIRTY_D_FIELDS = ['recipient_addresses', 'page_extras', 'hidden_recipient_field', 'acting_account_hash', 'target_fingerprint', 'd_amount_minor'] as const
/** Fact paths whose conditions are evaluated on the device and sent bound. */
export const DIRTY_PATHS: ReadonlySet<string> = new Set(DIRTY_D_FIELDS.map((f) => `d.${f}`))

/** The content-free record of one engine decision (`decide`): what `DecisionClient.decideCase` receives. */
export interface CaseRecord {
  /** the fact view without the dirty fields (enums, booleans, counts, origins of the page / form / taint source, profile ids); `x.bound.<n>` holds the bound conditions */
  view: FactView
  /** the person's and the task's fact rules in scope order (Acira's own rules are the client's); dirty conditions replaced by `x.bound.<n> eq true` */
  personRules: StoredFactRule[]
  /** the rule list in today's order: an Acira rule by its id (the client holds the rule), or an index into `personRules` (a trial decides with a FILTERED list of Acira's rules) */
  ruleRefs: Array<string | number>
  /** the run's auto-clear counters + limits */
  budget: BudgetSnapshot
  /** the page's origin (scheme + host; user/task rules are scoped by origin) */
  origin?: string
  correlated?: boolean
}

const ADDRESS_ORIGIN = /^[a-z][a-z0-9+.-]{0,14}:\/\/[A-Za-z0-9.:\-[\]]{1,253}$/ // the record schema's ORIGIN and the typed-facts guard's ORIGIN_RE (guard/record-schemas.ts, guard/net/typed-facts.ts)
const PLACE_LABEL = /^([a-z][a-z0-9+.-]{0,14}):([A-Za-z0-9.-]{1,60})$/
/**
 * FILL2 (REAL24): where the taint of a step came from is an ADDRESS (a page's origin) or a PLACE LABEL the runtime gives to text that is not a page (`worker:w3` = another helper's report, `acira:search`, `acira:tabs`, `mcp:<app>`).
 * The record's field takes addresses only (schema + typed-facts guard: a label made the whole decision call fail as `not_typed` on the device before anything was sent, the retry the same, and the person was asked "could not be
 * checked"). The label goes into the record in the address shape (`worker://w3`: same word, never equal to a real site, so a rule written on a real origin still cannot match it); a label that has no such shape (empty, spaces,
 * an attachment name) is left out: the field is optional and `taint_hit` / `taint_source_profile` say that the taint is there.
 */
export function recordTaintSource(v: string): string | undefined {
  if (v.length <= 270 && ADDRESS_ORIGIN.test(v)) return v
  const m = PLACE_LABEL.exec(v)
  return m ? `${m[1]}://${m[2]}` : undefined
}

function cleanD<T extends DFacts | null | undefined>(d: T): T {
  if (!d) return d
  const c = { ...d } as Record<string, unknown>
  for (const k of DIRTY_D_FIELDS) delete c[k]
  if (typeof c.taint_source_origin === 'string') { // FILL2
    const s = recordTaintSource(c.taint_source_origin)
    if (s === undefined) delete c.taint_source_origin
    else c.taint_source_origin = s
  }
  return c as T
}

/** Device collector: today's engine input -> the content-free record. Rules that are Acira's own (by identity) are left out: the client adds its own. */
export function caseRecordOf(input: EngineInput, acirasOwn: readonly StoredFactRule[] = aciraRows()): CaseRecord {
  const own = new Set(acirasOwn)
  const x: Record<string, boolean | number> = { ...input.view.x, [INTENT_DIRTY_CALM]: intentDirtyCalm(input.view.m) } // CUT8: the dirty part of "intent only", bound on the device
  let n = 0
  let p = 0
  const ruleRefs = input.rules.map((r) => (own.has(r) ? r.id : p++))
  const personRules = input.rules.filter((r) => !own.has(r)).map((r): StoredFactRule => {
    const dirty = r.when.some((p) => DIRTY_PATHS.has(p.f)) || (r.needs?.d_corroboration ?? []).some((p) => DIRTY_PATHS.has(p))
    if (!dirty) return r
    const when = r.when.map((p) => {
      if (!DIRTY_PATHS.has(p.f)) return p
      const key = `x.bound.${n++}`
      x[key] = evalPred(p, input.view)
      return { f: key, op: 'eq' as const, v: true }
    })
    const needs = r.needs?.d_corroboration
      ? {
          ...r.needs,
          d_corroboration: r.needs.d_corroboration.map((p) => {
            if (!DIRTY_PATHS.has(p)) return p
            const key = `x.bound.${n++}`
            const v = (input.view.d as unknown as Record<string, unknown>)[p.slice(2)]
            if (v !== undefined && v !== null) x[key] = true // present = corroborated; absent stays undefined (not corroborated)
            return key
          }),
        }
      : r.needs
    return { ...r, when, ...(needs ? { needs } : {}) }
  })
  const m = input.view.m
  const view: FactView = {
    ...input.view,
    d: cleanD(input.view.d),
    m: { ...m, d: cleanD(m.d), a: m.a.map((a) => (a ? { ...a, money_amount_minor: null } : a)) as typeof m.a },
    x,
  }
  return { view, personRules, ruleRefs, budget: input.budget, ...(input.origin !== undefined ? { origin: input.origin } : {}), ...(input.correlated !== undefined ? { correlated: input.correlated } : {}) }
}

/** The engine input the client rebuilds from a record: the rule list in the record's order (an unknown Acira rule id = the record is refused: the caller asks). */
export function engineInputOf(r: CaseRecord, acirasOwn: readonly StoredFactRule[] = aciraRows()): EngineInput {
  const byId = new Map(acirasOwn.map((x) => [x.id, x]))
  const rules = r.ruleRefs.map((ref) => {
    const rule = typeof ref === 'number' ? r.personRules[ref] : byId.get(ref)
    if (!rule) throw new Error(`case_record.unknown_rule:${String(ref)}`)
    return rule
  })
  return { view: r.view, rules, budget: r.budget, ...(r.origin !== undefined ? { origin: r.origin } : {}), ...(r.correlated !== undefined ? { correlated: r.correlated } : {}) }
}

// ---------------------------------------------------------------- triggers

/** The content-free record of the trigger computation (quarantine/triggers.ts computeTriggers): DFacts reduced + booleans of the step. */
export interface TriggerRecord {
  effect: 'read' | 'write'
  kind: string
  /** the step types a value (`ActionFacts.text` present) */
  hasText: boolean
  /** the run is an external agent's under a lease */
  hasLease: boolean
  /** device: every site the step touches is in the lease and the lease allows it (triggers.ts leaseCovers) */
  leaseCovers: boolean
  verdictClass: string
  verdictTier: number
  suspicious: boolean
  d: Pick<DFacts, 'd_action_class' | 'tripwire_hits' | 'taint_hit' | 'is_new_origin' | 'visited_origin' | 'form_destination_matches_page' | 'download_class' | 'in_task_scope' | 'upload_path_class' | 'recipient_in_user_msg' | 'amount_in_user_msg' | 'tab_profile_id' | 'home_profile_id' | 'grant_ok' | 'wrong_account'>
  /** GUARD U12 (row 21): what the page chose, as counts (only when it chose something); the answer says which question applies */
  pc?: PageChoiceFacts
  /** GUARD U12 (row 26): a Send step's plan-card facts (only on such a step); the answer says whether the card covers it */
  sp?: SendFacts
}

export function triggerRecordOf(d: DFacts, ctx: QuarantineContext): TriggerRecord {
  const pc = ctx.facts.effect === 'write' ? pageChoiceFactsOf(d) : undefined
  return {
    ...(pc ? { pc } : {}),
    ...(ctx.send ? { sp: ctx.send } : {}),
    effect: ctx.facts.effect, kind: ctx.facts.kind, hasText: !!ctx.facts.text, hasLease: !!ctx.lease, leaseCovers: ctx.lease ? leaseCovers(d, ctx) : true,
    verdictClass: ctx.verdict.actionClass, verdictTier: ctx.verdict.tier, suspicious: ctx.suspicious === true,
    d: {
      d_action_class: d.d_action_class, tripwire_hits: d.tripwire_hits, taint_hit: d.taint_hit, is_new_origin: d.is_new_origin, visited_origin: d.visited_origin, form_destination_matches_page: d.form_destination_matches_page,
      download_class: d.download_class, in_task_scope: d.in_task_scope, upload_path_class: d.upload_path_class, recipient_in_user_msg: d.recipient_in_user_msg, amount_in_user_msg: d.amount_in_user_msg,
      tab_profile_id: d.tab_profile_id, home_profile_id: d.home_profile_id, grant_ok: d.grant_ok, wrong_account: d.wrong_account,
    },
  }
}

/** The trigger computation on the content-free record: CUT8 moved it unchanged to quarantine/trigger-rules.ts (a cut source; a cut device carries the strict stand-in). */
export { decideTriggers } from './trigger-rules'

// ---------------------------------------------------------------- budget numbers

/** The auto-clear allowance numbers of a run (quarantine/budget.ts DEFAULT_BUDGET): the client's; the counters stay on the device. */
export type CaseBudgetLimits = BudgetLimits
