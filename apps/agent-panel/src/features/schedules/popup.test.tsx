// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec (founder: "when I press New schedule it opens a weird pop-up ... it looks cheap"; the menus he likes grow out of what was pressed): New schedule happens INSIDE the Chats list (the
// list turns into the form with a back arrow, on the same glass; Save or back turn it into the list again, the saved row in view); out of the chat's schedule line the line becomes the form on
// the menus' glass, no dark layer; the day, the hours, the date and the time are the house's own controls, never the system's.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { ChatsButton } from '../../chats/ChatsPopover'
import { ScheduledList } from '../../chats/ScheduledList'
import { closeScheduleSheet, schedulesStore } from './chatSchedules'
import { ScheduleLine } from './ScheduleLine'
import { ScheduleSheet } from './ScheduleSheet'
import type { ScheduleItem } from './model'

const tomorrow8 = (() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.getTime() })()
const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 's1', chatId: 'chat-news', title: 'Weekday news headlines', prompt: 'Open the news page and give me the top 3 headlines', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first',
  nextRunAt: tomorrow8, enabled: true, description: 'Every weekday at 08:00', ...over,
})
let state: { schedules: ScheduleItem[]; missed: unknown[]; proposals: unknown[]; startAtLogin: boolean }
let invoke: ReturnType<typeof vi.fn>
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])
beforeEach(() => {
  resetRunsForTests()
  state = { schedules: [item()], missed: [], proposals: [], startAtLogin: false }
  schedulesStore.set({ loaded: false, schedules: [], missed: [] })
  invoke = vi.fn(async (name: string, p: any) => {
    if (name === 'schedules.list') return { ok: true, ...state }
    if (name === 'schedules.upsert' && p.schedule) {
      const saved = item({ ...(p.schedule.id ? state.schedules.find((s) => s.id === p.schedule.id) : { id: 's-new', chatId: undefined }), title: p.schedule.title, prompt: p.schedule.prompt })
      state.schedules = p.schedule.id ? state.schedules.map((s) => (s.id === saved.id ? saved : s)) : [...state.schedules, saved]
      return { ok: true, schedule: saved }
    }
    if (name === 'schedules.delete') { state.schedules = state.schedules.filter((s) => s.id !== p.id); return { ok: true } }
    if (name === 'chats.list' || name === 'chats.marks') return []
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'side', chatId: 'chat-news', view: 'chat', prefs: {}, chats: [] }))
})
afterEach(() => { closeScheduleSheet(); setIpcForTests(undefined) })

const openScheduled = async () => {
  render(<><ChatsButton /><ScheduleSheet /></>)
  fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
  fireEvent.click(await screen.findByRole('radio', { name: 'Scheduled' }))
  return screen.findByTestId('scheduled-list')
}
/** the "…" menu that is open now (drawn over the pane, not inside its row: N5) */
const openRowMenu = () => document.querySelector<HTMLElement>('.ap-schedmenu__menu[data-open]')!
const noSystemControls =(n: HTMLElement) => expect(n.querySelector('select, input[type="date"], input[type="time"]')).toBeNull()

describe('the "…" menu and what moves around it', () => {
  const at = (el: Element, l: number, t: number, w: number, h: number) => { el.getBoundingClientRect = () => ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t, toJSON: () => ({}) }) as DOMRect }
  /** jsdom lays nothing out: the menu gets a size, its button a place. */
  const sized = (menu: HTMLElement) => { Object.defineProperty(menu, 'offsetWidth', { value: 220 }); Object.defineProperty(menu, 'offsetHeight', { value: 180 }) }

  it('a row\'s menu goes with its list; a scroll that does not hold its button (the thread, while an answer is written) leaves it, and the movement it is in, alone', async () => {
    const list = await openScheduled(), button = within(list).getByTestId('schedule-menu')
    const thread = document.createElement('div'); document.body.appendChild(thread)
    fireEvent.click(button)
    const menu = openRowMenu(); sized(menu); menu.style.top = '11px'
    at(button, 300, 100, 28, 28)
    fireEvent.scroll(thread)
    expect(menu.style.top, 'not placed again').toBe('11px')
    fireEvent.scroll(list.closest('.ap-chats-list')!)
    expect(menu.style.top, 'under its button, where that is now').toBe('134px')
    thread.remove()
  })

  it('the chat\'s own line keeps its menu in its place, there for good (ui/holeUnder.ts and the glass beside the chats column know it by that); a list\'s row hangs its menu on the pane and marks it', async () => {
    render(<ScheduleLine />)
    const button = await screen.findByTestId('schedule-menu'), own = button.parentElement!.querySelector<HTMLElement>(':scope > .ap-schedmenu__menu')!
    expect(own.hasAttribute('data-open')).toBe(false)
    fireEvent.click(button)
    expect(own.hasAttribute('data-open')).toBe(true)
    expect(own.hasAttribute('data-in-list')).toBe(false)
    expect(document.querySelectorAll('.ap-schedmenu__menu')).toHaveLength(1)
    fireEvent.keyDown(own, { key: 'Escape' })
    await waitFor(() => expect(own.hasAttribute('data-open')).toBe(false))
    const list = await openScheduled()
    fireEvent.click(within(list).getByTestId('schedule-menu'))
    const hung = document.querySelector<HTMLElement>('.ap-schedmenu__menu[data-in-list]')!
    expect(hung.parentElement).toBe(document.getElementById('root') ?? document.body)
    expect(hung.hasAttribute('data-open')).toBe(true)
  })
})

