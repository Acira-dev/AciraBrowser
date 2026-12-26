// SPDX-License-Identifier: AGPL-3.0-only
// R101 NETRECOVER: the pause that follows a crash of Chromium's Network Service. From the moment the shell reports the restart until it has PROVEN that the safety layer's interception still sees requests,
// no tool call of any run starts (the dispatcher waits here at its door and again right before the synchronous start of a call that waited on a question), no approval is consumed and nothing held is released.
// It is the same shape as the browser-prompt pause (takeover.ts waitPromptPause): a call WAITS and then goes on from the exact step; Stop (the call's or the run's signal) ends the wait at once.
// It is not a run state: the person sees nothing while it lasts (a few seconds); the run's own state, budget and queue are untouched.

export class NetworkHold {
  private on = false
  private readonly waiters = new Set<() => void>()
  /** Counts restarts: a call that started under one value and finishes under another was in flight when the service went away. */
  epoch = 0

  /** A restart was reported: hold (again, when the restart is a second one). */
  begin(): void {
    this.on = true
    this.epoch += 1
  }

  /** The proof is in, or the runs were stopped: let the waiting calls go on. */
  release(): void {
    this.on = false
    for (const wake of [...this.waiters]) wake()
  }

  held(): boolean {
    return this.on
  }

  /** R101 NETRECOVER fix 1: the last proof FAILED: the interception is known to be possibly blind. Sticky: it ends only when a later proof succeeds (never by time, never by a new run). */
  private blind = false

  setUnproven(value: boolean): void {
    this.blind = value
  }

  unproven(): boolean {
    return this.blind
  }

  /** Resolves when the hold ends, or at once when a signal aborts (Stop). Never rejects. */
  wait(signals: ReadonlyArray<AbortSignal | undefined>): Promise<void> {
    if (!this.on) return Promise.resolve()
    const live = signals.filter((s): s is AbortSignal => Boolean(s))
    if (live.some((s) => s.aborted)) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = (): void => {
        this.waiters.delete(done)
        for (const s of live) s.removeEventListener('abort', done)
        resolve()
      }
      this.waiters.add(done)
      for (const s of live) s.addEventListener('abort', done, { once: true })
    })
  }
}
