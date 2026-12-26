// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Rule, Schedule, Skill } from '../../src/contracts'
import { createLocalRuntime, type LocalRuntime } from '../../src/mcp/local-runtime'
import type { StartRunInput } from '../../src/mcp/ports'
import { LAUNCH_GRACE_MS, Scheduler, ScheduleError, capPosture } from '../../src/scheduler/scheduler'
import { createProposeScheduleTool } from '../../src/scheduler/tools'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const tz = fixedOffsetTz(0)
const T = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)

function rig(opts: { now?: number; skills?: Skill[] } = {}) {
  const clock = { t: opts.now ?? T(2026, 11, 16, 7, 0), now() { return this.t } }
  const store = memoryStore()
  const started: StartRunInput[] = []
  const rt: LocalRuntime = createLocalRuntime({ store, now: () => clock.t, onStartRun: (i) => { started.push(i); return { runId: `run_${started.length}`, chatId: `chat_${started.length}` } } })
  const login: boolean[] = []
  const skills = opts.skills ?? []
  const sch = new Scheduler({
    store,
    runtime: rt,
    clock,
    tz,
    skills: { get: (id) => skills.find((s) => s.id === id) },
    loginItem: { setLoginItem: (e) => void login.push(e) },
    tickMs: 5,
  })
  return { clock, store, rt, sch, started, login }
}

const base = { title: 'Morning summary', prompt: 'Summarize my inbox', profileId: 'p-home' }

afterEach(() => vi.useRealTimers())

describe('posture cap', () => {
  it('never lets an unattended run skip confirmations', () => {
    expect(capPosture('skip_confirmations')).toBe('ask_first')
    expect(capPosture('ask_first')).toBe('ask_first')
    expect(capPosture('read_only')).toBe('read_only')
    expect(capPosture(undefined)).toBe('ask_first')
  })
})

describe('CRUD and validation', () => {
  it('saves a weekday schedule with the next run computed in local time', () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'weekdays', hour: 8, minute: 0 }, posture: 'skip_confirmations' })
    expect(s.posture).toBe('ask_first') // capped on save
    expect(s.rrule).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0')
    expect(s.nextRunAt).toBe(T(2026, 11, 16, 8, 0))
    const v = r.sch.list()[0]!
    expect(v.description).toBe('Every weekday at 08:00')
  })
  it('rejects bad input without storing anything', () => {
    const r = rig()
    expect(() => r.sch.upsert({ ...base, rrule: 'FREQ=MONTHLY' })).toThrow(ScheduleError)
    expect(() => r.sch.upsert({ ...base, title: ' ', spec: { kind: 'daily', hour: 8, minute: 0 } })).toThrow(ScheduleError)
    expect(() => r.sch.upsert({ ...base, spec: { kind: 'once', date: { y: 2026, mo: 11, d: 1 }, hour: 8, minute: 0 } })).toThrow(/passed/)
    expect(() => r.sch.upsert({ ...base, skillId: 'nope', spec: { kind: 'daily', hour: 8, minute: 0 } })).toThrow(/skill/)
    expect(r.store.repo('schedules').list()).toHaveLength(0)
  })
  it('edit keeps the id; delete removes its history', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    const e = r.sch.upsert({ ...base, id: s.id, title: 'Renamed', spec: { kind: 'daily', hour: 9, minute: 0 } })
    expect(e.id).toBe(s.id)
    expect(r.sch.list()).toHaveLength(1)
    r.clock.t = T(2026, 11, 16, 9, 0)
    await r.sch.tick()
    expect(r.sch.history(s.id)).toHaveLength(1)
    r.sch.delete(s.id)
    expect(r.sch.list()).toHaveLength(0)
    expect(r.store.repo('schedule_runs').list()).toHaveLength(0)
  })
  it('disable stops it firing; enable re-arms from now', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.sch.setEnabled(s.id, false)
    r.clock.t = T(2026, 11, 16, 8, 30)
    expect(await r.sch.tick()).toBe(0)
    r.sch.setEnabled(s.id, true)
    expect(r.sch.get(s.id)!.nextRunAt).toBe(T(2026, 11, 17, 8, 0))
  })
})

