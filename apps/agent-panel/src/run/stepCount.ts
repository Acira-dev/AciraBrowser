// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10 (the team, 16 Dec 2026): ONE count of steps, said the same everywhere: the running view's "N steps", the end line ("Worked for ... . N steps"), the Details (the receipt breakdown and the Activity
// sheet's Steps chip), the limit card, and each helper's own count. A step the person is told about is a step that HAPPENED (a refused or denied attempt, delivery not_sent, never ran) and is not the agent's own
// bookkeeping ("Updated the progress list", "Proposed rules for this task": the progress list and the rules card already show their result). The record keeps every one of them (Activity "all", the Audit log,
// the replay); only the NUMBER leaves them out, and it leaves out the same two kinds everywhere. Before this the running view left out both kinds (33), the receipt and the Activity chip left out only the refused
// ones or neither (38), and the end line took the engine's receipt, which counts the bookkeeping.
import type { StepEvent } from '@contracts'
import type { RunView } from '../state/runs'
import { isBookkeeping } from './calm'

/** A step that did something the person can count: it happened (not a refused or denied attempt) and it is not the agent's own bookkeeping. */
export const countsAsStep = (s: StepEvent): boolean => s.delivery !== 'not_sent' && !isBookkeeping(s)

/** The steps of the run's own timeline that count. */
export function timelineStepCount(run: RunView): number {
  let n = 0
  for (const t of run.timeline) if (t.kind === 'step' && countsAsStep(t.step)) n += 1
  return n
}

/**
 * THE count. The timeline is the record (every step event of the run), so the number is counted from it; only a run whose timeline holds no step at all but whose receipt tallied some (a run restored from its
 * receipt alone) says the receipt's number.
 */
export function stepCountOf(run: RunView): number {
  const counted = timelineStepCount(run)
  if (counted > 0) return counted
  return run.timeline.some(t => t.kind === 'step') ? 0 : Math.max(0, run.receipt?.steps ?? 0)
}
