// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10 (the team, 15 Dec 2026): 1 the opened slab keeps its last row above the dock, 2 ONE helper list (the helper's task row carries its state and its own Stop, its steps under it),
// 3 the head says a verb and a plain site name, 4 "Rules for this task" is the quiet second word of the step count row, 5 the recording word shows for the first seconds, then it is the dot.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard, ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { RunBlock } from './RunBlock'
import { LiveMeta } from './StatusLine'
import { REC_FADE_MS, REC_WORD_MS } from './StatusLine'
import { WorkLog } from './WorkLog'

const allowed = vi.hoisted(() => ({ on: true }))
vi.mock('../ui/usePresence', async (orig) => ({ ...(await orig<typeof import('../ui/usePresence')>()), motionAllowed: () => allowed.on }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: `Read page ${seq}`, delivery: 'done', origin: 'https://shop.test', ...over } })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const run = () => runsStore.get().runs.r1!

beforeEach(() => {
  resetRunsForTests(); setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': undefined as never, recordingEnabled: true }, tabs: [] }))
})
afterEach(() => setRegistryForTests(undefined))

describe('DSNB10 3: the head says a verb and a plain site name', () => {
  it('never a port or an address: "Reading s2-fx.test", the tooltip is the same name', () => {
    ingestEvents([state(1, 'running'), step(2, { origin: 'http://s2-fx.test:62105/list?x=1' })])
    render(<WorkLog run={run()} />)
    const line = screen.getByTestId('live-line')
    expect(line.querySelector('.ap-live__text')!.textContent).toBe('Reading s2-fx.test')
    expect(line.getAttribute('title')).toBe('Reading s2-fx.test')
  })
  it('opening a page says "Opening" and the site; "www." is not part of the name', () => {
    ingestEvents([state(1, 'running'), step(2, { kind: 'navigate', summary: 'Went to shop.test', origin: 'https://www.shop.test:8080/a/b' })])
    render(<WorkLog run={run()} />)
    expect(screen.getByTestId('live-line').querySelector('.ap-live__text')!.textContent).toBe('Opening shop.test')
  })
  it('a long name is shortened from the left on the line (the real site kept whole, 14.11 live-line-safe), and the tooltip keeps all of it', () => {
    const long = 'a-very-long-subdomain-of-a-shop.example-company.co.uk'
    ingestEvents([state(1, 'running'), step(2, { origin: `https://${long}/x` })])
    render(<WorkLog run={run()} />)
    const line = screen.getByTestId('live-line')
    const text = line.querySelector('.ap-live__text')!.textContent!
    expect(text).toBe('Reading …example-company.co.uk')
    expect(line.getAttribute('title')).toBe(`Reading ${long}`)
  })
  it('a sentence of the model that carries an address says its plain site name instead', () => {
    ingestEvents([state(1, 'running'), step(2)])
    render(<WorkLog run={run()} narration="Opening http://s2-fx.test:62105/list/very/long/path now." />)
    expect(screen.getByTestId('live-line').querySelector('.ap-live__text')!.textContent).toBe('Opening s2-fx.test now')
  })
})

