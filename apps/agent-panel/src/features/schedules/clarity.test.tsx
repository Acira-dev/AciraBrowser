// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity (founder 23 Dec: "very visible that you have a schedule on inside of that chat ... copy how people actually do it"): the chat's schedule line and its one "…" menu
// (Run now, Pause or Resume, Edit schedule…, Delete schedule…), Paused with Resume, a missed run in its chat, the edit sheet (Delete asks once), the Scheduled list grouped On / Paused
// whose row opens its chat, the "Scheduled" confirmation, the chat rows' mark, and one clock everywhere.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { ChatsList } from '../../chats/ChatsPopover'
import { ScheduledList } from '../../chats/ScheduledList'
import { cadenceOf, closeScheduleSheet, schedulesStore, whenWords } from './chatSchedules'
import { ScheduleAnswered, ScheduleLine } from './ScheduleLine'
import { ScheduleSheet } from './ScheduleSheet'
import type { ScheduleItem } from './model'

const HOUR = 3_600_000
const tomorrow8 = (() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.getTime() })()
const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 's1', chatId: 'chat-news', title: 'Weekday news headlines', prompt: 'Open the news page and give me the top 3 headlines', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first',
  nextRunAt: tomorrow8, enabled: true, description: 'Every weekday at 08:00', ...over,
})

let state: { schedules: ScheduleItem[]; missed: any[]; proposals: any[]; startAtLogin: boolean }
let invoke: ReturnType<typeof vi.fn>
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])
beforeEach(() => {
  state = { schedules: [item()], missed: [], proposals: [], startAtLogin: false }
  schedulesStore.set({ loaded: false, schedules: [], missed: [] })
  invoke = vi.fn(async (name: string, p: any) => {
    if (name === 'schedules.list') return { ok: true, ...state }
    if (name === 'schedules.upsert') {
      if (p.enable) state.schedules = state.schedules.map((s) => (s.id === p.enable.id ? { ...s, enabled: p.enable.enabled } : s))
      if (p.schedule) state.schedules = state.schedules.map((s) => (s.id === p.schedule.id ? { ...s, title: p.schedule.title } : s))
      return { ok: true, ...(p.runNow ? { chatId: 'chat-news' } : {}) }
    }
    if (name === 'schedules.delete') { state.schedules = state.schedules.filter((s) => s.id !== p.id); return { ok: true } }
    if (name === 'schedules.answer') return { ok: true }
    if (name === 'shell.expand') return { ok: true }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'side', chatId: 'chat-news', view: 'chat', prefs: {} }))
})
afterEach(() => {
  closeScheduleSheet()
  setIpcForTests(undefined)
})

describe('the words', () => {
  it('one clock and plain cadence words', () => {
    expect(cadenceOf(item())).toBe('Every weekday at 8:00 AM')
    expect(cadenceOf(item({ rrule: 'FREQ=WEEKLY;BYDAY=TU;BYHOUR=17;BYMINUTE=30' }))).toBe('Every Tuesday at 5:30 PM')
    expect(cadenceOf(item({ rrule: 'FREQ=HOURLY;INTERVAL=1;BYMINUTE=5' }))).toBe('Every hour at :05')
    expect(cadenceOf(item({ rrule: 'FREQ=ONCE;BYDATE=20261224;BYHOUR=8;BYMINUTE=0' }))).toMatch(/^Once, .*24.* at 8:00 AM$/)
    const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0)
    expect(whenWords(d.getTime())).toBe('tomorrow at 8:00 AM')
  })
})

