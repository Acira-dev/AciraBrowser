// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Schedules: list, form -> spec, missed runs, start at login, and the Save / Cancel proposal card.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schedule } from '@contracts'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ScheduleFiredLine, ScheduleMissedLine, ScheduleProposalEvent } from './ScheduleEvents'
import { SchedulesSection } from './SchedulesSection'
import { feature } from './index'
import { emptyForm, formFromRrule, specFromForm, type ScheduleItem } from './model'

/** the house's menu: open it by its button, press the row */
const pick = (label: string, option: string, within_: HTMLElement = document.body) => { fireEvent.click(within(within_).getByRole('button', { name: new RegExp(`^${label}:`) })); fireEvent.click(within(document.body).getByRole('option', { name: option })) }
/** a date or time is taken when the field is left */
const typeIn = (field: HTMLElement, text: string) => { fireEvent.change(field, { target: { value: text } }); fireEvent.blur(field) }

const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 's1', title: 'Morning summary', prompt: 'Summarize my inbox', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first', nextRunAt: Date.now() + 3_600_000,
  enabled: true, description: 'Every weekday at 08:00', ...over,
})

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
let state: { schedules: ScheduleItem[]; missed: any[]; proposals: any[]; startAtLogin: boolean }

beforeEach(() => {
  state = { schedules: [], missed: [], proposals: [], startAtLogin: false }
  handlers = { 'schedules.list': () => ({ ok: true, ...state }), 'skills.list': () => [{ id: 'k1', name: 'Inbox skill' }] }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])

describe('model', () => {
  it('form <-> spec round trip for every kind, and bad input is a plain sentence', () => {
    expect(specFromForm({ ...emptyForm(), frequency: 'weekdays', time: '08:30' })).toEqual({ kind: 'weekdays', hour: 8, minute: 30 })
    expect(specFromForm({ ...emptyForm(), frequency: 'weekly', day: 5, time: '17:00' })).toEqual({ kind: 'weekly', day: 5, hour: 17, minute: 0 })
    expect(specFromForm({ ...emptyForm(), frequency: 'hourly', every: 3, time: '00:15' })).toEqual({ kind: 'hourly', every: 3, minute: 15 })
    expect(specFromForm({ ...emptyForm(), frequency: 'once', date: '2026-12-24', time: '07:00' })).toEqual({ kind: 'once', date: { y: 2026, mo: 12, d: 24 }, hour: 7, minute: 0 })
    expect(specFromForm({ ...emptyForm(), time: '' })).toBe('Pick a time.')
    expect(specFromForm({ ...emptyForm(), time: '25:00' })).toBe('Pick a valid time.')
    const base = { title: 't', prompt: 'p', skillId: '' }
    expect(formFromRrule('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', base)).toMatchObject({ frequency: 'weekdays', time: '08:00' })
    expect(formFromRrule('FREQ=WEEKLY;BYDAY=WE;BYHOUR=9;BYMINUTE=30', base)).toMatchObject({ frequency: 'weekly', day: 3, time: '09:30' })
    expect(formFromRrule('FREQ=HOURLY;INTERVAL=6;BYMINUTE=15', base)).toMatchObject({ frequency: 'hourly', every: 6, time: '00:15' })
    expect(formFromRrule('FREQ=ONCE;BYDATE=20261224;BYHOUR=7;BYMINUTE=0', base)).toMatchObject({ frequency: 'once', date: '2026-12-24' })
    expect(formFromRrule('FREQ=MONTHLY', base)).toBeUndefined()
  })
})

