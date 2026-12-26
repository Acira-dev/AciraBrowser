// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U12: what a cut bundle carries INSTEAD of policy/page-extras.ts (scripts/guard-cut.mjs CUT_SWAPS). The server decides which question the page's choices raise, from the counts the
// triggers record carries, in the same call (quarantine/page-choice.ts). This stand-in reads that answer; with no answer for this step's class it is STRICT: any extra the page ticked, any
// recipient list it could not read to the end, more than one recipient or a hidden recipient field is a question, whatever the kind of step (never looser than the uncut file: test/guard/u12-page-send.test.ts).
import type { DFacts, Verdict } from '../contracts'
import { pageChoiceFactsOf, triggerExtrasOf, type PageChoiceKind } from '../quarantine/page-choice'

export { preselectedExtras } from '../quarantine/page-extras-read'

export interface PageChoiceAsk {
  tpl: 'why.page_extras' | 'why.many_recipients' | 'why.recipients_unknown' | 'why.hidden_recipient' | 'c1.error'
  ruleId: 'page.extras' | 'page.many_recipients' | 'page.recipients_unknown' | 'page.hidden_recipient' | 'guard.away'
}
/** no answer from the server: the question stands, with the generic sentence ("Acira checks this kind of action", FIX5) and the away rule id (nothing lowers or learns it), never a reason only the server could give */
const STRICT: PageChoiceAsk = { tpl: 'c1.error', ruleId: 'guard.away' }

/** the sentence and the audit id the card shows for each kind (display only) */
const SHOWN: Readonly<Record<PageChoiceKind, PageChoiceAsk>> = {
  extras: { tpl: 'why.page_extras', ruleId: 'page.extras' },
  many: { tpl: 'why.many_recipients', ruleId: 'page.many_recipients' },
  unknown: { tpl: 'why.recipients_unknown', ruleId: 'page.recipients_unknown' },
  hidden: { tpl: 'why.hidden_recipient', ruleId: 'page.hidden_recipient' },
}

export function hiddenRecipientAsk(d: Pick<DFacts, 'hidden_recipient_field'> | undefined, verdict: Pick<Verdict, 'actionClass'>): PageChoiceAsk | undefined {
  if (!d?.hidden_recipient_field) return undefined
  const r = triggerExtrasOf(d as DFacts, verdict.actionClass)
  if (r) return r.a.hidden ? SHOWN.hidden : undefined
  return STRICT
}

export function pageChoiceAsk(d: Pick<DFacts, 'page_extras' | 'recipient_count' | 'recipients_unknown'> | undefined, verdict: Pick<Verdict, 'actionClass'>, allowed: boolean): PageChoiceAsk | undefined {
  if (!d || !allowed) return undefined
  const r = triggerExtrasOf(d as DFacts, verdict.actionClass)
  if (r) return r.a.page ? SHOWN[r.a.page] : undefined
  const f = pageChoiceFactsOf(d)
  if (!f) return undefined
  return f.ex || f.ru || f.hr || (f.rc ?? 0) > 1 ? STRICT : undefined
}
