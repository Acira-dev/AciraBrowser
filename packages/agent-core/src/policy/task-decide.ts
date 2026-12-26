// SPDX-License-Identifier: AGPL-3.0-only
// CUT4: the cut-build stand-in of policy/task-decide.ts (scripts/guard-cut.mjs CUT_SWAPS). The task's decisions (card or not, the plan, the pairs the request names outright, the
// plan-card rows) are the permit's (DecisionClient.permit, awaited at Enter; runtime/run-manager resolves the card from `permit.task`). The device keeps:
//  - wantsCardOf: the composer's card light (policy/card-light.ts, UI only, before Enter); the same public rule as the full build (a task that acts, or the light pressed);
//  - planFromFacts / decideRequested / planRowChoices: no product caller in a cut build (policy/permit-decide.ts is swapped; intent.requestedClearance and task-kind.taskPlanOf are
//    test helpers). STRICT answers: no plan, nothing named outright, every risk a stricter task row and no need allowed.
//  - KINDS / KIND_OF: Acira's plan tables are not shipped (every kind: no needs, no risks).
import type { ActionClass, Decision } from '../contracts'
import type { KindDef, PlanFacts, PlanRowChoice, RequestedFacts, RequestedPairs, TaskKindId, TaskPlan } from './task-facts'

export * from './task-facts'

export function wantsCardOf(kind: string, forced = false): boolean {
  return kind === 'act' || forced === true
}

const NONE: KindDef = Object.freeze({ needs: [], risks: [], handover: false })
const IDS: readonly TaskKindId[] = ['basket', 'buy', 'subscribe', 'message', 'post', 'form', 'account', 'money', 'download', 'upload', 'delete', 'signin']
export const KINDS: Readonly<Record<TaskKindId, KindDef>> = Object.freeze(Object.fromEntries(IDS.map((k) => [k, NONE])) as Record<TaskKindId, KindDef>)
export const KIND_OF: ReadonlyArray<readonly [ActionClass, TaskKindId]> = []

export function planFromFacts(_f: PlanFacts): TaskPlan | undefined {
  return undefined
}

export function decideRequested(_f: RequestedFacts, _siteCount: number, _kinds?: ReadonlySet<ActionClass>): RequestedPairs | undefined {
  return undefined
}

export function planRowChoices(plan: TaskPlan | undefined, _eff: (cls: ActionClass) => { decision: Decision; locked: boolean } | undefined, _limited: readonly string[]): PlanRowChoice[] {
  if (!plan) return []
  return plan.rows.map((spec) => ({ ...spec, disposition: spec.role === 'need' ? ('skip' as const) : ('task_row' as const) }))
}
