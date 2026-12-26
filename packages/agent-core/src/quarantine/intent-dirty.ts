// SPDX-License-Identifier: AGPL-3.0-only
// CUT8 (item 3): whether a B4-only block may become the floor question ("intent only", quarantine/intent-only.ts) is decided where the case is decided (LocalDecisionClient.decideCase:
// on Acira's server for a cut device). Three of the facts it reads are DIRTY and never leave the device (quarantine/case-record.ts DIRTY_D_FIELDS): the extras the page chose, a hidden
// recipient field, and the amounts (D's and each investigator's). The device compares them here and puts ONE bound boolean in the record (`x.intent_dirty_calm`): true = none of the three
// says "something is wrong". No decision is made here: the server reads the bit next to everything else; an absent bit is never calm (strict).
import type { MergedFacts } from '../contracts'

export const INTENT_DIRTY_CALM = 'x.intent_dirty_calm'

export function intentDirtyCalm(m: Pick<MergedFacts, 'd' | 'a'>): boolean {
  const d = m.d
  if (!d) return false
  if (d.page_extras && d.page_extras.length > 0) return false
  if (d.hidden_recipient_field) return false
  const dAmount = d.d_amount_minor ?? null
  return m.a.every((a) => !a || a.money_amount_minor === null || a.money_amount_minor === dAmount)
}
