// SPDX-License-Identifier: AGPL-3.0-only
// FIX5: the step gate (runtime/dispatcher.ts) edits the list of rule ids of a verdict: it adds the id of what it did itself ("flow.granted", "egress.link_changes", ...) and merges the ids of two verdicts. A
// verdict that carries the reason CODES of its ids (`reasonCodes`, one per id, in the same order) must keep them in step, or a later test of the gate (guard/gate-reasons.ts) would read the code of
// ANOTHER id. These two helpers are the only edits of the pair: an id the device adds gets the code its caller names (an id the gate itself writes is never one the gate tests for: 'other'), a merge keeps
// the first occurrence of an id with its code. A verdict that carries no codes (a strict one the device made) stays without: its ids read as 'other', the stricter reading.
import type { ReasonCode } from './reason-codes'

export interface Coded {
  ruleIds: string[]
  reasonCodes?: ReasonCode[]
}

/** `v` with one more id (and its code, when `v` carries codes). Never reorders; no dedupe (as the edits it replaces). */
export function withRule<T extends Coded>(v: T, id: string, code: ReasonCode = 'other'): T {
  return { ...v, ruleIds: [...v.ruleIds, id], ...(v.reasonCodes ? { reasonCodes: [...v.reasonCodes, code] } : {}) }
}

/** The ids of `first` then of `second`, each id once (its first occurrence), with their codes (a side that carries none gives 'other'); codes only when either side carries them. */
export function mergeRules(first: Coded, second: Coded): Coded {
  const seen = new Set<string>()
  const ids: string[] = []
  const codes: ReasonCode[] = []
  const withCodes = !!first.reasonCodes || !!second.reasonCodes
  for (const side of [first, second]) {
    side.ruleIds.forEach((id, i) => {
      if (seen.has(id)) return
      seen.add(id)
      ids.push(id)
      codes.push(side.reasonCodes?.[i] ?? 'other')
    })
  }
  return withCodes ? { ruleIds: ids, reasonCodes: codes } : { ruleIds: ids }
}
