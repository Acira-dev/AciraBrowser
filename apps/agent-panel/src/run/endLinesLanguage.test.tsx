// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat, C13): what a task that stopped or was never answered says under the thread is in the person’s language.
import { fireEvent, cleanup, render, screen } from '@testing-library/react'
import { setLocale } from '@browser/i18n'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Messages } from '../chat/Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number, at = 1000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq, at })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const receipt = (over: Partial<Receipt> = {}): Receipt => ({ durationMs: 10_000, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, ...over })
const show = (messages: UIMessage[]) => render(<Messages chatId="c1" messages={messages} streaming={false} onRunAgain={() => undefined} />)
beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(async () => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined); await setLocale('en') })

const OTHER = ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
const stopped = (): RunEvent[] => [
  { ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } },
  { ...b(3), type: 'receipt', receipt: receipt({ steps: 1 }) }, { ...b(4), type: 'run.state', state: 'stopped' },
]
const unanswered = (minutes: boolean): RunEvent[] => [
  { ...b(1), type: 'run.state', state: 'running' },
  ...(minutes ? [{ ...b(2), type: 'notice', level: 'warn', tpl: 'notice.wait_expired', values: { minutes: 5, what: 'rules' } } as RunEvent] : [{ ...b(2), type: 'notice', level: 'warn', tpl: 'notice.wait_expired', values: { what: 'rules' } } as RunEvent]),
  { ...b(3), type: 'receipt', receipt: receipt() }, { ...b(4), type: 'run.state', state: 'stopped' },
]

describe('the stopped line (C13)', () => {
  it('English keeps its words', () => {
    ingestEvents(stopped()); show([msg('u1', 'user', 'go')])
    expect(screen.getByTestId('stopped-line')).toHaveTextContent('Nothing was submitted')
  })
  it.each(OTHER)('%s: no English word is left in it', async lang => {
    await setLocale(lang)
    ingestEvents(stopped()); show([msg('u1', 'user', 'go')])
    expect(screen.getByTestId('stopped-line').textContent).not.toMatch(/Stopped|nothing was submitted/)
  })
})

describe('a question nobody answered (C13)', () => {
  it('English: with and without the minutes', () => {
    ingestEvents(unanswered(true)); show([msg('u1', 'user', 'go')])
    expect(screen.getByTestId('stopped-line')).toHaveTextContent('Stopped: you did not answer in 5 min · nothing was done')
    cleanup(); resetRunsForTests(); ingestEvents(unanswered(false)); show([msg('u1', 'user', 'go')])
    expect(screen.getByTestId('stopped-line')).toHaveTextContent('Stopped: you did not answer · nothing was done')
  })
  it.each(OTHER)('%s: one sentence in the language, the minutes where the language puts them', async lang => {
    await setLocale(lang)
    ingestEvents(unanswered(true)); show([msg('u1', 'user', 'go')])
    const text = screen.getByTestId('stopped-line').textContent ?? ''
    expect(text).not.toMatch(/Stopped|did not answer|nothing was|\bin 5 min\b/)
    expect(text).toMatch(/5/)
  })
})

const failedRun = (): RunEvent[] => [
  { ...b(1), type: 'run.state', state: 'running' },
  { ...b(2), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } },
  { ...b(3), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } },
  { ...b(4), type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: 'the model provider is limiting requests' } },
  { ...b(5), type: 'receipt', receipt: receipt({ steps: 2, durationMs: 21_000 }) }, { ...b(6), type: 'run.state', state: 'error', reason: 'the model provider is limiting requests' },
]
describe('a task that did not finish says so in the person’s language, in its fold and in its line (C12)', () => {
  it('English keeps its words', () => {
    ingestEvents(failedRun()); const { container } = show([msg('u1', 'user', 'go')])
    expect(container.querySelector('.ap-log__toggle')).toHaveTextContent(/Didn’t finish after .+, 2 steps/)
    fireEvent.click(container.querySelector('.ap-log__toggle')!) // inside the one line of the work
    expect(container.querySelector('.ap-result__line')).toHaveTextContent(/Didn’t finish · 0:\d\d/)
  })
  it.each(OTHER)('%s: neither line holds an English word', async lang => {
    await setLocale(lang)
    ingestEvents(failedRun()); const { container } = show([msg('u1', 'user', 'go')])
    expect(container.querySelector('.ap-log__toggle')!.textContent).not.toMatch(/\bsteps?\b|Didn’t/)
    fireEvent.click(container.querySelector('.ap-log__toggle')!) // inside the one line of the work
    expect(container.querySelector('.ap-result__line')!.textContent).not.toMatch(/Didn’t|\bsteps?\b/)
  })
})

describe('the header of a task at work is in the person’s language (C18)', () => {
  const working = (): RunEvent[] => [{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } }]
  // RULED 15 Dec 2026 (DSNB9, founder: "Working never twice"): while the task works the clock stands at the right end of the live line, and the step count is the last row of the steps
  it('English: "1 step" under the steps, the clock on the live line', () => {
    ingestEvents(working()); const { container } = show([msg('u1', 'user', 'go')])
    expect(container.querySelector('.ap-log__toggle')).toHaveTextContent(/^1 step$/)
    expect(container.querySelector('.ap-livemeta__clock')).toHaveTextContent(/^\d+:\d\d$/)
  })
  it.each(OTHER)('%s: no "Working"', async lang => {
    await setLocale(lang)
    ingestEvents(working()); const { container } = show([msg('u1', 'user', 'go')])
    expect(container.querySelector('.ap-log__toggle')!.textContent).not.toMatch(/Working|\bstep/)
  })
})

describe('the receipt line’s words are in the person’s language (C13)', () => {
  it('English keeps its words and numbers', async () => {
    const { receiptLine } = await import('./format')
    const parts = receiptLine(receipt({ steps: 3, approvals: 2, blocked: 1, autoCleared: 4, trackersDropped: { count: 1, hosts: ['a.test'] } }), 'done', { workedMs: 21_000, waitedMs: 5_000 }).parts
    expect(parts).toEqual(['Worked for 0:21', '3 steps', '2 approvals', 'waited for you 0:05', '1 blocked', '4 checked and cleared', '1 tracker blocked'])
  })
  it.each(OTHER)('%s: no English word is left', async lang => {
    const { receiptLine } = await import('./format')
    await setLocale(lang)
    const parts = receiptLine(receipt({ steps: 3, approvals: 2, blocked: 1, autoCleared: 4, trackersDropped: { count: 2, hosts: ['a.test'] } }), 'done', { workedMs: 21_000, waitedMs: 5_000 }).parts
    expect(parts.join(' · ')).not.toMatch(/approval|waited for you|\bblocked|checked and cleared|trackers? blocked|\bsteps?\b|Worked/)
  })
})
