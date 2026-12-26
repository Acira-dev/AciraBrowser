// SPDX-License-Identifier: AGPL-3.0-only
// FIX2 (R2): Stop reaches a task start (and end) that is waiting for Acira's server. The permit wait (probe, register, nonce, permit) and the end-of-task wait run before the run is registered / after it is
// stopped, where nothing could interrupt them: a hung server held the start for up to ~30 s and `finalize` for 10 s more, in `shadow` too. This is the small book the task lifecycle keeps:
//   - `race(runId, p)`: the wait ends AT ONCE (rejects `StartCancelled`) when `cancel(runId)` or `cancel()` (every pending start) is called, or it was called before;
//   - `isCancelled(runId)`: the proof-of-work search, the end of the task and anything else that would wait asks it;
//   - `forget(runId)`: the run is over, nothing remembers it (the set is also bounded).
export class StartCancelled extends Error {
  constructor() { super('start cancelled') }
}

const MAX_REMEMBERED = 256

export function createStartCancels() {
  const cancelled = new Set<string>()
  const waiting = new Map<string, Set<() => void>>()
  const remember = (runId: string): void => {
    cancelled.add(runId)
    if (cancelled.size > MAX_REMEMBERED) { const first = cancelled.values().next().value; if (first !== undefined) cancelled.delete(first) }
  }
  return {
    /** Stop for one run (marks it, ends its waits) or, without an id, for every start that is waiting right now. */
    cancel(runId?: string): void {
      if (runId === undefined) { for (const fns of [...waiting.values()]) for (const f of [...fns]) f(); return }
      remember(runId)
      for (const f of [...(waiting.get(runId) ?? [])]) f()
    },
    isCancelled: (runId: string): boolean => cancelled.has(runId),
    forget(runId: string): void { cancelled.delete(runId) },
    /** `p` itself keeps running (its own deadlines end it); the caller stops waiting for it. */
    race<T>(runId: string, p: Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (cancelled.has(runId)) { reject(new StartCancelled()); return }
        const set = waiting.get(runId) ?? new Set<() => void>()
        waiting.set(runId, set)
        const done = (): void => { set.delete(fire); if (set.size === 0 && waiting.get(runId) === set) waiting.delete(runId) }
        const fire = (): void => { remember(runId); done(); reject(new StartCancelled()) }
        set.add(fire)
        p.then((v) => { done(); resolve(v) }, (e) => { done(); reject(e) })
      })
    },
  }
}
