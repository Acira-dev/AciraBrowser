// SPDX-License-Identifier: AGPL-3.0-only
// FIX8, RULED 10 Dec 2026 by the team: which runs are waiting for the PERSON right now (a question card is open, the pause offer is on screen, `personWait`). Nothing else counts: not the model, not a page, not a tool.
// The task lifecycle keeps a task that is waiting for its owner alive with a light signed keep-alive (it renews the permit's lifetime on both sides); a run that is not in this list gets none, so a stuck or abandoned run
// still expires. A count per run (several cards, or a card and an offer, can be open together); `begin` returns the one function that ends that wait.
import { currentTask } from './task-context'

const waiting = new Map<string, number>()

/** The run is waiting for the person from now on; call the result when the wait is over (once; a second call does nothing). */
export function beginPersonWait(runId: string): () => void {
  waiting.set(runId, (waiting.get(runId) ?? 0) + 1)
  let done = false
  return () => {
    if (done) return
    done = true
    const n = (waiting.get(runId) ?? 1) - 1
    if (n <= 0) waiting.delete(runId)
    else waiting.set(runId, n)
  }
}

/** Is this run waiting for the person right now? */
export function isPersonWaiting(runId: string): boolean {
  return (waiting.get(runId) ?? 0) > 0
}

/** `personWait` of the task the caller runs in (no task context = nothing to register). */
export function beginPersonWaitHere(): () => void {
  const id = currentTask()
  return id ? beginPersonWait(id) : () => undefined
}
