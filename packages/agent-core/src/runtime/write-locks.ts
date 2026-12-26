// SPDX-License-Identifier: AGPL-3.0-only
// Per-(profileId, eTLD+1) write lock (plan F17, 21 2.8): two workers writing to the same site in the same profile
// serialize; the same site in different profiles, or different sites, run in parallel. FIFO, abortable.

export class LockAbortedError extends Error {
  constructor() {
    super('Stopped while waiting for the site lock')
    this.name = 'LockAbortedError'
  }
}

export interface LockHandle {
  release(): void
  /** True when this acquisition had to wait for another holder. */
  waited: boolean
}

interface Waiter {
  resolve(handle: LockHandle): void
  reject(error: unknown): void
  signal?: AbortSignal
  onAbort?: () => void
}

interface KeyState {
  held: boolean
  waiters: Waiter[]
}

export function lockKey(profileId: string, site: string): string {
  return `${profileId}|${site}`
}

export class WriteLocks {
  private readonly keys = new Map<string, KeyState>()

  acquire(key: string, signal?: AbortSignal): Promise<LockHandle> {
    if (signal?.aborted) return Promise.reject(new LockAbortedError())
    let state = this.keys.get(key)
    if (!state) {
      state = { held: false, waiters: [] }
      this.keys.set(key, state)
    }
    if (!state.held) {
      state.held = true
      return Promise.resolve(this.handle(key, state, false))
    }
    const st = state
    return new Promise<LockHandle>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal }
      if (signal) {
        waiter.onAbort = () => {
          const i = st.waiters.indexOf(waiter)
          if (i >= 0) st.waiters.splice(i, 1)
          reject(new LockAbortedError())
        }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      st.waiters.push(waiter)
    })
  }

  private handle(key: string, state: KeyState, waited: boolean): LockHandle {
    let released = false
    return {
      waited,
      release: () => {
        if (released) return
        released = true
        const next = state.waiters.shift()
        if (next) {
          if (next.signal && next.onAbort) next.signal.removeEventListener('abort', next.onAbort)
          next.resolve(this.handle(key, state, true))
          return
        }
        state.held = false
        if (this.keys.get(key) === state) this.keys.delete(key)
      },
    }
  }

  /** Keys currently held (tests, diagnostics). */
  heldKeys(): string[] {
    return [...this.keys.entries()].filter(([, s]) => s.held).map(([k]) => k)
  }

  waiting(key: string): number {
    return this.keys.get(key)?.waiters.length ?? 0
  }
}
