// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U12: what a cut bundle carries INSTEAD of runtime/send-plan.ts (scripts/guard-cut.mjs CUT_SWAPS). Whether the person's approval of the plan card covers a Send is the server's answer
// to the triggers record that carried this Send's facts (quarantine/page-choice.ts). Without that answer, for exactly these facts and this class, the Send is NOT covered: it asks (strict).
import type { DFacts } from '../contracts'
import { sameSendFacts, triggerExtrasOf, type SendFacts } from '../quarantine/page-choice'

export { FORM_NOT_READ_LABEL, type PlanRowRule, type SendPlanInput, addressInWords, addressesIn, planRowSiteOf, planRowSites, sendFactsOf } from './send-facts'

export function sendCovered(f: SendFacts, d?: DFacts): boolean {
  const r = triggerExtrasOf(d, 'send_message')
  return !!r && r.a.send === true && sameSendFacts(r.send, f)
}

/** test diagnostics only (ACIRA_QA_RUN): a cut device knows the answer, not the reason */
export function sendCoveredWhy(f: SendFacts, d?: DFacts): string {
  return sendCovered(f, d) ? '' : 'not_covered'
}
