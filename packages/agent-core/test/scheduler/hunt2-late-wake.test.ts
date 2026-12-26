// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (19 Dec 2026), area review, O1 (RULED by the team for the founder's automation goal; it replaces the SEC-REAL-2 rule for short sleeps): a schedule that came due while
// the computer slept runs on waking when it is late by no more than one period and no more than 2 hours, and its history says it ran late. Older misses stay "missed" with Run now; a launch after
// the due time (Acira closed) is unchanged.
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

const DAY = 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0'

describe('O1: a short sleep through the due time runs on waking, and says so', () => {
  it('a daily 08:00 task woken at 09:30 runs (90 minutes late), once, with "ran late" in its history', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, rrule: DAY } as never)
    r.clock.t = T(2026, 11, 16, 9, 30)
    expect(await r.sch.tick()).toBe(1)
    expect(r.started).toHaveLength(1)
    expect(r.sch.missed()).toHaveLength(0)
    const h = r.sch.historyView(s.id)[0]!
    expect(h.status).toBe('running')
    expect(h.line).toBe('Running now. It ran late: the computer was asleep at its time.')
    expect(await r.sch.tick()).toBe(0) // not again
    expect(r.started).toHaveLength(1)
    expect(r.sch.get(s.id)!.nextRunAt).toBe(T(2026, 11, 17, 8, 0))
  })
  it('an hourly task late by more than its hour is missed (one period is the bound)', async () => {
    const r = rig()
    r.sch.upsert({ ...base, rrule: 'FREQ=HOURLY;INTERVAL=1;BYMINUTE=0' } as never)
    r.clock.t = T(2026, 11, 16, 9, 5) // due 08:00, woken 09:05: 65 minutes, more than its hour
    await r.sch.tick()
    expect(r.started).toHaveLength(0)
    expect(r.sch.missed()).toHaveLength(1)
  })
  it('what must not change: more than 2 hours late is missed with Run now (the computer was asleep)', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, rrule: DAY } as never)
    r.clock.t = T(2026, 11, 16, 10, 1)
    await r.sch.tick()
    expect(r.started).toHaveLength(0)
    expect(r.sch.historyView(s.id)[0]!.line).toBe('Missed: the computer was asleep at that time.')
  })
  it('what must not change: Acira closed at the due time and opened 30 minutes later is still a missed run (only a wake-up runs late)', async () => {
    const r = rig()
    r.sch.upsert({ ...base, rrule: DAY } as never)
    r.clock.t = T(2026, 11, 16, 8, 30)
    await r.sch.reconcileOnLaunch()
    expect(r.sch.missed()).toHaveLength(1)
    expect(r.started).toHaveLength(0)
  })
  it('a one-off slept through by under 2 hours runs late, then is off', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'once', date: { y: 2026, mo: 11, d: 16 }, hour: 8, minute: 0 } } as never)
    r.clock.t = T(2026, 11, 16, 9, 0)
    expect(await r.sch.tick()).toBe(1)
    expect(r.sch.get(s.id)!.enabled).toBe(false)
  })
})
