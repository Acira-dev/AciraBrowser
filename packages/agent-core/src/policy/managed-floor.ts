// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE controls 2 and 3 at the ONE place every verdict passes: after the rule lattice has decided (policy/evaluator.ts `evaluateClassified`), what an organisation set (managed policy:
// blocked sites, a site allow-list, action classes forced to Ask or Block, the highest mode) and what the circuit breakers say (a limit tripped) can only make the verdict STRICTER, never
// looser: Block > Ask > Allow, the stricter of (managed, user) wins, and a managed or breaker verdict is `locked`, so no saved rule, task rule, card button or AI proposal lowers it.
// There is no way to force an Allow. A provider is set once per process by the composition (compose.ts); with none set, every function here returns its input unchanged.

import type { ActionClass, Decision, PolicyInput, Posture, Verdict } from '../contracts'
import type { Classification } from './classify'

export interface FloorHit { decision: 'ask' | 'block'; ruleId: string; reasonTpl: string }

export interface ActionWhere { page: readonly string[]; dest: readonly string[] }

export interface ManagedFloorProvider {
  /** The highest mode anyone may use, or undefined. */
  postureCeiling(): Posture | undefined
  /** What the organisation's sites and action lists say about this action (`where`: the page it is on, the frame, and where it goes). */
  floorFor(cc: ActionClass, where: ActionWhere): FloorHit | undefined
  /** A circuit breaker that has tripped for this run (undefined: none). A managed limit answers `block`, the person's own `ask`. */
  limitFor(runId: string, cc: ActionClass): FloorHit | undefined
  /** ENTERPRISE control 4: text about to be typed, sent or put in an address holds a value that was masked for a cloud model and was read from another site: a locked Ask. */
  maskFlowFor?(runId: string, texts: readonly string[], where: ActionWhere): FloorHit | undefined
}

let provider: ManagedFloorProvider | undefined

/** Sets (or clears, with undefined) the provider. Returns what to call to put the previous one back (tests and a core that is disposed). */
export function setManagedFloor(next: ManagedFloorProvider | undefined): () => void {
  const before = provider
  provider = next
  return () => { if (provider === next) provider = before }
}
export const managedFloor = (): ManagedFloorProvider | undefined => provider

const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }
const POSTURE_RANK: Record<Posture, number> = { read_only: 0, ask_first: 1, skip_confirmations: 2 }

/** The input with its mode clamped to the organisation's ceiling (a run already started in a higher mode is held to it from the next action). */
export function clampInput(input: PolicyInput): PolicyInput {
  const ceiling = provider?.postureCeiling()
  if (!ceiling || POSTURE_RANK[input.posture] <= POSTURE_RANK[ceiling]) return input
  return { ...input, posture: ceiling }
}

/**
 * EFF-U7 (D6a, RULED 14 Dec 2026 by the team): where a masked value in an address GOES. For a link the runtime read verbatim from a page and the agent opens as a navigation (nothing typed, no text, no field, no connector
 * argument: PolicyInput.verbatimDestination), the only place the address goes to is its destination: the site of the page the agent happened to stand on is irrelevant (a value read on one shop, in that shop's own link,
 * opened from a tab of another shop). A value read on a THIRD site still asks (the destination is not one of its sources). Anything else keeps the page in the reading.
 */
export function maskWhereOf(f: PolicyInput['facts'], verbatim: boolean | undefined, where: ActionWhere): ActionWhere {
  if (verbatim !== true || where.dest.length === 0 || f.text || (f.fields?.length ?? 0) > 0 || (f.connector?.argValues?.length ?? 0) > 0) return where
  if (f.kind !== 'navigate' && f.kind !== 'tab_open' && f.kind !== 'click') return where
  return { page: [], dest: where.dest }
}

const whereOf = (cls: Classification, input: PolicyInput): ActionWhere => {
  const f = input.facts
  const some = (xs: Array<string | undefined>): string[] => [...new Set(xs.filter((x): x is string => typeof x === 'string' && x.length > 0))]
  return { page: some([f.url, f.origin, f.target?.frameUrl]), dest: some([f.destinationUrl, cls.flags.destinationOrigin]) }
}

/**
 * SEAM3 (device collector of the step record): what the organisation's policy and the breakers the device holds say about this class here, as typed hits (decision, id,
 * wording key). The decision (policy/step-decide.ts) applies them in the order `applyManagedFloor` does. The addresses and texts stay here.
 */
export function managedHitsOf(cls: Classification, input: PolicyInput): { floor?: FloorHit; limit?: FloorHit; mask?: FloorHit } {
  const p = provider
  if (!p) return {}
  const out: { floor?: FloorHit; limit?: FloorHit; mask?: FloorHit } = {}
  const floor = p.floorFor(cls.actionClass, whereOf(cls, input))
  if (floor) out.floor = { decision: floor.decision, ruleId: floor.ruleId, reasonTpl: floor.reasonTpl }
  const limit = p.limitFor(input.runId, cls.actionClass)
  if (limit) out.limit = { decision: limit.decision, ruleId: limit.ruleId, reasonTpl: limit.reasonTpl }
  if (p.maskFlowFor) {
    const f = input.facts
    const texts = [f.text, ...(f.fields?.map((x) => x.text) ?? []), ...(f.connector?.argValues ?? []), f.destinationUrl, f.target?.href].filter((t): t is string => typeof t === 'string' && t.length > 0)
    const mask = texts.length > 0 ? p.maskFlowFor(input.runId, texts, maskWhereOf(f, input.verbatimDestination, whereOf(cls, input))) : undefined
    if (mask) out.mask = { decision: mask.decision, ruleId: mask.ruleId, reasonTpl: mask.reasonTpl }
  }
  return out
}

/** Applies the organisation's floor and the tripped breakers to a verdict. Never loosens. */
export function applyManagedFloor(v: Verdict, cls: Classification, input: PolicyInput): Verdict {
  const p = provider
  if (!p) return v
  let out = v
  const stricter = (hit: FloorHit | undefined): void => {
    if (!hit || RANK[hit.decision] < RANK[out.decision]) return // what already holds is stricter: nothing to add
    // an equal decision from another source still records the rule that also holds (the audit names every reason) and locks the row; a Block that already holds keeps its own reason
    const keepReason = hit.decision === 'block' && out.decision === 'block'
    out = { ...out, decision: hit.decision, ruleIds: [...out.ruleIds.filter((id) => id !== hit.ruleId), hit.ruleId], reasonTpl: keepReason ? out.reasonTpl : hit.reasonTpl, locked: true, fromUnknownOnly: false }
  }
  stricter(p.floorFor(cls.actionClass, whereOf(cls, input)))
  stricter(p.limitFor(input.runId, cls.actionClass))
  if (p.maskFlowFor) {
    const f = input.facts
    const texts = [f.text, ...(f.fields?.map((x) => x.text) ?? []), ...(f.connector?.argValues ?? []), f.destinationUrl, f.target?.href].filter((t): t is string => typeof t === 'string' && t.length > 0)
    if (texts.length > 0) stricter(p.maskFlowFor(input.runId, texts, maskWhereOf(f, input.verbatimDestination, whereOf(cls, input))))
  }
  return out
}
