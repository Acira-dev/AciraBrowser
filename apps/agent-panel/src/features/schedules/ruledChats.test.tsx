// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026: the schedules in the chats after the real-app test: a run that needs the person says at which step and has one key (R3), a refused Resume or Run now is said at that schedule (F3),
// a one-time task that is over is "Done" under Past, with nothing to resume (F5).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScheduledList } from '../../chats/ScheduledList'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { schedulesStore } from './chatSchedules'
import { ScheduleAnswered, ScheduleLine } from './ScheduleLine'
import { ScheduleWordsReply } from './ScheduleWordsReply'
import type { ScheduleItem } from './model'

const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 's1', chatId: 'chat-1', title: 'Daily check-in', prompt: 'Fill in the form', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first',
  nextRunAt: Date.now() + 3_600_000, enabled: true, description: 'Every weekday at 08:00', ...over,
})
const ONCE = { rrule: 'FREQ=ONCE;BYDATE=20261204;BYHOUR=1;BYMINUTE=36', enabled: false, over: true as const, nextRunAt: 0 }
const sheet = (name: string) => readFileSync(['src/features/schedules/', 'apps/agent-panel/src/features/schedules/'].map((f) => join(process.cwd(), f, name)).find((f) => existsSync(f))!, 'utf8')
let schedules: ScheduleItem[], upsert: (p: any) => unknown, invoke: ReturnType<typeof vi.fn>
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1] as any)
beforeEach(() => {
  schedules = [item()]; upsert = () => ({ ok: true, chatId: 'chat-1' })
  schedulesStore.set({ loaded: false, schedules: [], missed: [] })
  invoke = vi.fn(async (name: string, p: any) => (name === 'schedules.list' ? { ok: true, schedules, missed: [], proposals: [], startAtLogin: false } : name === 'schedules.upsert' ? upsert(p) : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'side', chatId: 'chat-1', view: 'chat', prefs: {} }))
})
afterEach(() => setIpcForTests(undefined))

it('R3: Chats › Scheduled: the run that needs the person says its step, and "Run with me" runs it in its chat', async () => {
  schedules = [item({ lastRun: { id: 'r', scheduleId: 's1', dueAt: 1, status: 'needs_you', needs: { cls: 'submit_form', site: 'forms.test' } } })]
  appStore.set((s) => ({ ...s, chatId: 'chat-other' }))
  const onClose = vi.fn()
  render(<ScheduledList onClose={onClose} />)
  const row = await screen.findByTestId('scheduled-needs-you')
  expect(row).toHaveTextContent(/It stopped before a step that needs you: .+, forms\.test\./)
  // it reads as a part of its task: under the row's words, with no line between them, and its key wears the small key's plate as Resume does
  const css = sheet('scheduleLine.css'), missed = css.split('\n').filter((l) => l.startsWith('.app .ap-schedline__missed {'))
  expect(missed).toHaveLength(1); expect(missed[0]).not.toContain('--divider')
  expect(css).toContain('.app .ap-schedrow ~ .ap-schedline__missed { flex-wrap: wrap; min-height: 28px; padding: 4px 6px 6px 36px; }')
  expect(css).toContain('.app .ap-schedrow ~ .ap-schedline__refused > .ap-schedsheet__problem { margin-inline-start: 26px; }')
  expect(within(row).getByRole('button', { name: 'Run with me' })).toHaveClass('ap-schedline__resume')
  fireEvent.click(within(row).getByRole('button', { name: 'Run with me' }))
  await waitFor(() => expect(calls('schedules.upsert')).toEqual([{ runNow: 's1' }]))
  await waitFor(() => expect(appStore.get().chatId).toBe('chat-1'))
  expect(onClose).toHaveBeenCalled()
})

