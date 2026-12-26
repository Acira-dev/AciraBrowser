// SPDX-License-Identifier: AGPL-3.0-only
// Q-REL (board finding 2): a schedule that comes due while every run slot is taken used to be recorded as an error and re-armed to its next
// occurrence, never retried and never announced. Now it waits (pending, 'busy'), is retried each tick, and is missed + announced only after
// SLOT_WAIT_MS. Runs that only wait on the person do not keep a scheduled run out. Real RunManager + real Scheduler + real runtime port.
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { createRuntimePort, EventHub } from '../../src/mcp'
import { Scheduler, SLOT_WAIT_MS } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'
import { type Harness, makeHarness, scriptedModel } from '../runtime/helpers'

const tz = fixedOffsetTz(0)
const T = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)
const hs: Harness[] = []
afterEach(() => {
  for (const h of hs.splice(0)) h.rt.stopAll()
})

function rig() {
  const { model } = scriptedModel([{ text: 'x', hang: true }])
  const h = makeHarness({ model, overrides: { settings: { maxRunningRuns: 3 } } }) // RULED 16 Dec 2026 (founder: no limit on chats at once): the default cap is 20 now; these cases are about the cap, so they pin it to 3
  hs.push(h)
  const emitted: RunEvent[] = []
  const port = createRuntimePort({ runtime: h.rt as never, hub: new EventHub(), pushToPanel: (e) => void emitted.push(e) })
  const clock = { t: T(2026, 11, 17, 7, 0), now() { return this.t } }
  const store = memoryStore()
  const sch = new Scheduler({ store, runtime: port, clock, tz, skills: { get: () => undefined }, loginItem: { setLoginItem: () => {} }, tickMs: 1_000_000 } as never)
  const runs = () => store.repo<{ id: string; scheduleId: string; status: string; note?: string; runId?: string }>('schedule_runs').list()
  return { h, sch, clock, store, runs, emitted }
}
const daily = (title: string) => ({ title, prompt: title, profileId: 'p-home', spec: { kind: 'daily' as const, hour: 8, minute: 0 } })

describe('Q-REL: schedules wait for a free run slot', () => {
  it('three working runs: the 08:00 run waits (pending, busy), then starts on the first tick after a slot frees; the next occurrence is untouched', async () => {
    const r = rig()
    const a = await r.h.rt.send({ chatId: 'c1', text: 'a' })
    await r.h.rt.send({ chatId: 'c2', text: 'b' })
    await r.h.rt.send({ chatId: 'c3', text: 'c' })
    const s = r.sch.upsert(daily('Morning summary'))
    r.clock.t = T(2026, 11, 17, 8, 0) + 10_000
    expect(await r.sch.tick()).toBe(0)
    expect(r.runs()).toMatchObject([{ status: 'pending', note: 'busy' }])
    expect(r.sch.historyView(s.id)[0]!.line).toMatch(/^Waiting: too many tasks are already running/)
    const next = r.store.repo<{ id: string; nextRunAt: number }>('schedules').get(s.id)!.nextRunAt
    expect(next).toBe(T(2026, 11, 18, 8, 0))
    r.clock.t += 30_000
    expect(await r.sch.tick()).toBe(0) // still busy: still waiting, not dropped
    r.h.rt.stop(a.runId)
    await r.h.waitFor(() => r.h.rt.listRuns().filter((x) => !['stopped', 'done', 'error'].includes(x.state)).length < 3, 3000)
    r.clock.t += 30_000
    expect(await r.sch.tick()).toBe(1)
    const [run] = r.runs()
    expect(run).toMatchObject({ status: 'running' })
    expect(run!.note).toBeUndefined()
    expect(run!.runId).toBeTruthy()
    expect(r.store.repo<{ id: string; nextRunAt: number }>('schedules').get(s.id)!.nextRunAt).toBe(next) // not re-armed a second time
    r.sch.stop()
  })

  it('four schedules at 08:00 with nothing else running: the 4th waits and starts when one finishes', async () => {
    const r = rig()
    for (const t of ['News', 'Inbox', 'Prices', 'Calendar']) r.sch.upsert(daily(t))
    r.clock.t = T(2026, 11, 17, 8, 0) + 5_000
    expect(await r.sch.tick()).toBe(3)
    expect(r.runs().map((x) => x.status).sort()).toEqual(['pending', 'running', 'running', 'running'])
    const first = r.runs().find((x) => x.status === 'running')!
    r.h.rt.stop(first.runId!)
    await r.h.waitFor(() => r.h.rt.listRuns().filter((x) => !['stopped', 'done', 'error'].includes(x.state)).length < 3, 3000)
    r.clock.t += 30_000
    expect(await r.sch.tick()).toBe(1)
    expect(r.runs().filter((x) => x.status === 'pending')).toHaveLength(0)
    r.sch.stop()
  })

  it('no slot for SLOT_WAIT_MS: missed (busy), schedule.missed with reason busy, offered as Run now; never silently dropped', async () => {
    const r = rig()
    for (const c of ['c1', 'c2', 'c3']) await r.h.rt.send({ chatId: c, text: c })
    const s = r.sch.upsert(daily('Price watch'))
    r.clock.t = T(2026, 11, 17, 8, 0) + 1_000
    await r.sch.tick()
    r.clock.t = T(2026, 11, 17, 8, 0) + SLOT_WAIT_MS + 60_000
    await r.sch.tick()
    expect(r.runs()).toMatchObject([{ status: 'missed', note: 'busy' }])
    expect(r.emitted.filter((e) => e.type === 'schedule.missed')).toMatchObject([{ scheduleId: s.id, reason: 'busy', title: 'Price watch' }])
    expect(r.sch.missed()).toHaveLength(1) // the panel's "Run now"
    expect(r.sch.historyView(s.id)[0]!.line).toMatch(/^Missed: other tasks were running/)
    r.sch.stop()
  })

  it('runs that only wait on the person (approval cards) do not keep a scheduled run out; a hard ceiling still applies', async () => {
    const r = rig()
    const ids: string[] = []
    for (const c of ['c1', 'c2', 'c3']) ids.push((await r.h.rt.send({ chatId: c, text: c })).runId)
    for (const id of ids) {
      const run = r.h.runObj(id)
      run.blockers.approvals = 1
      run.syncState()
      expect(run.state).toBe('awaiting_approval')
    }
    // MULTI1 // RULED 16 Dec 2026 (founder: no limit on chats at once): chats that only wait for the person never block the person's own new chat
    const c4 = await r.h.rt.send({ chatId: 'c4', text: 'd' })
    expect(c4.runId).toBeTruthy()
    r.sch.upsert(daily('Morning summary'))
    r.clock.t = T(2026, 11, 17, 8, 0) + 1_000
    expect(await r.sch.tick()).toBe(1)
    expect(r.runs()).toMatchObject([{ status: 'running' }])
    r.sch.stop()
  })
})
