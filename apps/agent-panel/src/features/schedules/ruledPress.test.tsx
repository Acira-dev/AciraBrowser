// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (review round): the keys that start a scheduled task now.
//   Finding 3: the core takes such a start only right after a real press (desktop/agent/bridge.cjs needsTrustedInput), so every key must make its call inside the press itself, never after another answer.
//   Finding 5: a start that could not happen now is said where the person pressed, in plain words with the reason, never by silence and never by the core's own English.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScheduledList } from '../../chats/ScheduledList'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { schedulesStore } from './chatSchedules'
import { ScheduleMissedLine } from './ScheduleEvents'
import { RunWithMe, ScheduleLine } from './ScheduleLine'
import { SchedulesSection } from './SchedulesSection'
import type { ScheduleItem } from './model'

const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 's1', chatId: 'chat-1', title: 'Daily check-in', prompt: 'Fill in the form', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first',
  nextRunAt: Date.now() + 3_600_000, enabled: true, description: 'Every weekday at 08:00', ...over,
})
const NEEDS = { id: 'r', scheduleId: 's1', dueAt: 1, status: 'needs_you' as const, needs: { cls: 'submit_form', site: 'forms.test' } }
const MISSED = { id: 'm1', scheduleId: 's1', dueAt: Date.now() - 60_000, status: 'missed' as const }
const BUSY = { ok: false, code: 'could_not_start', why: 'busy', message: 'core words' }
const BUSY_WORDS = 'This could not start now: other tasks are still running. Try again when one of them has finished.'

let schedules: ScheduleItem[], missed: unknown[], history: unknown[], start: unknown, invoke: ReturnType<typeof vi.fn>
const starts = () => invoke.mock.calls.filter((c) => (c[0] === 'schedules.upsert' && (c[1] as any).runNow) || (c[0] === 'schedules.answer' && (c[1] as any).action === 'run_now'))
beforeEach(() => {
  resetRunsForTests()
  schedules = [item()]; missed = []; history = []; start = BUSY
  schedulesStore.set({ loaded: false, schedules: [], missed: [] })
  invoke = vi.fn(async (name: string, p: any) => {
    if (name === 'schedules.list') return p?.history ? { ok: true, history } : { ok: true, schedules, missed, proposals: [], startAtLogin: false }
    if (p?.runNow || p?.action === 'run_now') return start
    return name === 'skills.list' ? { ok: true, skills: [] } : { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'side', chatId: 'chat-1', view: 'chat', prefs: {} }))
})
afterEach(() => setIpcForTests(undefined))

