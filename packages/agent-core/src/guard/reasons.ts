// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT (FIX5): what a cut bundle carries INSTEAD of guard/reasons.ts (packages/agent-core/scripts/guard-cut.mjs). The uncut module knows Acira's internal rule ids (the patterns that give an id its
// class, the tests the gate makes on ids). This one knows ONLY the closed reason codes (guard/reason-codes.ts) the server's answers carry next to their ids: the code of an id is the code the answer
// gave to that id. An id the answer did not code (one the device wrote itself after the answer, or a strict verdict the device made) has no code the gate tests for ('other'): every test the gate makes
// then reads false, which is the stricter reading at every call site (no plan widening, no block lowered to an ask, nothing learned, no waiver).
import type { ReasonCode } from './reason-codes'

/** A holder of the codes its answer carried: a step verdict, a case outcome ({ ruleIds, reasonCodes }) or an egress decision ({ rule, reasonCodes: [one] }). */
export interface CodeSource {
  ruleIds?: readonly string[]
  rule?: string
  reasonCodes?: readonly ReasonCode[]
}

/** Test hook (the uncut module records drifts here): nothing to check in a cut build. */
export const CODE_DRIFT: string[] = []

/** The ids this device writes ITSELF when the question model or a learned answer cleared a step (runtime/ask-gate.ts: `ask.<rule>`, `learned.<key>`): the device knows its own answers. */
const OWN_ANSWER_ID = /^(?:ask|learned)\./

/** The code of every id of `ids` (a list the gate holds), in order: the code the holder's answer gave to that id (first occurrence), else the device's own answer, else 'other'. */
export function codesFor(ids: readonly string[] | undefined, src?: CodeSource): ReasonCode[] {
  const given = new Map<string, ReasonCode>()
  const asked = src?.ruleIds ?? (src?.rule !== undefined ? [src.rule] : [])
  const codes = src?.reasonCodes ?? []
  for (let i = 0; i < asked.length && i < codes.length; i++) if (!given.has(asked[i]!)) given.set(asked[i]!, codes[i]!)
  return (ids ?? []).map((id) => given.get(id) ?? (OWN_ANSWER_ID.test(id) ? 'own_answer' : 'other'))
}