describe('firing', () => {
  it('fires when due: startRun with principal schedule, capped posture, then re-arms for the next day', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'weekdays', hour: 8, minute: 0 } })
    expect(await r.sch.tick()).toBe(0) // 07:00: not yet
    r.clock.t = T(2026, 11, 16, 8, 0)
    expect(await r.sch.tick()).toBe(1)
    expect(r.started).toHaveLength(1)
    expect(r.started[0]).toMatchObject({ principal: { kind: 'schedule', scheduleId: s.id }, prompt: 'Summarize my inbox', profileId: 'p-home', posture: 'ask_first', title: 'Morning summary' })
    expect(r.sch.get(s.id)!.nextRunAt).toBe(T(2026, 11, 17, 8, 0))
    expect(r.rt.events.some((e) => e.type === 'schedule.fired' && (e as any).scheduleId === s.id && e.runId === 'run_1')).toBe(true)
    // a second tick in the same minute does not double-fire
    expect(await r.sch.tick()).toBe(0)
    expect(r.started).toHaveLength(1)
    const hist = r.sch.history(s.id)
    expect(hist[0]).toMatchObject({ status: 'running', runId: 'run_1' })
  })

  it('a fixed ticker (30 s style) fires without being called by hand', async () => {
    const r = rig()
    r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 7, minute: 0 }, enabled: true })
    // due at 07:00 next day; move the clock right after start so the interval tick fires it
    await r.sch.start()
    r.clock.t = T(2026, 11, 17, 7, 0)
    await new Promise((res) => setTimeout(res, 60))
    r.sch.stop()
    expect(r.started.length).toBeGreaterThanOrEqual(1)
  })

  it('run state updates the history: done / error', async () => {
    const r = rig()
    await r.sch.start()
    const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 8, 0)
    await r.sch.tick()
    r.rt.publish({ type: 'run.state', runId: 'run_1', chatId: 'chat_1', state: 'done' })
    expect(r.sch.history(s.id)[0]!.status).toBe('done')
    r.clock.t = T(2026, 11, 17, 8, 0)
    await r.sch.tick()
    r.rt.publish({ type: 'run.state', runId: 'run_2', chatId: 'chat_2', state: 'error' })
    expect(r.sch.history(s.id)[0]!.status).toBe('error')
    r.sch.stop()
  })

  it('skips (records missed) when the previous run of the same schedule is still running', async () => {
    const r = rig()
    await r.sch.start()
    const s = r.sch.upsert({ ...base, spec: { kind: 'hourly', every: 1, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 8, 0)
    await r.sch.tick()
    r.clock.t = T(2026, 11, 16, 9, 0)
    await r.sch.tick()
    expect(r.started).toHaveLength(1)
    expect(r.sch.history(s.id).map((x) => x.status)).toEqual(['missed', 'running'])
    r.sch.stop()
  })

  it('a one-off fires once and then disables itself', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'once', date: { y: 2026, mo: 11, d: 16 }, hour: 12, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 12, 0)
    await r.sch.tick()
    expect(r.started).toHaveLength(1)
    expect(r.sch.get(s.id)!.enabled).toBe(false)
    r.clock.t = T(2026, 11, 17, 12, 0)
    expect(await r.sch.tick()).toBe(0)
  })

  it('a failing start is recorded as an error and the schedule stays armed', async () => {
    const r = rig()
    r.rt.startRun = async () => { throw new Error('no worker') }
    const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 8, 0)
    await r.sch.tick()
    expect(r.sch.history(s.id)[0]!.status).toBe('error')
    expect(r.sch.get(s.id)!.nextRunAt).toBe(T(2026, 11, 17, 8, 0))
  })
})

