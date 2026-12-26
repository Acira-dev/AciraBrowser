// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), R5, plus guards of the scheduler's clock rules. One tick listed the schedules once and then started each due one in turn, each start waiting for its run to be created. A
// schedule the person deleted, switched off or edited during an earlier start was fired from the old copy, and its re-arm wrote that copy back: a deleted schedule came back and ran, a switched-off one
// was on again, an edit was lost and the old task text ran. Each schedule is now read again right before it fires.
import { describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import type { StartRunInput } from '../../src/mcp/ports'
import { LAUNCH_GRACE_MS, Scheduler } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const tz = fixedOffsetTz(0)
const T = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)
const daily8 = { kind: 'daily' as const, hour: 8, minute: 0 }

function rig() {
  const clock = { t: T(2026, 11, 16, 7, 0), now() { return this.t } }
  const store = memoryStore()
  const started: StartRunInput[] = []
  const rt = createLocalRuntime({ store, now: () => clock.t, onStartRun: (i) => { started.push(i); return { runId: `run_${started.length}`, chatId: `chat_${started.length}` } } })
  let gate: Promise<void> | undefined
  // a start that takes time (the check with Acira's safety server, the profile lookup): the first start of the tick waits on `gate`
  const slow = Object.assign(Object.create(Object.getPrototypeOf(rt)), rt, { startRun: async (i: StartRunInput) => { const g = gate; gate = undefined; if (g) await g; return rt.startRun(i) } })
  const sch = new Scheduler({ store, runtime: slow, clock, tz, tickMs: 5 })
  const hold = (): (() => void) => { let open!: () => void; gate = new Promise<void>((r) => (open = r)); return open }
  return { clock, store, sch, started, hold }
}

describe('R5: a schedule changed while another one of the same minute is starting', () => {
  it('deleted: it does not run and does not come back', async () => {
    const r = rig()
    r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: daily8 })
    const b = r.sch.upsert({ title: 'B', prompt: 'Task B', profileId: 'p', spec: daily8 })
    r.clock.t = T(2026, 11, 16, 8, 0)
    const open = r.hold()
    const ticking = r.sch.tick()
    await new Promise((x) => setTimeout(x, 5))
    r.sch.delete(b.id)
    open()
    await ticking
    expect(r.started.map((s) => s.prompt)).toEqual(['Task A'])
    expect(r.store.repo<any>('schedules').list().map((s: any) => s.title)).toEqual(['A'])
    expect(r.store.repo<any>('schedule_runs').list().filter((x: any) => x.scheduleId === b.id)).toHaveLength(0)
  })

  it('switched off: it does not run and stays off', async () => {
    const r = rig()
    r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: daily8 })
    const b = r.sch.upsert({ title: 'B', prompt: 'Task B', profileId: 'p', spec: daily8 })
    r.clock.t = T(2026, 11, 16, 8, 0)
    const open = r.hold()
    const ticking = r.sch.tick()
    await new Promise((x) => setTimeout(x, 5))
    r.sch.setEnabled(b.id, false)
    open()
    await ticking
    expect(r.started.map((s) => s.prompt)).toEqual(['Task A'])
    expect(r.store.repo<any>('schedules').get(b.id)?.enabled).toBe(false)
  })

  it('edited: the edit is kept, and the old task text does not run', async () => {
    const r = rig()
    r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: daily8 })
    const b = r.sch.upsert({ title: 'B', prompt: 'Task B', profileId: 'p', spec: daily8 })
    r.clock.t = T(2026, 11, 16, 8, 0)
    const open = r.hold()
    const ticking = r.sch.tick()
    await new Promise((x) => setTimeout(x, 5))
    r.sch.upsert({ id: b.id, title: 'B', prompt: 'Task B, edited', profileId: 'p', spec: { kind: 'daily', hour: 9, minute: 0 } })
    open()
    await ticking
    expect(r.started.map((s) => s.prompt)).toEqual(['Task A'])
    const now = r.store.repo<any>('schedules').get(b.id)
    expect(now.prompt).toBe('Task B, edited')
    expect(now.nextRunAt).toBe(T(2026, 11, 16, 9, 0))
  })

  it('control: two due schedules with nothing changed both run, once each, and both re-arm to tomorrow', async () => {
    const r = rig()
    const a = r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: daily8 })
    const b = r.sch.upsert({ title: 'B', prompt: 'Task B', profileId: 'p', spec: daily8 })
    r.clock.t = T(2026, 11, 16, 8, 0)
    const open = r.hold()
    const ticking = r.sch.tick()
    open()
    expect(await ticking).toBe(2)
    expect(r.started.map((s) => s.prompt)).toEqual(['Task A', 'Task B'])
    for (const id of [a.id, b.id]) expect(r.store.repo<any>('schedules').get(id).nextRunAt).toBe(T(2026, 11, 17, 8, 0))
    expect(await r.sch.tick()).toBe(0) // the same minute again: nothing fires twice
  })
})

describe('scheduler clocks (guards)', () => {
  // REVIEW O1 (RULED 19 Dec 2026): a sleep of up to one period / 2 h now runs late on waking (test/scheduler/hunt2-late-wake.test.ts); a longer one is still missed
  it('a tick that comes long after the due time (the computer slept over 2 hours) records it as missed and re-arms, never runs it late', async () => {
    const r = rig()
    const s = r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: daily8 })
    r.clock.t = T(2026, 11, 16, 8, 0) + 2 * 3_600_000 + LAUNCH_GRACE_MS + 60_000
    expect(await r.sch.tick()).toBe(0)
    expect(r.started).toHaveLength(0)
    expect(r.store.repo<any>('schedule_runs').list()).toMatchObject([{ status: 'missed', note: 'asleep' }])
    expect(r.store.repo<any>('schedules').get(s.id).nextRunAt).toBe(T(2026, 11, 17, 8, 0))
  })

  it('several days asleep: ONE missed record, and the next due time is the next one after now (not each skipped day)', async () => {
    const r = rig()
    const s = r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: daily8 })
    r.clock.t = T(2026, 11, 19, 12, 0)
    await r.sch.tick()
    expect(r.store.repo<any>('schedule_runs').list()).toHaveLength(1)
    expect(r.store.repo<any>('schedules').get(s.id).nextRunAt).toBe(T(2026, 11, 20, 8, 0))
    await r.sch.tick()
    expect(r.store.repo<any>('schedule_runs').list()).toHaveLength(1)
  })

  it('a tick within the grace window fires the run once; ticks that overlap (a slow start) do not fire it twice', async () => {
    const r = rig()
    r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: daily8 })
    r.clock.t = T(2026, 11, 16, 8, 2)
    const open = r.hold()
    const first = r.sch.tick()
    const second = r.sch.tick() // the interval fires again while the first tick waits
    open()
    expect([await first, await second]).toEqual([1, 0])
    expect(r.started).toHaveLength(1)
  })

  it('the clock set back after a fire: the schedule is not fired again for the same due time', async () => {
    const r = rig()
    r.sch.upsert({ title: 'A', prompt: 'Task A', profileId: 'p', spec: daily8 })
    r.clock.t = T(2026, 11, 16, 8, 0)
    await r.sch.tick()
    r.clock.t = T(2026, 11, 16, 7, 59) // the clock is corrected back a minute
    await r.sch.tick()
    r.clock.t = T(2026, 11, 16, 8, 0)
    await r.sch.tick()
    expect(r.started).toHaveLength(1)
  })
})
