// SPDX-License-Identifier: AGPL-3.0-only
// WIRE5 part 1: ONLY "no server" routes a decision to the strict away client. The four reasons that mean it (`away`, `deadline`, `no_task`, `closed`) do; a server REFUSAL (revoked, no tasks left, ended,
// expired, over the ceiling, refused ...) or a malformed answer never does: it stays the wrapper's fail-closed value (or, for a stop reason, stops the run: see wire5-stop.test.ts).
// Background: after the WIRE3 merge a refusal "carried guard.away rule ids" in the cut-bundle rig. The cause was not the routing (this file proves it is exact) but the rig: its calls ran in no task context, so
// the call had no connection (`no_task`, one of the four) and the away client answered. The rig now runs in the task context, as the runtime does.
import { describe, expect, it } from 'vitest'
import type { DecisionClient } from '../../src/guard/decision-client'
import { NO_SERVER, SERVER_FAULT, awayCall } from '../../src/guard/away-decision-client'
import { RemoteFailed, type RemoteFailure } from '../../src/guard/remote-decision-client'

const ALL: RemoteFailure[] = [
  'refused', 'slow_down', 'seq_conflict', 'seq_stale', 'task_unknown', 'task_ended', 'expired', 'ceiling', 'none_left', 'too_many_running', 'device_revoked', 'late_cap', 'task_exists',
  'scope_mismatch', 'ledger_unreachable', 'not_moved_yet', 'sign_in_required', 'internal', 'off', 'deadline', 'queue_full', 'not_typed', 'closed', 'no_task', 'unsendable', 'away', 'bad_answer',
]

describe('which failures route to the away client', () => {
  it('exactly away / deadline / no_task / closed', () => {
    expect([...NO_SERVER].sort()).toEqual(['away', 'closed', 'deadline', 'no_task'])
  })

  // REVIEW (19 Dec 2026): + the server's own VERIFIED word that it cannot decide now (`internal`, `slow_down`: SERVER_FAULT), for a call a step waits for: the strict away rules, not the flat fail-closed value
  it.each(ALL)('failure "%s": the away client answers only for the four "no server" reasons and the two verified server faults', async (reason) => {
    let awayUsed = 0
    const client = { decideCase: async () => { awayUsed++; return { outcome: 'ask_user' } } } as unknown as DecisionClient
    const route = { client, active: () => false }
    let thrown: unknown
    let out: unknown
    try { out = await awayCall(route, 'decideCase', {}, async () => { throw new RemoteFailed(reason) }) } catch (e) { thrown = e }
    if (NO_SERVER.has(reason) || SERVER_FAULT.has(reason)) { expect(awayUsed).toBe(1); expect(out).toEqual({ outcome: 'ask_user' }) }
    else { expect(awayUsed).toBe(0); expect(thrown).toBeInstanceOf(RemoteFailed); expect((thrown as RemoteFailed).reason).toBe(reason) } // the wrapper turns it into its fail-closed value
  })
})
