// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (19 Dec 2026), area review, U12 (raised by review: "if a scheduled start is refused for lack of a grant, telling the person and trying again later is the scheduler's part").
// A scheduled start that Acira's safety server refused (it can't be reached, it isn't ready, the person is signed out, the plan's tasks are used up) was logged and recorded as "Ended with an error."
// with no reason, no retry and nothing shown. Now: a refusal that passes by itself (away / not ready) waits and is retried every tick like a run waiting for a free slot, up to SLOT_WAIT_MS, then is a
// missed run with Run now; any other refusal is a missed run at once with its own plain sentence. What must not change: nothing ever starts behind a refusal; a slot wait is unchanged.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from '../../src'
import { GuardTaskRefused } from '../../src/guard/task-lifecycle'
import { Scheduler, SLOT_WAIT_MS } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function rig(refuse: () => Error | undefined) {
  const dir = mkdtempSync(join(tmpdir(), 'hunt2-u12-'))
  dirs.push(dir)
  const store = createStore({ dir })
  const clock = { t: Date.UTC(2026, 11, 19, 7, 59), now() { return this.t } }
  const events: Array<{ type: string; reason?: string }> = []
  let n = 0
  const runtime = {
    startRun: vi.fn(async () => { const e = refuse(); if (e) throw e; n++; return { runId: `run_${n}`, chatId: `chat_${n}` } }),
    emit: (e: { type: string; reason?: string }) => void events.push(e),
    onEvent: () => () => undefined,
    chatIdOf: () => 'chat_1',
    startExternalRun: vi.fn(),
  }
  const s = new Scheduler({ store, runtime: runtime as never, clock, tz: fixedOffsetTz(0) })
  return { s, clock, runtime, events }
}
const DAILY = { title: 'Morning posts', prompt: 'Find new Reddit posts about agent browsers', profileId: 'p', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0' } as never

describe('U12: a scheduled start the safety server refused', () => {
  it('away: it waits and starts on a later tick once the server is back, and its history said so meanwhile', async () => {
    let away = true
    const r = rig(() => (away ? new GuardTaskRefused('away_limit') : undefined))
    const sched = r.s.upsert(DAILY)
    r.clock.t = Date.UTC(2026, 11, 19, 8, 0, 10)
    await r.s.tick()
    expect(r.s.historyView(sched.id)[0]!.line).toMatch(/safety server can.t be reached/)
    expect(r.s.missed()).toHaveLength(0)
    away = false
    r.clock.t += 60_000
    expect(await r.s.tick()).toBe(1)
    expect(r.s.historyView(sched.id)[0]!.status).toBe('running')
  })
  it('away for longer than the wait: a missed run with Run now and the reason', async () => {
    const r = rig(() => new GuardTaskRefused('away_limit'))
    const sched = r.s.upsert(DAILY)
    r.clock.t = Date.UTC(2026, 11, 19, 8, 0, 10)
    await r.s.tick()
    r.clock.t += SLOT_WAIT_MS + 60_000
    await r.s.tick()
    expect(r.s.missed()).toHaveLength(1)
    expect(r.events.some((e) => e.type === 'schedule.missed' && e.reason === 'away')).toBe(true)
    expect(r.s.historyView(sched.id)[0]!.line).toMatch(/^Missed: Acira's safety server could not be reached/)
  })
  it('signed out: a missed run at once, with the refusal in plain words (never "Ended with an error.")', async () => {
    const r = rig(() => new GuardTaskRefused('signin_required'))
    const sched = r.s.upsert(DAILY)
    r.clock.t = Date.UTC(2026, 11, 19, 8, 0, 10)
    await r.s.tick()
    expect(r.s.missed()).toHaveLength(1)
    expect(r.events.some((e) => e.type === 'schedule.missed' && e.reason === 'refused')).toBe(true)
    const line = r.s.historyView(sched.id)[0]!.line
    expect(line.startsWith('Not started: ')).toBe(true)
    expect(line).not.toContain('Ended with an error')
  })
  it('what must not change: a start that fails for any other reason is still an error', async () => {
    const r = rig(() => new Error('boom'))
    const sched = r.s.upsert(DAILY)
    r.clock.t = Date.UTC(2026, 11, 19, 8, 0, 10)
    await r.s.tick()
    expect(r.s.historyView(sched.id)[0]!.line).toBe('Ended with an error.')
    expect(r.s.missed()).toHaveLength(0)
  })
})
