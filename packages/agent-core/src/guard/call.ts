// SPDX-License-Identifier: AGPL-3.0-only
// SEAM2: the ONE way a caller reaches the decision client. A client that throws, does not answer in time or answers something that is not a valid verdict
// gives the caller's FAIL-CLOSED answer (ask the person, keep the card, refuse): never an allow. Every call site of every moved group goes through `guardCall`.

import { AsyncLocalStorage } from 'node:async_hooks'
import { beginPersonWaitHere } from './person-wait'
import { noteFailClosed } from './telemetry/observer' // TELEM0
import { failReasonCode, noteFailReason } from './fail-reasons' // AWAY2
import { currentTask } from './task-context'

/** Default time a decision may take before the caller treats it as "no answer" (= ask / block). Same as the question model's (runtime/ask-gate.ts ASK_TIMEOUT_MS). */
export const DECISION_TIMEOUT_MS = 8000

// FIX3 (R3-06): the decision timeout is for the SERVER (a decision that hangs). A decision that has to wait for the PERSON (the away mode's pause offer) must not run under it: the person has no time limit and a
// caller that gave up after 8 s took a misleading locked ask while the offer went on with nobody listening. `personWait` stops the clock of the guardCall it runs in (a nested call counts) for as long as
// the wait lasts; the rest of the time is what is left. Outside a guardCall it just awaits.
interface Clock { suspend(): void; resume(): void; gone(): boolean }
const clocks = new AsyncLocalStorage<Clock>()
/** PERF3: true when the guardCall this code runs in has already given its answer (deadline passed, or finished): whatever it would still start is for nobody (guard/inflight-share.ts). Outside a guardCall: false. */
export const callerGone = (): boolean => clocks.getStore()?.gone() === true
export async function personWait<T>(wait: () => Promise<T>): Promise<T> {
  const c = clocks.getStore()
  c?.suspend()
  const over = beginPersonWaitHere() // FIX8: the task lifecycle keeps a run that waits for its owner alive (guard/person-wait.ts)
  try {
    return await wait()
  } finally {
    over()
    c?.resume()
  }
}

// FIX5 (item 4, 1f): ONE budget of guard time per step. A step's gate (`quarantine.resolve`) makes up to six sequential guarded calls, each allowed its own timeout, so a server that hangs cost the person six
// timeouts. The step opens a budget (`withStepBudget`, STEP_BUDGET_FACTOR x the decision timeout); every guardCall inside it is allowed at most what is LEFT (never more than its own timeout) and spends
// what it took (the time of a `personWait` is the person's, not the guard's, and is not spent). When nothing is left, a later call is NOT SENT and gets its fail-closed answer at once (a locked ask / refusal,
// never an allow). Outside a budget nothing changes. A budget opened inside a budget is the outer one (a step is not a longer step by being nested).
export const STEP_BUDGET_FACTOR = 3
interface StepBudget { left: number }
const budgets = new AsyncLocalStorage<StepBudget>()
export function withStepBudget<T>(totalMs: number, run: () => Promise<T>): Promise<T> {
  if (budgets.getStore()) return run()
  return budgets.run({ left: Math.max(1, totalMs) }, run)
}

/**
 * Await `promise` for at most `timeoutMs`. On a throw, a timeout or an answer `valid` rejects: `failClosed` (a value, or a function of the reason).
 * `failClosed` MUST be a verdict that asks the person or blocks; the helper itself never invents an allow.
 */
export async function guardCall<T>(
  promise: Promise<T> | (() => Promise<T>),
  timeoutMsIn: number,
  failClosed: T | ((why: 'error' | 'timeout' | 'invalid', err?: unknown) => T), // FILL1: + the error itself (a caller may read its typed, content-free reason)
  valid?: (out: T) => boolean,
): Promise<T> {
  const fail = (why: 'error' | 'timeout' | 'invalid', err?: unknown): T => { noteFailClosed(why, err); noteFailReason(currentTask(), failReasonCode(why, err)); return typeof failClosed === 'function' ? (failClosed as (w: typeof why, e?: unknown) => T)(why, err) : failClosed } // TELEM0: counted (and which typed failure), the value is unchanged
  const budget = budgets.getStore()
  if (budget && budget.left < 2) return fail('timeout') // the step's guard time is spent (under 2 ms is nothing: timers fire a millisecond early): the call is not sent
  const timeoutMs = budget ? Math.max(1, Math.min(timeoutMsIn, budget.left)) : timeoutMsIn
  const started = Date.now()
  let suspendedAt = 0
  let suspendedFor = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  let finished = false // PERF3
  try {
    let arm: ((ms: number) => void) | undefined
    let deadline = Date.now() + Math.max(1, timeoutMs)
    let waiting = 0
    const clock: Clock = {
      suspend: () => { if (waiting++ === 0) { suspendedAt = Date.now(); if (timer) clearTimeout(timer); timer = undefined; deadline = Math.max(1, deadline - Date.now()) } }, // `deadline` holds what is LEFT while the clock is stopped
      resume: () => { if (--waiting === 0) { suspendedFor += Date.now() - suspendedAt; deadline = Date.now() + deadline; arm?.(Math.max(1, deadline - Date.now())) } },
      gone: () => timedOut || finished, // PERF3
    }
    const p = typeof promise === 'function' ? clocks.run(clock, promise) : promise
    const out = await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        arm = (ms: number) => {
          if (timer) clearTimeout(timer)
          timer = setTimeout(() => {
            timedOut = true
            reject(new Error('guard.timeout'))
          }, ms)
        }
        if (waiting === 0) arm(Math.max(1, timeoutMs)) // (a thunk that already began waiting for the person before the clock was armed leaves it stopped: `resume` arms it)
      }),
    ])
    if (out === undefined || out === null || (valid && !valid(out))) return fail('invalid')
    return out
  } catch (e) {
    return fail(timedOut ? 'timeout' : 'error', e)
  } finally {
    finished = true // PERF3
    if (timer) clearTimeout(timer)
    if (budget) budget.left = Math.max(0, budget.left - Math.max(0, Date.now() - started - suspendedFor))
  }
}