describe('Schedules section', () => {
  it('lists schedules with plain words, next and last run, and toggles/runs/deletes through main', async () => {
    state.schedules = [item({ lastRun: { id: 'r', scheduleId: 's1', dueAt: Date.now() - 86_400_000, status: 'done' } })]
    handlers['schedules.upsert'] = () => ({ ok: true })
    handlers['schedules.delete'] = () => ({ ok: true })
    render(<SchedulesSection />)
    const list = await screen.findByRole('list', { name: 'Scheduled tasks' })
    expect(within(list).getByText('Morning summary')).toBeInTheDocument()
    expect(within(list).getByText(/Every weekday at 8:00 AM/)).toBeInTheDocument()
    expect(within(list).getByText(/Next: .*Last: finished/)).toBeInTheDocument()
    fireEvent.click(within(list).getByLabelText('On: Morning summary'))
    await waitFor(() => expect(calls('schedules.upsert')).toContainEqual({ enable: { id: 's1', enabled: false } }))
    fireEvent.click(within(list).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('schedules.upsert')).toContainEqual({ runNow: 's1' }))
    fireEvent.click(within(list).getByRole('button', { name: 'Delete' }))
    fireEvent.click(within(list).getByRole('button', { name: 'Delete' })) // asks once first: the same button now confirms
    await waitFor(() => expect(calls('schedules.delete')).toEqual([{ id: 's1' }]))
  })

  it('the schedule dialog says plainly that scheduled tasks run only while Acira is open, with the switch for the background setting; the switch writes behaviour.runInBackground', async () => {
    handlers['settings.set'] = () => ({ ok: true })
    render(<SchedulesSection />)
    expect(await screen.findByText('No scheduled tasks yet')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'New scheduled task' })).toEqual([screen.getByTestId('empty-note').querySelector('button')]) // the one button belongs to the empty note
    fireEvent.click(screen.getByRole('button', { name: 'New scheduled task' }))
    expect(await screen.findByText('Scheduled tasks run only while Acira is open.')).toBeInTheDocument()
    const toggle = screen.getByRole('switch', { name: 'Keep Acira running in the background for scheduled tasks' })
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    await waitFor(() => expect(calls('settings.set')).toContainEqual({ key: 'behaviour.runInBackground', value: true }))
  })

  it('new scheduled task: the form sends a spec, never a free-form rule', async () => {
    handlers['schedules.upsert'] = () => ({ ok: true })
    render(<SchedulesSection />)
    expect(await screen.findByText('No scheduled tasks yet')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'New scheduled task' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Digest' } })
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Summarize my inbox' } })
    pick('Repeat', 'Hourly')
    pick('Every', '6 hours')
    expect(screen.getByLabelText('At minute')).toBeInTheDocument()
    pick('Repeat', 'Weekly')
    pick('Day', 'Friday')
    typeIn(screen.getByLabelText('Time'), '5:30 PM')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('schedules.upsert')).toHaveLength(1))
    expect(calls('schedules.upsert')[0]).toEqual({ schedule: { title: 'Digest', prompt: 'Summarize my inbox', spec: { kind: 'weekly', day: 5, hour: 17, minute: 30 } } })
  })

  it('edit prefills from the schedule and keeps its id; a skill can be chosen', async () => {
    state.schedules = [item()]
    handlers['schedules.upsert'] = () => ({ ok: true })
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Name')).toHaveValue('Morning summary')
    expect(screen.getByRole('button', { name: 'Repeat: Weekdays' })).toHaveAttribute('data-value', 'weekdays')
    expect(screen.getByLabelText('Time')).toHaveValue('8:00 AM')
    await waitFor(() => expect(screen.getByLabelText('Skill')).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('Skill'), { target: { value: 'k1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('schedules.upsert')).toHaveLength(1))
    expect(calls('schedules.upsert')[0]).toMatchObject({ schedule: { id: 's1', skillId: 'k1', spec: { kind: 'weekdays', hour: 8, minute: 0 } } })
  })

  it('missed runs are flagged with Run now and Dismiss', async () => {
    state.schedules = [item()]
    state.missed = [{ id: 'm1', scheduleId: 's1', dueAt: Date.now() - 7_200_000, status: 'missed' }]
    handlers['schedules.answer'] = () => ({ ok: true })
    render(<SchedulesSection />)
    const banner = await screen.findByTestId('missed-run')
    expect(banner).toHaveTextContent('Missed while Acira was closed: Morning summary')
    fireEvent.click(within(banner).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('schedules.answer')).toEqual([{ kind: 'missed', scheduleRunId: 'm1', action: 'run_now' }]))
  })

  it('start at login is a checkbox that goes through main', async () => {
    handlers['schedules.upsert'] = () => ({ ok: true })
    render(<SchedulesSection />)
    const box = await screen.findByLabelText(/Start Acira when I sign in/)
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    await waitFor(() => expect(calls('schedules.upsert')).toEqual([{ startAtLogin: true }]))
  })

  it('a rejected save shows main’s plain-words reason', async () => {
    handlers['schedules.upsert'] = () => ({ ok: false, code: 'invalid_schedule', message: 'That time has already passed.' })
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'New scheduled task' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'x' } })
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'y' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That time has already passed.')
    // RULED 25 Dec 2026 (review round, small e): it was about the time that was sent; once the person changes the form it is no longer true
    pick('Repeat', 'Daily')
    expect(screen.queryByText('That time has already passed.')).toBeNull()
  })

  it('registers the section and the three event renderers', () => {
    const f = feature as any
    expect(f.settings.id).toBe('schedules')
    expect(Object.keys(f.eventRenderers).sort()).toEqual(['schedule.fired', 'schedule.missed', 'schedule.proposed'])
  })
})

