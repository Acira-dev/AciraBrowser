// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Missed runs: one line per schedule (not one per missed day), Run now runs once, Dismiss clears them all, and Dismiss all
// when several schedules are listed. "Run now" on a schedule or a missed line takes the person to the chat of that run.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { SchedulesSection } from './SchedulesSection'
import { groupMissed, type ScheduleItem } from './model'

const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 's1', title: 'Weekday news headlines', prompt: 'Headlines', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first', nextRunAt: Date.now() + 3_600_000,
  enabled: true, description: 'Every weekday at 08:00', ...over,
})
const DAY = 86_400_000
const missed = (id: string, scheduleId: string, daysAgo: number) => ({ id, scheduleId, dueAt: Date.now() - daysAgo * DAY, status: 'missed' as const })

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
let state: { schedules: ScheduleItem[]; missed: any[]; proposals: any[]; startAtLogin: boolean }
beforeEach(() => {
  state = { schedules: [item(), item({ id: 's2', title: 'Weekly report' })], missed: [], proposals: [], startAtLogin: false }
  handlers = { 'schedules.list': () => ({ ok: true, ...state }), 'skills.list': () => [], 'shell.expand': () => ({ ok: true }) }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'settings', chatId: 'chat-start', view: 'chat', prefs: {} }))
})
afterEach(() => {
  setIpcForTests(undefined)
  appStore.set((s) => ({ ...s, surface: 'side' }))
})
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])

describe('groupMissed', () => {
  it('one group per schedule, newest due time first, with every stored id', () => {
    const g = groupMissed([missed('a', 's1', 5), missed('b', 's1', 1), missed('c', 's2', 3)])
    expect(g).toEqual([
      { scheduleId: 's1', ids: ['b', 'a'], count: 2, lastDueAt: expect.any(Number), why: 'closed', sameWhy: true },
      { scheduleId: 's2', ids: ['c'], count: 1, lastDueAt: expect.any(Number), why: 'closed', sameWhy: true },
    ])
  })
})

describe('Missed runs on the Schedules page', () => {
  it('twelve missed days of one schedule are ONE line that says how many and when the last was due', async () => {
    state.missed = Array.from({ length: 12 }, (_, i) => missed(`m${i}`, 's1', i + 1))
    render(<SchedulesSection />)
    const rows = await screen.findAllByTestId('missed-run')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('Weekday news headlines missed 12 runs while Acira was closed; last due yesterday')
    expect(screen.queryByRole('button', { name: 'Dismiss all' })).toBeNull() // one schedule: nothing to clear at once
  })

  it('Dismiss clears every missed run of that schedule; Run now runs ONCE and clears the rest', async () => {
    state.missed = [missed('m1', 's1', 3), missed('m2', 's1', 2), missed('m3', 's1', 1)]
    handlers['schedules.answer'] = () => ({ ok: true })
    render(<SchedulesSection />)
    const row = await screen.findByTestId('missed-run')
    fireEvent.click(within(row).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(calls('schedules.answer')).toHaveLength(3))
    expect(calls('schedules.answer')).toEqual(expect.arrayContaining([1, 2, 3].map((n) => ({ kind: 'missed', scheduleRunId: `m${n}`, action: 'dismiss' }))))
  })

  it('Run now on a group runs the newest once, dismisses the older ones, and opens the chat of the run', async () => {
    state.missed = [missed('m1', 's1', 3), missed('m2', 's1', 2), missed('m3', 's1', 1)]
    handlers['schedules.answer'] = (p) => (p.action === 'run_now' ? { ok: true, run: { id: p.scheduleRunId, runId: 'run-7' }, chatId: 'chat-7' } : { ok: true })
    render(<SchedulesSection />)
    const row = await screen.findByTestId('missed-run')
    fireEvent.click(within(row).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('schedules.answer')).toHaveLength(3))
    expect(calls('schedules.answer').filter((p: any) => p.action === 'run_now')).toEqual([{ kind: 'missed', scheduleRunId: 'm3', action: 'run_now' }])
    expect(calls('schedules.answer').filter((p: any) => p.action === 'dismiss').map((p: any) => p.scheduleRunId).sort()).toEqual(['m1', 'm2'])
    await waitFor(() => expect(calls('shell.expand')).toContainEqual({ showChat: 'chat-7' }))
  })

  it('several schedules: one line each and a single Dismiss all that clears every stored run', async () => {
    state.missed = [missed('a1', 's1', 2), missed('a2', 's1', 1), missed('b1', 's2', 4)]
    handlers['schedules.answer'] = () => ({ ok: true })
    render(<SchedulesSection />)
    expect(await screen.findAllByTestId('missed-run')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss all' }))
    await waitFor(() => expect(calls('schedules.answer')).toHaveLength(3))
    expect(calls('schedules.answer').every((p: any) => p.action === 'dismiss')).toBe(true)
  })

  it('Run now on a schedule takes the person to the chat of that run', async () => {
    handlers['schedules.upsert'] = () => ({ ok: true, chatId: 'chat-9' })
    render(<SchedulesSection />)
    const list = await screen.findByRole('list', { name: 'Scheduled tasks' })
    fireEvent.click(within(list).getAllByRole('button', { name: 'Run now' })[0]!)
    await waitFor(() => expect(calls('shell.expand')).toContainEqual({ showChat: 'chat-9' }))
  })

  it('on the chat surface the same step simply shows the chat', async () => {
    appStore.set((s) => ({ ...s, surface: 'side' }))
    handlers['schedules.upsert'] = () => ({ ok: true, chatId: 'chat-9' })
    render(<SchedulesSection />)
    const list = await screen.findByRole('list', { name: 'Scheduled tasks' })
    fireEvent.click(within(list).getAllByRole('button', { name: 'Run now' })[0]!)
    await waitFor(() => expect(appStore.get().chatId).toBe('chat-9'))
    expect(calls('shell.expand')).toEqual([])
  })
})