describe('DSNB10 5: the recording word, said for the first seconds, then the dot', () => {
  beforeEach(() => { vi.useFakeTimers(); allowed.on = true })
  afterEach(() => { vi.useRealTimers(); allowed.on = true })
  const startRun = () => { ingestEvents([state(1, 'running'), step(2)]); vi.setSystemTime(run().startedAt + 1000) }
  const tag = () => screen.getByTestId('recording-tag')
  const word = () => tag().querySelector('.ap-status__recword')!

  it('a run that has just begun shows the word, then it fades (the word stays in the page: tooltip and reader), then it is the dot alone', () => {
    startRun()
    render(<LiveMeta run={run()} head />)
    expect(tag().getAttribute('data-word')).toBe('on')
    expect(word().textContent).toBe('Recording')
    act(() => { vi.advanceTimersByTime(REC_WORD_MS - 1000 + 10) })
    expect(tag().getAttribute('data-word')).toBe('fade')
    act(() => { vi.advanceTimersByTime(REC_FADE_MS + 10) })
    expect(tag().hasAttribute('data-word')).toBe(false)
    expect(word().textContent).toBe('Recording') // still there for the reader
    expect(tag().getAttribute('title')).toBeTruthy()
  })
  it('a panel opened on a run that has been going for a while shows the dot alone', () => {
    startRun()
    vi.setSystemTime(run().startedAt + REC_WORD_MS + 5000)
    render(<LiveMeta run={run()} head />)
    expect(tag().hasAttribute('data-word')).toBe(false)
  })
  it('with reduced motion nothing fades: the word stays until the next state of the run, then it is gone', () => {
    allowed.on = false
    startRun()
    const { rerender } = render(<LiveMeta run={run()} head />)
    act(() => { vi.advanceTimersByTime(REC_WORD_MS * 3) })
    expect(tag().getAttribute('data-word')).toBe('on')
    ingestEvents([state(3, 'quarantined')])
    rerender(<LiveMeta run={run()} head />)
    expect(tag().hasAttribute('data-word')).toBe(false)
  })
})

// RULED 21 Dec 2026 (the agent's new design): while a task works its rules are one press away in the box ("This page" and the + menu), so the count row says only the count
describe('DSNB10 4: the step count row', () => {
  const plan = { cardId: 'k1', runId: 'r1', revision: 1, sites: [], profiles: [], rows: [], hiddenDefaults: 0, state: 'applied' } as unknown as PermissionCard
  // 22 Dec 2026 (the drawing): while it works the line says what it did last (the step before the one the live line names), the count is its title
  it('says what it did last while the task works, the count in its title, and keeps its place as steps come', () => {
    ingestEvents([state(1, 'running'), { ...b(2), type: 'card', card: plan } as RunEvent, step(3, { kind: 'navigate', summary: 'Went to news.test' }), step(4, { kind: 'navigate', summary: 'Went to shop.test' })])
    const { container } = render(<RunBlock runId="r1" />)
    const toggle = container.querySelector('.ap-log__toggle')!
    expect(toggle.textContent).toBe('Went to news.test')
    expect(toggle.getAttribute('title')).toBe('2 steps')
    expect(container.querySelector('[data-testid="card-collapsed"]')).toBeNull()
    act(() => { ingestEvents([step(5, { kind: 'navigate', summary: 'Went to cart.test' })]) })
    expect(container.querySelector('.ap-log__toggle')).toBe(toggle)
    expect(toggle.textContent).toBe('Went to shop.test')
    expect(toggle.getAttribute('title')).toBe('3 steps')
  })
})

