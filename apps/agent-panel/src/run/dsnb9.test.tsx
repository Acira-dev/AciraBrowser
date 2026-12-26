// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB9 (founder, 15 Dec 2026): the running view is ONE block. The head says what Acira does now with the recording dot and the clock at its right end ("Working" is never said twice), the last steps stand above
// the step count (the last row of the steps), the helpers' block is part of the steps, a question that waits folds the block to one line, the answer being written folds it to "Worked for ...", a helper's step keeps
// its words and says what the helper does, and a finished run is not in a box.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { RunBlock } from './RunBlock'
import { WorkLog } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: `Read page ${seq}`, delivery: 'done', origin: 'https://shop.test', ...over } })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const run = () => runsStore.get().runs.r1!
const asked = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' } as const, profile: HOME, actionClass: 'purchase' as const, tpl: 't', values: {}, origin: 'https://a.com', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once' as const], notInRequest: false }

beforeEach(() => {
  resetRunsForTests(); setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': undefined as never, recordingEnabled: true }, tabs: [] }))
})
afterEach(() => setRegistryForTests(undefined))

describe('DSNB9: the head of a working run', () => {
  it('is the live line with the recording dot and the clock on its own row; the dot\'s words are in it (the sheet shows them where there is room); no site line, no second "Working"', () => {
    ingestEvents([state(1, 'running'), step(2), step(3, { kind: 'navigate', summary: 'Went to shop.test' })])
    const { container } = render(<WorkLog run={run()} />)
    const group = container.querySelector('.ap-live-group')!
    expect(group.querySelector('[data-testid="live-line"]')).not.toBeNull()
    expect(group.querySelector('.ap-status__rec')).toHaveAttribute('title')
    expect(group.querySelector('.ap-status__recword')).toHaveTextContent('Recording')
    expect(group.querySelector('.ap-livemeta__clock')).toHaveTextContent(/^\d+:\d\d$/)
    expect(group.querySelector('.ap-livemeta__facts')!.textContent).not.toContain('shop.test') // where it works is the sentence and the tab picture
    // what is drawn says "Working" nowhere (the reader's own status line is outside what is seen)
    expect([...container.querySelectorAll('.ap-live__text, .ap-log__toggle')].map(e => e.textContent).join(' ')).not.toMatch(/Working/)
  })
  it('keeps the quiet clock out of the step count: the count is the FIRST row, what it does now the last, and it opens the whole list in place', () => {
    ingestEvents([state(1, 'running'), ...[2, 3, 4, 5, 6].map(n => step(n, { kind: 'navigate', summary: `Went to page ${n}` }))])
    const { container } = render(<WorkLog run={run()} />)
    const toggle = container.querySelector<HTMLElement>('.ap-log__toggle')!
    expect(toggle.getAttribute('title')).toBe('5 steps') // 22 Dec 2026 (the drawing): the line says what it did last, the count is its title
    expect(toggle.textContent).toBe('Went to page 5')
    expect(container.textContent).not.toContain('Went to page 2')
    expect(toggle.compareDocumentPosition(container.querySelector('[data-testid="live-line"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(toggle)
    expect(container.querySelector('[data-testid="recent-steps"]')).toBeNull()
    expect(container.querySelectorAll('ul.ap-log__list li.ap-step')).toHaveLength(5)
    expect(toggle.compareDocumentPosition(container.querySelector('ul.ap-log__list')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy() // the list unfolds under its count row
  })
})

describe('DSNB9: a question that waits', () => {
  it('folds the block to its one line; the step that asks is not among the recent steps (the card says it); opening it brings everything back', () => {
    ingestEvents([state(1, 'running'), step(2), step(3), state(4, 'awaiting_approval'), { ...b(5), type: 'approval.requested', approval: asked } as RunEvent])
    const { container } = render(<WorkLog run={run()} />)
    const log = container.querySelector('.ap-log')!
    expect(log.hasAttribute('data-waiting')).toBe(true)
    expect(log.hasAttribute('data-folded')).toBe(true)
    expect(container.querySelector('.ap-fold')!.hasAttribute('data-folded')).toBe(true)
    const toggle = screen.getByRole('button', { name: /^Waiting for you · 2 steps(, \d+ seconds?)?$/ })
    expect(container.querySelector('[data-testid="recent-steps"] [data-tone="waiting"]')).toBeNull()
    fireEvent.click(toggle)
    expect(log.hasAttribute('data-folded')).toBe(false)
    expect(container.querySelector('.ap-fold')!.hasAttribute('data-folded')).toBe(false)
  })
})

describe('DSNB9: the answer is being written', () => {
  it('folds the block to "2 steps, 23 seconds" in one move (nothing jumps when the run ends a moment later) and unfolds at the next step', () => {
    ingestEvents([state(1, 'running'), step(2), step(3)])
    const { container, rerender } = render(<WorkLog run={run()} answering />)
    const log = container.querySelector('.ap-log')!
    expect(log.hasAttribute('data-writing')).toBe(true)
    expect(log.hasAttribute('data-folded')).toBe(true)
    expect(screen.getByRole('button', { name: /^2 steps, / })).toBeInTheDocument()
    ingestEvents([{ ...step(4), at: Date.now() }]) // a step that has just happened: the words above are a sentence between steps again
    rerender(<WorkLog run={run()} answering />)
    expect(log.hasAttribute('data-writing')).toBe(false)
  })
  it('does not fold while the words are only a sentence between steps (not answering)', () => {
    ingestEvents([state(1, 'running'), step(2), step(3)])
    const { container } = render(<WorkLog run={run()} narration="Reading the prices." />)
    expect(container.querySelector('.ap-log')!.hasAttribute('data-writing')).toBe(false)
    expect(container.querySelector('.ap-log__toggle')!.getAttribute('title')).toBe('2 steps')
  })
})

describe('DSNB9: helpers', () => {
  const helperEvents = (): RunEvent[] => [
    state(1, 'running'),
    { ...b(2), type: 'worker.state', workerId: 'w1', label: 'Helper 1', profile: HOME, state: 'running', goal: 'Find the price of Lyon' } as RunEvent,
    { ...b(3), type: 'worker.state', workerId: 'w2', label: 'Helper 2', profile: HOME, state: 'running' } as RunEvent,
    step(4, { workerId: 'w1', summary: 'Opened a new tab (docs.test)', kind: 'tab_open' }),
    step(5, { workerId: 'w2', summary: 'Read the page', kind: 'read' }),
  ]
  // RULED 15 Dec 2026 (DSNB10 2, the team: ONE helper list): while a task works its helpers are full rows of the step list (dsnb10.test.tsx); these tests keep what DSNB9 guarded for a run that is over: a helper's task
  // is ONE quiet row at the width of the list above its steps, nothing beside a step, and the Subagents block is above the fold again.
  const over = (): void => { ingestEvents([...helperEvents(), state(6, 'done')]) }
  it('a helper\'s task is ONE row of its own (what it does when the data has it, else "Helper n"), its steps are plain rows under it: nothing beside a step, no empty column', () => {
    over()
    const { container } = render(<WorkLog run={run()} />)
    fireEvent.click(screen.getByRole('button', { name: /^2 steps, \d+ (second|minute)s?$/ }))
    const heads = [...container.querySelectorAll('ul.ap-log__list > [data-testid="step-worker"]')]
    expect(heads.map(c => c.textContent)).toEqual(['Find the price of Lyon', 'Helper 2'])
    for (const h of heads) { expect(h.tagName).toBe('LI'); expect(h.classList.contains('ap-step')).toBe(false); expect(h.nextElementSibling!.classList.contains('ap-step')).toBe(true) }
    expect(container.querySelectorAll('.ap-step [data-testid="step-worker"], .ap-step__worker')).toHaveLength(0)
    for (const t of container.querySelectorAll('ul.ap-log__list .ap-step__text')) expect(t.textContent!.trim().length, 'a step without words is never drawn').toBeGreaterThan(0)
  })
  it('the row is drawn once for a run of one helper\'s steps and again after another helper or the lead\'s own step', () => {
    ingestEvents([...helperEvents(), step(6, { workerId: 'w2', summary: 'Went to docs.test', kind: 'navigate' }), step(7, { workerId: 'w2', summary: 'Looked at the page', kind: 'snapshot' }), step(8, { workerId: 'root', summary: 'Went to shop.test', kind: 'navigate' }), step(9, { workerId: 'w2', summary: 'Opened the cart', kind: 'click' }), state(10, 'done')])
    const { container } = render(<WorkLog run={run()} />)
    fireEvent.click(screen.getByRole('button', { name: /^\d+ steps, \d+ (second|minute)s?$/ }))
    const heads = [...container.querySelectorAll('ul.ap-log__list > .ap-step__helperhead')].map(l => l.textContent)
    expect(heads).toEqual(['Find the price of Lyon', 'Helper 2', 'Helper 2']) // w2's run of three steps has ONE row, its step after the lead's own step another
  })
  it('the Subagents block is not drawn while the run works (the helpers are rows of its steps), and is inside the one line of the work once it is over', () => {
    ingestEvents(helperEvents())
    const { container, rerender } = render(<RunBlock runId="r1" />)
    expect(screen.queryByTestId('subagents')).toBeNull()
    expect(container.querySelector('.ap-slab')!.querySelectorAll('[data-testid="subagent-row"]')).toHaveLength(2)
    ingestEvents([state(6, 'done')])
    rerender(<RunBlock runId="r1" />)
    expect(container.querySelector('.ap-slab')!.classList.contains('ap-slab--ended')).toBe(true)
    expect(screen.queryByTestId('subagents')).toBeNull()
    fireEvent.click(container.querySelector('.ap-log__toggle')!)
    expect(container.querySelector('.ap-log__more')!.contains(screen.getByTestId('subagents'))).toBe(true)
  })
})

describe('DSNB9: the block and the end', () => {
  it('a working run is one block (the progress list above it); a finished run is not in a box and keeps its fold row', () => {
    appStore.set(s => ({ ...s, prefs: { ...s.prefs, c1: { ...prefsOf(s, 'c1'), posture: 'skip_confirmations' } } }))
    ingestEvents([state(1, 'running'), { ...b(2), type: 'progress', items: [{ text: 'Open the store', status: 'in_progress' }] } as RunEvent, step(3), step(4)])
    const { container, rerender } = render(<RunBlock runId="r1" />)
    // RULED 16 Dec 2026 (the team, END1: the checklist sits in its own fold, .ap-run__checklist): the fold stands right above the block
    expect(container.querySelector('.ap-progress')!.closest('.ap-run__checklist')!.nextElementSibling).toBe(container.querySelector('.ap-slab'))
    expect(container.querySelector('.ap-slab')!.classList.contains('ap-slab--ended')).toBe(false)
    ingestEvents([state(5, 'done')])
    rerender(<RunBlock runId="r1" />)
    expect(container.querySelector('.ap-slab')!.classList.contains('ap-slab--ended')).toBe(true)
    expect(container.querySelector('.ap-slab--ended > .ap-log')!.hasAttribute('data-leaving')).toBe(true) // it folds away for 300 ms, then it is the thread's own again
    expect(screen.getByRole('button', { name: /^2 steps, \d+ (second|minute)s?$/ })).toBeInTheDocument()
  })
})