describe('run history (Settings > Schedules)', () => {
  const fireAt = async (r: ReturnType<typeof rig>, day: number) => {
    r.clock.t = T(2026, 11, day, 8, 0)
    await r.sch.tick()
  }

  it('lists the last runs newest first with a status, the chat to open and a receipt line made from numbers and states', async () => {
    const r = rig()
    await r.sch.start()
    const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    await fireAt(r, 16)
    r.rt.publish({ type: 'run.state', runId: 'run_1', chatId: 'chat_1', state: 'done' })
    r.store.repo('runs').put({ id: 'run_1', chatId: 'chat_1', state: 'done', receipt: { durationMs: 42_000, steps: 12, approvals: 2, blocked: 1, unknownOutcomes: 0 } } as any)
    await fireAt(r, 17)
    r.rt.publish({ type: 'run.state', runId: 'run_2', chatId: 'chat_2', state: 'error' })
    r.store.repo('runs').put({ id: 'run_2', chatId: 'chat_2', state: 'stopped' } as any)
    await fireAt(r, 18)
    r.rt.publish({ type: 'run.state', runId: 'run_3', chatId: 'chat_3', state: 'done' })
    r.store.repo('runs').put({ id: 'run_3', chatId: 'chat_3', state: 'done', receipt: { durationMs: 95_000, steps: 1, approvals: 1, blocked: 0, unknownOutcomes: 2 } } as any)
    const h = r.sch.historyView(s.id)
    expect(h.map((x) => x.status)).toEqual(['done', 'error', 'done'])
    expect(h.map((x) => x.chatId)).toEqual(['chat_3', 'chat_2', 'chat_1'])
    expect(h[2]!.line).toBe('Finished in 42 s: 12 steps, 2 approvals, 1 blocked.')
    expect(h[1]!.line).toBe('Stopped before it finished.')
    expect(h[0]!.line).toBe('Finished in 1 min 35 s: 1 step, 1 approval, 0 blocked, 2 unclear.')
    expect(r.sch.historyView(s.id, 2)).toHaveLength(2)
    expect(r.sch.historyView('nope')).toEqual([])
    r.sch.stop()
  })

  it('a missed run and a running run say so in plain words; an interrupted one too', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.store.repo('schedule_runs').put({ id: 'a', scheduleId: s.id, dueAt: T(2026, 11, 14, 8), status: 'missed' } as any)
    r.store.repo('schedule_runs').put({ id: 'b', scheduleId: s.id, runId: 'run_x', dueAt: T(2026, 11, 15, 8), startedAt: T(2026, 11, 15, 8), status: 'running' } as any)
    r.store.repo('schedule_runs').put({ id: 'c', scheduleId: s.id, runId: 'run_y', dueAt: T(2026, 11, 13, 8), startedAt: T(2026, 11, 13, 8), status: 'error' } as any)
    r.store.repo('runs').put({ id: 'run_y', chatId: 'chat_y', state: 'interrupted' } as any)
    const lines = Object.fromEntries(r.sch.historyView(s.id).map((x) => [x.id, x.line]))
    expect(lines).toEqual({ a: 'Missed: Acira was not open at that time.', b: 'Running now.', c: 'Interrupted when Acira closed.' })
  })
})

describe('missed runs', () => {
  it('flags runs missed while the app was closed on launch, re-arms, and Run now fires the missed one', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'weekdays', hour: 8, minute: 0 } })
    // app closed overnight, reopened at 10:00 (due 08:00 -> 2 h overdue)
    r.clock.t = T(2026, 11, 16, 10, 0)
    await r.sch.start()
    expect(r.started).toHaveLength(0)
    const missed = r.sch.missed()
    expect(missed).toHaveLength(1)
    expect(missed[0]).toMatchObject({ scheduleId: s.id, dueAt: T(2026, 11, 16, 8, 0), status: 'missed' })
    expect(r.rt.events.some((e) => e.type === 'schedule.missed' && (e as any).scheduleId === s.id)).toBe(true)
    expect(r.sch.get(s.id)!.nextRunAt).toBe(T(2026, 11, 17, 8, 0))
    // Run now
    const run = await r.sch.runNow({ scheduleRunId: missed[0]!.id })
    expect(run!.status).toBe('running')
    expect(r.started).toHaveLength(1)
    expect(r.sch.missed()).toHaveLength(0)
    r.sch.stop()
  })

  it('overdue by less than the grace window fires normally instead of being called missed', async () => {
    const r = rig()
    r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 8, 0) + LAUNCH_GRACE_MS - 1000
    await r.sch.start()
    expect(r.sch.missed()).toHaveLength(0)
    await r.sch.tick()
    expect(r.started).toHaveLength(1)
    r.sch.stop()
  })

  it('dismiss removes the missed record; non-missed ids cannot be "run now"', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 12, 0)
    await r.sch.start()
    const m = r.sch.missed()[0]!
    r.sch.dismissMissed(m.id)
    expect(r.sch.missed()).toHaveLength(0)
    expect(await r.sch.runNow({ scheduleRunId: 'srun_nope' })).toBeUndefined()
    expect(s.id).toBeTruthy()
    r.sch.stop()
  })

  it('runs "running" when the app last closed are marked as not finished', async () => {
    const r = rig()
    r.store.repo('schedule_runs').put({ id: 'old', scheduleId: 'x', dueAt: 1, status: 'running' } as any)
    await r.sch.start()
    expect((r.store.repo('schedule_runs').get('old') as any).status).toBe('error')
    r.sch.stop()
  })
})

