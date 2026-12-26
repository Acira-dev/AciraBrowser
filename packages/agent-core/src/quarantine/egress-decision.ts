// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: what a cut bundle carries INSTEAD of four quarantine modules whose collection halves moved out (scripts/guard-cut.mjs CUT_SWAPS points each of them here):
//   quarantine/egress-decision.ts, quarantine/ordinary.ts, quarantine/typing-traffic.ts, quarantine/effect-guard.ts.
// The device's importers (some in files this unit may not edit, e.g. policy/tags/matcher.ts) keep their import paths and get the SAME collectors, constants and sentences (re-exported from the new
// collection modules), and NO rule: decideEgress, decideDoubt, decideHeldDoubt and the typing rule throw the "no server" failure (the device reaches them only through the decision client, whose
// cut stand-in fails the same way and whose callers take the strict away answer); the effect guard's two release rules take their strict answers (no editor's own save; no yes covered again).
import type { ActionClass } from '../contracts'
import { RemoteFailed } from '../guard/remote-decision-client'

export * from './egress-facts'
export * from './ordinary-facts'
export { consequentialByRequest, onlyInertCrossSiteGets, typingHeldKinds, typingTrafficFeaturesOf } from './typing-traffic-facts'
export type { TypedItem, TypedTarget, TypingTrafficFeatures, TypingTrafficInput, TypingTrafficResult } from './typing-traffic-facts'
export * from './effect-hints'

const away = (): never => {
  throw new RemoteFailed('no_task')
}
export const decideEgress = away
export const decideDoubt = away
export const decideHeldDoubt = away
export const decideTypingTraffic = away
export const typingTrafficRelease = away
export const typingTrafficReleaseReference = away

export function isEditorOwnSave(..._a: unknown[]): boolean {
  return false
}
export const REUSABLE_YES: ReadonlySet<ActionClass> = new Set<ActionClass>()
