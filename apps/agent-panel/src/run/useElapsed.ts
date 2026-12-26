// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react'
import { isBlockedOnPerson, isTerminal, waitedMs, workedMs, type RunView } from '../state/runs'
import { formatDuration } from './format'

/** SMOOTH 8: ONE clock for every ticking display (the header's "Working · 0:11" and the live line's "0:10" ran on two timers about a second apart). All subscribers get the same `now` on the same tick. */
const subs = new Set<(n: number) => void>()
let shared: ReturnType<typeof setInterval> | undefined
let sharedNow = 0
function subscribeTick(fn: (n: number) => void): () => void {
  subs.add(fn)
  if (shared === undefined) shared = setInterval(() => { sharedNow = Date.now(); subs.forEach(f => f(sharedNow)) }, 1000)
  return () => { subs.delete(fn); if (subs.size === 0 && shared !== undefined) { clearInterval(shared); shared = undefined } }
}
/** The current time, ticking once a second on the shared tick while `ticking`; a value taken within the last second is reused so two displays mounted together agree. */
export function useTickNow(ticking: boolean): number {
  const [now, setNow] = useState(() => (shared !== undefined && Date.now() - sharedNow < 1000 ? sharedNow : Date.now()))
  useEffect(() => {
    if (!ticking) { setNow(Date.now()); return }
    setNow(shared !== undefined && Date.now() - sharedNow < 1000 ? sharedNow : Date.now())
    return subscribeTick(setNow)
  }, [ticking])
  return now
}

/** m:ss since `startedAt`, ticking once a second while `live`; frozen at `endedAt` otherwise. */
export function useElapsed(startedAt: number | undefined, live: boolean, endedAt?: number): string {
  const now = useTickNow(live)
  if (startedAt === undefined) return '0:00'
  return formatDuration((live ? now : endedAt ?? now) - startedAt)
}

export interface RunClock {
  /** Working time, m:ss: every wait for the person is left out (THR-2). Frozen while the run waits and after it ends. */
  worked: string
  /** Time spent waiting for the person, m:ss ('' when there was none). */
  waited: string
  waitedMs: number
  workedMs: number
  /** The run is waiting for the person right now (the working clock is stopped). */
  waiting: boolean
}

/** Audit 99 THR-2: two clocks. The ticking clock runs only while the run is working; it stops under the plan card, an approval,
 *  an account request and a take-over, and the time spent there is counted separately. */
export function useRunClock(run: RunView | undefined): RunClock {
  const live = !!run && !isTerminal(run.state)
  const waiting = !!run && isBlockedOnPerson(run)
  const ticking = live && !waiting
  const now = useTickNow(ticking)
  if (!run) return { worked: '0:00', waited: '', waitedMs: 0, workedMs: 0, waiting: false }
  // while waiting `now` stops ticking, and the open wait is subtracted up to that same `now`, so the working clock stays where it was
  const w = waitedMs(run, now)
  const worked = workedMs(run, now)
  return { worked: formatDuration(worked), waited: w >= 1000 ? formatDuration(w) : '', waitedMs: w, workedMs: worked, waiting }
}
