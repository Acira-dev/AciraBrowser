// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), O2 (decided by the team, 17 Dec). A schedule is armed from the clock at the time it fires. When the clock was wrong then (far ahead) and is corrected later, the next due
// time stayed far ahead: a daily task skipped every day until that date. A tick now re-arms a schedule from now when its stored due time is more than one period beyond the next occurrence after now
// (later than the occurrence after that one). A small correction (a minute back) never fires the same occurrence twice.
import { describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import type { StartRunInput } from '../../src/mcp/ports'
import { Scheduler } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const tz = fixedOffsetTz(0)
const T = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)

function rig(now: number) {
  const clock = { t: now, now() { return this.t } }
  const store = memoryStore()
  const started: StartRunInput[] = []
  const rt = createLocalRuntime({ store, now: () => clock.t, onStartRun: (i) => { started.push(i); return { runId: `run_${started.length}`, chatId: `chat_${started.length}` } } })
  const sch = new Scheduler({ store, runtime: rt, clock, tz, tickMs: 5 })
  return { clock, store, sch, started }
}

describe('O2: a schedule armed while the clock was far ahead', () => {
  it('daily: once the clock is corrected, the next due time is tomorrow\'s again, and it runs then', async () => {
    const r = rig(T(2027, 0, 10, 7, 0)) // the clock is a month ahead
    const s = r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.clock.t = T(2027, 0, 10, 8, 0)
    await r.sch.tick()
    expect(r.started).toHaveLength(1)
    expect(r.store.repo<any>('schedules').get(s.id).nextRunAt).toBe(T(2027, 0, 11, 8, 0))
    r.clock.t = T(2026, 11, 16, 7, 0) // corrected
    await r.sch.tick()
    expect(r.store.repo<any>('schedules').get(s.id).nextRunAt).toBe(T(2026, 11, 16, 8, 0))
    expect(r.started).toHaveLength(1) // re-armed, not fired
    ;(r.sch as unknown as { onRunEvent(e: unknown): void }).onRunEvent({ type: 'run.state', runId: 'run_1', chatId: 'chat_1', state: 'done' }) // the first run ended (an overlapping run is skipped)
    r.clock.t = T(2026, 11, 16, 8, 0)
    await r.sch.tick()
    expect(r.started).toHaveLength(2)
  })

  it('weekly: the same, by the week', async () => {
    const r = rig(T(2027, 2, 1, 7, 0))
    const s = r.sch.upsert({ title: 'W', prompt: 'Weekly task', profileId: 'p', spec: { kind: 'weekly', day: 1, hour: 9, minute: 0 } })
    const armed = r.store.repo<any>('schedules').get(s.id).nextRunAt
    r.clock.t = T(2026, 11, 16, 7, 0)
    await r.sch.tick()
    const now = r.store.repo<any>('schedules').get(s.id).nextRunAt
    expect(now).toBeLessThan(armed)
    expect(now - r.clock.t).toBeLessThanOrEqual(7 * 24 * 3_600_000)
    expect(now).toBeGreaterThan(r.clock.t)
  })

  it('guard: a correction of a minute back right after a fire never fires the same occurrence again, nor moves it', async () => {
    const r = rig(T(2026, 11, 16, 7, 0))
    const s = r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 8, 0)
    await r.sch.tick()
    r.clock.t = T(2026, 11, 16, 7, 59)
    await r.sch.tick()
    expect(r.store.repo<any>('schedules').get(s.id).nextRunAt).toBe(T(2026, 11, 17, 8, 0))
    r.clock.t = T(2026, 11, 16, 8, 1)
    await r.sch.tick()
    expect(r.started).toHaveLength(1)
  })

  it('guard: a schedule switched off, or a one-off whose date is ahead, is left alone', async () => {
    const r = rig(T(2026, 11, 16, 7, 0))
    const off = r.sch.upsert({ title: 'Off', prompt: 'x', profileId: 'p', spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.sch.setEnabled(off.id, false)
    const once = r.sch.upsert({ title: 'Once', prompt: 'y', profileId: 'p', spec: { kind: 'once', date: { y: 2027, mo: 5, d: 1 }, hour: 8, minute: 0 } })
    const before = r.store.repo<any>('schedules').get(once.id).nextRunAt
    await r.sch.tick()
    expect(r.store.repo<any>('schedules').get(once.id).nextRunAt).toBe(before)
    expect(r.store.repo<any>('schedules').get(off.id).enabled).toBe(false)
  })
})
