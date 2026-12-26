// SPDX-License-Identifier: AGPL-3.0-only
// PERF3 (RULED 10 Dec 2026 by the team): identical records of ONE task that are pending at the same time share ONE call. The sharing itself is PERF1's (guard/remote-decision-client.ts: the `pending`
// map of the task's reuse cache; the later records wait for the first one's VERIFIED answer), under exactly PERF1's conditions (guard/reuse-scope.ts page-request scope, the task's live permit, the same
// site set / clearance / tables epoch, the server's reuse mark on a verified answer). What this file adds is the waiter's side:
//   - a waiter never outlives its OWN deadline: its caller (guardCall, guard/call.ts) has already given its fail-closed answer when the deadline passed; the waiter then starts NOTHING (before: it woke up
//     when the first call ended and sent a call of its own that nobody was waiting for, and that call was a counted decision);
//   - the first call failed, or came back without the mark, or its answer was not kept (not verified, another permit, another context): the waiter is NOT answered from it. Each waiter makes its own call and
//     gets that call's answer or its own strict failure, never a looser one.
import { callerGone } from './call'

/** What a waiter finds when its own caller is gone: it must not make a call of its own. */
export const GONE = Symbol('inflight_waiter_gone')

/**
 * Wait for the identical record's call that is in flight. Returns what `read` finds afterwards (the kept, verified, marked answer; undefined = nothing was kept: the caller makes its own call), or `GONE`
 * when the waiter's own deadline has passed (or its caller has answered) in the meantime.
 */
export async function waitShared<A>(inflight: Promise<unknown> | undefined, read: () => A | undefined): Promise<A | typeof GONE | undefined> {
  try { await inflight } catch { /* the call's own caller sees its failure */ }
  if (callerGone()) return GONE
  return read()
}
