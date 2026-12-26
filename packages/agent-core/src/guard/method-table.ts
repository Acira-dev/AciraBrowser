// SPDX-License-Identifier: AGPL-3.0-only
// WIRE2: THE table of the remote path. One row per `DecisionClient` method (the compiler refuses a method without a row), and BOTH the remote client and the mode client are built from it, so a new
// interface method costs one row here (+ its record schema in record-schemas.ts and its local implementation), never a new hand-written remote method.
//   decide   a content-free record: sent as `{ m: <method>, i: <record> }` on the generic `decide` call; the caller-side wrapper in calls.ts (`via`) IS the validator of the answer and holds the
//            fail-closed value: there is no second copy of either here (see `answerIsValid`);
//   app      a content-free record that belongs to NO task (the panel's question about a site: `explain`): one app-level call, validated and decided like a decide record, never counted against a task;
//   wire     the two older calls with their own wire form (the question model, the learned-answer rule);
//   tables / permit   answered from the signed tables / the task's verified permit (they install only through `tablesVia` / `permitVia`, in guard/sync-tables.ts);
//   local    not on the server yet: the local client decides and nothing is sent (the local client throws `not_moved_yet` for these until they move).
import { answerToWire, askOutcomeFromWire, askToWire, learnFromWire } from './ask-wire'
import { DECISION_TIMEOUT_MS, guardCall } from './call'
import { REQUEST_FAIL, backtestVia, caseVia, clickEffectVia, doubtVia, egressVia, explainVia, heldDoubtVia, stepFail, triggersVia, typingTrafficVia, validRequest, validStep } from './calls'
import type { DecisionClient, RequestOutcome, RequestRecord, StepRecord, StepVerdict } from './decision-client'
import type { GuardCall } from './net/envelope'

/**
 * WIRE3: the step decision in RECORD form (the table's `via`: the record in, the verdict as the server gave it out). The product's own call site is `stepVia` (calls.ts), which also runs the device's `finish`
 * (display text back in); this is the same validator and the same fail-closed value, returning the SAME object when it accepts it, which is what `answerIsValid` needs.
 */
const stepRecordVia = (c: DecisionClient, rec: StepRecord, timeoutMs = DECISION_TIMEOUT_MS): Promise<StepVerdict> => guardCall<StepVerdict>(() => c.step(rec), timeoutMs, () => stepFail(rec) as StepVerdict, validStep)

/**
 * WIRE4: a held page request in RECORD form (the table's `via`): the same validator and fail-closed value as the product's `requestVia` (calls.ts), but it returns the SAME object when it accepts the answer
 * (`answerIsValid` needs that; `requestVia` also turns `hold` into `ask`, which is the call site's business).
 */
const requestRecordVia = (c: DecisionClient, rec: RequestRecord, timeoutMs = DECISION_TIMEOUT_MS): Promise<RequestOutcome> => guardCall<RequestOutcome>(() => c.request(rec), timeoutMs, (why) => ({ ...REQUEST_FAIL, failed: why }), validRequest)

export type MethodName = keyof DecisionClient
/** The caller-side wrapper of a moved decision (guard/calls.ts): validates the answer, gives the fail-closed value when the client throws / times out / answers garbage. */
export type Via = (c: DecisionClient, i: never, timeoutMs?: number) => Promise<unknown>

export type MethodRow =
  | { kind: 'local' }
  | { kind: 'decide'; via: Via }
  | { kind: 'app'; call: GuardCall; via: Via }
  | { kind: 'wire'; call: GuardCall; toWire: (i: never) => unknown | null; fromWire: (v: unknown) => unknown | null; failClosed: () => unknown }
  | { kind: 'tables'; view: (out: never) => unknown }
  | { kind: 'permit'; view: (out: never) => unknown }

export const METHODS = {
  ask: { kind: 'wire', call: 'decide_ask', toWire: askToWire as (i: never) => unknown, fromWire: askOutcomeFromWire, failClosed: () => ({ decision: 'ask', rule: 'unknown' }) },
  answered: { kind: 'wire', call: 'record_answer', toWire: answerToWire as (i: never) => unknown, fromWire: learnFromWire, failClosed: () => ({ learnable: false }) }, // nothing is learned while the server cannot be asked
  egress: { kind: 'decide', via: egressVia as Via },
  doubt: { kind: 'decide', via: doubtVia as Via },
  heldDoubt: { kind: 'decide', via: heldDoubtVia as Via },
  clickEffect: { kind: 'decide', via: clickEffectVia as Via },
  typingTraffic: { kind: 'decide', via: typingTrafficVia as Via },
  decideCase: { kind: 'decide', via: caseVia as Via },
  triggers: { kind: 'decide', via: triggersVia as Via },
  tables: { kind: 'tables', view: ((t: { version: string; clickEffect: unknown }) => ({ version: t.version, clickEffect: t.clickEffect })) as (out: never) => unknown },
  // WIRE3: with the person's words decided on the server the answer also carries the decided task (sites, flows, grid, task): the shadow mode compares those too
  permit: { kind: 'permit', view: ((p: { limits: unknown; sites?: unknown; flows?: unknown; grid?: unknown; task?: unknown }) => (p.task ? { limits: p.limits, sites: p.sites, flows: p.flows, grid: p.grid, task: p.task } : p.limits)) as (out: never) => unknown },
  step: { kind: 'decide', via: stepRecordVia as Via },
  request: { kind: 'decide', via: requestRecordVia as Via }, // WIRE4: a held page request is decided on the server too (no answer = it stays held and the person is asked: requestVia)
  explain: { kind: 'app', call: 'explain_site', via: explainVia as Via },
  backtest: { kind: 'decide', via: backtestVia as Via }, // FIX4 (item 4): the "make this a rule" preview; no answer = nothing replayed (BACKTEST_FAIL)
} as const satisfies Record<MethodName, MethodRow>

export const METHOD_NAMES = Object.keys(METHODS) as MethodName[]
/** the methods the generic `decide` call carries */
export const DECIDE_METHODS = METHOD_NAMES.filter((n) => (METHODS[n] as MethodRow).kind === 'decide')
/** WIRE3: the methods that belong to NO task (an app-level call with a record: the effective rules of a site): nothing is counted against a task, nothing is routed by one */
export const APP_METHODS = METHOD_NAMES.filter((n) => (METHODS[n] as MethodRow).kind === 'app')

/**
 * Is `answer` a valid answer of `method` for `input`? The caller's wrapper (calls.ts) is run over a client that "answers" it: the wrapper returns the SAME object when its validator accepts it and its
 * fail-closed value otherwise. So the validators are exactly the ones the call sites use, and a changed validator changes the remote path with it.
 */
export async function answerIsValid(row: { via: Via }, input: unknown, answer: unknown): Promise<boolean> {
  const stub = new Proxy({}, { get: () => () => Promise.resolve(answer) }) as unknown as DecisionClient
  try { return (await row.via(stub, input as never, 1000)) === answer } catch { return false }
}