describe('schedule proposal card', () => {
  const schedule = (over: Partial<Schedule> = {}): Schedule => ({ id: 'sprop_1', title: 'Digest', prompt: 'Summarize my inbox', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first', nextRunAt: Date.now() + 3_600_000, enabled: true, ...over })
  const ev = (s = schedule()) => ({ type: 'schedule.proposed' as const, runId: 'r1', chatId: 'c1', seq: 5, at: 1, schedule: s })

  beforeEach(() => {
    state.proposals = [{ id: 'sprop_1', title: 'Digest', prompt: 'Summarize my inbox', rrule: '' }]
  })

  it('says it is not scheduled until Save; quotes the task; Save answers the proposal', async () => {
    handlers['schedules.answer'] = () => ({ ok: true })
    render(<ScheduleProposalEvent event={ev()} chatId="c1" runId="r1" pinned />)
    const card = await screen.findByTestId('schedule-card')
    expect(card).toHaveTextContent('It is not scheduled until you press Save.')
    expect(card).toHaveTextContent('Every weekday at 8:00 AM')
    expect(card.querySelector('dd .ap-muted')?.textContent).toMatch(/^Next: \S/) // a line of its own, so it starts like one
    expect(card).toHaveTextContent('Summarize my inbox')
    fireEvent.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('schedules.answer')).toEqual([{ kind: 'proposal', proposalId: 'sprop_1', save: true, confirmPrompt: 'Summarize my inbox' }]))
    expect(await screen.findByTestId('schedule-record')).toHaveTextContent('Saved the schedule “Digest”.')
  })

  it('a task suggested after Acira read web pages is flagged and needs an explicit tick before Save (S3 / SC-12)', async () => {
    handlers['schedules.answer'] = () => ({ ok: true })
    render(<ScheduleProposalEvent event={ev(schedule({ provenance: 'untrusted' }))} chatId="c1" runId="r1" pinned />)
    const card = await screen.findByTestId('schedule-card')
    expect(within(card).getByTestId('schedule-from-web')).toHaveTextContent('may have come from a page')
    const save = within(card).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    fireEvent.click(within(card).getByRole('checkbox', { name: /I read the task/ }))
    expect(save).not.toBeDisabled()
    fireEvent.click(save)
    await waitFor(() => expect(calls('schedules.answer')).toEqual([{ kind: 'proposal', proposalId: 'sprop_1', save: true, confirmPrompt: 'Summarize my inbox' }]))
  })

  it('an agent-written task that did not come from a web page still sends the exact text it showed', async () => {
    handlers['schedules.answer'] = () => ({ ok: true })
    render(<ScheduleProposalEvent event={ev(schedule({ provenance: 'model' }))} chatId="c1" runId="r1" pinned />)
    const card = await screen.findByTestId('schedule-card')
    expect(within(card).queryByTestId('schedule-from-web')).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('schedules.answer')[0]).toMatchObject({ save: true, confirmPrompt: 'Summarize my inbox' }))
  })

  // RULED 25 Dec 2026 (review round, N6; seen in the running app): a card must never be stuck with two buttons that do nothing
  it('Cancel always closes the card, also when Acira no longer knows the suggestion', async () => {
    handlers['schedules.answer'] = () => ({ ok: false, code: 'not_found', message: 'That proposal is no longer open.' })
    render(<ScheduleProposalEvent event={ev()} chatId="c1" runId="r1" pinned />)
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer open') // Save says that nothing was saved
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByTestId('schedule-record')).toHaveAttribute('data-status', 'closed')
    expect(screen.queryByTestId('schedule-card')).toBeNull()
  })

  // RULED 25 Dec 2026 (review round, small e)
  it('a time that is over is said until the person changes the time', async () => {
    handlers['schedules.answer'] = () => ({ ok: false, code: 'invalid_schedule', message: 'That time has already passed.' })
    render(<ScheduleProposalEvent event={ev()} chatId="c1" runId="r1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That time has already passed.')
    pick('Repeat', 'Daily')
    expect(screen.queryByText('That time has already passed.')).toBeNull()
  })

  it('Cancel keeps nothing; Change lets the user edit the time before Save', async () => {
    handlers['schedules.answer'] = () => ({ ok: true })
    const { unmount } = render(<ScheduleProposalEvent event={ev()} chatId="c1" runId="r1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(calls('schedules.answer')).toEqual([{ kind: 'proposal', proposalId: 'sprop_1', save: false }]))
    expect(await screen.findByTestId('schedule-record')).toHaveTextContent('You did not save')
    unmount()
    invoke.mockClear()
    render(<ScheduleProposalEvent event={ev()} chatId="c1" runId="r1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }))
    expect(document.querySelector('.ap-sched__when')?.querySelector('select, input[type="date"], input[type="time"]')).toBeNull() // never the system's
    typeIn(screen.getByLabelText('Time'), '9:15')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('schedules.answer')).toHaveLength(1))
    expect(calls('schedules.answer')[0]).toEqual({ kind: 'proposal', proposalId: 'sprop_1', save: true, confirmPrompt: 'Summarize my inbox', edits: { spec: { kind: 'weekdays', hour: 9, minute: 15 } } })
  })

  it('a suggestion that is no longer open becomes a closed record, not a live card', async () => {
    state.proposals = []
    render(<ScheduleProposalEvent event={ev()} chatId="c1" runId="r1" />)
    expect(await screen.findByTestId('schedule-record')).toHaveTextContent('is closed')
  })

  it('fired and missed lines; missed offers Run now when main still has the run', async () => {
    state.schedules = [item({ id: 's9', title: 'Weekly report' })]
    state.missed = [{ id: 'm9', scheduleId: 's9', dueAt: 1, status: 'missed' }]
    handlers['schedules.answer'] = () => ({ ok: true })
    render(<ScheduleFiredLine event={{ type: 'schedule.fired', runId: 'r', chatId: 'c', seq: 1, at: 1, scheduleId: 's9' }} chatId="c" runId="r" />)
    // RULED 25 Dec 2026 (F11): the line says when this run was (it said "A scheduled task started.", with no day)
    expect(screen.getByTestId('schedule-fired')).toHaveTextContent(/^Scheduled · .+ at \d{1,2}:\d{2} [AP]M$/)
    render(<ScheduleMissedLine event={{ type: 'schedule.missed', runId: '', chatId: '', seq: 0, at: 1, scheduleId: 's9' }} chatId="" runId="" />)
    expect(await screen.findByText(/“Weekly report” was missed/)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('schedules.answer')).toEqual([{ kind: 'missed', scheduleRunId: 'm9', action: 'run_now' }]))
    expect(await screen.findByText(/It is running now/)).toBeInTheDocument()
  })
})

