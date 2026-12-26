// SPDX-License-Identifier: AGPL-3.0-only
// CUT8: the server's merged summary in a case answer. A cut device keeps only the COLLECTED view of the two investigator answers (guard/cut/merge.cut.ts); the merge itself runs on the
// server (quarantine/case-merge.ts). The case answer now carries what that merge concluded, without D's facts and without the raw answers (the device has both): enums, one number, one
// boolean and the closed conflict codes. It is validated by the caller-side wrapper (guard/calls.ts caseVia, strict schema in record-schemas.ts) and signed with the rest of the answer
// body (FIX4). The device lays it over its own view so that (a) the "intent only" reading of a block (quarantine/intent-only.ts) and (b) the case details' "merged" column read the
// server's merge, as the development build reads its own. A missing summary leaves the device's strict view (nothing is ever loosened by its absence).
import type { MergedFacts } from '../contracts'

export type MergedSummary = Omit<MergedFacts, 'd' | 'a'>

/** the summary of a merged view (what the server sends): everything but D's facts and the raw answers */
export function mergedSummaryOf(m: MergedFacts): MergedSummary {
  const { d: _d, a: _a, ...rest } = m
  return { ...rest, conflicts: [...rest.conflicts] }
}

/** the device's view with the server's summary laid over it (D's facts and the raw answers stay the device's own); no summary = the view unchanged */
export function withServerMerge(m: MergedFacts, answer: object | undefined): MergedFacts {
  const s = (answer as { merged?: MergedSummary } | undefined)?.merged
  return s ? { ...m, ...s, d: m.d, a: m.a, conflicts: [...s.conflicts] } : m
}
