// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 25 Dec 2026 (seen on the plain page, on glass; a theme's own ground hid it): the schedule line's "…" menu is glass over the chat, and it never told the app that it was open, so the chat did not step back under it as under the
// header's menus: "What should I take care of?" read through "Delete schedule…". The form that grows out of the line had the same, and the line itself stood under the header's menus.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ScheduledList } from '../../chats/ScheduledList'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { headFlags, useHeadMenu } from '../../ui/stepBack'
import { closeScheduleSheet, schedulesStore } from './chatSchedules'
import { ScheduleLine } from './ScheduleLine'
import { ScheduleSheet } from './ScheduleSheet'
import type { ScheduleItem } from './model'

const item: ScheduleItem = { id: 's1', chatId: 'chat-1', title: 'Daily check-in', prompt: 'Fill in the form', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first', nextRunAt: Date.now() + 3_600_000, enabled: true, description: 'Every day at 08:00' }
beforeEach(() => {
  schedulesStore.set({ loaded: false, schedules: [], missed: [] })
  setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => (name === 'schedules.list' ? { ok: true, schedules: [item], missed: [], proposals: [], startAtLogin: false } : { ok: true })) as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'side', chatId: 'chat-1', view: 'chat', prefs: {} }))
})
afterEach(() => { act(() => closeScheduleSheet()); setIpcForTests(undefined) })

const HeaderMenu = ({ open }: { open: boolean }) => { useHeadMenu('menu', open); return null }
const Pane = ({ header = false }: { header?: boolean }) => <div ref={headFlags} data-testid="app"><HeaderMenu open={header} /><ScheduleLine /><ScheduleSheet /></div>
const back = () => screen.getByTestId('app').hasAttribute('data-head-open')
const line = () => screen.getByTestId('schedule-line')

it("the line's own menu: the chat steps back, the line stays under it and is live; closed, all is as before", async () => {
  render(<Pane />)
  const key = await screen.findByTestId('schedule-menu')
  expect(back()).toBe(false)
  fireEvent.click(key)
  expect(back()).toBe(true); expect(line()).toHaveAttribute('data-menu'); expect(line()).not.toHaveAttribute('inert')
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(back()).toBe(false); expect(line()).not.toHaveAttribute('data-menu'); expect(line()).not.toHaveAttribute('inert'); expect(document.activeElement).toBe(key)
})
it('under a menu of the header the line steps back with the chat and is not live', async () => {
  const view = render(<Pane />); await screen.findByTestId('schedule-menu')
  view.rerender(<Pane header />); expect(back()).toBe(true); expect(line()).toHaveAttribute('inert'); expect(line()).not.toHaveAttribute('data-menu')
  view.rerender(<Pane />); expect(line()).not.toHaveAttribute('inert')
})
it("the form out of the line: the chat and the line step back under it; closed, the line is live and its key has the focus again", async () => {
  render(<Pane />)
  fireEvent.click(await screen.findByTestId('schedule-menu')); fireEvent.click(screen.getByTestId('schedule-edit'))
  await screen.findByTestId('schedule-sheet')
  expect(back()).toBe(true); expect(line()).toHaveAttribute('inert'); expect(line()).not.toHaveAttribute('data-menu')
  act(() => closeScheduleSheet())
  expect(back()).toBe(false); expect(line()).not.toHaveAttribute('inert')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('schedule-menu')))
})
it("a list row's menu says nothing: the list it lies on has said it", async () => {
  render(<div ref={headFlags} data-testid="app"><ScheduledList onClose={() => undefined} /></div>)
  fireEvent.click(await screen.findByTestId('schedule-menu')); expect(screen.getByRole('menu')).toBeInTheDocument(); expect(back()).toBe(false)
})
const css = readFileSync(['src', 'apps/agent-panel/src'].map((d) => join(process.cwd(), d, 'features/schedules/scheduleLine.css')).find((f) => existsSync(f))!, 'utf8')
it("the form's field in use wears the one thin line of every other box, not a second ring around it", () => {
  const rule = css.split('\n').filter((l) => l.startsWith('.app .ap-schedsheet :is(input, textarea, select):focus-visible'))
  expect(rule).toHaveLength(1); expect(rule[0]).toContain('outline: none; box-shadow: inset 0 0 0 1px'); expect(css).not.toMatch(/\.ap-schedsheet (input|textarea|select):focus-visible/)
})
it('the look: the line goes to nothing under them; under its own menu only what stands below its row', () => {
  expect(css).toContain('.app .ap-app[data-head-open] :is(.ap-schedline:not([data-menu]), .ap-schedline[data-menu] > :not(.ap-schedline__row)) { opacity: 0; }')
})