describe('Run history', () => {
  const rows = [
    { id: 'r3', runId: 'run_3', chatId: 'chat_3', dueAt: Date.now() - 3_600_000, startedAt: Date.now() - 3_600_000, status: 'done', line: 'Finished in 42 s: 12 steps, 2 approvals, 1 blocked.' },
    { id: 'r2', runId: 'run_2', chatId: 'chat_2', dueAt: Date.now() - 90_000_000, startedAt: Date.now() - 90_000_000, status: 'error', line: 'Stopped before it finished.' },
    { id: 'r1', dueAt: Date.now() - 180_000_000, status: 'missed', line: 'Missed: Acira was not open at that time.' },
  ]
  beforeEach(() => {
    state.schedules = [item()]
    handlers['schedules.list'] = (p) => (p?.history ? { ok: true, history: rows } : { ok: true, ...state })
  })

  it('History shows the last runs with how each ended, a receipt line, and the way into that run', async () => {
    render(<SchedulesSection />)
    await screen.findByText('Morning summary')
    expect(calls('schedules.list').filter((p: any) => p?.history)).toEqual([]) // nothing fetched until asked
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    const list = await screen.findByRole('list', { name: 'Recent runs' })
    expect(calls('schedules.list').filter((p: any) => p?.history)).toEqual([{ history: { scheduleId: 's1', limit: 8 } }])
    expect(within(list).getByText('Finished in 42 s: 12 steps, 2 approvals, 1 blocked.')).toBeInTheDocument()
    expect(within(list).getByText('Stopped before it finished.')).toBeInTheDocument()
    expect(within(list).getByText('Missed: Acira was not open at that time.')).toBeInTheDocument()
    const first = within(list).getAllByRole('listitem')[0]!
    expect(within(first).getByText('Finished')).toBeInTheDocument() // a capital: RULED 25 Dec 2026 (review round, small g)
    fireEvent.click(within(first).getByRole('button', { name: 'Open chat' }))
    const { appStore } = await import('../../state/app')
    expect(appStore.get().chatId).toBe('chat_3')
    fireEvent.click(within(first).getByRole('button', { name: 'Replay' }))
    expect(appStore.get().replayRunId).toBe('run_3')
  })

  it('a missed run can be run now or dismissed from the history; Run now on the schedule reloads it', async () => {
    handlers['schedules.answer'] = () => ({ ok: true })
    handlers['schedules.upsert'] = () => ({ ok: true, schedules: state.schedules })
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    const list = await screen.findByRole('list', { name: 'Recent runs' })
    const missed = within(list).getAllByRole('listitem')[2]!
    fireEvent.click(within(missed).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('schedules.answer')).toEqual([{ kind: 'missed', scheduleRunId: 'r1', action: 'run_now' }]))
    const before = calls('schedules.list').filter((p: any) => p?.history).length
    fireEvent.click(screen.getAllByRole('button', { name: 'Run now' }).find((b) => !list.contains(b))!)
    await waitFor(() => expect(calls('schedules.upsert')).toEqual([{ runNow: 's1' }]))
    await waitFor(() => expect(calls('schedules.list').filter((p: any) => p?.history).length).toBeGreaterThan(before))
  })

  it('a schedule that never ran says so; History closes again', async () => {
    handlers['schedules.list'] = (p) => (p?.history ? { ok: true, history: [] } : { ok: true, ...state })
    render(<SchedulesSection />)
    const btn = await screen.findByRole('button', { name: 'History' })
    fireEvent.click(btn)
    expect(await screen.findByTestId('history-empty')).toHaveTextContent('It has not run yet.')
    fireEvent.click(btn)
    expect(screen.queryByTestId('history-empty')).toBeNull()
  })
})

