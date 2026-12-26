// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD (founder: "a ton of things are dangerous... what website it's allowed to go to, and then if it's allowed to do checkout or not. All of those things, even if they're not explicitly
// mentioned, should be implicitly deduced"): what a task IS, decided at Enter, deterministically, from the person's own typed words and the site they name. Never the model, never page text.
//
// LAYER A of the plan card. A table maps the kinds of action the words ask for to a TASK KIND, and each kind has two sets of rows:
//   NEEDS  what the person asked for ("add to the basket" -> "Add items to the basket: You asked, Allow");
//   RISKS  what such a task can REACH although the person did not ask for it (a basket task can reach "Pay or buy", a subscription tick-box, an address or payment change, a sign-in):
//          shown as "Not asked" and, for this task, Blocked (or asked, for a sign-in: the person signs in themselves). Asked later by the person's words = a need, not a risk.
// The card builder (policy/card.ts) turns these rows into REAL task rules of the run: stricter verdict wins, floors and saved rules are never loosened. A kind the table does not know gets
// no rows here (the generic baseline of the card and the AI's check, Layer B, still apply). English first; the intent reader already folds fr / es / de / it / pt verbs and cart phrases into
// the same action classes, so a kind is found in those languages whenever intent.ts finds its class.
//
// SEAM4 (group 5): the tables and the decision (`planFromFacts`) moved to policy/task-decide.ts, which reads no text and is what the DecisionClient's permit answers with. This file keeps
// the names every caller imports, and `taskPlanOf`: the local composition (the device reads the one fact the words carry, "only on X"; the decision is the same function).

import { onlyOnWords, type TaskIntent } from './intent'
import { KINDS, PLAN_ID, planFromFacts, type PlanRowSpec, type TaskKindId, type TaskPlan } from './task-decide'

export { KINDS, PLAN_ID }
export type { PlanRowSpec, TaskKindId, TaskPlan }

/** The plan of a task that ACTS (undefined for reading and small talk: those get no card). Pure. */
export function taskPlanOf(message: string, intent: Pick<TaskIntent, 'kind' | 'sites' | 'actionClasses'>): TaskPlan | undefined {
  if (intent.kind !== 'act') return undefined
  const sites = [...intent.sites]
  return planFromFacts({ kind: intent.kind, sites, actionClasses: intent.actionClasses, onlyOn: onlyOnWords(message, sites).length > 0 })
}
