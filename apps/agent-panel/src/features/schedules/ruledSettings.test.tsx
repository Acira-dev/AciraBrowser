// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026: Settings > Schedules and the schedule's forms after the real-app test: a run that needs the person is never "finished" and has one key (R3), the plan's limit is said where the
// person is (F3), a one-time task that is over is "Done" with nothing to switch (F5), what cannot be read or is too long keeps Save off with a plain sentence (F6, F7), an open History follows (F9).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { schedulesStore } from './chatSchedules'
import { ScheduleEditor } from './ScheduleEditor'
import { ScheduleHistory } from './ScheduleHistory'
import { SchedulesSection } from './SchedulesSection'
import type { ScheduleItem } from './model'

const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 's1', chatId: 'chat-1', title: 'Daily check-in', prompt: 'Fill in the form', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first',
  nextRunAt: Date.now() + 3_600_000, enabled: true, description: 'Every weekday at 08:00', ...over,
})
const LIMIT = { ok: false, code: 'plan_limit', limit: 'schedules', max: 3, message: 'Free includes 3 scheduled tasks.' }
let schedules: ScheduleItem[], history: any[], answers: Record<string, (p: any) => unknown>, invoke: ReturnType<typeof vi.fn>, scrolled: Element[]
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1] as any)
beforeEach(() => {
  resetRunsForTests()
  schedules = [item()]; history = []; answers = {}; scrolled = []
  schedulesStore.set({ loaded: false, schedules: [], missed: [] })
  invoke = vi.fn(async (name: string, p: any) => answers[name]?.(p) ?? (name === 'schedules.list' ? (p?.history ? { ok: true, history } : { ok: true, schedules, missed: [], proposals: [], startAtLogin: false }) : name === 'skills.list' ? [] : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  Element.prototype.scrollIntoView = function () { scrolled.push(this) }
})
afterEach(() => setIpcForTests(undefined))
const typeIn = (label: string, text: string) => { const f = screen.getByLabelText(label); fireEvent.change(f, { target: { value: text } }); fireEvent.blur(f) }

describe('R3: a run that needs the person, or reached a limit', () => {
  it('the row says so in plain words with the step, and its one key runs the task with the person', async () => {
    schedules = [item({ lastRun: { id: 'r', scheduleId: 's1', dueAt: Date.now() - 1000, status: 'needs_you', needs: { cls: 'submit_form', site: 'forms.test' } } })]
    answers['schedules.upsert'] = () => ({ ok: true, chatId: 'chat-1' })
    render(<SchedulesSection />)
    const list = await screen.findByRole('list', { name: 'Scheduled tasks' })
    expect(list.textContent).toContain('Last: needs you today at')
    expect(list.textContent).toMatch(/It stopped before a step that needs you: .+, forms\.test\./) // one sentence: RULED 25 Dec 2026 (review round, small b)
    expect(list.textContent).not.toMatch(/finished|Done/)
    fireEvent.click(within(list).getByRole('button', { name: 'Run with me' }))
    await waitFor(() => expect(calls('schedules.upsert')).toEqual([{ runNow: 's1' }]))
    await waitFor(() => expect(appStore.get().chatId).toBe('chat-1'))
  })
  it('History: the same words and key; a limit and a run cut off by closing Acira are said in the person\'s language, not by the core\'s line', async () => {
    const at = Date.now() - 60_000
    history = [
      { id: 'h1', runId: 'x1', dueAt: at, startedAt: at, status: 'needs_you', needs: { help: 'login', site: 'mail.test' }, line: 'core line 1' },
      { id: 'h2', runId: 'x2', dueAt: at - 1, startedAt: at, status: 'limit', limit: 'plan', line: 'core line 2' },
      { id: 'h3', runId: 'x3', dueAt: at - 2, startedAt: at, status: 'error', note: 'closed', line: 'core line 3' },
      { id: 'h4', runId: 'x4', dueAt: at - 3, startedAt: at, status: 'limit', limit: 'long', line: 'core line 4' },
      { id: 'h5', dueAt: at - 4, status: 'missed', note: 'overlap_waiting', line: 'core line 5' }, // RULED 25 Dec 2026 (review round, small a)
    ]
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    const rows = within(await screen.findByRole('list', { name: 'Recent runs' })).getAllByRole('listitem')
    // RULED 25 Dec 2026 (review round, small g): an entry starts with a capital letter
    expect(rows[0]!.textContent).toMatch(/^Needs you .*It stopped before a step that needs you: Sign in, mail\.test\./)
    expect(rows[1]!.textContent).toMatch(/^Paused at a limit .*credits are used up/)
    expect(rows[2]!.textContent).toMatch(/^Did not finish /)
    expect(rows[2]!.textContent).toContain('Not finished: Acira was closed while it was working.')
    expect(rows[3]!.textContent).toContain('ran long')
    expect(rows[4]!.textContent).toContain('Skipped: the run before it was waiting for you.')
    expect(document.body.textContent).not.toMatch(/core line|finished today/i)
    expect(within(rows[0]!).getByRole('button', { name: 'Run with me' })).toBeInTheDocument()
    expect(within(rows[1]!).queryByRole('button', { name: 'Run with me' })).toBeNull()
  })
  // RULED 25 Dec 2026 (review round, small f): old entries that were dealt with long ago kept a strong "Run with me"
  it('History: only the newest run that needs the person has the key, and only while the task still needs them', async () => {
    const at = Date.now() - 60_000
    const run = (id: string, status: string) => ({ id, runId: `x-${id}`, dueAt: at, startedAt: at, status, line: 'x' })
    const missed = { id: 'm', dueAt: at, status: 'missed', line: 'Missed.' }
    const keys = async (rows: object[]) => {
      history = rows
      const { unmount } = render(<ScheduleHistory scheduleId="s1" now={Date.now()} />)
      const li = within(await screen.findByRole('list', { name: 'Recent runs' })).getAllByRole('listitem')
      const with_ = li.flatMap((el, i) => (within(el).queryByRole('button', { name: 'Run with me' }) ? [(rows[i] as { id: string }).id] : []))
      unmount()
      return with_
    }
    expect(await keys([run('a', 'needs_you'), run('b', 'needs_you'), run('c', 'needs_you')])).toEqual(['a'])
    expect(await keys([missed, run('a', 'needs_you'), run('b', 'needs_you')])).toEqual(['a']) // a run that never started settles nothing
    expect(await keys([run('d', 'done'), run('a', 'needs_you')])).toEqual([])
    expect(await keys([run('w', 'running'), run('a', 'needs_you')])).toEqual([]) // it is being dealt with now
  })
  it('a task the person has not confirmed has no such key', async () => {
    schedules = [item({ provenance: 'untrusted', lastRun: { id: 'r', scheduleId: 's1', dueAt: 1, status: 'needs_you' } })]
    render(<SchedulesSection />)
    await screen.findByText('Daily check-in')
    expect(screen.queryByRole('button', { name: 'Run with me' })).toBeNull()
  })
})

describe('F3: the plan\'s limit is said where the person is', () => {
  it('saving a fourth task: inside the open form, brought into view', async () => {
    answers['schedules.upsert'] = () => LIMIT
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'New scheduled task' }))
    const form = screen.getByRole('region', { name: 'New scheduled task' })
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Fourth' } })
    fireEvent.change(within(form).getByLabelText('Task'), { target: { value: 'Do it' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    const note = await waitFor(() => { const n = form.querySelector('[data-plan-limit]'); expect(n).toBeTruthy(); return n! })
    expect(document.querySelectorAll('[data-plan-limit]')).toHaveLength(1)
    expect(scrolled.some((el) => el.contains(note))).toBe(true)
  })
  it('switching a fourth task on: at that task\'s row, brought into view; another act clears it', async () => {
    schedules = [item(), item({ id: 's2', title: 'Second', enabled: false })]
    answers['schedules.upsert'] = () => LIMIT
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'On: Second' }))
    const note = await waitFor(() => { const n = document.querySelector('[data-row="s2"] [data-plan-limit]'); expect(n).toBeTruthy(); return n! })
    expect(document.querySelectorAll('[data-plan-limit]')).toHaveLength(1)
    expect(scrolled.some((el) => el.contains(note))).toBe(true)
    answers['schedules.upsert'] = () => ({ ok: true })
    fireEvent.click(screen.getByRole('checkbox', { name: 'On: Daily check-in' }))
    await waitFor(() => expect(document.querySelector('[data-plan-limit]')).toBeNull())
  })
  it('the chats\' form: under its fields, brought into view', async () => {
    answers['schedules.upsert'] = () => LIMIT
    render(<ScheduleEditor schedule={item()} askDelete={false} onDone={() => undefined} onBack={() => undefined} />)
    fireEvent.click(screen.getByTestId('schedule-sheet-save'))
    const note = await waitFor(() => { const n = screen.getByTestId('schedule-form').querySelector('[data-plan-limit]'); expect(n).toBeTruthy(); return n! })
    expect(scrolled.some((el) => el.contains(note))).toBe(true)
  })
})

