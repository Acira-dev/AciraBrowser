// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026: a schedule's run in its chat. One that stopped at a step that needs the person says so with the step and one key, "Run with me" (R3); one that reached a limit has no check mark of a
// finished task (R3); every run carries its day and time once (F11); a run the person started themself is not the schedule's own (R1).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UIMessage } from 'ai'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { Messages } from '../chat/Messages'
import { feature } from '../features/schedules'
import { schedulesStore } from '../features/schedules/chatSchedules'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { Check, Square } from '../ui/icons'
import { principalOfRun } from './principal'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const NOON = new Date(2026, 11, 25, 12, 0).getTime() // Fri 25 Dec 2026, 12:00
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: NOON + seq * 1000 })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const step = (seq: number, over: object = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'grep', kind: 'grep', profile: HOME, summary: 'Read the page', delivery: 'done', actionClass: 'read', ...over } }) as RunEvent
const held = step(5, { tool: 'act', kind: 'click', delivery: 'not_sent', actionClass: 'submit_form', origin: 'https://forms.test', ruleIds: ['unattended.no_person'] })
const fired = (over: object = {}): RunEvent => ({ ...b(2), type: 'schedule.fired', scheduleId: 's1', ...over }) as RunEvent
const started: RunEvent = { ...b(1), type: 'run.state', state: 'running' }
const stopped = (reason: string): RunEvent[] => [{ ...b(6), type: 'run.state', state: 'stopping', reason }, { ...b(7), type: 'run.state', state: 'stopped' }] as RunEvent[]
let invoke: ReturnType<typeof vi.fn>, upsert: () => unknown
const show = () => render(<Messages chatId="c1" messages={[msg('u1', 'user', 'Fill in the form')]} streaming={false} onRunAgain={vi.fn()} />)
const mark = () => document.querySelector('.ap-log__toggle svg')?.innerHTML
const drawn = (icon: ReactElement) => { const { container, unmount } = render(icon); const html = container.querySelector('svg')!.innerHTML; unmount(); return html }
beforeEach(() => {
  setRegistryForTests(buildRegistry({ schedules: { feature } }))
  resetRunsForTests()
  schedulesStore.set({ loaded: false, schedules: [], missed: [] })
  upsert = () => ({ ok: true, chatId: 'c1' })
  invoke = vi.fn(async (name: string) => (name === 'schedules.list' ? { ok: true, schedules: [{ id: 's1', chatId: 'c1', title: 'Form', prompt: 'p', rrule: 'FREQ=DAILY;BYHOUR=12;BYMINUTE=0', enabled: true, nextRunAt: NOON, description: '' }], missed: [], proposals: [], startAtLogin: false } : name === 'schedules.upsert' ? upsert() : undefined))
  setIpcForTests({ invoke: invoke as never })
})
afterEach(() => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('R3: a run that stopped at a step that needs the person', () => {
  it('says so with the step, never done or stopped by them, and its one key runs the task with them', async () => {
    ingestEvents([started, fired(), step(3), held, ...stopped('needs_you')]); show()
    const line = screen.getByTestId('stopped-line')
    expect(line).toHaveAttribute('data-code', 'needs_you')
    // RULED 25 Dec 2026 (review round, small b and c): one clear sentence, once, on the one line that opens its steps; it was "Paused after 4 seconds, 5 steps" with one mark and "Needs you It stopped at a step that needs you" with another
    const work = document.querySelector('.ap-log__toggle')!
    expect(work).toHaveTextContent(/^It stopped before a step that needs you: .+, forms\.test\.$/)
    expect(work.getAttribute('title')).toMatch(/1 step/) // how long and how many steps: its title
    expect(document.body.textContent!.match(/needs you/gi)).toHaveLength(1)
    expect(document.querySelector('.ap-pausemark')).toBeNull()
    expect(document.body.textContent).not.toMatch(/Stopped after|Paused after|Acira ended|Done|after it was done/)
    fireEvent.click(work)
    expect(work).toHaveAttribute('aria-expanded', 'true') // and it still opens what the run did
    expect((await screen.findAllByText(/Read the page/)).length).toBeGreaterThan(0)
    await screen.findByTestId('run-with-me')
    expect([...line.querySelectorAll('button')].map((x) => x.textContent)).toEqual(['Run with me'])
    expect(screen.queryByTestId('resume')).toBeNull()
    expect(mark()).toBe(drawn(<Square size={18} />))
    upsert = () => ({ ok: false, code: 'chat_busy', message: 'This task is running already.' })
    fireEvent.click(screen.getByRole('button', { name: 'Run with me' }))
    expect(await screen.findByText('This task is running already.')).toBeInTheDocument()
    upsert = () => ({ ok: true, chatId: 'c1' })
    fireEvent.click(screen.getByRole('button', { name: 'Run with me' }))
    await waitFor(() => expect(invoke.mock.calls.filter((c) => c[0] === 'schedules.upsert').map((c) => c[1])).toEqual([{ runNow: 's1' }, { runNow: 's1' }]))
    await waitFor(() => expect(screen.queryByText('This task is running already.')).toBeNull())
  })
  // RULED 25 Dec 2026 (review round, small b and c)
  it('says it once whatever the run had done before: nothing at all, or only the step it could not do', async () => {
    for (const events of [[], [held]]) {
      resetRunsForTests()
      ingestEvents([started, fired(), ...events, ...stopped('needs_you')]); const { unmount } = show()
      expect(document.body.textContent!.match(/It stopped before a step that needs you/g), JSON.stringify(events.length)).toHaveLength(1)
      expect(await screen.findByRole('button', { name: 'Run with me' })).toBeInTheDocument()
      unmount()
    }
  })
})

describe('R3: a run that reached a limit', () => {
  const limited: RunEvent[] = [started, step(3), step(4), { ...b(5), type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_steps' } } as RunEvent, { ...b(6), type: 'run.state', state: 'done' } as RunEvent]
  it('has no check mark of a finished task; a finished one keeps it', () => {
    ingestEvents(limited); const { unmount } = show()
    expect(mark()).toBe(drawn(<Square size={18} />))
    unmount(); resetRunsForTests()
    ingestEvents(limited.filter((e) => e.type !== 'notice')); show()
    expect(mark()).toBe(drawn(<Check size={18} />))
  })
})

describe('F11: every run of a schedule carries its day and time', () => {
  it('once, above the run, and not again among its steps', () => {
    ingestEvents([started, fired(), step(3), step(4), { ...b(6), type: 'run.state', state: 'done' } as RunEvent]); show()
    expect(screen.getByTestId('schedule-fired')).toHaveTextContent(/^Scheduled · .*25.* 12:00 PM$/)
    expect(document.querySelector('.ap-run')!.firstElementChild).toBe(screen.getByTestId('schedule-fired'))
    fireEvent.click(document.querySelector('.ap-log__toggle')!)
    expect(screen.getAllByTestId('schedule-fired')).toHaveLength(1)
  })
  it('a run the person started themself says that, and is not the schedule\'s own (R1)', () => {
    ingestEvents([started, fired({ attended: true }), step(3), { ...b(6), type: 'run.state', state: 'done' } as RunEvent]); show()
    expect(screen.getByTestId('schedule-fired')).toHaveTextContent(/^You ran this task now · .*12:00 PM$/)
    expect(principalOfRun(runsStore.get().runs.r1!)).toBeUndefined()
  })
  it('a chat\'s own run has no such line', () => {
    ingestEvents([started, step(3), { ...b(6), type: 'run.state', state: 'done' } as RunEvent]); show()
    expect(screen.queryByTestId('schedule-fired')).toBeNull()
  })
})
