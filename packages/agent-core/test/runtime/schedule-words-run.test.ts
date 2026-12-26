// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 Insider 2 (founder, 20 Dec 2026): "stop the hourly thing qasap" got a PLAN CARD ("To do what you asked, Claude also proposes: reddit.com"). The person's typed words about a schedule are now
// answered at once: no model call, no plan card, no step, no tab, no server task; exactly one schedule named is switched off (a run of it going now is stopped), several are shown, none is said.
// A plain "stop" with nothing of the chat running stops what of the schedules runs now. Words that are not the person's typing (a paste, a page, an outside agent) are never read this way.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import type { ScheduleControlPort } from '../../src/runtime/run-manager'
import { type Harness, makeHarness, scriptedModel } from './helpers'

vi.setConfig({ testTimeout: 30_000 })
let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })

type Row = ReturnType<ScheduleControlPort['list']>[number]
const REDDIT: Row = { id: 's1', title: 'Reddit replies', prompt: 'Reply to new posts on reddit.com/r/acirabrowser', enabled: true, kind: 'hourly', description: 'Every hour at :05' }
const NEWS: Row = { id: 's2', title: 'Hacker News check', prompt: 'Check news.ycombinator.com for Acira', enabled: true, kind: 'hourly', description: 'Every hour at :30' }
const DAILY: Row = { id: 's3', title: 'Morning news', prompt: 'Summarise the top stories', enabled: true, kind: 'daily', description: 'Every day at 8:00 AM' }

function setUp(rows: Row[], steps: Parameters<typeof scriptedModel>[0] = [{ text: 'Done.' }]) {
  const sm = scriptedModel(steps)
  const begin = vi.fn(async () => undefined)
  const h = makeHarness({ model: sm.model, overrides: { guardTasks: { begin, end: vi.fn(async () => undefined) } } as never })
  hs.push(h)
  const list = rows.map((r) => ({ ...r }))
  const setEnabled = vi.fn((id: string, on: boolean) => { const s = list.find((x) => x.id === id); if (s) s.enabled = on })
  h.rt.useSchedules({ list: () => list, setEnabled })
  return { h, sm, begin, setEnabled, list }
}
const noticeOf = (h: Harness, runId: string) => h.eventsOf('notice', runId).find((e) => (e as Extract<RunEvent, { type: 'notice' }>).tpl === 'notice.schedule_words') as Extract<RunEvent, { type: 'notice' }> | undefined
const ownOf = (h: Harness, runId: string) => (h.eventsOf('notice', runId).find((e) => (e as Extract<RunEvent, { type: 'notice' }>).tpl === 'notice.agent_words') as Extract<RunEvent, { type: 'notice' }> | undefined)?.values
const cardEvents = (h: Harness, runId: string) => h.events.filter((e) => e.runId === runId && /card|plan/i.test(e.type))

async function say(h: Harness, chatId: string, text: string, typed = true) {
  const { runId } = await h.rt.send({ chatId, text, ...(typed ? { typed: true } : {}) } as never)
  await h.waitFor(() => ['done', 'stopped', 'error', 'awaiting_rules', 'awaiting_approval'].includes(h.rt.getRun(runId)?.state ?? ''), 5000)
  return runId
}

