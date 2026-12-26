// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (RULED 19 Dec 2026 by the team: an unattended run never waits on a person). A scheduled run has nobody to answer a question (U10, dispatcher askHuman) or to take a tab
// over for a sign-in, a robot check or a code (O5, takeover.requestHelp): the step is not done, at once, and the person is told ONCE per run (notice.unattended_skipped).

// RULED 25 Dec 2026: an unattended run that reaches a step needing the person STOPS there with the end code NEEDS_YOU (nothing after that step is done); it no longer skips the step and carries on.
// RULED 25 Dec 2026: only a run the clock started by itself is unattended; "Run now" and "Run with me" start as the person's own chat run (scheduler.ts runNow) and ask like one.

import { onlyAwayRules } from '../guard/step-answer'

/** The rule id on the stored step row a scheduled run could not do because it needed the person (scheduler history reads it). */
export const UNATTENDED_RULE = 'unattended.no_person'
/** RULED 25 Dec 2026: the end code of a run that stopped because a step needed the person and nobody was there (runtime/end-cause.ts: Acira ended it, not the person). */
export const NEEDS_YOU = 'needs_you'
/** RULED 25 Dec 2026 (review round, finding 11): the end code of a run that stopped because a step could not be checked (Acira's safety server was away) and nobody was there to ask: the person is not needed for that step. */
export const NO_CHECK = 'no_safety_check'
/** The step was held only because the safety server is away: what the row says beside the unattended rule is the away rule and nothing else. */
export function heldByNoCheck(ruleIds: readonly string[] | undefined): boolean {
  return onlyAwayRules((ruleIds ?? []).filter((id) => id !== UNATTENDED_RULE))
}

/** A run nobody watches: a schedule's run (a scheduled skill included). An outside app's run has its own bounded questions; a skill the person starts from My skills is attended (O4). */
export function nobodyToAsk(run: { principal?: { kind: string } }): boolean {
  return run.principal?.kind === 'schedule'
}

/** What the model is told when a hand-off (sign-in, robot check, code, password) could not happen because nobody is there. */
export const UNATTENDED_HELP_MESSAGE =
  "This task runs on a schedule with nobody to ask, so this page's sign-in, check or code could not be handed to the person and the step was NOT done. Do not try to get past it yourself or wait for anyone. Finish what you can without it, then say plainly in your answer what was not done and that the person can run this task from a chat."

/**
 * RULED 25 Dec 2026 (R2): what a question that is not a page step of its own was about (a download, a limit, a sign-in, a plan card), for the one step row that says where the run stopped.
 * Closed words and a site's origin only: never the page's text, never the question's words.
 */
export interface NeedsPersonFact {
  workerId?: string
  tool?: string
  profile?: import('../contracts').ProfileRef
  actionClass?: import('../contracts').ActionClass
  origin?: string
  ruleIds?: readonly string[]
}

const noted = new WeakSet<object>()

/** The one notice per run that a step which needed the person was not done. Never throws. */
export function noteUnattendedOnce(run: object, emit: (event: { type: 'notice'; level: 'warn'; tpl: string; values: Record<string, never> }) => void): void {
  if (noted.has(run)) return
  noted.add(run)
  try {
    emit({ type: 'notice', level: 'warn', tpl: 'notice.unattended_skipped', values: {} })
  } catch {
    /* a notice never breaks a run */
  }
}
