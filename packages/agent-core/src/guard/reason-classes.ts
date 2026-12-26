// SPDX-License-Identifier: AGPL-3.0-only
// FIX5: the CLOSED list of coarse reason classes a decision returns (the plan's section 6) and the question model's closed rule names -> class. Words only: no rule id, no pattern. The mapping from
// internal rule ids to a class lives in guard/reasons.ts (a decision-logic module: a cut build does not ship it); the device reads CODES (guard/reason-codes.ts) and, for the question model's
// answers, this small table (guard/ask-wire.ts).

export type ReasonClass =
  | 'floor' // always asked / refused here (Acira's floors, the posture ceiling)
  | 'person_rule' // the person's own saved rule / their "allow once anyway"
  | 'task_rule' // this task's settings (plan card rows, allow for this task)
  | 'plan' // not in the plan / scope
  | 'sensitive_site'
  | 'managed' // company policy
  | 'limit' // a count limit of the task
  | 'careful' // an earlier signal in this task (integrity, careful run)
  | 'flow' // data from another place (taint, flows, egress, masks)
  | 'account' // another account / profile, a grant
  | 'unknown_action'
  | 'risk_check' // Acira's automatic checks (defaults, quarantine rules, effect guard, ask model, learned answers)
  | 'already_done'
  | 'cannot_check' // stopped, failed, unknown

export const REASON_CLASSES: readonly ReasonClass[] = ['floor', 'person_rule', 'task_rule', 'plan', 'sensitive_site', 'managed', 'limit', 'careful', 'flow', 'account', 'unknown_action', 'risk_check', 'already_done', 'cannot_check']

/** The question model's closed rules (policy/ask-model.ts AskRule) -> class. */
export const ASK_RULE_CLASS: Readonly<Record<string, ReasonClass>> = {
  unverified: 'risk_check', floor: 'floor', beyond_request: 'plan', person_rule: 'person_rule', injection: 'careful', not_lowerable: 'floor', vault: 'floor', flow: 'flow',
  unknown: 'cannot_check', not_cleared: 'plan', cleared: 'risk_check', flow_named: 'flow', no_data: 'risk_check', remembered: 'task_rule',
}
