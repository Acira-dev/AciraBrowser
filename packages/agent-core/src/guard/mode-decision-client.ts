// SPDX-License-Identifier: AGPL-3.0-only
// WIRE1 / WIRE2: the decision client the runtime holds when `guard.endpoint` is configured. One object, three behaviours chosen per call by `guard.mode`:
//   off      the local client (today's pure functions), nothing is sent;
//   shadow   the LOCAL answer rules; the server is asked in the background and the two answers are only compared (guard-shadow.jsonl, typed fields only);
//   enforce  the SERVER's answer rules for every method the table (guard/method-table.ts) marks as moved; `not_moved_yet` = the local answer; a server that cannot answer = the caller's fail-closed
//            value (the call-site wrapper of calls.ts) or, for the question model, "ask the person".
// Methods that have not moved are the local client's, always. Built from the same table as the remote client: a new interface method is one row there, nothing here.
// The dispatcher AND the quarantine gate hold THIS client (compose.ts), so every decision of a task reaches the server in enforce mode. Results of a call are returned as they are: nothing is added
// to or removed from them here (a fail-closed marker the wrappers put on their values stays).
import type { AnswerNote, AskInput, AskOutcome, DecisionClient, LearnOutcome } from './decision-client'
import { METHODS, METHOD_NAMES, type MethodName, type MethodRow } from './method-table'
import type { GuardMode } from './task-lifecycle'
import type { RemoteDecisionClient } from './remote-decision-client'
import type { ShadowLog } from './shadow-log'
import { type AwayRoute, awayCall } from './away-decision-client' // AWAY1
import { comparableOf } from './minimal-answer' // SRV1

export interface ModeClientDeps {
  mode: () => GuardMode
  local: DecisionClient
  remote: RemoteDecisionClient
  shadow: ShadowLog
  /** AWAY1: enforce mode only: the strict away client while the server cannot be reached (plan 4.4). Absent = as before. */
  away?: AwayRoute
}

export function createModeDecisionClient(d: ModeClientDeps): DecisionClient {
  /** The shadow comparison of one call: never waits for the network, never throws, never changes the answer. */
  const compare = async (name: MethodName, input: unknown, local: unknown): Promise<void> => {
    try {
      const r = await d.remote.raw(name, input)
      if (r.kind === 'not_moved') { d.shadow.record({ call: name, notMoved: true }); return }
      if (r.kind === 'failed') { d.shadow.record({ call: name, unavailable: r.reason }); return }
      if (name === 'ask') d.shadow.record({ call: 'ask', point: (input as AskInput).facts.point, local: local as AskOutcome, remote: r.out as AskOutcome })
      else if (name === 'answered') d.shadow.record({ call: 'answered', local: local as LearnOutcome, remote: r.out as LearnOutcome })
      else {
        const view = (METHODS[name] as MethodRow & { view?: (o: never) => unknown }).view
        d.shadow.record({ call: name, generic: true, local: view ? view(local as never) : comparableOf(name, local), remote: view ? view(r.out as never) : comparableOf(name, r.out) }) // SRV1: compared on what the server may send
      }
    } catch { d.shadow.record({ call: name, unavailable: 'error' }) }
  }

  const client: Record<string, (input?: unknown) => Promise<unknown>> = {}
  for (const name of METHOD_NAMES) {
    const row = METHODS[name] as MethodRow
    const local = (i?: unknown): Promise<unknown> => (d.local as unknown as Record<string, (x?: unknown) => Promise<unknown>>)[name]!(i)
    const remote = (i?: unknown): Promise<unknown> => (d.remote as unknown as Record<string, (x?: unknown) => Promise<unknown>>)[name]!(i)
    client[name] = async (input?: unknown): Promise<unknown> => {
      if (d.away && d.mode() === 'enforce') return awayCall(d.away, name, input, () => (row.kind === 'local' ? local(input) : remote(input))) // AWAY1: link away / no server = the away client
      if (row.kind === 'local') return local(input) // not moved: the local client, always
      const mode = d.mode()
      if (mode === 'enforce') return remote(input)
      const out = await local(input)
      if (mode === 'shadow') void compare(name, input, out) // the local answer rules; the comparison never waits for the network
      return out
    }
  }
  return client as unknown as DecisionClient
}