describe("the chat's schedule line", () => {
  it('shows how often and when next, under the chat name; nothing in a chat without one', async () => {
    const { unmount } = render(<ScheduleLine />)
    const line = await screen.findByTestId('schedule-line')
    expect(line).toHaveTextContent('Every weekday at 8:00 AM')
    expect(line).toHaveTextContent('Next: tomorrow at 8:00 AM')
    unmount()
    act(() => appStore.set((s) => ({ ...s, chatId: 'chat-other' })))
    render(<ScheduleLine />)
    await waitFor(() => expect(calls('schedules.list').length).toBeGreaterThan(0))
    expect(screen.queryByTestId('schedule-line')).toBeNull()
  })

  it('its menu: Run now, Pause, Edit schedule…, Delete schedule…; Pause makes it read Paused with Resume', async () => {
    render(<ScheduleLine />)
    await screen.findByTestId('schedule-line')
    fireEvent.click(screen.getByTestId('schedule-menu'))
    const menu = screen.getByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent?.trim())).toEqual(['Run now', 'Pause', 'Edit schedule…', 'Delete schedule…'])
    fireEvent.click(screen.getByTestId('schedule-pause'))
    await waitFor(() => expect(calls('schedules.upsert')).toContainEqual({ enable: { id: 's1', enabled: false } }))
    await waitFor(() => expect(screen.getByTestId('schedule-line')).toHaveTextContent('Paused · Every weekday at 8:00 AM'))
    fireEvent.click(screen.getByTestId('schedule-line-resume'))
    await waitFor(() => expect(calls('schedules.upsert')).toContainEqual({ enable: { id: 's1', enabled: true } }))
    await waitFor(() => expect(screen.getByTestId('schedule-line')).toHaveTextContent('Next:'))
  })

  it('a missed run of this schedule is said in its chat, with Run now', async () => {
    state.missed = [{ id: 'm1', scheduleId: 's1', dueAt: Date.now() - 2 * HOUR, status: 'missed', note: 'asleep' }]
    render(<ScheduleLine />)
    const row = await screen.findByTestId('schedule-line-missed')
    expect(row).toHaveTextContent('the computer was asleep')
    fireEvent.click(within(row).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('schedules.answer')).toContainEqual({ kind: 'missed', scheduleRunId: 'm1', action: 'run_now' }))
  })
})

describe('the edit sheet', () => {
  it('Edit schedule… opens it filled in; Save keeps the id', async () => {
    render(<><ScheduleLine /><ScheduleSheet /></>)
    await screen.findByTestId('schedule-line')
    fireEvent.click(screen.getByTestId('schedule-menu'))
    fireEvent.click(screen.getByTestId('schedule-edit'))
    const sheet = await screen.findByTestId('schedule-sheet')
    expect(within(sheet).getByDisplayValue('Weekday news headlines')).toBeTruthy()
    fireEvent.change(within(sheet).getByDisplayValue('Weekday news headlines'), { target: { value: 'Morning news' } })
    fireEvent.click(within(sheet).getByTestId('schedule-sheet-save'))
    await waitFor(() => expect(calls('schedules.upsert').some((p: any) => p.schedule?.id === 's1' && p.schedule.title === 'Morning news' && p.schedule.spec?.kind === 'weekdays')).toBe(true))
    await waitFor(() => expect(screen.queryByTestId('schedule-sheet')).toBeNull())
  })

  it('Delete schedule… asks once ("It stops for good. This chat and its answers stay."); Cancel changes nothing, Delete deletes', async () => {
    render(<><ScheduleLine /><ScheduleSheet /></>)
    await screen.findByTestId('schedule-line')
    fireEvent.click(screen.getByTestId('schedule-menu'))
    fireEvent.click(screen.getByTestId('schedule-delete'))
    const ask = await screen.findByTestId('schedule-sheet-confirm')
    expect(ask).toHaveTextContent('Delete “Weekday news headlines”? It stops for good. This chat and its answers stay.')
    expect(calls('schedules.delete')).toHaveLength(0)
    fireEvent.click(within(ask).getByTestId('schedule-sheet-delete-now'))
    await waitFor(() => expect(calls('schedules.delete')).toEqual([{ id: 's1' }]))
    await waitFor(() => expect(screen.queryByTestId('schedule-line')).toBeNull())
  })
})