describe('the person\'s words about a schedule are answered at once', () => {
  it('one hourly schedule: "stop the hourly thing qasap" turns it off, with no model call, no plan card, no step, no tab and no task', async () => {
    const { h, sm, begin, setEnabled, list } = setUp([REDDIT, DAILY])
    const tabsBefore = h.host.tabs?.size ?? 0
    const runId = await say(h, 'c1', 'stop the hourly thing qasap')
    expect(h.rt.getRun(runId)?.state).toBe('done')
    expect(noticeOf(h, runId)?.values).toMatchObject({ act: 'off', ids: 's1', title: 'Reddit replies', when: 'Every hour at :05', stopped: 0 })
    expect(setEnabled).toHaveBeenCalledWith('s1', false)
    expect(list[0]!.enabled).toBe(false)
    expect(list[1]!.enabled).toBe(true)
    expect(sm.calls.length, 'model calls').toBe(0)
    expect(begin, 'server task').not.toHaveBeenCalled()
    expect(h.steps(runId)).toHaveLength(0)
    expect(cardEvents(h, runId)).toEqual([])
    expect(h.host.tabs?.size ?? 0).toBe(tabsBefore)
  })

  it('two hourly schedules: both are shown to pick from and nothing changes', async () => {
    const { h, sm, setEnabled } = setUp([REDDIT, NEWS])
    const runId = await say(h, 'c2', 'stop the hourly thing')
    expect(noticeOf(h, runId)?.values).toMatchObject({ act: 'pick', want: 'off', ids: 's1,s2' })
    expect(setEnabled).not.toHaveBeenCalled()
    expect(sm.calls.length).toBe(0)
  })

  it('a run of that schedule going right now is stopped too, and the line says so', async () => {
    const { h, sm, setEnabled } = setUp([REDDIT], [{ text: 'Reading reddit', hang: true }])
    const sched = await h.rt.startRun({ principal: { kind: 'schedule', scheduleId: 's1' }, prompt: 'Reply to new posts on reddit.com/r/acirabrowser', typed: true } as never)
    await h.waitFor(() => sm.calls.length > 0, 5000)
    expect(h.rt.getRun(sched.runId)?.state).toBe('running')
    const callsBefore = sm.calls.length
    const runId = await say(h, 'c3', 'Stop the hourly thing')
    expect(noticeOf(h, runId)?.values).toMatchObject({ act: 'off', ids: 's1', stopped: 1 })
    expect(setEnabled).toHaveBeenCalledWith('s1', false)
    await h.waitFor(() => ['stopped', 'done', 'error', 'interrupted'].includes(h.rt.getRun(sched.runId)?.state ?? ''), 5000)
    expect(h.rt.getRun(sched.runId)?.state).toBe('stopped')
    expect(sm.calls.length, 'no new model call for the words').toBe(callsBefore)
  })

  it('German: "Stopp den stündlichen Job" turns it off', async () => {
    const { h, sm } = setUp([REDDIT, DAILY])
    const runId = await say(h, 'c4', 'Stopp den stündlichen Job')
    expect(noticeOf(h, runId)?.values).toMatchObject({ act: 'off', ids: 's1' })
    expect(sm.calls.length).toBe(0)
  })

  it('delete asks once and changes nothing; none is said; resume turns it back on', async () => {
    const { h, setEnabled, list } = setUp([REDDIT, DAILY])
    const del = await say(h, 'c5', 'delete the hourly schedule')
    expect(noticeOf(h, del)?.values).toMatchObject({ act: 'delete_ask', ids: 's1' })
    expect(setEnabled).not.toHaveBeenCalled()
    const none = await say(h, 'c6', 'turn off the twitter schedule')
    expect(noticeOf(h, none)?.values).toMatchObject({ act: 'none', want: 'off' })
    list[0]!.enabled = false
    const on = await say(h, 'c7', 'resume my reddit schedule')
    expect(noticeOf(h, on)?.values).toMatchObject({ act: 'on', ids: 's1' })
    expect(list[0]!.enabled).toBe(true)
  })

  it('a plain "stop" with nothing of the chat running stops a schedule\'s run going now; with nothing running it says so; it never plans', async () => {
    const { h, sm } = setUp([REDDIT], [{ text: 'Reading reddit', hang: true }])
    const idle = await say(h, 'c8', 'stop')
    expect(ownOf(h, idle)).toMatchObject({ area: 'task', act: 'nothing_running' })
    expect(sm.calls.length).toBe(0)
    const sched = await h.rt.startRun({ principal: { kind: 'schedule', scheduleId: 's1' }, prompt: 'Reply to new posts on reddit.com/r/acirabrowser', typed: true } as never)
    await h.waitFor(() => sm.calls.length > 0, 5000)
    const callsBefore = sm.calls.length
    // Q4: a stray "cancel" in a fresh chat never stops a task elsewhere by itself: the chat lists it with its own Stop
    const runId = await say(h, 'c9', 'cancel')
    const own = ownOf(h, runId)
    expect(own).toMatchObject({ area: 'task', act: 'pick' })
    expect(JSON.parse(String(own!.runs))).toEqual([expect.objectContaining({ id: sched.runId, title: expect.any(String), scheduled: true })])
    await new Promise((r) => setTimeout(r, 300))
    expect(h.rt.getRun(sched.runId)?.state).toBe('running')
    expect(sm.calls.length).toBe(callsBefore)
    h.rt.stop(sched.runId)
  })
})

