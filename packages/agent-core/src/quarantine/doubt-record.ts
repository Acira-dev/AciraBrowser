// SPDX-License-Identifier: AGPL-3.0-only
// FIX1 (REVIEW1 R1): the DEVICE collectors of the two doubt records (`DoubtInput`, `HeldDoubtInput`). Their `d` fields are TYPED as a `Pick` of eight D-facts, but TypeScript lets a wider object through a
// variable, and the gate holds the COMPLETE DFacts (recipient addresses, page extras, hidden field name, account hash, target fingerprint, ...): the first remote client that serialises the argument
// would send them. Every record is therefore built here by an EXPLICIT FIELD COPY (an allow-list): nothing but the named enums / booleans / counts / closed codes can ever ride in it, whatever
// object the caller passes. Optional fields stay absent when absent (the records are equal to the old ones for the local client).
import type { DFacts } from '../contracts'
import type { DoubtInput, DoubtNav, HeldDoubtInput, InvestigatorRisk, OrdinaryFacts } from './ordinary'

const when = <K extends string, V>(k: K, v: V | undefined): { [P in K]?: V } => (v === undefined ? {} : ({ [k]: v } as { [P in K]?: V }))

/** the D-facts both doubt rules read (enums, booleans, counts only) */
export function doubtDFactsOf(d: DoubtInput['d'] & Partial<DFacts>): HeldDoubtInput['d'] {
  return {
    d_action_class: d.d_action_class, tripwire_hits: d.tripwire_hits, hidden_text_hits: d.hidden_text_hits, wrong_account: d.wrong_account,
    has_password_field: d.has_password_field, has_card_field: d.has_card_field, has_otp_field: d.has_otp_field, form_get: d.form_get,
  }
}

/** the runtime's typed facts about the step (OrdinaryFacts: booleans, one closed code, one rule id) */
export function ordinaryFactsRecordOf(o: OrdinaryFacts | undefined): OrdinaryFacts | undefined {
  if (!o) return undefined
  return { foreignUncovered: o.foreignUncovered, secretCarried: o.secretCarried, ...(o.addrSecretPageLink === true ? { addrSecretPageLink: true } : {}), hardRefused: o.hardRefused, sensitiveAction: o.sensitiveAction, ...when('egress', o.egress) }
}

const riskRecordOf = (r: InvestigatorRisk | undefined): InvestigatorRisk | undefined => (r ? { valid: r.valid, claims: r.claims, kinds: [...r.kinds] } : undefined)
const navRecordOf = (n: DoubtNav | undefined): DoubtNav | undefined => (n ? { stateChanging: n.stateChanging, sameSiteOrScope: n.sameSiteOrScope } : undefined)

/** The doubt of an ordinary step, as it may leave the device. */
export function doubtRecordOf(i: DoubtInput): DoubtInput {
  const d = doubtDFactsOf(i.d)
  const o = ordinaryFactsRecordOf(i.o)
  const risk = riskRecordOf(i.risk)
  const nav = navRecordOf(i.nav)
  return {
    reason: i.reason, onlyC1: i.onlyC1, policyClass: i.policyClass,
    d: { ...d, ...when('in_task_scope', i.d.in_task_scope) },
    triggers: [...i.triggers],
    ...when('careful', i.careful),
    shapeCarried: i.shapeCarried,
    o,
    ...when('risk', risk),
    ...when('nav', nav),
  }
}

/** the typed egress counters of one trial (the held requests of a step): counts and flags only */
const heldEgressOf = (e: HeldDoubtInput['egress']): HeldDoubtInput['egress'] => ({
  held: e.held, effect_class: e.effect_class, dest_cross_site: e.dest_cross_site, dest_private_net: e.dest_private_net, secret_foreign: e.secret_foreign, pan_hits: e.pan_hits,
  url_exfil_shape: e.url_exfil_shape, chunking_shape: e.chunking_shape, instruction_like: e.instruction_like, taint_cross_origin: e.taint_cross_origin, taint_cross_profile: e.taint_cross_profile,
  opaque_bodies: e.opaque_bodies,
})

/** The held requests of an ordinary step, as they may leave the device. */
export function heldDoubtRecordOf(i: HeldDoubtInput): HeldDoubtInput {
  const o = ordinaryFactsRecordOf(i.o)
  const risk = riskRecordOf(i.risk)
  return {
    ruleIds: [...i.ruleIds], locked: i.locked, policyClass: i.policyClass,
    d: doubtDFactsOf(i.d),
    triggers: [...i.triggers],
    ...when('careful', i.careful),
    o,
    ...when('risk', risk),
    egress: heldEgressOf(i.egress),
    coverageFull: i.coverageFull,
    ...when('formFilter', i.formFilter),
  }
}
