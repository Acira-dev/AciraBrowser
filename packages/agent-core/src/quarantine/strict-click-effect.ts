// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: the STRICT synchronous answer a cut device gives for a click effect (the sentinel's classifier cannot wait for the server). It never releases: a request of an agent step
// to another site, in the step's window, of a type the strict vocabulary holds (guard/cut/strict-builtins.ts, a superset of the product's), that acts, and that the judge did not
// already block, is HELD and ASKED, the same answer the decision client gives when the server cannot be reached (guard/calls.ts CLICK_EFFECT_FAIL). Anything else is not held by this
// path (the judge and the existing rules decide it, unchanged). test/guard/cut2b.test.ts proves it is never looser than the product's table.
import type { ClickEffectDecision, ClickEffectFeatures, ClickEffectTable } from './click-effect-facts'

export function strictClickEffect(f: ClickEffectFeatures, strict: ClickEffectTable, delivered?: ClickEffectTable): ClickEffectDecision {
  const kinds = new Set([...strict.effectStepKinds, ...(delivered?.effectStepKinds ?? [])])
  const types = new Set([...strict.heldTypes, ...(delivered?.heldTypes ?? [])])
  if (!f.stepKind || !kinds.has(f.stepKind) || f.sinceStepMs < 0 || f.sinceStepMs > f.windowMs) return { held: false, why: 'no_step' }
  if (!f.actedSite || !f.destSite || f.actedSite === f.destSite) return { held: false, why: 'same_site' }
  if (!types.has(String(f.resourceType || 'other').toLowerCase())) return { held: false, why: 'passive_type' }
  if (!f.acting) return { held: false, why: 'safe_get' }
  if (f.judge === 'block') return { held: false, why: 'judge_block' }
  return { held: true, decision: 'ask', why: 'judge_flag' }
}