describe('New schedule happens inside the Chats list', () => {
  it('the list turns into the form (a back arrow, no second window, no dark layer); Save turns it into the list again with the new row in view', async () => {
    const list = await openScheduled()
    const menu = list.closest<HTMLElement>('.ap-chats-pop')!
    fireEvent.click(within(list).getByTestId('scheduled-new'))
    const form = await within(menu).findByTestId('schedule-form')
    expect(within(menu).queryByTestId('scheduled-list')).toBeNull()
    expect(within(menu).getByRole('button', { name: 'Back' })).toBeTruthy()
    expect(menu).toHaveTextContent('New schedule')
    expect(screen.queryByTestId('schedule-sheet')).toBeNull()
    expect(document.querySelector('.ap-schedsheet-scrim')).toBeNull()
    noSystemControls(form)
    fireEvent.change(within(form).getAllByRole('textbox')[0]!, { target: { value: 'Evening digest' } })
    fireEvent.change(form.querySelector('textarea')!, { target: { value: 'Summarise my day' } })
    fireEvent.click(within(form).getByTestId('schedule-sheet-save'))
    await waitFor(() => expect(calls('schedules.upsert').some((p: any) => p.schedule?.title === 'Evening digest' && !p.schedule.id)).toBe(true))
    const back = await within(menu).findByTestId('scheduled-list')
    const fresh = within(back).getAllByTestId('scheduled-row').find((r) => r.textContent?.includes('Evening digest'))!
    expect(fresh.hasAttribute('data-fresh')).toBe(true)
    expect(menu.isConnected).toBe(true) // the Chats list stayed open the whole time
  })

  it('the back arrow and Escape turn it into the list again without saving; Escape does not close the Chats list', async () => {
    const list = await openScheduled()
    const menu = list.closest<HTMLElement>('.ap-chats-pop')!
    fireEvent.click(within(list).getByTestId('scheduled-new'))
    await within(menu).findByTestId('schedule-form')
    fireEvent.click(within(menu).getByRole('button', { name: 'Back' }))
    await within(menu).findByTestId('scheduled-list')
    fireEvent.click(within(menu).getByTestId('scheduled-new'))
    await within(menu).findByTestId('schedule-form')
    fireEvent.keyDown(window, { key: 'Escape' })
    await within(menu).findByTestId('scheduled-list')
    expect(menu.isConnected).toBe(true)
    expect(calls('schedules.upsert').filter((p: any) => p.schedule)).toHaveLength(0)
  })

  it('a row\'s Edit schedule… and Delete schedule… open the form in the list too (no sheet over the chat); Delete asks once there', async () => {
    const list = await openScheduled()
    const menu = list.closest<HTMLElement>('.ap-chats-pop')!
    const row = within(list).getByTestId('scheduled-row')
    fireEvent.click(within(row).getByTestId('schedule-menu'))
    fireEvent.click(within(openRowMenu()).getByTestId('schedule-edit')) // RULED 25 Dec 2026 (review round, N5): the menu is not inside its row any more
    const form = await within(menu).findByTestId('schedule-form')
    expect(within(form).getByDisplayValue('Weekday news headlines')).toBeTruthy()
    expect(menu).toHaveTextContent('Edit schedule')
    expect(screen.queryByTestId('schedule-sheet')).toBeNull()
    fireEvent.click(within(menu).getByRole('button', { name: 'Back' }))
    const again = await within(menu).findByTestId('scheduled-list')
    const row2 = within(again).getByTestId('scheduled-row')
    fireEvent.click(within(row2).getByTestId('schedule-menu'))
    fireEvent.click(within(openRowMenu()).getByTestId('schedule-delete'))
    const ask = await within(menu).findByTestId('schedule-sheet-confirm')
    expect(ask).toHaveTextContent('Delete “Weekday news headlines”? It stops for good. This chat and its answers stay.')
    fireEvent.click(within(ask).getByTestId('schedule-sheet-delete-now'))
    await waitFor(() => expect(calls('schedules.delete')).toEqual([{ id: 's1' }]))
    await within(menu).findByTestId('scheduled-empty')
  })

  // RULED 25 Dec 2026 (review round, N5): the row's "…" menu was drawn far outside the window (the Chats list's own glass, and the centring of the button's holder, are the frame of anything fixed inside them), and Escape in
  // it closed the whole list. It is drawn over the pane like a chat row's menu, and counts as a part of the list.
  it('a row\'s "…" menu stands outside the list\'s glass; Escape closes only the menu; a press on it is not a press outside the list', async () => {
    const list = await openScheduled()
    const pop = list.closest<HTMLElement>('.ap-chats-pop')!
    const button = within(list).getByTestId('schedule-menu')
    fireEvent.click(button)
    const menu = openRowMenu()
    for (let up = menu.parentElement; up; up = up.parentElement) expect(up.matches('.ap-chats-pop, .ap-schedmenu, .ap-chatrow'), up.className).toBe(false)
    fireEvent.mouseDown(within(menu).getByTestId('schedule-pause')); fireEvent.pointerDown(within(menu).getByTestId('schedule-pause'))
    expect(menu.hasAttribute('data-open')).toBe(true)
    expect(pop.getAttribute('data-popover-open')).toBe('true')
    fireEvent.keyDown(menu, { key: 'Escape' })
    await waitFor(() => expect(button.getAttribute('aria-expanded')).toBe('false'))
    expect(pop.getAttribute('data-popover-open')).toBe('true')
    expect(document.activeElement).toBe(button)
    expect(document.querySelector('.ap-schedmenu__menu'), 'it hangs over the pane only while it shows: that is how ui/holeUnder.ts hears of it').toBeNull()
    fireEvent.keyDown(button, { key: 'Escape' }) // the next Escape is the list's
    await waitFor(() => expect(document.querySelector('[data-popover-open]')).toBeNull())
  })

  it('without a menu to turn (All chats), New schedule and a row\'s Edit open the sheet as before', async () => {
    const onClose = vi.fn()
    render(<><ScheduledList onClose={onClose} /><ScheduleSheet /></>)
    const list = await screen.findByTestId('scheduled-list')
    fireEvent.click(within(list).getByTestId('scheduled-new'))
    expect(onClose).toHaveBeenCalled()
    expect(await screen.findByTestId('schedule-sheet')).toBeTruthy()
  })
})

