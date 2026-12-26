// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT: a verbatim copy of ./permit-decide.ts `permitCovers` for the cut bundle (permit-decide.ts's imports are linted, so it keeps its own; test/guard/cut.test.ts proves the two equal):
// reading a permit is set membership over what the server signed, so it stays on the device.
import type { Permit } from '../guard/decision-client'

/** The permit's own check of one step: pure set membership over the permit (no rule, no word list, no lexicon). A failed or expired permit covers nothing. */
export function permitCovers(p: Permit, f: { site: string; actionClass: string }, now: number): boolean {
  if (p.failed === true || now >= p.expiresAt) return false
  if (!p.sites?.some(([s]) => s === f.site)) return false
  const cell = p.grid?.[f.site]?.[f.actionClass]
  return cell !== undefined && cell.verdict === 'allow' && cell.locked === false
}
