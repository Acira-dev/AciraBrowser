// SPDX-License-Identifier: AGPL-3.0-only
// ORDER2 (F1, 13 Dec 2026): an order-like form submit on a page the device READ and found no money on (policy/tags/order-form.ts: the label's only purchase word is the bare "order", no card field or frame, no saved
// method, no price, no checkout / payment / basket address) STAYS a purchase: the same locked floor ask, which no task Allow, "Always on this site", skip-confirmations, learned answer or forms row can lower (only the
// person's own purchase rule or the plan card's purchase row, as for any purchase). Only the SENTENCE differs: it says plainly that the page looks like it places an order and shows no price. The ids and the lock are
// the floor's own, so nothing here can quiet it.
import type { ActionFacts, Verdict } from '../contracts'
import { classifyDetailed, readingOf } from '../policy/classify'
import { bareOrderForm } from '../policy/tags/order-form'

/** the device's own reading of the step: an order-like form submit on a page with no money evidence (never throws) */
export function isOrderLike(facts: ActionFacts): boolean {
  try {
    const rd = readingOf(classifyDetailed(facts))
    return !!(rd?.structural.target && rd.tags.target && bareOrderForm(rd.structural.target, rd.tags.target))
  } catch {
    return false
  }
}

export function orderLikeWhy(facts: ActionFacts, verdict: Verdict, tpl: string): string {
  if (verdict.actionClass !== 'purchase' || verdict.decision !== 'ask' || !verdict.locked || tpl !== 'why.default.purchase') return tpl
  if (!isOrderLike(facts)) return tpl
  // ORDER5: the question exists although the plan card says "Pay or buy: Block": the sentence names the plan so the two do not contradict
  return verdict.ruleIds.some((id) => id.includes(':plan:risk:')) ? 'approval.why.order_plan' : 'approval.why.order_request'
}

/**
 * ORDER4 (13 Dec 2026): the real httpbin pizza form, "fill ... and send it" / "complete the order form, then confirm it" / a site named without its address: the person's words asked for the step but the request reader
 * (stepAskedByPerson) could not tell, so Acira's OWN default row "Pay or buy: Not asked, Block" (an untouched row of the plan card, never the person's: an edit makes it theirs, with another id) blocked the order-like
 * submit with no question and no sentence. For an order-like submit with no money evidence that Block, and only that Block (every rule id is a plan risk row), is the same LOCKED question the purchase floor asks
 * (the ids stay, so no task Allow, "Always" or learned answer can lower it; the person's own Block, a saved or edited rule, "do not submit", read-only, an organisation's rule and every block with another reason stay Blocks).
 * With a price, a card field or a checkout address on the page the step is not order-like and the plan's Block stays flat as before. Attended interactive runs only (the caller).
 */
export function orderPlanAsk(facts: ActionFacts, v: Verdict, taskRules: readonly PlanRow[] = []): Verdict {
  if (v.decision !== 'block' || v.actionClass !== 'purchase' || v.ruleIds.length === 0) return v
  // RULED 25 Dec 2026 (review round, finding 14): the same row kept with a schedule or a skill (its id and source were replaced; the mark was set where both conditions below still could be read)
  const keptRow = v.ruleIds.every((id) => taskRules.some((r) => r.id === id && r.layer === 'task' && r.decision === 'block' && r.actionClass === 'purchase' && r.aciraOrderRow === true))
  // only Acira's own untouched row: a row the person edited or the model proposed keeps its Block (the rule must be found, a layer-task Block at source acira_default)
  // the person's own words must have asked to submit (the card's submit row is Allow from their message; "do not submit" or no submit at all leaves it out or at Block: the stricter wins)
  if (!keptRow && !(v.ruleIds.every((id) => taskRules.some((r) => r.id === id && isAciraRiskRow(r))) && askedToSubmit(taskRules))) return v
  return isOrderLike(facts) ? { ...v, decision: 'ask', reasonTpl: 'why.default.purchase', locked: true } : v
}

type PlanRow = { id: string; layer?: string; decision?: string; source?: string; actionClass?: string; aciraOrderRow?: true }

/** Acira's own untouched Block row of a plan card (an edit makes it the person's, with another id; the model's has another source) */
export function isAciraRiskRow(r: PlanRow): boolean {
  return r.layer === 'task' && r.decision === 'block' && r.source === 'acira_default' && r.id.includes(':plan:risk:')
}

/** the plan card's submit row is Allow from the person's own message */
export function askedToSubmit(rules: readonly PlanRow[]): boolean {
  return rules.some((r) => r.layer === 'task' && r.actionClass === 'submit_form' && r.decision === 'allow' && r.source === 'from_message')
}
