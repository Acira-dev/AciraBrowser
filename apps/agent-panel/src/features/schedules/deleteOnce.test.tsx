// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// NIGHT2-A row 4 + review F-A3 (13 Dec 2026): Delete is a visible two-step IN THE ROW and there is NO Undo (a re-created schedule would lose its origin label, enabled state and rule scope).
// First press: "Delete this schedule?" with Delete / Cancel in view, focus on Cancel, Esc cancels, it falls back after a few seconds. Second press deletes at once. No upsert is ever sent after a delete.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { SchedulesSection } from './SchedulesSection'
import type { ScheduleItem } from './model'

const item: ScheduleItem = { id: 's1', title: 'Morning summary', prompt: 'Summarize my inbox', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first', nextRunAt: Date.now() + 3_600_000, enabled: false, description: 'Every weekday at 08:00', provenance: 'model', provenanceLine: 'Written by the AI from a web page' }
let list: ScheduleItem[]
let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
const calls = (n: string) => invoke.mock.calls.filter(c => c[0] === n).map(c => c[1])
beforeEach(() => {
  list = [item]
  handlers = { 'schedules.list': () => ({ ok: true, schedules: list, missed: [], proposals: [], startAtLogin: false }), 'skills.list': () => [], 'schedules.delete': () => { list = []; return { ok: true } }, 'schedules.upsert': () => ({ ok: true }) }
  invoke = vi.fn(async (name: string, payload: unknown) => { const h = handlers[name]; if (!h) throw new Error(`no handler ${name}`); return h(payload) })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set(s => ({ ...s, toast: undefined }))
})
afterEach(() => { vi.useRealTimers() })

const open = async () => { render(<SchedulesSection />); return within(await screen.findByRole('list', { name: 'Scheduled tasks' })) }

describe('Schedules: Delete is a visible two-step with no Undo', () => {
  it('first press only asks (in the row, in view, focus on Cancel); the second press deletes; no upsert and no Undo notice ever follow, and a paused agent-written schedule stays deleted', async () => {
    const rows = await open()
    fireEvent.click(rows.getByRole('button', { name: 'Delete' }))
    expect(calls('schedules.delete')).toEqual([])
    expect(rows.getByText(/Delete .*Morning summary/)).toBeInTheDocument()
    expect(document.activeElement).toBe(rows.getByRole('button', { name: 'Cancel' }))
    const tools = rows.getByRole('button', { name: 'Cancel' }).closest('.ap-sched__tools')!
    expect(tools).toHaveAttribute('data-open') // in view even when the row's menu was never opened
    // D9: the confirming Delete is the browser's red final-destructive-confirm variant (the classes buttons.css paints red), not a one-off selector
    const confirmBtn = rows.getAllByRole('button', { name: 'Delete' })[0]!
    expect(confirmBtn).toHaveClass('acira-button', 'acira-button-danger', 'acira-button-primary')
    expect(confirmBtn).not.toHaveClass('acira-button-quiet')
    fireEvent.click(rows.getAllByRole('button', { name: 'Delete' })[0]!)
    await waitFor(() => expect(calls('schedules.delete')).toEqual([{ id: 's1' }]))
    await waitFor(() => expect(screen.queryByText('Morning summary')).toBeNull())
    expect(calls('schedules.upsert')).toEqual([])
    expect(appStore.get().toast).toBeUndefined()
  })
  it('Esc cancels, Cancel cancels, and an unanswered question falls back to the plain row after a few seconds; nothing is deleted', async () => {
    const rows = await open()
    fireEvent.click(rows.getByRole('button', { name: 'Delete' }))
    fireEvent.keyDown(rows.getByRole('button', { name: 'Cancel' }), { key: 'Escape' })
    expect(rows.queryByRole('button', { name: 'Cancel' })).toBeNull()
    fireEvent.click(rows.getByRole('button', { name: 'Delete' }))
    fireEvent.click(rows.getByRole('button', { name: 'Cancel' }))
    expect(rows.queryByRole('button', { name: 'Cancel' })).toBeNull()
    vi.useFakeTimers()
    fireEvent.click(rows.getByRole('button', { name: 'Delete' }))
    expect(rows.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(6500) })
    expect(rows.queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(calls('schedules.delete')).toEqual([])
  })
  it('a failed delete leaves the row with its error', async () => {
    handlers['schedules.delete'] = () => ({ ok: false, message: 'Could not delete it.' })
    const rows = await open()
    fireEvent.click(rows.getByRole('button', { name: 'Delete' }))
    fireEvent.click(rows.getAllByRole('button', { name: 'Delete' })[0]!)
    expect(await screen.findByText(/Could not delete it/)).toBeInTheDocument()
    expect(screen.getByText('Morning summary')).toBeInTheDocument()
  })
})
