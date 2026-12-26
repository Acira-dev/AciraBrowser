// SPDX-License-Identifier: AGPL-3.0-only
// A schedule that comes due while the browser has no window to work in (a Mac app left running with every window closed) is not used up on a run that cannot open a page:
// it is recorded as missed, with the reason, a notice and "Run now".

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAciraCore, createStore, type AciraCore, type AgentStore } from '../../src'
import type { Skill } from '../../src/contracts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { Scheduler } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'
import { FakeHost, makeTools, World } from '../runtime/helpers'
import { fireByClock } from './fire'

const tz = fixedOffsetTz(0)
const T = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)

const cores: AciraCore[] = []
const stores: AgentStore[] = []
const dirs: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const c of cores.splice(0)) await c.dispose()
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('a due schedule with no window', () => {
  it('starts nothing, is recorded as missed with the reason, and says so; with a window again "Run now" runs it', async () => {
    const clock = { t: T(2026, 11, 16, 7, 0), now() { return this.t } }
    const store = memoryStore()
    let started = 0
    let windows = false
    const rt = createLocalRuntime({ store, now: () => clock.t, onStartRun: () => ({ runId: `run_${++started}`, chatId: 'chat_1' }) })
    const sch = new Scheduler({ store, runtime: rt, clock, tz, skills: { get: (): Skill | undefined => undefined }, tickMs: 5, canOpenPages: () => windows })
    const s = sch.upsert({ title: 'Morning summary', prompt: 'Summarize my inbox', profileId: 'p-home', spec: { kind: 'once', date: { y: 2026, mo: 11, d: 16 }, hour: 8, minute: 0 } })
    clock.t = T(2026, 11, 16, 8, 0)
    expect(await sch.tick()).toBe(0)
    expect(started).toBe(0)
    expect(sch.history(s.id)[0]).toMatchObject({ status: 'missed', note: 'no_window' })
    expect(sch.historyView(s.id)[0]!.line).toMatch(/window/)
    expect(rt.events.find((e) => e.type === 'schedule.missed')).toMatchObject({ scheduleId: s.id, reason: 'no_window' })
    windows = true
    const again = await sch.runNow({ scheduleRunId: sch.missed()[0]!.id })
    expect(again?.status).toBe('running')
    expect(started).toBe(1)
  })

  it('the app wires it to the browser: a host that says it has no window gets the run recorded as missed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acira-nowin-'))
    dirs.push(dir)
    const store = createStore({ dir })
    stores.push(store)
    const host = Object.assign(new FakeHost(), { hasUsableWindow: () => false })
    const core = createAciraCore({ host, store, secrets: { available: () => true, encrypt: (s) => `enc:${s}`, decrypt: (s) => s.slice(4) }, emit: () => undefined, emitChunk: () => undefined, browserTools: makeTools(new World(host)), mcpPorts: [0] })
    cores.push(core)
    const panel = { via: 'panel', senderIsPanel: true } as never
    const saved = (await core.invoke('schedules.upsert', { schedule: { title: 'Daily', prompt: 'Summarize my inbox', profileId: 'prof-a', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0' } }, panel)) as { ok: boolean; schedule?: { id: string } }
    expect(saved.ok).toBe(true)
    // RULED 25 Dec 2026 (review round, finding 5): a press that cannot start now is answered where it was made and leaves no record; the missed run below is the clock's own
    expect(await core.invoke('schedules.upsert', { runNow: saved.schedule!.id }, panel)).toMatchObject({ ok: false, code: 'could_not_start', why: 'no_window' })
    expect((await core.invoke('schedules.list', { history: { scheduleId: saved.schedule!.id } }, panel)) as { history: unknown[] }).toMatchObject({ history: [] })
    await fireByClock(core.platform.scheduler, saved.schedule!.id)
    const history = (await core.invoke('schedules.list', { history: { scheduleId: saved.schedule!.id } }, panel)) as { history: Array<{ status: string; line: string }> }
    expect(history.history[0]).toMatchObject({ status: 'missed' })
    expect(history.history[0]!.line).toMatch(/window/)
  })
})
