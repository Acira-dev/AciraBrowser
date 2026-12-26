// SPDX-License-Identifier: AGPL-3.0-only
// "Watch from here" (Activity): the replay opens for the run; this remembers WHICH step of it the person chose so the replay can open at that step instead of the start.
// The replay view calls `takeReplayStep(runId)` once when it has its plan (the step is the ledger event's seq: `plan.steps[i].eventSeq`). Nothing runs: the replay stays inert.
const pending = new Map<string, number>()

export function rememberReplayStep(runId: string, eventSeq: number): void {
  if (runId && Number.isFinite(eventSeq) && eventSeq > 0) pending.set(runId, eventSeq)
  else pending.delete(runId)
}

/** The step the person chose for this run, once (then it is forgotten), or undefined when the replay was opened some other way. */
export function takeReplayStep(runId: string): number | undefined {
  const v = pending.get(runId)
  pending.delete(runId)
  return v
}
