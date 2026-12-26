// SPDX-License-Identifier: AGPL-3.0-only
//
// BU8: the ONE calm notice the model gets when a budget passes 75 %. Wording adapted from browser-use 0.13 (MIT) browser_use/agent/service.py lines 1543-1566
// ('BUDGET WARNING: You have used N/M steps (P%). K steps remaining. If the task cannot be completed in the remaining steps, prioritize: (1) consolidate your results,
// (2) call done with what you have. Partial results are far more valuable than exhausting all steps with nothing saved.'; not on the last step, which has its own message).
// Model-only: the person sees nothing new at 75 %. The 90 % wrap-up step (create-agent WRAP_UP_NOTICE) stays as it was.

import type { BudgetWarning } from './budget'

const minutes = (ms: number): string => (ms >= 90_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.max(1, Math.round(ms / 1000))} seconds`)
const n = (v: number): string => Math.round(v).toLocaleString('en-US')

export function describeWarning(w: BudgetWarning): string {
  const pct = Math.floor((w.used / w.max) * 100)
  const left = Math.max(0, w.max - w.used)
  if (w.budget === 'time') return `time: ${pct}% used (${minutes(w.used)} of ${minutes(w.max)}; ${minutes(left)} left)`
  const unit = w.budget === 'tokens' ? 'tokens' : w.budget === 'steps' ? 'steps' : 'tool calls'
  return `${w.budget}: ${pct}% used (${n(w.used)} of ${n(w.max)} ${unit}; ${n(left)} left)`
}

export function earlyBudgetNotice(warnings: ReadonlyArray<BudgetWarning>): string {
  return `<budget_notice>
Budget check: ${warnings.map(describeWarning).join('; ')}. This is not the last step: keep working. If the task cannot be finished in what is left, do this in order: (1) finish the parts that are still open, one at a time, and do not start new side explorations; (2) save what you have collected (notes, the tally, files) so it is not lost; (3) give the final answer with what you have, naming exactly what is missing. A partial result that names what is missing is far more useful than running out of budget with nothing delivered.
</budget_notice>`
}
