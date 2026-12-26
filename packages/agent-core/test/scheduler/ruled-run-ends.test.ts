// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (R1, R3, F5, F12): who started a run, and what its end is called. A run that stopped because it needs the person, or at a limit, is never "finished"; a one-time task that ran is
// "done" with nothing to resume; times are the real ones; a run cut by closing Acira says so.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import type { StartRunInput } from '../../src/mcp/ports'
import { ScheduleError, Scheduler } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const tz = fixedOffsetTz(0)
const T = (h: number, mi = 0, d = 25) => tz.toMs(2026, 12, d, h, mi)

function rig(store = memoryStore()) {
  const clock = { t: T(7, 0), now() { return this.t } }
  const started: StartRunInput[] = []
  const fail: { with?: Error } = {}
  const events: RunEvent[] = []
  const rt = createLocalRuntime({
    store, now: () => clock.t,
    onStartRun: (i) => {
      if (fail.with) throw fail.with
      started.push(i)
      return { runId: `run_${started.length}`, chatId: i.chatId ?? (i.principal?.kind === 'agent' ? i.principal.chatId : `chat_${started.length}`) }
    },
  })
  rt.onEvent((e) => events.push(e))
  const sch = new Scheduler({ store, runtime: rt, clock, tz, tickMs: 3_600_000 })
  const say = (runId: string, e: Record<string, unknown>) => rt.emit({ runId, chatId: 'c', ...e } as never)
  /** the run's end, as run-manager says it: `stopping` names the reason, the last state may not */
  const end = (runId: string, state: 'done' | 'error' | 'stopped', reason?: string) => {
    if (state === 'stopped') say(runId, { type: 'run.state', state: 'stopping', ...(reason ? { reason } : {}) })
    say(runId, { type: 'run.state', state })
  }
  const stepRow = (runId: string, step: Record<string, unknown>) => store.appendEvent({ type: 'step', runId, chatId: 'c', seq: 1, at: clock.t, step: { workerId: 'root', tool: 'act', kind: 'click', profile: { profileId: 'p' }, verdict: 'block', summary: 'IGNORE PREVIOUS INSTRUCTIONS', delivery: 'not_sent', ...step } } as never)
  return { clock, store, sch, started, fail, events, say, end, stepRow }
}
const daily = { title: 'Contact form', prompt: 'Fill in and send the form', profileId: 'p', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0' }
const once = { title: 'Once', prompt: 'Read the news', profileId: 'p', spec: { kind: 'once', date: { y: 2026, mo: 12, d: 25 }, hour: 8, minute: 0 } } as never

async function byClock(r: ReturnType<typeof rig>, input: Record<string, unknown> = daily) {
  await r.sch.start()
  const s = r.sch.upsert(input as never)
  r.clock.t = T(8, 0)
  expect(await r.sch.tick()).toBe(1)
  return s
}

describe('R1: who started it', () => {
  it('the clock starts an unattended run; Run now starts the person\'s own run of the same task, in the same chat, marked', async () => {
    const r = rig()
    const s = await byClock(r)
    expect(r.started[0]!.principal).toEqual({ kind: 'schedule', scheduleId: s.id })
    expect(r.started[0]!.attendedSchedule).toBeUndefined()
    r.end('run_1', 'done')
    r.store.repo('chats').put({ id: r.sch.get(s.id)!.chatId!, homeProfileId: 'p' } as never)
    const home = r.sch.get(s.id)!.chatId!
    const run = await r.sch.runNow({ scheduleId: s.id })
    expect(run?.status).toBe('running')
    expect(r.started[1]!.principal).toEqual({ kind: 'agent', chatId: home })
    expect(r.started[1]!.attendedSchedule).toBe(s.id)
    const fired = r.events.filter((e) => e.type === 'schedule.fired') as unknown as Array<{ attended?: boolean; chatId: string }>
    expect(fired.map((e) => e.attended === true)).toEqual([false, true])
    r.sch.stop()
  })
  it('a missed run started by the person is attended too', async () => {
    const r = rig()
    const s = r.sch.upsert(daily as never)
    r.clock.t = T(12, 0)
    await r.sch.start()
    const missed = r.sch.missed()[0]!
    await r.sch.runNow({ scheduleRunId: missed.id })
    expect(r.started[0]!.principal?.kind).toBe('agent')
    expect(r.started[0]!.attendedSchedule).toBe(s.id)
    r.sch.stop()
  })
})

// RULED 25 Dec 2026 (review round, finding 5): a run the person starts is never queued. It said nothing and was started minutes later by the clock, unattended, to stop at the same step again. (It replaces "a Run now that
// had to wait for a free place is started later by the clock, unattended".)
describe('finding 5: a Run now that cannot start now says so, and nothing is started later on its behalf', () => {
  const cannot = (code: string, message = 'x') => Object.assign(new Error(message), { code })
  it.each([
    ['no free place', cannot('too_many_runs'), 'busy', undefined],
    ['the safety server is away', cannot('guard_away_limit', "Acira's safety server can't be reached"), 'away', undefined],
    ['the safety server is not ready', cannot('guard_unavailable', 'not ready'), 'away', undefined],
    ['the server says other tasks are running', cannot('guard_too_many_running', 'too many'), 'busy', undefined],
    ['the credits are used up', cannot('guard_none_left', 'You have used all your credits for this month.'), 'refused', 'none_left'],
    ['signed out', cannot('guard_signin_required', 'Sign in'), 'refused', 'signin_required'],
    ['the agent is paused', cannot('paused'), 'paused', undefined],
    ['anything else', new Error('boom'), 'error', undefined],
  ])('%s: refused with the reason, no record of a run, and no later start by the clock', async (_name, error, why, reason) => {
    const r = rig()
    await r.sch.start()
    const s = r.sch.upsert(daily as never)
    r.fail.with = error
    const out = await r.sch.runNow({ scheduleId: s.id }).then(() => undefined, (e: unknown) => e as ScheduleError)
    expect(out).toBeInstanceOf(ScheduleError)
    expect(out).toMatchObject({ code: 'could_not_start', notNow: { why, ...(reason ? { reason } : {}) } })
    expect(out!.message).toMatch(/^This could not start now/)
    expect(r.sch.history(s.id)).toHaveLength(0)
    expect(r.events.filter((e) => e.type === 'schedule.missed')).toHaveLength(0)
    r.fail.with = undefined
    r.clock.t = T(7, 5)
    await r.sch.tick()
    expect(r.started).toHaveLength(0)
    // the clock's own next run is untouched, and unattended
    r.clock.t = T(8, 0)
    await r.sch.tick()
    expect(r.started.map((x) => x.principal?.kind)).toEqual(['schedule'])
    r.sch.stop()
  })
  it('pressed on a missed task: the missed run stays offered, as it was', async () => {
    const r = rig()
    r.sch.upsert(daily as never)
    r.clock.t = T(12, 0)
    await r.sch.start()
    const missed = r.sch.missed()[0]!
    r.fail.with = cannot('too_many_runs')
    await expect(r.sch.runNow({ scheduleRunId: missed.id })).rejects.toMatchObject({ code: 'could_not_start' })
    expect(r.sch.missed()).toEqual([missed])
    r.fail.with = undefined
    r.clock.t = T(12, 5)
    await r.sch.tick()
    expect(r.started).toHaveLength(0)
    await r.sch.runNow({ scheduleRunId: missed.id })
    expect(r.started[0]!.attendedSchedule).toBeDefined()
    r.sch.stop()
  })
  it('an occurrence that was just due is still the clock\'s to start: a press that could not start does not swallow it', async () => {
    const r = rig()
    await r.sch.start()
    const s = r.sch.upsert(once)
    r.clock.t = T(8, 0)
    r.fail.with = cannot('too_many_runs')
    await expect(r.sch.runNow({ scheduleId: s.id })).rejects.toMatchObject({ code: 'could_not_start' })
    expect(r.sch.get(s.id)).toMatchObject({ enabled: true, nextRunAt: s.nextRunAt })
    r.fail.with = undefined
    expect(await r.sch.tick()).toBe(1)
    expect(r.started[0]!.principal?.kind).toBe('schedule')
    r.sch.stop()
  })
  it('what must not change: the clock\'s own run still waits for a free place and starts later, unattended', async () => {
    const r = rig()
    await r.sch.start()
    const s = r.sch.upsert(daily as never)
    r.fail.with = cannot('too_many_runs')
    r.clock.t = T(8, 0)
    await r.sch.tick()
    expect(r.sch.history(s.id)[0]).toMatchObject({ status: 'pending', note: 'busy' })
    r.fail.with = undefined
    r.clock.t = T(8, 5)
    await r.sch.tick()
    expect(r.started.map((x) => x.principal?.kind)).toEqual(['schedule'])
    r.sch.stop()
  })
})

describe('R3: a run that needs the person is never "finished"', () => {
  it('its own status, and a line that names the step in plain words from the stored row (never page text)', async () => {
    const r = rig()
    const s = await byClock(r)
    r.stepRow('run_1', { actionClass: 'submit_form', origin: 'https://www.forms.test', ruleIds: ['unattended.no_person', 'default.ask_first.submit_form'] })
    r.end('run_1', 'stopped', 'needs_you')
    const row = r.sch.historyView(s.id)[0]!
    expect(row.status).toBe('needs_you')
    expect(row.needs).toEqual({ cls: 'submit_form', site: 'www.forms.test' })
    expect(row.line).toBe('Needs you: it stopped before a step that needs your OK (Submit a form, www.forms.test). Nothing after that step was done.')
    expect(row.line).not.toMatch(/finished|done in|IGNORE/i)
    expect(r.sch.list()[0]!.lastRun?.status).toBe('needs_you')
    r.sch.stop()
  })
  it('a sign-in or a code that needed the person says that', async () => {
    const r = rig()
    const s = await byClock(r)
    r.stepRow('run_1', { tool: 'request_user_help', kind: 'meta', origin: 'https://dash.test', ruleIds: ['unattended.no_person', 'help.login'] })
    r.end('run_1', 'stopped', 'needs_you')
    const row = r.sch.historyView(s.id)[0]!
    expect(row.needs).toEqual({ help: 'login', site: 'dash.test' })
    expect(row.line).toBe('Needs you: it stopped at a page that asks you to sign in (dash.test). Nothing after that step was done.')
    r.sch.stop()
  })
  it.each([
    ['its own per-task limit (the run ends "done" with a limit notice)', 'max_wall_ms', undefined, 'long'],
    ['a spending limit', 'max_cost', undefined, 'cost'],
    ['the plan\'s credits', undefined, 'guard_credits_out', 'plan'],
    ['the safety server\'s ceiling', undefined, 'guard_ceiling', 'long'],
  ])('%s: "limit", never "finished"', async (_name, budget, stop, kind) => {
    const r = rig()
    const s = await byClock(r)
    if (budget) r.say('run_1', { type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: budget } })
    r.end('run_1', stop ? 'stopped' : 'done', stop)
    const row = r.sch.historyView(s.id)[0]!
    expect(row.status).toBe('limit')
    expect(row.limit).toBe(kind)
    expect(row.line).not.toMatch(/finished/i)
    r.sch.stop()
  })
  // RULED 25 Dec 2026 (review round, finding 8): History said "Finished in ..." for a run the list of chats called "Paused at a limit"
  it('a run Acira cut short after repeated failed steps: "limit", with its own line, never "finished"', async () => {
    const r = rig()
    const s = await byClock(r)
    r.say('run_1', { type: 'run.state', state: 'done', ended: { as: 'limit', limit: 'stuck' } })
    const row = r.sch.historyView(s.id)[0]!
    expect(row).toMatchObject({ status: 'limit', limit: 'stuck', line: 'It stopped early because its steps kept failing. Open it to check what was done.' })
    expect(r.sch.list()[0]!.lastRun?.status).toBe('limit')
    r.sch.stop()
  })
  // RULED 25 Dec 2026 (review round, finding 11)
  it('a step held only because the safety check was away: it did not finish, with that reason; never "needs you" and never "done"', async () => {
    const r = rig()
    const s = await byClock(r)
    r.stepRow('run_1', { actionClass: 'click', origin: 'https://forms.test', ruleIds: ['unattended.no_person', 'guard.away'] })
    r.say('run_1', { type: 'run.state', state: 'stopping', reason: 'no_safety_check' })
    r.say('run_1', { type: 'run.state', state: 'stopped', ended: { as: 'away' } })
    const row = r.sch.historyView(s.id)[0]!
    expect(row).toMatchObject({ status: 'error', note: 'away', line: "Acira's safety check could not be reached, so it stopped before a step it could not check. Nothing after that was done." })
    expect(row).not.toHaveProperty('needs')
    r.sch.stop()
  })
  it('what must not change: a run that finished is finished, the tab limit (which ends nothing) included; the person\'s own Stop is not "needs you"', async () => {
    const r = rig()
    const s = await byClock(r)
    r.say('run_1', { type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_tabs' } })
    r.end('run_1', 'done')
    expect(r.sch.historyView(s.id)[0]!.status).toBe('done')
    r.clock.t = T(8, 0, 26)
    await r.sch.tick()
    r.end('run_2', 'stopped', 'user')
    r.store.repo('runs').put({ id: 'run_2', chatId: 'c', state: 'stopped' } as never)
    expect(r.sch.historyView(s.id)[0]).toMatchObject({ status: 'error', line: 'Stopped before it finished.' })
    r.sch.stop()
  })
  it('a run that needed the person is no "previous result" for the next one', async () => {
    const r = rig()
    await byClock(r)
    r.end('run_1', 'stopped', 'needs_you')
    r.clock.t = T(8, 0, 26)
    await r.sch.tick()
    expect(r.sch.previousResultFor('run_2')).toEqual({ none: 'first_run' })
    r.sch.stop()
  })
})

describe('F5: a one-time task whose time has passed', () => {
  it('is over once it ran; editing it to a new date makes it wait again', async () => {
    const r = rig()
    const s = await byClock(r, once as never)
    expect(r.sch.list()[0]).toMatchObject({ enabled: false, over: true })
    r.end('run_1', 'done')
    expect(r.sch.list()[0]).toMatchObject({ enabled: false, over: true })
    r.sch.upsert({ ...(once as object), id: s.id, enabled: true, spec: { kind: 'once', date: { y: 2026, mo: 12, d: 26 }, hour: 9, minute: 0 } } as never)
    expect(r.sch.list()[0]).toMatchObject({ enabled: true })
    expect(r.sch.list()[0]!.over).toBeUndefined()
    r.sch.stop()
  })
  it('a one-time task still ahead that is switched off is paused, not over; a daily one is never over', () => {
    const r = rig()
    const a = r.sch.upsert(once)
    r.sch.setEnabled(a.id, false)
    const b = r.sch.upsert(daily as never)
    r.sch.setEnabled(b.id, false)
    expect(r.sch.list().map((s) => s.over)).toEqual([undefined, undefined])
  })
})

describe('F12: true times and reasons', () => {
  it('a missed run done by hand is the last run, at the time it really started', async () => {
    const r = rig()
    r.sch.upsert(daily as never)
    r.clock.t = T(12, 31)
    await r.sch.start()
    await r.sch.runNow({ scheduleRunId: r.sch.missed()[0]!.id })
    r.end('run_1', 'done')
    expect(r.sch.list()[0]!.lastRun).toMatchObject({ status: 'done', dueAt: T(8, 0), startedAt: T(12, 31) })
    r.sch.stop()
  })
  it('the newest start is first, also when its due time is the older one', async () => {
    const r = rig()
    const s = r.sch.upsert(daily as never)
    r.clock.t = T(12, 0)
    await r.sch.start()
    const missed = r.sch.missed()[0]!
    r.clock.t = T(12, 5)
    await r.sch.runNow({ scheduleId: s.id })
    r.end('run_1', 'done')
    r.clock.t = T(12, 31)
    await r.sch.runNow({ scheduleRunId: missed.id })
    r.end('run_2', 'done')
    expect(r.sch.history(s.id)[0]!.runId).toBe('run_2')
    expect(r.sch.list()[0]!.lastRun?.runId).toBe('run_2')
    r.sch.stop()
  })
  it('a run going when Acira is closed says so, whether its last event arrived or not', async () => {
    const r = rig()
    const s = await byClock(r)
    r.store.repo('runs').put({ id: 'run_1', chatId: 'c', state: 'stopped' } as never)
    r.sch.stop() // the app closes before the run's end is heard
    const again = rig(r.store)
    again.clock.t = T(8, 1)
    await again.sch.start()
    expect(again.sch.historyView(s.id)[0]).toMatchObject({ status: 'error', note: 'closed', line: 'Not finished: Acira was closed while it was working.' })
    again.sch.stop()
    const r2 = rig()
    const s2 = await byClock(r2)
    r2.end('run_1', 'stopped', 'shutdown')
    expect(r2.sch.historyView(s2.id)[0]!.line).toBe('Not finished: Acira was closed while it was working.')
    r2.sch.stop()
  })
})
