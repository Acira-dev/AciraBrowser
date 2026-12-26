// SPDX-License-Identifier: AGPL-3.0-only
// FIX12 (RULED 10 Dec 2026 by the team, item 3): a call ABANDONED when the device went away must not act later.
//
// A call in flight when the link reports `away` (or that gets no reply in time) is decided by the away rules at once (guard/away-decision-client.ts `raceInFlight`). The call itself cannot be cancelled: the
// connection (guard/net/connection.ts `call`) has no abort, so its queue entry may still reach the server and the server may count one decision. What this file closes is what the LATE result of that call
// does on the device: the remote client reports every server answer or failure to the task lifecycle (`onAnswered` renews the task's permit and ends a run of refusals; `onFailure` can stop the run and close its
// cards). A call the away rules already decided must change nothing of that: the verdict it was given (by the away rules, or by the person's answer to their question) stands, no card opens or closes, no
// "checks are running again" line, no stop, no renewal.
//
// The scope is the call's own async context (AsyncLocalStorage, the same mechanism as the step scope in ./step-answer): `raceInFlight` runs the normal call inside it and marks it abandoned when it gives the call
// up. The lifecycle hooks of guard/wiring.ts are wrapped with `unlessAbandoned`; a call that is not abandoned reports exactly as before, and a later call (its own scope) is never affected.
import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * LIMIT1 (f): where the call is, told by the connection (guard/net/connection.ts) to the route that watches the clock: `onQueued` when the call is put in the send line (with the line's length), `onSent` when it goes on the
 * wire. The route's "silent for too long" clock (guard/away-decision-client.ts raceInFlight) is the WIRE's clock: it starts at `onSent`; the wait in the line has its own, longer bound and its own code (queue_wait).
 * Counts and times only.
 */
export interface CallScope { abandoned: boolean; onQueued?: (queueLength: number) => void; onSent?: () => void }
const store = new AsyncLocalStorage<CallScope>()

/** Run one normal-path call inside its own scope (the away route marks the scope abandoned when it decides the call by the away rules). */
export function inCallScope<T>(scope: CallScope, fn: () => T): T { return store.run(scope, fn) }

/** LIMIT1 (f): the scope of the call that is running now (undefined outside a watched call). */
export function currentCallScope(): CallScope | undefined { return store.getStore() }

/** True while running inside the continuation of a call the away route gave up. */
export function abandonedCall(): boolean { return store.getStore()?.abandoned === true }

/** A lifecycle hook that does nothing for the late result of an abandoned call (and exactly what it did before for every other call). */
export function unlessAbandoned<A extends unknown[]>(hook: (...a: A) => void): (...a: A) => void {
  return (...a: A): void => { if (!abandonedCall()) hook(...a) }
}