describe('words typed in the schedule\'s own chat while its run works', () => {
  it('are answered at once in that chat (never queued for the model): the schedule is off and its run stopped', async () => {
    const { h, sm, setEnabled } = setUp([REDDIT, DAILY], [{ text: 'Reading reddit', hang: true }])
    const sched = await h.rt.startRun({ principal: { kind: 'schedule', scheduleId: 's1' }, prompt: 'Reply to new posts on reddit.com/r/acirabrowser', typed: true } as never)
    await h.waitFor(() => sm.calls.length > 0, 5000)
    const callsBefore = sm.calls.length
    const out = await h.rt.send({ chatId: sched.chatId, text: 'stop the hourly thing qasap', typed: true } as never)
    expect(out).toMatchObject({ runId: sched.runId, queued: false })
    expect(noticeOf(h, sched.runId)?.values).toMatchObject({ act: 'off', ids: 's1', stopped: 1 })
    expect(setEnabled).toHaveBeenCalledWith('s1', false)
    await h.waitFor(() => h.rt.getRun(sched.runId)?.state === 'stopped', 5000)
    expect(sm.calls.length).toBe(callsBefore)
  })
})

describe('the agent\'s other own things (founder: "remove stuff like schedules etc from the chat")', () => {
  it('"stop the task" in an idle chat lists the task working in another chat; words that name it stop it; in its own chat it is the Stop', async () => {
    const { h, sm } = setUp([], [{ text: 'Reading', hang: true }])
    const other = await h.rt.send({ chatId: 'busy', text: 'read the docs about Lyon', typed: true } as never)
    await h.waitFor(() => sm.calls.length > 0, 5000)
    try { h.rt.markCardApplied(other.runId) } catch { /* no card */ }
    const callsBefore = sm.calls.length
    const runId = await say(h, 'idle', 'stop the task')
    expect(ownOf(h, runId)).toMatchObject({ area: 'task', act: 'pick' })
    expect(JSON.parse(String(ownOf(h, runId)!.runs)).map((r: { id: string }) => r.id)).toEqual([other.runId])
    expect(h.rt.getRun(other.runId)?.state).not.toBe('stopped')
    // the words name that task: it is stopped at once
    const named = await say(h, 'idle2', 'stop the lyon task')
    expect(ownOf(h, named)).toMatchObject({ area: 'task', act: 'stopped', count: 1, scheduled: 0 })
    await h.waitFor(() => h.rt.getRun(other.runId)?.state === 'stopped', 5000)
    expect(sm.calls.length).toBe(callsBefore)
    const again = await h.rt.send({ chatId: 'busy2', text: 'read the docs about Paris', typed: true } as never)
    await h.waitFor(() => sm.calls.length > callsBefore, 5000)
    const out = await h.rt.send({ chatId: 'busy2', text: 'cancel the current task', typed: true } as never)
    expect(out).toMatchObject({ runId: again.runId, queued: false })
    await h.waitFor(() => h.rt.getRun(again.runId)?.state === 'stopped', 5000)
  })

  it('a saved skill: removal asks once in the chat (nothing removed here); a settings question is one line to its page', async () => {
    const { h, sm } = setUp([])
    h.rt.useSchedules({ list: () => [], setEnabled: () => undefined, skills: () => [{ id: 'k1', name: 'Inbox digest', description: 'Summarise my inbox' }, { id: 'k2', name: 'Reddit replier', description: 'Reply on reddit' }] })
    const rm = await say(h, 'k-a', 'remove my reddit skill')
    expect(ownOf(h, rm)).toMatchObject({ area: 'skill', act: 'delete_ask', ids: 'k2', title: 'Reddit replier' })
    const off = await say(h, 'k-b', 'turn off the inbox skill')
    expect(ownOf(h, off)).toMatchObject({ area: 'skill', act: 'off_ask', ids: 'k1' })
    const rules = await say(h, 'k-c', 'how do I change your rules?')
    expect(ownOf(h, rules)).toMatchObject({ area: 'settings', page: 'rules' })
    const mem = await say(h, 'k-d', 'Lösche meine Erinnerungen')
    expect(ownOf(h, mem)).toMatchObject({ area: 'settings', page: 'memory' })
    expect(sm.calls.length).toBe(0)
  })
})