describe('out of the chat\'s schedule line, the line becomes the form', () => {
  it('on the menus\' glass (au-top), no dark layer, the house\'s own controls: the day is a menu, the time is written the language\'s way', async () => {
    render(<><ScheduleLine /><ScheduleSheet /></>)
    await screen.findByTestId('schedule-line')
    fireEvent.click(screen.getByTestId('schedule-menu'))
    fireEvent.click(screen.getByTestId('schedule-edit'))
    const sheet = await screen.findByTestId('schedule-sheet')
    expect(sheet.classList.contains('au-top')).toBe(true)
    expect(sheet.querySelector(':scope > .au-top__in')).toBeTruthy()
    expect(document.querySelector('.ap-schedsheet-scrim')).toBeNull()
    noSystemControls(sheet)
    expect((within(sheet).getByTestId('schedule-time') as HTMLInputElement).value).toMatch(/^8:00\s?AM$/)
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Weekly' }))
    const day = within(sheet).getByRole('button', { name: /^Day: / })
    expect(day.getAttribute('aria-haspopup')).toBe('listbox')
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Once' }))
    expect(within(sheet).getByTestId('schedule-date')).toBeTruthy()
    // a press outside leaves it
    fireEvent.pointerDown(document.body)
    await waitFor(() => expect(screen.queryByTestId('schedule-sheet')).toBeNull())
  })

  it('every few hours: "At minute" shows and takes the minute only, never a clock time; back to a day, the hour is still there', async () => {
    render(<><ScheduleLine /><ScheduleSheet /></>)
    await screen.findByTestId('schedule-line')
    fireEvent.click(screen.getByTestId('schedule-menu'))
    fireEvent.click(screen.getByTestId('schedule-edit'))
    const sheet = await screen.findByTestId('schedule-sheet')
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Hourly' }))
    const minute = within(sheet).getByRole('textbox', { name: 'At minute' }) as HTMLInputElement
    expect(minute.value).toBe('0'); expect(within(sheet).queryByTestId('schedule-time')).toBeNull(); noSystemControls(sheet)
    expect(within(sheet).getByRole('button', { name: /^Every/ })).toHaveTextContent('1 hour') // the hours say what they are, not a bare number
    fireEvent.change(minute, { target: { value: '15' } }); fireEvent.blur(minute); expect(minute.value).toBe('15')
    fireEvent.keyDown(minute, { key: 'ArrowUp' }); expect(minute.value).toBe('20')
    // RULED 25 Dec 2026 (F6): a minute that cannot be read stays as typed and Save is off; Escape brings the value back
    fireEvent.change(minute, { target: { value: '75' } }); fireEvent.blur(minute); expect(minute.value).toBe('75'); expect(within(sheet).getByTestId('schedule-sheet-save')).toBeDisabled()
    fireEvent.keyDown(minute, { key: 'Escape' }); expect(minute.value).toBe('20')
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Daily' })); expect((within(sheet).getByTestId('schedule-time') as HTMLInputElement).value).toMatch(/^8:20\s?AM$/)
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Hourly' })); fireEvent.click(within(sheet).getByTestId('schedule-sheet-save'))
    await waitFor(() => expect(calls('schedules.upsert').some((p: any) => p.schedule?.spec?.kind === 'hourly' && p.schedule.spec.minute === 20)).toBe(true))
  })

  it('focus: Tab stays inside while it is open; closing gives focus back to the line\'s "…"', async () => {
    render(<><ScheduleLine /><ScheduleSheet /></>)
    await screen.findByTestId('schedule-line')
    fireEvent.click(screen.getByTestId('schedule-menu'))
    fireEvent.click(screen.getByTestId('schedule-edit'))
    const sheet = await screen.findByTestId('schedule-sheet')
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true))
    const keys = within(sheet).getAllByRole('button'), last = keys[keys.length - 1]!
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(sheet.contains(document.activeElement)).toBe(true)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByTestId('schedule-sheet')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('schedule-menu'))) // as soon as the line is live again (ui/stepBack.ts focusBack)
  })

  it('the time field: typing is read when it is left, the arrow keys move it five minutes (Shift an hour), Escape while typing puts it back without closing the form', async () => {
    render(<><ScheduleLine /><ScheduleSheet /></>)
    await screen.findByTestId('schedule-line')
    fireEvent.click(screen.getByTestId('schedule-menu'))
    fireEvent.click(screen.getByTestId('schedule-edit'))
    const sheet = await screen.findByTestId('schedule-sheet')
    const time = within(sheet).getByTestId('schedule-time') as HTMLInputElement
    fireEvent.change(time, { target: { value: '7:30 pm' } })
    fireEvent.blur(time)
    expect(time.value).toMatch(/^7:30\s?PM$/)
    fireEvent.keyDown(time, { key: 'ArrowUp' })
    expect(time.value).toMatch(/^7:35\s?PM$/)
    fireEvent.keyDown(time, { key: 'ArrowDown', shiftKey: true })
    expect(time.value).toMatch(/^6:35\s?PM$/)
    fireEvent.change(time, { target: { value: 'nonsense' } })
    fireEvent.keyDown(time, { key: 'Escape' })
    expect(time.value).toMatch(/^6:35\s?PM$/)
    expect(screen.getByTestId('schedule-sheet')).toBeTruthy()
    fireEvent.click(within(sheet).getByTestId('schedule-sheet-save'))
    await waitFor(() => expect(calls('schedules.upsert').some((p: any) => p.schedule?.spec?.hour === 18 && p.schedule.spec.minute === 35)).toBe(true))
  })
})