describe('DSNB10 2: ONE helper list', () => {
  const worker = (seq: number, id: string, label: string, over: Record<string, unknown> = {}): RunEvent => ({ ...b(seq), type: 'worker.state', workerId: id, label, profile: HOME, state: 'running', ...over } as RunEvent)
  const two = (): RunEvent[] => [
    state(1, 'running'),
    worker(2, 'w1', 'Helper 1', { goal: 'Find the price of Lyon' }),
    worker(3, 'w2', 'Helper 2'),
    step(4, { workerId: 'root', summary: 'Started helpers', kind: 'navigate', origin: undefined }),
    step(5, { workerId: 'w1', summary: 'Opened a new tab (docs.test)', kind: 'tab_open' }),
    step(6, { workerId: 'w2', summary: 'Read the page', kind: 'read' }),
  ]

  it('while the task works there is no "Subagents" head: each helper is a row of the step list with its task, its state and its own Stop, its steps under it, after the lead\'s own steps', () => {
    ingestEvents(two())
    const { container } = render(<WorkLog run={run()} />)
    expect(container.querySelector('[data-testid="subagents"]')).toBeNull()
    expect(container.textContent).not.toMatch(/Subagents/)
    const list = container.querySelector('.ap-recent[data-helpers]')!
    const kids = [...list.children]
    expect(kids.map(k => k.getAttribute('data-testid') === 'subagent-row' ? `row:${k.getAttribute('data-worker')}` : 'step')).toEqual(['step', 'row:w1', 'step', 'row:w2', 'step'])
    const rows = [...list.querySelectorAll('[data-testid="subagent-row"]')]
    expect(rows.map(r => r.querySelector('[data-testid="step-worker"]')!.textContent)).toEqual(['Find the price of Lyon', 'Helper 2'])
    for (const r of rows) {
      expect(r.querySelector('[data-testid="sub-chip"]')!.textContent).toBe('Working')
      expect(r.querySelectorAll('button')).toHaveLength(2) // the row (opens the helper's own view) and its own Stop
    }
    expect(screen.getByRole('button', { name: 'Stop Find the price of Lyon' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop Helper 2' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Stop( \(Esc\))?$/ })).toBeNull() // the task's own Stop is the composer's
  })
  it('a helper that has not taken a step yet still has its row (its state, its Stop)', () => {
    ingestEvents([...two(), worker(7, 'w3', 'Helper 3', { state: 'queued' })])
    render(<WorkLog run={run()} />)
    expect(screen.getAllByTestId('subagent-row')).toHaveLength(3)
  })
  it('five helpers show four rows and "Show all 5"; the rest is one press away; with more than two helpers each has its latest step under it', () => {
    ingestEvents([state(1, 'running'), ...[1, 2, 3, 4, 5].map(n => worker(1 + n, `w${n}`, `Helper ${n}`)), ...[1, 2, 3, 4, 5].flatMap(n => [step(10 + n * 2, { workerId: `w${n}`, summary: `Went to a${n}.test`, kind: 'navigate' }), step(11 + n * 2, { workerId: `w${n}`, summary: `Looked at b${n}`, kind: 'snapshot' })])])
    const { container } = render(<WorkLog run={run()} />)
    expect(screen.getAllByTestId('subagent-row')).toHaveLength(4)
    const rows = [...container.querySelectorAll('.ap-recent [data-testid="subagent-row"]')]
    expect(rows[0]!.nextElementSibling!.querySelectorAll('.ap-step__text')).toHaveLength(1)
    expect(rows[0]!.nextElementSibling!.nextElementSibling).toBe(rows[1])
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Show all 5' })) })
    expect(screen.getAllByTestId('subagent-row')).toHaveLength(5)
  })
  it('the open list has each helper\'s full row where its steps start and a quiet label where they start again; a helper\'s Stop asks first and Esc cancels it', () => {
    ingestEvents([...two(), step(7, { workerId: 'root', summary: 'Went to shop.test', kind: 'navigate' }), step(8, { workerId: 'w1', summary: 'Opened the cart', kind: 'click' })])
    const { container } = render(<WorkLog run={run()} />)
    act(() => { fireEvent.click(container.querySelector('.ap-log__toggle')!) })
    const list = container.querySelector('ul.ap-log__list:not(.ap-recent)')!
    expect(list.querySelectorAll('[data-testid="subagent-row"]')).toHaveLength(2) // the full rows: once per helper
    expect(list.querySelectorAll('.ap-step__helperhead')).toHaveLength(1) // helper 1 again after the lead's step: the quiet label
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Stop Helper 2' })) })
    const confirm = screen.getByTestId('sub-confirm')
    act(() => { fireEvent.keyDown(confirm, { key: 'Escape' }) })
    expect(screen.queryByTestId('sub-confirm')).toBeNull()
  })
  it('a run that is over has no full rows in its steps (its Subagents block is above the fold, from RunBlock)', () => {
    ingestEvents([...two(), state(7, 'done')])
    const { container } = render(<WorkLog run={run()} />)
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^\d+ steps, \d+ (second|minute)s?$/ })) })
    expect(container.querySelectorAll('[data-testid="subagent-row"]')).toHaveLength(0)
    expect(container.querySelectorAll('.ap-step__helperhead').length).toBeGreaterThan(0)
  })
})
