// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (19 Dec 2026), area review, U3 and U5: what the person reads about an unattended task must be true.
// U3: an hourly task whose previous run was still working at the next due time was recorded as "Missed: Acira was not open at that time." and offered in Settings as a missed run with
// Run now (Acira was open and the task was being done). Run now pressed while the task was running did the same and opened nothing.
// U5: a run that ended after its question expired with nobody there read "Finished in ..." with no word that the step was not done.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Scheduler } from '../../src/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import type { RunEvent } from '../../src/contracts'
import { createStore } from '../../src'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.setConfig({ testTimeout: 30_000 })
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'hunt2-sched-'))
  dirs.push(dir)
  const store = createStore({ dir })
  const clock = { t: Date.UTC(2026, 11, 19, 7, 59, 0), now() { return this.t } }
  const handlers: Array<(e: RunEvent) => void> = []
  const emitted: unknown[] = []
  let n = 0
  const runtime = {
    startRun: vi.fn(async () => ({ runId: `run_${++n}`, chatId: `chat_${n}` })),
    emit: (e: unknown) => void emitted.push(e),
    onEvent: (h: (e: RunEvent) => void) => (handlers.push(h), () => undefined),
    chatIdOf: (runId: string) => `chat_${runId.slice(4)}`,
    startExternalRun: vi.fn(),
  }
  const s = new Scheduler({ store, runtime: runtime as never, clock, tz: fixedOffsetTz(0), tickMs: 3_600_000 })
  const end = (runId: string, state: 'done' | 'error' = 'done') => handlers.forEach((h) => h({ type: 'run.state', runId, chatId: '', state, seq: 1, at: clock.t } as never))
  return { store, clock, runtime, s, end, emitted }
}

describe('U3: a due run while the previous run of the same task is still working', () => {
  it('is recorded with its own reason, never as "Acira was not open", and is not offered as a missed run', async () => {
    const r = rig()
    await r.s.start()
    const sched = r.s.upsert({ title: 'Hourly check', prompt: 'Check the status page', rrule: 'FREQ=HOURLY;INTERVAL=1;BYMINUTE=0', profileId: 'p' } as never)
    r.clock.t = Date.UTC(2026, 11, 19, 8, 0, 5)
    expect(await r.s.tick()).toBe(1)
    r.clock.t = Date.UTC(2026, 11, 19, 9, 0, 5) // the 08:00 run is still going
    await r.s.tick()
    const lines = r.s.historyView(sched.id).map((h) => h.line)
    expect(lines).toContain('Skipped: the run before it was still working on this task.')
    expect(lines.join(' ')).not.toContain('Acira was not open')
    expect(r.s.missed()).toHaveLength(0)
    r.s.stop()
  })
  it('Run now while the task runs answers with the running run (its chat opens); nothing is recorded', async () => {
    const r = rig()
    await r.s.start()
    const sched = r.s.upsert({ title: 'Daily', prompt: 'Summarize the news', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0', profileId: 'p' } as never)
    const first = await r.s.runNow({ scheduleId: sched.id })
    expect(first?.status).toBe('running')
    const again = await r.s.runNow({ scheduleId: sched.id })
    expect(again?.id).toBe(first?.id)
    expect(again?.runId).toBe(first?.runId)
    expect(r.runtime.startRun).toHaveBeenCalledTimes(1)
    expect(r.s.history(sched.id)).toHaveLength(1)
    expect(r.s.chatOf(again?.runId)).toBe('chat_1')
    // after it ended, Run now starts a new run as before
    r.end(first!.runId!)
    const third = await r.s.runNow({ scheduleId: sched.id })
    expect(third?.runId).toBe('run_2')
    r.s.stop()
  })
  it('what must not change: an overlap still never starts a second run of the same task', async () => {
    const r = rig()
    await r.s.start()
    r.s.upsert({ title: 'Hourly', prompt: 'Check', rrule: 'FREQ=HOURLY;INTERVAL=1;BYMINUTE=0', profileId: 'p' } as never)
    r.clock.t = Date.UTC(2026, 11, 19, 8, 0, 5)
    await r.s.tick()
    r.clock.t = Date.UTC(2026, 11, 19, 9, 0, 5)
    await r.s.tick()
    expect(r.runtime.startRun).toHaveBeenCalledTimes(1)
    r.s.stop()
  })
})

describe('U5: a finished run whose question nobody answered', () => {
  it('says the step was not done', async () => {
    const r = rig()
    await r.s.start()
    const sched = r.s.upsert({ title: 'Weekly post', prompt: 'Post the weekly update', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0', profileId: 'p' } as never)
    const fired = await r.s.runNow({ scheduleId: sched.id })
    // the approvals table as the run's question left it (runtime/approvals.ts persist: status 'expired' when nobody answered in time)
    r.store.repo('approvals').put({ id: 'ap_1', runId: fired!.runId, chatId: 'chat_1', status: 'expired' } as never)
    r.store.repo('runs').put({ id: fired!.runId, chatId: 'chat_1', state: 'done', receipt: { durationMs: 610_000, steps: 3, approvals: 0, blocked: 0 } } as never)
    r.end(fired!.runId!)
    const line = r.s.historyView(sched.id)[0]!.line
    expect(line).toContain('Finished in 10 min 10 s: 3 steps, 0 approvals, 0 blocked.')
    expect(line).toContain('A question was not answered in time, so that step was not done.')
    r.s.stop()
  })
  it('what must not change: a run whose questions were answered reads as before', async () => {
    const r = rig()
    await r.s.start()
    const sched = r.s.upsert({ title: 'Weekly post', prompt: 'Post the weekly update', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0', profileId: 'p' } as never)
    const fired = await r.s.runNow({ scheduleId: sched.id })
    r.store.repo('approvals').put({ id: 'ap_2', runId: fired!.runId, chatId: 'chat_1', status: 'consumed' } as never)
    r.store.repo('runs').put({ id: fired!.runId, chatId: 'chat_1', state: 'done', receipt: { durationMs: 4_000, steps: 2, approvals: 1, blocked: 0 } } as never)
    r.end(fired!.runId!)
    expect(r.s.historyView(sched.id)[0]!.line).toBe('Finished in 4 s: 2 steps, 1 approval, 0 blocked.')
    r.s.stop()
  })
})

describe('U10: a finished scheduled run that left out steps needing the person\'s OK', () => {
  it('says how many and the normal way on', async () => {
    const r = rig()
    await r.s.start()
    const sched = r.s.upsert({ title: 'Check-in form', prompt: 'Fill in and send the check-in form', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0', profileId: 'p' } as never)
    const fired = await r.s.runNow({ scheduleId: sched.id })
    const step = (seq: number, ruleIds: string[]) => ({ type: 'step', runId: fired!.runId, chatId: 'chat_1', seq, at: r.clock.t, step: { workerId: 'root', tool: 'act', kind: 'click', profile: { profileId: 'p' }, verdict: 'block', ruleIds, summary: 'x', delivery: 'not_sent' } })
    r.store.appendEvent(step(1, ['unattended.no_person', 'default.submit_form']) as never)
    r.store.appendEvent(step(2, ['policy.block']) as never)
    r.store.repo('runs').put({ id: fired!.runId, chatId: 'chat_1', state: 'done', receipt: { durationMs: 3_000, steps: 2, approvals: 0, blocked: 2 } } as never)
    r.end(fired!.runId!)
    expect(r.s.historyView(sched.id)[0]!.line).toBe('Finished in 3 s: 2 steps, 0 approvals, 2 blocked. A step needed your OK, so it was not done: run the task from a chat to approve it.')
    r.s.stop()
  })
})