describe('skills', () => {
  const rule: Rule = { id: 'r1', revision: 1, layer: 'task', scope: 'website', origin: 'https://mail.example', actionClass: 'read', decision: 'allow', locked: false, source: 'user', createdAt: 1 }
  const skill: Skill = { id: 'sk1', name: 'Inbox', description: '', prompt: 'Open the inbox and list unread mail', startUrl: 'https://mail.example', taskRules: [rule], posture: 'ask_first', createdAt: 1 }

  it('a scheduled skill starts the run with the skill prompt, start URL and seed rules marked "from skill"', async () => {
    const r = rig({ skills: [skill] })
    const s = r.sch.upsert({ title: 'Inbox daily', prompt: '', profileId: 'p-home', skillId: 'sk1', spec: { kind: 'daily', hour: 8, minute: 0 } })
    r.clock.t = T(2026, 11, 16, 8, 0)
    await r.sch.tick()
    const i = r.started[0]!
    expect(i.prompt).toBe(skill.prompt)
    expect(i.startUrl).toBe('https://mail.example')
    expect(i.skillId).toBe('sk1')
    expect(i.seedRules).toHaveLength(1)
    expect(i.seedRules![0]).toMatchObject({ source: 'skill', layer: 'task', decision: 'allow' })
    expect(s.skillId).toBe('sk1')
  })
})

describe('proposals (propose_schedule)', () => {
  it('raises a card and stores nothing until Save', async () => {
    const r = rig()
    const tool = createProposeScheduleTool({ scheduler: r.sch, runtime: r.rt, profileId: () => 'p-home' })
    r.rt.runs.set('run_x', {} as any)
    const res = await tool.run({ runId: 'run_x', workerId: 'w', signal: new AbortController().signal, host: {} as any, canUseTab: () => true, claimTab() {} }, { title: 'Digest', prompt: 'Summarize', frequency: 'weekdays', time: '08:00' }, { tool: 'propose_schedule', kind: 'meta', effect: 'read' })
    expect(res.ok).toBe(true)
    expect(r.store.repo('schedules').list()).toHaveLength(0)
    const ev = r.rt.events.find((e) => e.type === 'schedule.proposed') as any
    expect(ev.schedule.title).toBe('Digest')
    expect(ev.schedule.posture).toBe('ask_first')
    // never fires while unsaved
    r.clock.t = T(2026, 11, 16, 9, 0)
    expect(await r.sch.tick()).toBe(0)
    // Cancel keeps nothing
    expect(r.sch.answerProposal({ proposalId: ev.schedule.id, save: false })).toBeUndefined()
    expect(r.store.repo('schedules').list()).toHaveLength(0)
    expect(() => r.sch.answerProposal({ proposalId: ev.schedule.id, save: true })).toThrow(ScheduleError)
  })

  it('Save stores it (with the user\'s edits) and arms it; a bad proposal is an invalid_args tool error', async () => {
    const r = rig()
    const { proposalId, schedule } = r.sch.propose({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } }, { runId: 'run_x', chatId: 'chat_x' })
    const saved = r.sch.answerProposal({ proposalId, save: true, confirmPrompt: schedule.prompt, edits: { title: 'Edited', spec: { kind: 'weekly', day: 1, hour: 6, minute: 30 } } }) as Schedule
    expect(saved.id).not.toBe(proposalId)
    expect(saved.title).toBe('Edited')
    expect(saved.rrule).toBe('FREQ=WEEKLY;BYDAY=MO;BYHOUR=6;BYMINUTE=30')
    expect(saved.chatId).toBe('chat_x')
    expect(r.sch.list()).toHaveLength(1)

    const tool = createProposeScheduleTool({ scheduler: r.sch, runtime: r.rt, profileId: () => 'p' })
    const bad = await tool.run({ runId: 'r', workerId: 'w', signal: new AbortController().signal, host: {} as any, canUseTab: () => true, claimTab() {} }, { title: 'x', prompt: 'y', frequency: 'once' }, { tool: 'propose_schedule', kind: 'meta', effect: 'read' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.code).toBe('invalid_args')
  })
})

describe('start at login', () => {
  it('login item is on only while the toggle is on and a schedule is enabled', async () => {
    const r = rig()
    const s = r.sch.upsert({ ...base, spec: { kind: 'daily', hour: 8, minute: 0 } })
    await r.sch.setStartAtLogin(true)
    expect(r.login.at(-1)).toBe(true)
    expect(r.sch.get(s.id)!.startAtLogin).toBe(true)
    r.sch.setEnabled(s.id, false)
    await new Promise((res) => setTimeout(res, 0))
    expect(r.login.at(-1)).toBe(false)
    r.sch.setEnabled(s.id, true)
    await new Promise((res) => setTimeout(res, 0))
    expect(r.login.at(-1)).toBe(true)
    await r.sch.setStartAtLogin(false)
    expect(r.login.at(-1)).toBe(false)
  })
})