// RULED 25 Dec 2026 (review round, small e; seen in the running app)
describe('"That time has already passed."', () => {
  it('the chats\' form: gone once the person changes the repeat; the plan\'s limit stays (it is not about the time)', async () => {
    answers['schedules.upsert'] = () => ({ ok: false, code: 'invalid_schedule', message: 'That time has already passed.' })
    render(<ScheduleEditor schedule={item()} askDelete={false} onDone={() => undefined} onBack={() => undefined} />)
    fireEvent.click(screen.getByTestId('schedule-sheet-save'))
    expect(await screen.findByText('That time has already passed.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Weekly' }))
    expect(screen.queryByText('That time has already passed.')).toBeNull()
    answers['schedules.upsert'] = () => LIMIT
    fireEvent.click(screen.getByTestId('schedule-sheet-save'))
    await waitFor(() => expect(document.querySelector('[data-plan-limit]')).toBeTruthy())
    fireEvent.click(screen.getByRole('radio', { name: 'Daily' }))
    expect(document.querySelector('[data-plan-limit]')).toBeTruthy()
  })
})

describe('F5: a one-time task whose time has passed', () => {
  it('is "Done" with no switch; its time is when it really ran (F12); it can be edited or deleted', async () => {
    const now = new Date(); now.setHours(12, 31, 0, 0)
    schedules = [item({ rrule: 'FREQ=ONCE;BYDATE=20261204;BYHOUR=1;BYMINUTE=36', enabled: false, over: true, nextRunAt: 0, lastRun: { id: 'r', scheduleId: 's1', dueAt: now.getTime() - 8 * 60_000, startedAt: now.getTime(), status: 'done' } })]
    render(<SchedulesSection />)
    const list = await screen.findByRole('list', { name: 'Scheduled tasks' })
    expect(list.textContent).toContain('Done')
    expect(list.textContent).toContain('12:31 PM')
    expect(list.textContent).not.toMatch(/Paused|12:23/)
    expect(within(list).queryByRole('checkbox')).toBeNull()
    expect(within(list).getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  })
  it('one that did not end well is not "Done"', async () => {
    schedules = [item({ enabled: false, over: true, lastRun: { id: 'r', scheduleId: 's1', dueAt: 1, status: 'needs_you' } })]
    render(<SchedulesSection />)
    const list = await screen.findByRole('list', { name: 'Scheduled tasks' })
    expect(list.textContent).toContain('Needs you')
    expect(list.textContent).not.toContain('Done')
  })
})

describe('F6, F7: what cannot be read, and what is too long', () => {
  const save = () => screen.getByTestId('schedule-sheet-save') as HTMLButtonElement
  it('the chats\' form: the typed time stays, a sentence says it, Save is off until it can be read', async () => {
    render(<ScheduleEditor schedule={item()} askDelete={false} onDone={() => undefined} onBack={() => undefined} />)
    typeIn('Time', '25:99')
    expect(screen.getByLabelText('Time')).toHaveValue('25:99')
    expect(screen.getByRole('alert')).toHaveTextContent(/Acira can't read this time\. Write it like 5:30.PM\./)
    expect(save().disabled).toBe(true)
    typeIn('Time', 'at 5')
    expect(save().disabled).toBe(false)
    fireEvent.click(save())
    await waitFor(() => expect(calls('schedules.upsert')[0].schedule.spec).toEqual({ kind: 'weekdays', hour: 5, minute: 0 }))
  })
  it('Settings\' form holds Save the same way', async () => {
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    typeIn('Time', 'later')
    const form = screen.getByRole('region', { name: 'Edit scheduled task' })
    expect(within(form).getByRole('alert')).toHaveTextContent("Acira can't read this time.")
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled()
  })
  it('a name over 120 or a text over 8,000 characters is said plainly, and nothing is sent', async () => {
    const { unmount } = render(<ScheduleEditor schedule={item()} askDelete={false} onDone={() => undefined} onBack={() => undefined} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'x'.repeat(121) } })
    expect(screen.getByRole('alert')).toHaveTextContent('The name is too long: at most 120 characters.')
    expect(save().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'x'.repeat(120) } })
    expect(save().disabled).toBe(false)
    unmount()
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const form = screen.getByRole('region', { name: 'Edit scheduled task' })
    fireEvent.change(within(form).getByLabelText('Task'), { target: { value: 'y'.repeat(8001) } })
    expect(within(form).getByRole('alert')).toHaveTextContent('The task text is too long: at most 8,000 characters.')
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(calls('schedules.upsert')).toEqual([])
  })
})

describe('F9: an open History', () => {
  it('shows a run as it ends, and again when its record (time, steps) arrives', async () => {
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    await screen.findByTestId('history-empty')
    history = [{ id: 'h1', runId: 'run_s', dueAt: Date.now(), startedAt: Date.now(), status: 'done', line: 'Finished.' }]
    const ev = (seq: number, e: object) => ({ runId: 'run_s', chatId: 'chat-1', seq, at: Date.now(), ...e })
    ingestEvents([ev(1, { type: 'run.state', state: 'running' }), ev(2, { type: 'run.state', state: 'done' })] as never)
    expect(await screen.findByText('Finished.')).toBeInTheDocument()
    history = [{ ...history[0], line: 'Finished in 4 s: 2 steps, 0 approvals, 0 blocked.' }]
    ingestEvents([ev(3, { type: 'receipt', receipt: { runId: 'run_s', steps: 2 } })] as never)
    expect(await screen.findByText(/Finished in 4 s/)).toBeInTheDocument()
  })
})