/** Each key: how to bring it on screen, and the element the message must stand in. */
const KEYS: Array<[string, () => Promise<HTMLElement>, () => HTMLElement]> = [
  ['Run now in the menu of the chat\'s schedule line', async () => { render(<ScheduleLine />); fireEvent.click(await screen.findByTestId('schedule-menu')); return screen.getByTestId('schedule-run-now') }, () => screen.getByTestId('schedule-line')],
  ['Run now in the menu of a row in the chats list', async () => { render(<ScheduledList onClose={() => undefined} />); fireEvent.click(await screen.findByTestId('schedule-menu')); return screen.getByTestId('schedule-run-now') }, () => screen.getByTestId('scheduled-item')],
  ['Run with me in the chats list', async () => { schedules = [item({ lastRun: NEEDS })]; render(<ScheduledList onClose={() => undefined} />); return within(await screen.findByTestId('scheduled-needs-you')).getByRole('button', { name: 'Run with me' }) }, () => screen.getByTestId('scheduled-item')],
  ['Run with me at the end of a run in the chat', async () => { schedulesStore.set({ loaded: true, schedules, missed: [] }); const r = render(<div data-testid="end"><RunWithMe scheduleId="s1" /></div>); return r.getByTestId('run-with-me') }, () => screen.getByTestId('end')],
  ['Run now on a missed task in the chat\'s schedule line', async () => { missed = [MISSED]; render(<ScheduleLine />); return within(await screen.findByTestId('schedule-line-missed')).getByRole('button', { name: 'Run now' }) }, () => screen.getByTestId('schedule-line')],
  ['Run now on the "was missed" line in the chat', async () => {
    missed = [MISSED]
    render(<ScheduleMissedLine event={{ type: 'schedule.missed', runId: '', chatId: 'chat-1', scheduleId: 's1', title: 'Daily check-in', seq: 1, at: 1 } as never} chatId="chat-1" runId="" runState="done" />)
    return within(await screen.findByTestId('schedule-missed')).findByRole('button', { name: 'Run now' })
  }, () => screen.getByTestId('schedule-missed')],
  ['Run now on a missed task in Settings', async () => { missed = [MISSED]; render(<SchedulesSection />); return within(await screen.findByTestId('missed-run')).getByRole('button', { name: 'Run now' }) }, () => screen.getByTestId('missed-run')],
  ['Run now on a row in Settings', async () => { render(<SchedulesSection />); return within(await screen.findByRole('list', { name: 'Scheduled tasks' })).getByRole('button', { name: 'Run now' }) }, () => screen.getByRole('list', { name: 'Scheduled tasks' })],
  ['Run with me on a row in Settings', async () => { schedules = [item({ lastRun: NEEDS })]; render(<SchedulesSection />); return within(await screen.findByRole('list', { name: 'Scheduled tasks' })).getByRole('button', { name: 'Run with me' }) }, () => screen.getByRole('list', { name: 'Scheduled tasks' })],
  ['Run with me in the History of Settings', async () => {
    history = [{ id: 'h1', runId: 'x1', dueAt: 1, startedAt: 1, status: 'needs_you', needs: { help: 'login' }, line: 'x' }]
    render(<SchedulesSection />); fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    return within(await screen.findByRole('list', { name: 'Recent runs' })).getByRole('button', { name: 'Run with me' })
  }, () => screen.getByRole('list', { name: 'Recent runs' })],
  ['Run now on a missed run in the History of Settings', async () => {
    history = [{ id: 'm1', dueAt: 1, status: 'missed', line: 'x' }]
    render(<SchedulesSection />); fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    return within(await screen.findByRole('list', { name: 'Recent runs' })).getByRole('button', { name: 'Run now' })
  }, () => screen.getByRole('list', { name: 'Recent runs' })],
]

describe.each(KEYS)('%s', (_name, key, place) => {
  it('makes its call inside the press, and says there why it could not start now', async () => {
    const k = await key()
    expect(starts()).toHaveLength(0)
    fireEvent.click(k)
    expect(starts()).toHaveLength(1) // no waiting in between: the same gesture the shell checks (finding 3)
    await waitFor(() => expect(place()).toHaveTextContent(BUSY_WORDS))
    expect(document.body.textContent).not.toContain('core words')
    expect(document.body.textContent!.split(BUSY_WORDS)).toHaveLength(2) // once
  })
})

it('the missed task stays offered after a start that could not happen, and no other missed run of it is cleared', async () => {
  missed = [MISSED, { ...MISSED, id: 'm0', dueAt: MISSED.dueAt - 86_400_000 }]
  render(<ScheduleLine />)
  fireEvent.click(within(await screen.findByTestId('schedule-line-missed')).getByRole('button', { name: 'Run now' }))
  await waitFor(() => expect(screen.getByTestId('schedule-line')).toHaveTextContent(BUSY_WORDS))
  expect(invoke.mock.calls.filter((c) => (c[1] as any)?.action === 'dismiss')).toHaveLength(0)
  expect(screen.getByTestId('schedule-line-missed')).toBeInTheDocument()
})

it.each([
  ['away', undefined, 'This could not start now: Acira’s safety check could not be reached. Nothing was done. Try again in a moment.'],
  ['paused', undefined, 'This could not start now: the agent is paused.'],
  ['no_window', undefined, 'This could not start now: Acira has no window open to work in.'],
  ['refused', 'none_left', 'This could not start now: you have used all your credits for this month.'],
  ['refused', 'signin_required', 'This could not start now: you are signed out. Sign in to Acira first.'],
  ['refused', 'device_revoked', 'This could not start now. This computer is no longer linked to your account.'],
  ['refused', 'something_new', 'This could not start now. Try again in a moment.'],
  ['error', undefined, 'This could not start now. Try again in a moment.'],
])('the reason in plain words: %s %s', async (why, reason, words) => {
  start = { ok: false, code: 'could_not_start', why, ...(reason ? { reason } : {}), message: 'core words' }
  schedulesStore.set({ loaded: true, schedules, missed: [] })
  render(<RunWithMe scheduleId="s1" />)
  fireEvent.click(screen.getByTestId('run-with-me'))
  expect(await screen.findByRole('alert')).toHaveTextContent(words)
})
