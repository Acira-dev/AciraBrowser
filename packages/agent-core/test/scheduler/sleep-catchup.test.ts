// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-2: a laptop that sleeps through a schedule's time wakes with the process alive, so the 30 s tick used to fire the run hours late (a "weekdays at 08:00" digest at 15:00,
// possibly with approvals nobody expected). A launch after the due time already records it as missed with "Run now"; waking from sleep now does the same.
import { describe, expect, it } from 'vitest'
import type { Skill } from '../../src/contracts'
import { createLocalRuntime, type LocalRuntime } from '../../src/mcp/local-runtime'
import type { StartRunInput } from '../../src/mcp/ports'
import { LAUNCH_GRACE_MS, Scheduler } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const tz = fixedOffsetTz(0)
const T = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)

function rig() {
  const clock = { t: T(2026, 11, 16, 7, 0), now() { return this.t } }
  const store = memoryStore()
  const started: StartRunInput[] = []
  const rt: LocalRuntime = createLocalRuntime({ store, now: () => clock.t, onStartRun: (i) => { started.push(i); return { runId: `run_${started.length}`, chatId: `chat_${started.length}` } } })
  const sch = new Scheduler({ store, runtime: rt, clock, tz, skills: { get: (): Skill | undefined => undefined }, tickMs: 5 })
  return { clock, store, rt, sch, started }
}

const base = { title: 'Morning summary', prompt: 'Summarize my inbox', profileId: 'p-home' }

describe('waking from sleep after the due time', () => {
  it('slept through 08:00 and woke at 15:00: no run starts, it is recorded as missed (Run now), and the next occurrence is armed', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'weekdays', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 15, 0) // the computer was asleep from before 08:00
    expect(await r.sch.tick()).toBe(0)
    expect(r.started).toHaveLength(0)
    const missed = r.sch.missed()
    expect(missed).toHaveLength(1)
    expect(missed[0]).toMatchObject({ scheduleId: s.id, status: 'missed', dueAt: T(2026, 11, 16, 8, 0) })
    expect(r.rt.events.some((e) => e.type === 'schedule.missed' && (e as { scheduleId?: string }).scheduleId === s.id)).toBe(true)
    expect(r.sch.get(s.id)!.nextRunAt).toBe(T(2026, 11, 17, 8, 0))
    // "Run now" on the missed one runs it under the normal rules
    const run = await r.sch.runNow({ scheduleRunId: missed[0]!.id })
    expect(run?.status).toBe('running')
    expect(r.started).toHaveLength(1)
    expect(r.started[0]).toMatchObject({ principal: { kind: 'agent' }, attendedSchedule: s.id, posture: 'ask_first' }) // RULED 25 Dec 2026 (R1): Run now is the person's own run: it asks
  })

  it('a wake-up inside the grace window still fires (a slow tick, a short sleep)', async () => {
    const r = rig()
    r.sch.upsert({ ...base, spec: { kind: 'weekdays', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 8, 0) + LAUNCH_GRACE_MS - 1000
    expect(await r.sch.tick()).toBe(1)
    expect(r.started).toHaveLength(1)
    expect(r.sch.missed()).toHaveLength(0)
  })

  it('a one-off that was slept through is missed once and then switches itself off', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'once', date: { y: 2026, mo: 11, d: 16 }, hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 12, 0)
    expect(await r.sch.tick()).toBe(0)
    expect(r.started).toHaveLength(0)
    expect(r.sch.missed()).toHaveLength(1)
    expect(r.sch.get(s.id)!.enabled).toBe(false)
    expect(await r.sch.tick()).toBe(0) // and not again
    expect(r.sch.missed()).toHaveLength(1)
  })

  it('days asleep over several occurrences make ONE missed record, not one per day', async () => {
    const r = rig()
    r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 19, 12, 0) // three mornings missed
    await r.sch.tick()
    expect(r.sch.missed()).toHaveLength(1)
    expect(r.started).toHaveLength(0)
  })
})

describe('the words for a missed run say what happened', () => {
  it('a sleep says the computer was asleep; a launch after the due time says Acira was not open', async () => {
    const r = rig()
    r.sch.upsert({ ...base, spec: { kind: 'weekdays', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 15, 0)
    await r.sch.tick() // woke from sleep
    const s = r.sch.list()[0]!
    const slept = r.sch.historyView(s.id)[0]!
    expect(slept.status).toBe('missed')
    expect(slept.line).toBe('Missed: the computer was asleep at that time.')
    const ev = r.rt.events.filter((e) => e.type === 'schedule.missed').at(-1) as { reason?: string }
    expect(ev.reason).toBe('asleep')
    // a launch after the due time (the process was not running)
    const r2 = rig()
    const s2 = r2.sch.upsert({ ...base, spec: { kind: 'weekdays', hour: 8, minute: 0 } })
    r2.clock.t = T(2026, 11, 16, 15, 0)
    await r2.sch.reconcileOnLaunch()
    expect(r2.sch.historyView(s2.id)[0]!.line).toBe('Missed: Acira was not open at that time.')
    expect((r2.rt.events.filter((e) => e.type === 'schedule.missed').at(-1) as { reason?: string }).reason).toBe('closed')
  })
})