describe('F3: a refused Resume is said at that schedule', () => {
  const LIMIT = { ok: false, code: 'plan_limit', limit: 'schedules', max: 3, message: 'Free includes 3 scheduled tasks.' }
  it('in the chats\' list, in its row\'s place; the next act that works clears it', async () => {
    schedules = [item(), item({ id: 's2', title: 'Second', chatId: 'chat-2', enabled: false })]
    upsert = () => LIMIT
    render(<ScheduledList onClose={() => undefined} />)
    fireEvent.click(await screen.findByTestId('scheduled-row-resume'))
    const note = await waitFor(() => { const n = document.querySelector('[data-plan-limit]'); expect(n).toBeTruthy(); return n! })
    expect(note.closest('[data-testid="scheduled-item"]')).toHaveTextContent('Second')
    upsert = () => ({ ok: true })
    fireEvent.click(screen.getByTestId('scheduled-row-resume'))
    await waitFor(() => expect(document.querySelector('[data-plan-limit]')).toBeNull())
  })
  it('in the answer to typed words about schedules ("which one?"), under its row; one that is over has no switch (F5)', async () => {
    schedules = [item({ enabled: false }), item({ id: 's2', title: 'Once done', ...ONCE, lastRun: { id: 'r', scheduleId: 's2', dueAt: 1, status: 'done' } })]
    upsert = () => LIMIT
    render(<ScheduleWordsReply values={{ act: 'pick', want: 'on', ids: 's1,s2' }} />)
    fireEvent.click(await screen.findByRole('checkbox'))
    await waitFor(() => expect(document.querySelector('[data-row="s1"] [data-plan-limit]')).toBeTruthy())
    expect(document.querySelector('[data-row="s2"]')).toHaveTextContent('Done')
    expect(document.querySelector('[data-row="s2"] input')).toBeNull()
  })
  it('in the chat\'s schedule line; and another refusal as its plain sentence', async () => {
    schedules = [item({ enabled: false })]
    upsert = () => LIMIT
    render(<ScheduleLine />)
    fireEvent.click(await screen.findByTestId('schedule-line-resume'))
    await waitFor(() => expect(screen.getByTestId('schedule-line').querySelector('[data-plan-limit]')).toBeTruthy())
    upsert = () => ({ ok: false, code: 'chat_busy', message: 'This task is running already.' })
    fireEvent.click(screen.getByTestId('schedule-menu'))
    fireEvent.click(screen.getByTestId('schedule-run-now'))
    expect((await screen.findByText('This task is running already.')).closest('.ap-schedline > .ap-schedline__refused'), 'with room around it: the line has none of its own').toBeTruthy()
    expect(sheet('scheduleLine.css')).toContain('.app .ap-schedline__refused { padding: 4px 10px 8px; }')
    expect(document.querySelector('[data-plan-limit]')).toBeNull()
  })
})

it("F8: the form's text box wears the house's field in the Chats list too, not the system's raw box (jsdom draws no CSS, so the rule is read)", () => {
  const css = sheet('schedules.css'), rule = /\.app \.ap-schedform-wrap textarea\.ap-field \{([^}]*)\}/.exec(css)?.[1] ?? ''
  expect(rule).toMatch(/border: 0; border-radius: 10px; outline: none;/)
  expect(css).toContain('.app .ap-schedform-wrap textarea.ap-field::placeholder { color: inherit; opacity: .5; }')
  // one set of rules for that box: a second one, as heavy, drew a second ring in use, and which of them won hung on the order of the sheets
  expect(sheet('scheduleLine.css').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\.ap-schedform(?!-wrap)[^{},]*textarea/)
})

describe('F5: a one-time task whose time has passed', () => {
  it('stands under Past as "Done", with no Resume and nothing to pause; Edit and Delete stay', async () => {
    schedules = [item(), item({ id: 's2', title: 'Once done', ...ONCE, lastRun: { id: 'r', scheduleId: 's2', dueAt: 1, status: 'done' } }), item({ id: 's3', title: 'Once stopped', ...ONCE, lastRun: { id: 'r3', scheduleId: 's3', dueAt: 1, status: 'needs_you' } })]
    render(<ScheduledList onClose={() => undefined} />)
    const list = await screen.findByTestId('scheduled-list')
    expect(list).toHaveTextContent('Past · 2')
    expect(list).not.toHaveTextContent('Paused')
    expect(screen.queryByTestId('scheduled-row-resume')).toBeNull()
    const [, done, stopped] = screen.getAllByTestId('scheduled-row')
    expect(within(done!).getByTestId('scheduled-row-next')).toHaveTextContent('Done')
    expect(within(stopped!).getByTestId('scheduled-row-next')).toHaveTextContent('Needs you')
    fireEvent.click(within(done!).getByTestId('schedule-menu'))
    // RULED 25 Dec 2026 (review round, N5): the menu is drawn over the pane, not inside its row
    expect(within(document.querySelector<HTMLElement>('.ap-schedmenu__menu[data-open]')!).getAllByRole('menuitem').map((b) => b.textContent?.trim())).toEqual(['Open chat', 'Run now', 'Edit schedule…', 'Delete schedule…'])
  })
  it('its chat\'s line and its saved card say the same', async () => {
    schedules = [item({ ...ONCE, lastRun: { id: 'r', scheduleId: 's1', dueAt: 1, status: 'done' } })]
    const { unmount } = render(<ScheduleLine />)
    const line = await screen.findByTestId('schedule-line')
    expect(line).toHaveTextContent(/^Done · Once, /)
    expect(screen.queryByTestId('schedule-line-resume')).toBeNull()
    unmount()
    render(<ScheduleAnswered chatId="chat-1" title="Daily check-in" />)
    expect(await screen.findByTestId('schedule-saved')).toHaveTextContent('Done · Daily check-in')
    expect(screen.queryByTestId('schedule-saved-pause')).toBeNull()
    expect(screen.getByTestId('schedule-saved-edit')).toBeInTheDocument()
  })
})
