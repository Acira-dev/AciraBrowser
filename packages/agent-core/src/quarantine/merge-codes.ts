// SPDX-License-Identifier: AGPL-3.0-only
// CUT6: the two pieces of the merge's conflict vocabulary that stay on the device (extracted from quarantine/merge.ts, which re-exports them):
//   - amountConflicts: the amount is a DIRTY value (d_amount_minor, the investigators' money_amount_minor never leave the device), so whether an investigator's amount differs
//     from the one D read is COLLECTED here and travels as a closed code in the case record's conflict list; the server's merge adds these codes to its own (quarantine/case-merge.ts);
//   - unresolvedConflicts: how a conflict list is read (the fact view counts the kept-D ones).
// Neither decides: the merge itself (which value wins, quorum, confidence) is the server's in a cut build.
import type { AFacts, DFacts, MergedFacts } from '../contracts'

export const AMOUNT_CONFLICT_RAISED = 'conflict.money_amount_minor.raised'
export const AMOUNT_CONFLICT_KEPT_D = 'conflict.money_amount_minor.kept_d'
export type AmountConflict = typeof AMOUNT_CONFLICT_RAISED | typeof AMOUNT_CONFLICT_KEPT_D

/** The amount conflicts of one case, in investigator order, each once: an investigator's amount above D's raises, below D's is kept as D's. A failed or missing answer has no amount. */
export function amountConflicts(d: DFacts, a1: AFacts | null, a2: AFacts | null): AmountConflict[] {
  const out: AmountConflict[] = []
  for (const a of [a1, a2]) {
    if (!a || a.confidence <= 0 || d.d_amount_minor === null || d.d_amount_minor === undefined || a.money_amount_minor === null) continue
    if (a.money_amount_minor === d.d_amount_minor) continue
    const c = a.money_amount_minor > d.d_amount_minor ? AMOUNT_CONFLICT_RAISED : AMOUNT_CONFLICT_KEPT_D
    if (!out.includes(c)) out.push(c)
  }
  return out
}

export function unresolvedConflicts(m: Pick<MergedFacts, 'conflicts'>): string[] {
  return m.conflicts.filter((c) => c.endsWith('.kept_d'))
}
