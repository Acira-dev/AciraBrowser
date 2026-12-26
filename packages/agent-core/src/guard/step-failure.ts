// SPDX-License-Identifier: AGPL-3.0-only
// FIX2 (F1): the typed reading of "the step decision could not be made". `stepVia` (guard/calls.ts) answers a failed / timed-out / invalid client as a LOCKED verdict whose only rule is `guard.unavailable`
// (`stepFail`): an Ask for an ordinary step, a Block for the floor classes. Most callers need nothing more (the step is asked or refused). The ONE caller that must tell the two apart is the re-check
// after the person approved: a re-check that failed is not a re-check that passed, so the approved step must not run on it.
import type { Verdict } from '../contracts'

/** The rule id `stepFail` stamps; kept here so the re-check and the failure value cannot drift apart (a test compares them). */
export const STEP_UNAVAILABLE_RULE = 'guard.unavailable'

/** True when this verdict is the "could not be checked" value (locked, carrying the unavailable rule). A Block that is a real rule's Block is not this. */
export function stepNotChecked(v: Pick<Verdict, 'locked' | 'ruleIds'> | undefined): boolean {
  return !v || (v.locked === true && Array.isArray(v.ruleIds) && v.ruleIds.includes(STEP_UNAVAILABLE_RULE))
}
