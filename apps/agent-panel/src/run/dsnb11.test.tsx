// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB11 (the team, 16 Dec 2026): 1 the recording word counts from the moment the WORK starts (a plan card that waits does not use it up), 2 the rolling clock is short and clipped to its line,
// 3 (ui/labelText.test.ts) the control name in a step line.
import { act, cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, reduceRun, resetRunsForTests, runsStore } from '../state/runs'
import { LiveMeta, REC_FADE_MS, REC_WORD_MS } from './StatusLine'
import { RollText, ROLL_MAX_MS } from '../ui/motion/c-Roll'

const allowed = vi.hoisted(() => ({ on: true }))
vi.mock('../ui/usePresence', async (orig) => ({ ...(await orig<typeof import('../ui/usePresence')>()), motionAllowed: () => allowed.on }))

const T0 = 1_000_000
const ev = (seq: number, dt: number, state: string): RunEvent => ({ runId: 'r1', chatId: 'c1', seq, at: T0 + dt, type: 'run.state', state } as RunEvent)
const run = () => runsStore.get().runs.r1!

beforeEach(() => {
  resetRunsForTests(); setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, settings: { ...s.settings, recordingEnabled: true }, tabs: [] }))
})
afterEach(() => { setRegistryForTests(undefined); cleanup() })

describe('DSNB11 1: the run remembers when its work began and when it first stopped for the person', () => {
  const stepAt = (seq: number, dt: number): RunEvent => ({ runId: 'r1', chatId: 'c1', seq, at: T0 + dt, type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, summary: 'Read page', delivery: 'delivered' } } as unknown as RunEvent)
  it('a run with no plan card: the work starts at its first running state; later running states do not move it', () => {
    ingestEvents([ev(1, 0, 'running'), stepAt(2, 1000), ev(3, 5000, 'awaiting_approval'), ev(4, 9000, 'running')])
    expect(run().workStartedAt).toBe(T0)
    expect(run().workPausedAt).toBe(T0 + 5000)
  })
  it('the real order of a run with a plan card (the core says running at once, then awaiting_rules before any step): the work starts at the Run, and the card is not a pause', () => {
    ingestEvents([ev(1, 0, 'running'), ev(2, 32, 'awaiting_rules')])
    expect(run().startedAt).toBe(T0)
    expect(run().workStartedAt).toBe(T0)
    expect(run().workPausedAt).toBeUndefined()
    ingestEvents([ev(3, 20_000, 'running')])
    expect(run().workStartedAt).toBe(T0 + 20_000)
    expect(run().workPausedAt).toBeUndefined()
    ingestEvents([stepAt(4, 21_000), ev(5, 22_000, 'awaiting_approval'), ev(6, 40_000, 'running'), ev(7, 50_000, 'awaiting_approval')])
    expect(run().workStartedAt).toBe(T0 + 20_000)
    expect(run().workPausedAt).toBe(T0 + 22_000)
  })
  it('a rules card AFTER the first step is a pause in the work, and the Run after it does not restart the word', () => {
    ingestEvents([ev(1, 0, 'running'), stepAt(2, 1000), ev(3, 2000, 'awaiting_rules'), ev(4, 9000, 'running')])
    expect(run().workStartedAt).toBe(T0)
    expect(run().workPausedAt).toBe(T0 + 2000)
  })
  it('a run that has not worked yet has neither; startedAt is still the first event', () => {
    const r = reduceRun(undefined, ev(1, 0, 'planning'))
    expect(r.workStartedAt).toBeUndefined()
    expect(r.workPausedAt).toBeUndefined()
    expect(r.startedAt).toBe(T0)
  })
})

