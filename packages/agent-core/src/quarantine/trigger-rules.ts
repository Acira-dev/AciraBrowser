// SPDX-License-Identifier: AGPL-3.0-only
// CUT8 (item 4): what a cut bundle carries INSTEAD of quarantine/trigger-rules.ts (scripts/guard-cut.mjs CUT_SWAPS). No trigger rule: the STRICT stand-in, used only when the server gave
// no (verified) answer. A case opens for every step the full rules could ever open one on: every write step (the full rules never open one on a read step), with the two triggers that
// keep every card (the same pair as guard/calls.ts TRIGGERS_FAIL: an unknown action and a request mismatch). Never fewer cases than the full rules.
import type { Trigger } from '../contracts'
import type { TriggerRecord } from './case-record'

export function decideTriggers(r: TriggerRecord): Trigger[] {
  return r.effect === 'read' ? [] : ['unknown_action', 'request_mismatch']
}