describe('a stop that names a running task (SS2-1)', () => {
  it('"stop the music" never stops a running music task; a vague named stop lists the matches and stops nothing', async () => {
    const { h, sm } = setUp([], [{ text: 'Reading', hang: true }])
    const a = await h.rt.send({ chatId: 'm1', text: 'find music festival tickets in Berlin', typed: true } as never)
    const b = await h.rt.send({ chatId: 'm2', text: 'compare music streaming prices', typed: true } as never)
    await h.waitFor(() => sm.calls.length >= 2, 5000)
    for (const id of [a.runId, b.runId]) { try { h.rt.markCardApplied(id) } catch { /* no card */ } }
    const plain = await h.rt.send({ chatId: 'm3', text: 'stop the music', typed: true } as never)
    await new Promise((r) => setTimeout(r, 400))
    expect(ownOf(h, plain.runId)).toBeUndefined()
    expect(h.rt.getRun(a.runId)?.state).not.toBe('stopped')
    h.rt.stop(plain.runId) // "stop the music" ran as an ordinary task of its own (its title holds "music" too)
    await h.waitFor(() => h.rt.getRun(plain.runId)?.state === 'stopped', 5000)
    const vague = await say(h, 'm4', 'stop the music task')
    const own = ownOf(h, vague)
    expect(own).toMatchObject({ area: 'task', act: 'pick' })
    expect(JSON.parse(String(own!.runs)).map((r: { id: string }) => r.id).sort()).toEqual([a.runId, b.runId].sort())
    expect(h.rt.getRun(a.runId)?.state).not.toBe('stopped')
    expect(h.rt.getRun(b.runId)?.state).not.toBe('stopped')
    const exact = await say(h, 'm5', 'stop the berlin festival task')
    expect(ownOf(h, exact)).toMatchObject({ area: 'task', act: 'stopped', count: 1 })
    await h.waitFor(() => h.rt.getRun(a.runId)?.state === 'stopped', 5000)
    expect(h.rt.getRun(b.runId)?.state).not.toBe('stopped')
    h.rt.stop(b.runId)
  })
})

describe('everything else keeps its own flow', () => {
  it.each(['post my replies every hour', 'check reddit hourly and summarise', 'email my rules to sam', 'never ask me before posting'])('%s: not answered as the agent\'s own thing', async (text) => {
    const { h } = setUp([REDDIT])
    const runId = await say(h, 'c-' + text.length, text)
    expect(noticeOf(h, runId)).toBeUndefined()
    expect(ownOf(h, runId)).toBeUndefined()
  })

  it('an ordinary task that mentions an hour still goes to the model (its plan and schedule flow as before)', async () => {
    const { h, sm, begin, setEnabled } = setUp([REDDIT])
    const runId = await say(h, 'c10', 'check reddit every hour and summarise')
    expect(noticeOf(h, runId)).toBeUndefined()
    expect(sm.calls.length).toBeGreaterThan(0)
    expect(begin).toHaveBeenCalled()
    expect(setEnabled).not.toHaveBeenCalled()
  })

  it('the same words NOT typed by the person (a paste, a page, a schedule, an outside agent) never touch a schedule', async () => {
    const { h, sm, setEnabled } = setUp([REDDIT])
    const pasted = await say(h, 'c11', 'stop the hourly thing', false)
    expect(noticeOf(h, pasted)).toBeUndefined()
    expect(sm.calls.length).toBeGreaterThan(0)
    const viaSchedule = await h.rt.startRun({ principal: { kind: 'schedule', scheduleId: 's1' }, prompt: 'turn off the schedule', typed: true } as never)
    await h.waitFor(() => ['done', 'stopped', 'error'].includes(h.rt.getRun(viaSchedule.runId)?.state ?? ''), 5000)
    expect(noticeOf(h, viaSchedule.runId)).toBeUndefined()
    expect(setEnabled).not.toHaveBeenCalled()
  })
})