describe('DSNB11 1: the recording word, from the start of the work', () => {
  beforeEach(() => { vi.useFakeTimers(); allowed.on = true })
  afterEach(() => { vi.useRealTimers(); allowed.on = true })
  const tag = () => screen.getByTestId('recording-tag')

  it('a plan card that waited 20 seconds: when the work starts the word is said for its seconds, then it fades to the dot', () => {
    ingestEvents([ev(1, 0, 'running'), ev(2, 32, 'awaiting_rules'), ev(3, 20_000, 'running')])
    vi.setSystemTime(T0 + 21_000)
    render(<LiveMeta run={run()} head />)
    expect(tag().getAttribute('data-word')).toBe('on')
    expect(tag().querySelector('.ap-status__recword')!.textContent).toBe('Recording')
    act(() => { vi.advanceTimersByTime(REC_WORD_MS - 1000 + 10) })
    expect(tag().getAttribute('data-word')).toBe('fade')
    act(() => { vi.advanceTimersByTime(REC_FADE_MS + 10) })
    expect(tag().hasAttribute('data-word')).toBe(false)
  })
  it('without a plan card it is as before: the first working state is the start', () => {
    ingestEvents([ev(1, 0, 'running')])
    vi.setSystemTime(T0 + 1000)
    render(<LiveMeta run={run()} head />)
    expect(tag().getAttribute('data-word')).toBe('on')
    act(() => { vi.advanceTimersByTime(REC_WORD_MS) })
    act(() => { vi.advanceTimersByTime(REC_FADE_MS + 10) })
    expect(tag().hasAttribute('data-word')).toBe(false)
  })
  it('a run whose work began long ago (a panel opened later) shows the dot alone', () => {
    ingestEvents([ev(1, 0, 'running'), ev(2, 32, 'awaiting_rules'), ev(3, 20_000, 'running')])
    vi.setSystemTime(T0 + 20_000 + REC_WORD_MS + 5000)
    render(<LiveMeta run={run()} head />)
    expect(tag().hasAttribute('data-word')).toBe(false)
  })
  it('after a permission card the word is not said again, even when the card came and went inside the first seconds of work', () => {
    ingestEvents([ev(1, 0, 'running'), ev(2, 1000, 'awaiting_approval')])
    vi.setSystemTime(T0 + 1200)
    const { rerender } = render(<LiveMeta run={run()} head />)
    expect(screen.queryByTestId('recording-tag')).toBeNull() // waiting for the person: the live head shows no recording tag at all
    ingestEvents([ev(3, 2000, 'running')])
    vi.setSystemTime(T0 + 2100)
    rerender(<LiveMeta run={run()} head />)
    expect(tag().hasAttribute('data-word')).toBe(false)
    act(() => { vi.advanceTimersByTime(REC_WORD_MS) })
    expect(tag().hasAttribute('data-word')).toBe(false)
  })
  it('while the word is up and a permission card has not come yet it is said once, uninterrupted', () => {
    ingestEvents([ev(1, 0, 'running')])
    vi.setSystemTime(T0 + 500)
    render(<LiveMeta run={run()} head />)
    expect(tag().getAttribute('data-word')).toBe('on')
    act(() => { vi.advanceTimersByTime(2000) })
    expect(tag().getAttribute('data-word')).toBe('on')
  })
  it('with reduced motion nothing fades: the word stays until the next state of the run (unchanged)', () => {
    allowed.on = false
    ingestEvents([ev(1, 0, 'running'), ev(2, 32, 'awaiting_rules'), ev(3, 20_000, 'running')])
    vi.setSystemTime(T0 + 21_000)
    const { rerender } = render(<LiveMeta run={run()} head />)
    act(() => { vi.advanceTimersByTime(REC_WORD_MS * 3) })
    expect(tag().getAttribute('data-word')).toBe('on')
    ingestEvents([ev(4, 21_500, 'quarantined')])
    rerender(<LiveMeta run={run()} head />)
    expect(tag().hasAttribute('data-word')).toBe(false)
  })
})

function reducedMotion(on: boolean) {
  window.matchMedia = ((q: string) => ({ matches: on && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia
}

describe('DSNB11 2: the rolling clock is short and clipped to its line', () => {
  afterEach(() => { document.documentElement.style.removeProperty('--motion-scale'); reducedMotion(false) })

  it('every changing digit is a still window (.ap-roll__d) holding the moving digit (.ap-roll__n); the text read and copied is still exactly the new number', () => {
    reducedMotion(false)
    const r = render(<RollText text="0:24" />)
    r.rerender(<RollText text="0:25" />)
    expect(r.container.textContent).toBe('0:25')
    const win = r.container.querySelectorAll('.ap-roll__d')
    expect(win).toHaveLength(1)
    expect(win[0]!.textContent).toBe('5')
    expect(win[0]!.querySelector(':scope > .ap-roll__n')!.textContent).toBe('5')
    expect(win[0]!.getAttribute('data-prev')).toBe('4')
  })
  it('the roll never takes longer than the cap, at any speed the browser setting asks for', () => {
    expect(ROLL_MAX_MS).toBeLessThanOrEqual(200)
    for (const scale of ['1', '1.7', '4']) {
      reducedMotion(false)
      document.documentElement.style.setProperty('--motion-scale', scale)
      const r = render(<RollText text="0:09" />)
      r.rerender(<RollText text="0:10" />)
      const ms = Number.parseFloat((r.container.querySelector('.ap-roll') as HTMLElement).style.getPropertyValue('--c-roll-ms'))
      expect(ms).toBeGreaterThan(0)
      expect(ms).toBeLessThanOrEqual(ROLL_MAX_MS)
      r.unmount()
    }
  })
  it('reduced motion: nothing rolls and nothing is drawn but the new text (unchanged)', () => {
    reducedMotion(true)
    const r = render(<RollText text="0:24" />)
    r.rerender(<RollText text="0:25" />)
    expect(r.container.textContent).toBe('0:25')
    expect(r.container.querySelector('.ap-roll__d')).toBeNull()
    expect(r.container.querySelector('[data-prev]')).toBeNull()
  })
  it('the stylesheet: the window clips and stands still; only the inner digit and the old digit move; reduced motion switches both off', () => {
    const css = readFileSync('src/ui/motion/c-roll.css', 'utf8')
    const rule = (sel: string) => css.split('\n').find(l => l.startsWith(sel + ' {')) ?? ''
    const win = rule('.ap-roll__d')
    expect(win).toMatch(/overflow: hidden/)
    expect(win).toMatch(/overflow: clip/)
    expect(win).toMatch(/display: inline-block/)
    expect(win).not.toMatch(/animation/) // the window itself never moves: a moving box is not clipped by its own overflow
    expect(rule('.ap-roll__n')).toMatch(/animation: ap-roll-in/)
    expect(rule('.ap-roll__d::before')).toMatch(/animation: ap-roll-out/)
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.ap-roll__n, \.ap-roll__d::before \{ animation: none; \} \}/)
  })
})
