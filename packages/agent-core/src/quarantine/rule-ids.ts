// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B (c): the NAMES the device uses for quarantine outcomes it builds itself (the engine's "could not resolve" C1, the person's "Allow once anyway", Stop), the two shipped allow ids a trial may
// keep (an id list, no condition) and the probation rule names the shell's sentinel shows. Constants only, no rule row and no decision: moved out of quarantine/default-rules.ts (which re-exports
// them unchanged) so a cut build carries no byte of Acira's rule rows.

import { QC } from './q-codes' // SRV3 item B: the engine's own `could not check` answers with the public code
export const C1_RULE_ID: string = QC.notChecked
export const USER_ALLOW_ONCE_RULE_ID = 'ONCE'
export const STOP_RULE_ID = 'STOP'

/** The only shipped allow rules a quarantine TRIAL may use: its decision rests on what the click did, so the pre-click investigator allows (A1-A4, A6, V1) stay out. */
export const TRIAL_DEFAULT_ALLOWS: ReadonlySet<string> = new Set(['A7', 'A8'])

/**
 * Probation after a trial decision (the sentinel in the shell enforces them; probation.ts is the pure decision function):
 * P1 requests inside the released envelope pass; P2 a new destination site, or an unsafe request to an endpoint outside the envelope, is held and
 * re-quarantined; P3 after a block, requests matching the blocked envelope are dropped automatically for the rest of the run.
 */
export const PROBATION_RULES: ReadonlyArray<{ id: 'P1' | 'P2' | 'P3'; tpl: string }> = [
  { id: 'P1', tpl: 'p1.released_envelope' },
  { id: 'P2', tpl: 'p2.new_destination' },
  { id: 'P3', tpl: 'p3.blocked_envelope' },
]
