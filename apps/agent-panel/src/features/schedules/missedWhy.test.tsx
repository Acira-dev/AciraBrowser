// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (review, X2): a missed run says why it did not start, the way the core stored it, never "missed while Acira was closed" for every kind; a task the agent wrote and the person never confirmed has no Run now
// (it cannot run: the core only records it as missed again) and says what to do instead.
import { setLocale } from '@browser/i18n'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { ScheduleMissedLine } from './ScheduleEvents'
import { SchedulesSection } from './SchedulesSection'
import { groupMissed, isUnconfirmed, missedWhy, type ScheduleItem } from './model'

const item = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 's1', title: 'Weekday news headlines', prompt: 'Headlines', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first', nextRunAt: Date.now() + 3_600_000,
  enabled: true, description: 'Every weekday at 08:00', ...over,
})
const missed = (id: string, note?: string, scheduleId = 's1') => ({ id, scheduleId, dueAt: Date.now() - 3_600_000, status: 'missed' as const, ...(note ? { note } : {}) })

let handlers: Record<string, (p: any) => unknown>
let state: { schedules: ScheduleItem[]; missed: any[]; proposals: any[]; startAtLogin: boolean }
beforeEach(() => {
  state = { schedules: [item()], missed: [], proposals: [], startAtLogin: false }
  handlers = { 'schedules.list': () => ({ ok: true, ...state }), 'skills.list': () => [], 'shell.expand': () => ({ ok: true }) }
  const invoke = vi.fn(async (name: string, payload: unknown) => { const h = handlers[name]; if (!h) throw new Error(`no handler ${name}`); return h(payload) })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'settings', chatId: 'chat-start', view: 'chat', prefs: {} }))
})
afterEach(async () => { setIpcForTests(undefined); appStore.set((s) => ({ ...s, surface: 'side' })); await setLocale('en') })

describe('the reason of a missed run', () => {
  it('reads what the core stored; nothing stored means Acira was closed', () => {
    expect(['overlap', 'busy', 'asleep', 'no_window', 'paused', 'unconfirmed', undefined, 'whatever'].map(missedWhy)).toEqual(['overlap', 'busy', 'asleep', 'no_window', 'paused', 'unconfirmed', 'closed', 'closed'])
    expect(groupMissed([{ ...missed('a', 'asleep'), dueAt: 1 }, { ...missed('b'), dueAt: 2 }])[0]).toMatchObject({ why: 'closed', sameWhy: false })
  })
  it('a task is unconfirmed when the agent wrote it and the person never confirmed its text (a skill is not)', () => {
    expect(isUnconfirmed(item({ provenance: 'model' }))).toBe(true)
    expect(isUnconfirmed(item({ provenance: 'untrusted' }))).toBe(true)
    expect(isUnconfirmed(item({ provenance: 'model', promptConfirmedAt: 5 }))).toBe(false)
    expect(isUnconfirmed(item({ provenance: 'model', skillId: 'k' }))).toBe(false)
    expect(isUnconfirmed(item())).toBe(false)
  })
})

describe('Settings > Schedules: a missed run says why', () => {
  const rowFor = async () => screen.findByTestId('missed-run')
  it.each([
    ['overlap', 'Weekday news headlines was skipped: its previous run was still working on it.'],
    ['busy', 'Weekday news headlines was missed: other tasks were running the whole time.'],
    ['asleep', 'Weekday news headlines was missed: the computer was asleep.'],
    ['no_window', 'Weekday news headlines was missed: Acira had no window open to work in.'],
    ['paused', 'Weekday news headlines was not run: the agent was paused.'],
  ])('%s', async (note, sentence) => {
    state.missed = [missed('m1', note)]
    render(<SchedulesSection />)
    const row = await rowFor()
    expect(row).toHaveTextContent(sentence)
    expect(row).not.toHaveTextContent('while Acira was closed')
    expect(within(row).getByRole('button', { name: 'Run now' })).toBeTruthy()
  })
  it('no reason stored: the old words stay (Acira was closed)', async () => {
    state.missed = [missed('m1')]
    render(<SchedulesSection />)
    expect(await rowFor()).toHaveTextContent('Missed while Acira was closed: Weekday news headlines was due')
  })
  it('not confirmed: the reason and the way on, no Run now (it would do nothing), Dismiss stays', async () => {
    state.schedules = [item({ provenance: 'model' })]
    state.missed = [missed('m1', 'unconfirmed')]
    render(<SchedulesSection />)
    const row = await rowFor()
    expect(row).toHaveTextContent('was not run: the agent wrote its text and you have not confirmed it.')
    expect(row).toHaveTextContent("To run it, edit the task’s text and save it: then the text is yours.")
    expect(within(row).queryByRole('button', { name: 'Run now' })).toBeNull()
    expect(within(row).getByRole('button', { name: 'Dismiss' })).toBeTruthy()
  })
  it('an unconfirmed task has no Run now in its own row either, and says what to do; a confirmed one keeps it', async () => {
    state.schedules = [item({ provenance: 'model', provenanceLine: 'Written by the agent. Not confirmed yet: it will not run until you confirm the exact text.' }), item({ id: 's2', title: 'Weekly report', provenance: 'model', promptConfirmedAt: 9, provenanceLine: 'Proposed by the agent. You confirmed the exact text.' })]
    render(<SchedulesSection />)
    const rows = await screen.findAllByTestId('schedule-provenance')
    expect(rows[0]).toHaveTextContent("To run it, edit the task’s text and save it")
    // 14.12 clarity: a confirmed one no longer says "Proposed by the agent. You confirmed the exact text." (only what needs doing, or that it runs read-only, is said)
    expect(rows).toHaveLength(1)
    const runs = screen.getAllByRole('button', { name: 'Run now' })
    expect(runs).toHaveLength(1)
  })
  it.each(['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const)('%s: every reason is in the language, names the task and leaves no placeholder', async (lang) => {
    await setLocale(lang)
    for (const note of ['overlap', 'busy', 'asleep', 'no_window', 'paused', 'unconfirmed']) {
      state.schedules = [item({ provenance: 'model' })]
      state.missed = [missed('m1', note)]
      const { unmount } = render(<SchedulesSection />)
      const row = await rowFor()
      expect(row.textContent, `${lang} ${note}`).toContain('Weekday news headlines')
      expect(row.textContent, `${lang} ${note}`).not.toMatch(/[{}]|while Acira|was missed|was skipped|was not run/)
      unmount()
    }
  })
})

describe('the chat line of a missed run', () => {
  const eventOf = (reason: string) => ({ type: 'schedule.missed', runId: '', chatId: 'c', seq: 1, at: 1, scheduleId: 's1', title: 'Weekday news headlines', reason }) as never
  it.each([
    ['busy', 'Weekday news headlines was missed: other tasks were running the whole time.'],
    ['asleep', 'Weekday news headlines was missed: the computer was asleep.'],
    ['no_window', 'Weekday news headlines was missed: Acira had no window open to work in.'],
    ['closed', '“Weekday news headlines” was missed while Acira was closed.'],
  ])('%s', async (reason, sentence) => {
    state.missed = [missed('m1')]
    render(<ScheduleMissedLine event={eventOf(reason)} chatId="c" runId="" />)
    await waitFor(() => expect(screen.getByTestId('schedule-missed')).toHaveTextContent(sentence))
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
  })
})
