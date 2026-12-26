// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT (CUT10, row 12): what a cut bundle carries INSTEAD of policy/sensitive-pack.ts (scripts/guard-cut.mjs CUT_SWAPS). The sensitive-site pack is applied by the server inside the step
// decision (the record names the closed category). The device's own re-checks (the session backtest) get this stand-in, which can only make a verdict stricter: a write the page's category
// concerns is a locked Ask (a Block stays), whatever the kind or tier.
import type { ActionFacts, Verdict } from '../contracts'
import { isRelaxable, sensitiveCategoryOf, type SensitiveCategory } from './sensitive-sites'

export interface PackRecord {
  kind: string
  effectWrite: boolean
  sensitive?: SensitiveCategory
}

export function applyPack(v: Verdict, rec: PackRecord): Verdict {
  return rec.sensitive === undefined || !rec.effectWrite || v.decision === 'block' ? v : { ...v, decision: 'ask', locked: true }
}

export function applySensitivePack(v: Verdict, facts: ActionFacts, relaxed: ReadonlySet<SensitiveCategory> = new Set()): Verdict {
  const hit = sensitiveCategoryOf(facts)
  if (hit === undefined || (isRelaxable(hit.category) && relaxed.has(hit.category))) return v
  return applyPack(v, { kind: facts.kind, effectWrite: facts.effect === 'write', sensitive: hit.category })
}