describe('Chats › Scheduled', () => {
  it('grouped On and Paused; a paused row has Resume; the row opens its chat; the same menu with Open chat', async () => {
    state.schedules = [item(), item({ id: 's2', chatId: 'chat-reddit', title: 'Reddit replies', rrule: 'FREQ=HOURLY;INTERVAL=1;BYMINUTE=5', enabled: false })]
    const onClose = vi.fn()
    render(<ScheduledList onClose={onClose} />)
    const list = await screen.findByTestId('scheduled-list')
    expect(list).toHaveTextContent('On · 1')
    expect(list).toHaveTextContent('Paused · 1')
    const rows = screen.getAllByTestId('scheduled-row')
    // H32: the cadence, and "Next: …" on its own line under it
    expect(rows[0]).toHaveTextContent('Every weekday at 8:00 AM')
    expect(within(rows[0]!).getByTestId('scheduled-row-next')).toHaveTextContent('Next: tomorrow at 8:00 AM')
    expect(rows[1]).toHaveTextContent('Every hour at :05')
    expect(within(rows[1]!).getByTestId('scheduled-row-next')).toHaveTextContent('Paused')
    expect(within(rows[1]!).getByTestId('scheduled-row-resume')).toBeTruthy()
    fireEvent.click(within(rows[0]!).getByTestId('schedule-menu'))
    // RULED 25 Dec 2026 (review round, N5): the menu is drawn over the pane, not inside its row
    expect(within(document.querySelector<HTMLElement>('.ap-schedmenu__menu[data-open]')!).getAllByRole('menuitem').map((b) => b.textContent?.trim())).toEqual(['Open chat', 'Run now', 'Pause', 'Edit schedule…', 'Delete schedule…'])
    fireEvent.click(within(rows[1]!).getByText('Reddit replies'))
    expect(onClose).toHaveBeenCalled()
    await waitFor(() => expect(appStore.get().chatId).toBe('chat-reddit'))
  })

  it('H27: nothing scheduled still ends with the "+ New schedule" row the filled list has (not a bare word), and names the agent as the doer', async () => {
    state.schedules = []
    render(<ScheduledList onClose={() => undefined} />)
    const empty = await screen.findByTestId('scheduled-empty')
    expect(empty).toHaveTextContent('Nothing scheduled')
    expect(empty).toHaveTextContent('Ask the agent to do something every day or week.')
    const row = within(empty).getByTestId('scheduled-new')
    expect(row.className).toBe('ap-schedfoot__row')
    expect(row.querySelector('svg')).toBeTruthy() // the plus
    expect(row).toHaveTextContent('New schedule')
    expect(empty.querySelector('.ap-emptynote__btn')).toBeNull()
  })

  it('H32: the time is never cut: the row\'s lines wrap instead of ending in "…", and "Next: …" sits in the text column (jsdom draws no CSS, so the rules are read)', () => {
    const css = ['src/features/schedules/scheduleLine.css', 'apps/agent-panel/src/features/schedules/scheduleLine.css'].map(f => join(process.cwd(), f)).find(f => existsSync(f))!
    const text = readFileSync(css, 'utf8')
    expect(text).toMatch(/\.ap-schedrow \.ap-chatrow__meta \{ white-space: normal;/)
    expect(text).not.toMatch(/\.ap-schedrow \.ap-chatrow__meta \{[^}]*text-overflow: ellipsis/)
    expect(text).toMatch(/\.ap-schedrow \.ap-schedrow__next \{ grid-column: 2; \}/)
  })
})

describe('after the card is answered', () => {
  it('saved: "Scheduled" with how often, where the answers go and the true line; not saved: one line', async () => {
    const { unmount } = render(<ScheduleAnswered chatId="chat-news" title="Weekday news headlines" />)
    const card = await screen.findByTestId('schedule-saved')
    expect(card).toHaveTextContent('Scheduled · Weekday news headlines')
    expect(card).toHaveTextContent('Every weekday at 8:00 AM · Next: tomorrow at 8:00 AM. The answers will show up here.')
    expect(card).toHaveTextContent("While you're away it only does what you've allowed; anything else is left for you, and this chat says so.")
    expect(card).not.toHaveTextContent('asks you first')
    unmount()
    render(<ScheduleAnswered chatId="chat-elsewhere" title="Something" />)
    expect(await screen.findByTestId('schedule-not-saved')).toHaveTextContent('You didn’t schedule “Something”.'.replace('’', "'"))
  })
})

describe('the chat rows', () => {
  it('a chat with a schedule on says so in its tooltip and for a screen reader; its row stays one title (24 Dec)', async () => {
    const rows = [{ id: 'chat-news', title: 'News', updatedAt: Date.now(), state: 'done' as const, group: 'recent' as const }, { id: 'other', title: 'Other', updatedAt: Date.now(), state: 'done' as const, group: 'recent' as const }]
    render(<ChatsList rows={rows} hits={new Map()} onPicked={() => undefined} />)
    await waitFor(() => expect(screen.getByText('News').title).toMatch(/ · Scheduled$/))
    expect(screen.getByText('News').closest('button')).toHaveAccessibleName(/Scheduled$/)
    expect(screen.getByText('Other').title).not.toMatch(/Scheduled/)
    expect(document.querySelector('.ap-chatrow svg.ap-chatrow__sched, .ap-chatrow__glyph')).toBeNull()
  })
})
