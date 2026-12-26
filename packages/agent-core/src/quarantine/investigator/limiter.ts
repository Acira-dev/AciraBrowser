// SPDX-License-Identifier: AGPL-3.0-only
// Concurrency limiter for investigator calls (21 §1.9), reworked for parallel workers (S3 / SC-13d).
//
//  - FAIR: waiters are served round-robin across KEYS (one key per run), FIFO inside a key, so one run with many workers cannot starve
//    another run, and a single noisy worker cannot push everybody else's queue wait past the budget.
//  - SCALED: the slot count may be a function (the gate sizes it to the number of workers that currently have a case in flight, with a
//    configurable cap), instead of one global 2 that serialised three parallel helpers into 15 s stalls and "ask the human" fallbacks.
//  - A waiter leaves the queue immediately when its signal aborts or its wait budget runs out.

export interface LimiterRun {
  signal: AbortSignal
  waitMs: number
  /** Fairness key (the run id). Waiters with different keys alternate. */
  key?: string
}

export interface Limiter {
  /** Runs `fn` when a slot is free. Rejects with 'aborted' or 'queue_timeout' without ever calling `fn`. */
  run<T>(fn: () => Promise<T>, opts: LimiterRun): Promise<T>
  active(): number
  queued(): number
  /** The current slot count. */
  limit(): number
  /** The slot count changed (a worker joined or left): start whatever now fits. */
  poke(): void
}

interface Entry {
  key: string
  start: () => void
  cancel: (why: string) => void
}

export function createLimiter(max: number | (() => number)): Limiter {
  let active = 0
  const queues = new Map<string, Entry[]>()
  const order: string[] = [] // keys with waiters, in rotation order
  let cursor = 0

  const limit = (): number => Math.max(1, Math.floor(typeof max === 'function' ? max() : max))
  const queued = (): number => {
    let n = 0
    for (const q of queues.values()) n += q.length
    return n
  }

  const remove = (e: Entry): void => {
    const q = queues.get(e.key)
    if (!q) return
    const i = q.indexOf(e)
    if (i >= 0) q.splice(i, 1)
    if (q.length === 0) {
      queues.delete(e.key)
      const oi = order.indexOf(e.key)
      if (oi >= 0) {
        order.splice(oi, 1)
        if (cursor > oi) cursor--
      }
    }
  }

  const next = (): Entry | undefined => {
    if (order.length === 0) return undefined
    if (cursor >= order.length) cursor = 0
    const key = order[cursor]!
    const e = queues.get(key)![0]!
    cursor = (cursor + 1) % Math.max(1, order.length) // rotate to the next key for the following slot
    return e
  }

  const pump = (): void => {
    while (active < limit()) {
      const e = next()
      if (!e) return
      e.start()
    }
  }

  return {
    active: () => active,
    queued,
    limit,
    poke: pump,
    run<T>(fn: () => Promise<T>, opts: LimiterRun): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (opts.signal.aborted) return reject(new Error('aborted'))
        let settled = false
        const entry: Entry = {
          key: opts.key ?? '_',
          start: () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            opts.signal.removeEventListener('abort', onAbort)
            remove(entry)
            active++
            fn().then(resolve, reject).finally(() => {
              active--
              pump()
            })
          },
          cancel: (why: string) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            opts.signal.removeEventListener('abort', onAbort)
            remove(entry)
            reject(new Error(why))
          },
        }
        const onAbort = (): void => entry.cancel('aborted')
        const timer = setTimeout(() => entry.cancel('queue_timeout'), opts.waitMs)
        opts.signal.addEventListener('abort', onAbort, { once: true })
        let q = queues.get(entry.key)
        if (!q) {
          q = []
          queues.set(entry.key, q)
          order.push(entry.key)
        }
        q.push(entry)
        pump()
      })
    },
  }
}
