// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (F5, F7): a one-time task that is over can be given a new date (it waits again); a name or a task text that is too long is refused in a plain sentence, never cut silently and never with a programmer's error.
import { describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { PROMPT_MAX, Scheduler, TITLE_MAX } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const tz = fixedOffsetTz(0)
function rig() {
  const clock = { t: tz.toMs(2026, 12, 25, 7, 0), now() { return this.t } }
  const store = memoryStore()
  const rt = createLocalRuntime({ store, now: () => clock.t, onStartRun: () => ({ runId: 'run_1', chatId: 'c1' }) })
  return { clock, sch: new Scheduler({ store, runtime: rt, clock, tz, tickMs: 3_600_000 }) }
}
const once = (d: number, hour: number) => ({ kind: 'once' as const, date: { y: 2026, mo: 12, d }, hour, minute: 0 })

describe('F5: editing a one-time task that is over', () => {
  it('a new date switches it on again; the form does not have to say so', async () => {
    const r = rig()
    const s = r.sch.upsert({ title: 'Once', prompt: 'Read the news', profileId: 'p', spec: once(25, 8) })
    r.clock.t = tz.toMs(2026, 12, 25, 8, 0)
    await r.sch.tick()
    expect(r.sch.list()[0]).toMatchObject({ enabled: false, over: true })
    const again = r.sch.upsert({ id: s.id, title: 'Once', prompt: 'Read the news', profileId: 'p', spec: once(26, 9) })
    expect(again).toMatchObject({ enabled: true, nextRunAt: tz.toMs(2026, 12, 26, 9, 0) })
  })
  it('what must not change: a paused one-time task still ahead stays paused when it is edited', () => {
    const r = rig()
    const s = r.sch.upsert({ title: 'Once', prompt: 'Read the news', profileId: 'p', spec: once(25, 8) })
    r.sch.setEnabled(s.id, false)
    expect(r.sch.upsert({ id: s.id, title: 'Twice', prompt: 'Read the news', profileId: 'p', spec: once(26, 9) }).enabled).toBe(false)
  })
})

// RULED 25 Dec 2026 (review round, N6; seen in the running app): with the plan's three tasks on, Save on the AI's suggestion named the limit and used the suggestion up: it could then be neither saved nor cancelled.
describe('N6: a suggestion that could not be saved stays open', () => {
  const daily = (hour: number) => ({ profileId: 'p', rrule: `FREQ=DAILY;BYHOUR=${hour};BYMINUTE=0` })
  function full() {
    const clock = { t: tz.toMs(2026, 12, 25, 7, 0), now() { return this.t } }
    const store = memoryStore()
    const rt = createLocalRuntime({ store, now: () => clock.t, onStartRun: () => ({ runId: 'run_1', chatId: 'c1' }) })
    const sch = new Scheduler({ store, runtime: rt, clock, tz, tickMs: 3_600_000, limits: { maxEnabled: () => 1 } } as never)
    const first = sch.upsert({ ...daily(8), title: 'One', prompt: 'Read the news' })
    const p = sch.propose({ ...daily(9), title: 'Two', prompt: 'Read the mail' }, { runId: 'run_0', chatId: 'c0' })
    return { clock, sch, first, p }
  }
  it('at the limit: Save says so and nothing is stored; the same card is saved once another task is off', () => {
    const r = full()
    const save = () => r.sch.answerProposal({ proposalId: r.p.proposalId, save: true, confirmPrompt: 'Read the mail' })
    expect(save).toThrow('Your plan keeps up to 1 scheduled task turned on at once')
    expect(save).toThrow('Your plan keeps up to 1 scheduled task turned on at once')
    expect(r.sch.list()).toHaveLength(1)
    r.sch.setEnabled(r.first.id, false)
    expect(save()).toMatchObject({ title: 'Two', enabled: true })
    expect(r.sch.list()).toHaveLength(2)
    expect(save).toThrow('no longer open') // saved once, never twice
  })
  it('at the limit: Cancel still works', () => {
    const r = full()
    expect(() => r.sch.answerProposal({ proposalId: r.p.proposalId, save: true, confirmPrompt: 'Read the mail' })).toThrow()
    expect(r.sch.answerProposal({ proposalId: r.p.proposalId, save: false })).toBeUndefined()
    expect(r.sch.pendingProposals()).toEqual([])
  })
  it('a time changed on the card to one that is over: refused, and the card stays open too', () => {
    const r = full()
    r.sch.setEnabled(r.first.id, false)
    expect(() => r.sch.answerProposal({ proposalId: r.p.proposalId, save: true, confirmPrompt: 'Read the mail', edits: { spec: once(24, 8) } })).toThrow()
    expect(r.sch.pendingProposals()).toHaveLength(1)
  })
})

describe('F7: too long', () => {
  const base = { profileId: 'p', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0' }
  it('the name and the task text: refused with a plain sentence, nothing saved; the limit itself is fine', () => {
    const r = rig()
    expect(() => r.sch.upsert({ ...base, title: 'x'.repeat(TITLE_MAX + 1), prompt: 'p' })).toThrow('The name is too long: at most 120 characters.')
    expect(() => r.sch.upsert({ ...base, title: 't', prompt: 'x'.repeat(PROMPT_MAX + 1) })).toThrow('The task text is too long: at most 8,000 characters.')
    expect(r.sch.list()).toHaveLength(0)
    r.sch.upsert({ ...base, title: 'x'.repeat(TITLE_MAX), prompt: 'y'.repeat(PROMPT_MAX) })
    expect(r.sch.list()).toHaveLength(1)
  })
})
