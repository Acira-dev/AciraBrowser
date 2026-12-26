// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (review round, findings 4, 6, 7, 8, 10, 11): how a run ended is decided once, in the core, and stands on its last state event (`ended`). Every place of the panel that says how a task ended reads
// that: the replay, the screen reader, the Activity sheet, the light in the chat's head, the chat itself, the lists of chats, the notice of another chat and the task's history. None calls it finished, and only the person's own Stop was pressed.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEnding, RunEvent } from '@contracts'
import { announcementsFor } from '../app/Announcer'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { Messages } from '../chat/Messages'
import { groupChats } from '../chats/ChatsPopover'
import { checkRuns, noticesStore, resetNoticesForTests } from '../chats/notices'
import { statusWord } from '../chats/rowWords'
import { describeMarker } from '../features/replay/plan'
import { feature } from '../features/schedules'
import { ScheduleHistory } from '../features/schedules/ScheduleHistory'
import { setIpcForTests } from '../ipc/client'
import { normalizeChat } from '../ipc/normalize'
import type { ChatSummary } from '../ipc/types'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { ActivitySheet } from './ActivitySheet'
import { endedAs, endLight } from './endState'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const T0 = Date.now()
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: T0 + seq * 1000 })
const running = { ...b(1), type: 'run.state', state: 'running' } as RunEvent
const fired = { ...b(2), type: 'schedule.fired', scheduleId: 's1' } as RunEvent
const held = (...ruleIds: string[]) => ({ ...b(3), type: 'step', step: { workerId: 'w0', tool: 'act', kind: 'click', profile: HOME, summary: 'Send the form', delivery: 'not_sent', actionClass: 'submit_form', origin: 'https://forms.test', ruleIds: ['unattended.no_person', ...ruleIds] } }) as RunEvent
const stopped = (reason: string, ended?: RunEnding) => [{ ...b(4), type: 'run.state', state: 'stopping', reason }, { ...b(5), type: 'run.state', state: 'stopped', ...(ended ? { ended } : {}) }] as RunEvent[]
const done = (ended?: RunEnding) => [{ ...b(5), type: 'run.state', state: 'done', ...(ended ? { ended } : {}) }] as RunEvent[]
const NEEDS = [held(), ...stopped('needs_you', { as: 'needs_you' })], AWAY = [held('guard.away'), ...stopped('no_safety_check', { as: 'away' })]
const LIMIT = done({ as: 'limit', limit: 'long' }), STUCK = done({ as: 'limit', limit: 'stuck' }), CREDITS = stopped('guard_credits_out', { as: 'limit', limit: 'plan' })
const run = () => runsStore.get().runs.r1!
const load = (...events: RunEvent[]) => ingestEvents([running, fired, ...events])
beforeEach(() => {
  setRegistryForTests(buildRegistry({ schedules: { feature } }))
  resetRunsForTests(); resetNoticesForTests()
  setIpcForTests({ invoke: (async () => ({ ok: true, schedules: [], missed: [] })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  appStore.set((s) => ({ ...s, chatId: 'c1', chats: [], activityRunId: undefined }))
})
afterEach(() => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('finding 4: the end of the replay', () => {
  const says = (kind: 'stop' | 'run', tpl: string, values?: Record<string, string>) => describeMarker({ id: 'x', tMs: 0, kind, severity: 'info', tpl: `replay.run.${tpl}`, eventSeq: 1, ...(values ? { values } : {}) } as never).label
  it.each([
    ['stop', 'stopped', { end: 'needs_you' }, 'Stopped at a step that needs you'],
    ['stop', 'stopped', { end: 'away' }, 'Stopped: the safety check could not be reached'],
    ['stop', 'stopped', { end: 'limit', limit: 'plan' }, 'Paused at a limit'],
    ['stop', 'stopped', { end: 'acira' }, 'Task stopped'],
    ['run', 'done', { end: 'limit', limit: 'long' }, 'Paused at a limit'],
    ['run', 'done', { end: 'limit', limit: 'stuck' }, 'Stopped early: its steps kept failing'],
    // what must not change
    ['stop', 'stopping', undefined, 'You pressed Stop'],
    ['stop', 'stopped', undefined, 'Task stopped'],
    ['run', 'done', undefined, 'Task finished'],
  ] as const)('%s %s %j: %s', (kind, tpl, values, label) => {
    expect(says(kind, tpl, values as never)).toBe(label)
  })
})

describe('finding 6: the screen reader', () => {
  const said = (...events: RunEvent[]) => {
    load()
    const before = runsStore.get()
    ingestEvents(events)
    return announcementsFor(before, runsStore.get(), 'c1').map((a) => a.text).join(' ')
  }
  it('needs you: names the step', () => { expect(said(...NEEDS)).toMatch(/^It stopped before a step that needs you: .+, forms\.test\.$/) }) // one sentence: RULED 25 Dec 2026 (review round, small b)
  it('a limit', () => { expect(said(...LIMIT)).toBe('Paused at a limit') })
  it('credits used up', () => { expect(said(...CREDITS)).toBe('Paused at a limit') })
  it('cut short after failed steps', () => { expect(said(...STUCK)).toBe('It stopped early because its steps kept failing. Open it to check what was done.') })
  it('the safety check was away', () => { expect(said(...AWAY)).toMatch(/^Acira’s safety check could not be reached/) })
  it('what must not change: finished, and the person\'s Stop', () => {
    expect(said(...done())).toBe('Task finished.')
    cleanup(); resetRunsForTests()
    expect(said(...stopped('user'))).toMatch(/^Task stopped\./)
  })
})

describe('finding 7: the Activity sheet and the light in the head', () => {
  const sheet = () => { appStore.set((s) => ({ ...s, activityRunId: 'r1' })); render(<ActivitySheet />); return screen.getByTestId('activity-summary').textContent }
  it.each([['needs you', NEEDS, /^Needs you/, 'needs'], ['a limit', LIMIT, /^Paused at a limit/, 'paused'], ['credits', CREDITS, /^Paused at a limit/, 'paused'], ['the check was away', AWAY, /^Didn’t finish/, 'paused'], ['finished', done(), /^Done/, 'done'], ['the person\'s Stop', stopped('user'), /^Stopped/, 'paused']] as const)('%s', (_n, events, words, light) => {
    load(...events)
    expect(sheet()).toMatch(words)
    expect(endLight(run())).toBe(light)
  })
  it('a receipt\'s line begins with the same words', () => {
    load({ ...b(4), type: 'receipt', receipt: { runId: 'r1', durationMs: 9000, steps: 3, approvals: 0, blocked: 1, quarantines: 0, autoCleared: 0, secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, profilesUsed: [], modelUsed: '' } } as never, ...LIMIT)
    expect(sheet()).toMatch(/^Paused at a limit · /)
  })
})

describe('finding 8: one decision', () => {
  it('the word on the last event is the one that counts; an older run without it is read as before', () => {
    load(...STUCK)
    expect(run().ended).toEqual({ as: 'limit', limit: 'stuck' })
    expect(endedAs(run())).toBe('limit')
    resetRunsForTests()
    load({ ...b(3), type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_steps' } } as RunEvent, ...done())
    expect(endedAs(run())).toBe('limit')
  })
  it('a run cut short after failed steps has no mark of a finished task and says why under its answer', () => {
    load({ ...b(3), type: 'step', step: { workerId: 'w0', tool: 'act', kind: 'click', profile: HOME, summary: 'Click', delivery: 'failed', actionClass: 'click' } } as never, { ...b(4), type: 'receipt', receipt: { runId: 'r1', durationMs: 9000, steps: 1, approvals: 0, blocked: 0, quarantines: 0, autoCleared: 0, secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, profilesUsed: [], modelUsed: '' } } as never, ...STUCK)
    render(<Messages chatId="c1" messages={[{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Fill in the form' }] } as UIMessage, { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'I could not send it.' }], metadata: { runId: 'r1' } } as UIMessage]} streaming={false} onRunAgain={vi.fn()} />)
    expect(document.body.textContent).toContain('Stopped early: its steps kept failing')
  })
  it('the task\'s history says it with the same words, from its own status', async () => {
    const rows = [{ id: 'h1', dueAt: T0, status: 'limit', limit: 'stuck', line: 'x' }, { id: 'h2', dueAt: T0, status: 'error', note: 'away', line: 'x' }]
    setIpcForTests({ invoke: (async () => ({ ok: true, history: rows })) as never })
    render(<ScheduleHistory scheduleId="s1" now={T0} />)
    await waitFor(() => expect(document.body.textContent).toContain('It stopped early because its steps kept failing'))
    expect(document.body.textContent).toContain('Acira’s safety check could not be reached')
    expect(document.body.textContent).not.toMatch(/Finished|needs you/i)
    expect(screen.queryByRole('button', { name: 'Run with me' })).toBeNull() // it is not the person that was missing
  })
})

describe('finding 11: the safety check was away', () => {
  it('the chat says that, not that the person is needed for the step; never done, never "Stopped"', () => {
    load(...AWAY)
    render(<Messages chatId="c1" messages={[{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Fill in the form' }] } as UIMessage]} streaming={false} onRunAgain={vi.fn()} />)
    const line = screen.getByTestId('stopped-line')
    expect(line).toHaveAttribute('data-code', 'no_safety_check')
    // RULED 25 Dec 2026 (review round, small b and c): said once, on the line that opens its steps, as for a run that needs the person
    expect(document.querySelector('.ap-log__toggle')).toHaveTextContent(/^Acira’s safety check could not be reached, so it stopped before a step it could not check\. Nothing after that was done\.$/)
    expect(document.body.textContent!.match(/safety check could not be reached/g)).toHaveLength(1)
    expect([...line.querySelectorAll('button')].map((x) => x.textContent)).toEqual(['Run again'])
    expect(document.body.textContent).not.toMatch(/needs you|Stopped after|You pressed/i)
  })
  it('the lists and the notice of another chat say it did not finish', () => {
    expect(statusWord('stopped', 'away')).toBe('Didn’t finish')
    expect(normalizeChat({ id: 'a', ended: 'away' })).toMatchObject({ ended: 'away' })
    appStore.set((s) => ({ ...s, chatId: 'open' }))
    load(); checkRuns()
    ingestEvents(AWAY); checkRuns()
    expect(noticesStore.get().list.map((n) => n.kind)).toEqual(['error'])
  })
})

describe('finding 10: the list\'s own filter', () => {
  const chat = (id: string, more: Partial<ChatSummary>): ChatSummary => ({ id, title: id, updatedAt: T0, state: 'stopped', ...more })
  const list = [chat('n', { ended: 'needs_you' }), chat('l', { state: 'done', ended: 'limit' }), chat('a', { ended: 'away' }), chat('s', {}), chat('d', { state: 'done' })]
  const ids = (filter: 'needs' | 'stopped' | 'done' | 'running') => groupChats(list, runsStore.get(), '', undefined, { filter }).map((r) => r.id).sort()
  it('a chat that stopped because it needs the person is under "Needs you", not under "Stopped"', () => {
    expect(ids('needs')).toEqual(['n'])
    expect(ids('stopped')).toEqual(['a', 'l', 's'])
    expect(ids('done')).toEqual(['d'])
    expect(ids('running')).toEqual([])
  })
})