describe('the page follows a schedule that fires while it is open (feature walk, built app)', () => {
  it('a run that starts and ends while Settings > Schedules is on screen refreshes the row: "Last: finished" replaces a stale "Next: ..."', async () => {
    const { ingestEvents, resetRunsForTests } = await import('../../state/runs')
    resetRunsForTests()
    state.schedules = [item({ rrule: 'FREQ=ONCE;BYDATE=20261204;BYHOUR=1;BYMINUTE=36', description: 'Once on 2026-12-04 at 1:36 AM', nextRunAt: Date.now() + 60_000 })]
    render(<SchedulesSection />)
    const list = await screen.findByRole('list', { name: 'Scheduled tasks' })
    expect(within(list).queryByText(/Last: finished/)).toBeNull()
    // the scheduler fires it: the stored row now has its run, and the run's events reach the panel
    state.schedules = [item({ enabled: false, nextRunAt: 0, lastRun: { id: 'r', scheduleId: 's1', dueAt: Date.now(), status: 'done' } })]
    ingestEvents([{ runId: 'run_sched', chatId: 'c', seq: 1, at: Date.now(), type: 'run.state', state: 'running' }, { runId: 'run_sched', chatId: 'c', seq: 2, at: Date.now(), type: 'run.state', state: 'done' }] as never)
    await waitFor(() => expect(within(list).getByText(/Last: finished/)).toBeInTheDocument())
  })
})
