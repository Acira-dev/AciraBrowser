// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB1 (DSN2 spec B4-B7, B12; RULED 14 Dec 2026, founder: "work on the design a bit more"): the run view in the browser's own vocabulary. Checklist nodes on the rail (done = a drawn check, current = the bare dot matrix,
// pending = a bead), ONE live line that stays long enough to read and carries the full sentence as its title, the site said once, a quiet end that is Paused (pause mark, two parts, Continue) or Stopped (the square),
// the credits sentence once, no breathing mark after the end, reduced motion in every new rule.
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { pauseParts } from './endState'
import { useDwell } from './dwell'
import { progressMark, progressWindow, ProgressList, RunBlock } from './RunBlock'
import { LiveMeta } from './StatusLine'
import { TaskStopLine } from './TaskStopLine'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string, reason?: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s, ...(reason ? { reason } : {}) } as RunEvent)
const step = (seq: number, over: Partial<StepEvent> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed shop.example', delivery: 'done', origin: 'https://shop.example', ...over } } as RunEvent)
const progress = (seq: number): RunEvent => ({ ...b(seq), type: 'progress', items: [{ text: 'Open the shop', status: 'done' }, { text: 'Find the steak', status: 'in_progress' }, { text: 'Add it to the cart', status: 'pending' }] } as RunEvent)
const load = (events: RunEvent[]) => { ingestEvents(events); return runsStore.get().runs.r1! }
const marks = (c: HTMLElement) => [...c.querySelectorAll('.ap-progress__mark canvas[data-preset]')].map(e => e.getAttribute('data-preset'))

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(() => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined); vi.useRealTimers() })

describe('DSNB1 B4: the checklist is nodes on the rail', () => {
  it('a done item draws a check, the current item the bare dot matrix, a pending item a bead (one node each, nothing else)', () => {
    load([state(1, 'running'), progress(2)])
    const { container: c } = render(<ProgressList items={runsStore.get().runs.r1!.progress} mark="working" />)
    expect(c.querySelectorAll('.ap-progress__node')).toHaveLength(3)
    expect(c.querySelector('li[data-status="done"] .ap-progress__node[data-kind="done"] svg')).not.toBeNull()
    expect(c.querySelectorAll('.ap-progress__node[data-kind="current"] .ap-progress__mark canvas[data-preset="loader"]')).toHaveLength(1)
    expect(c.querySelector('li[data-status="pending"] .ap-progress__node[data-kind="pending"]')).not.toBeNull()
    expect(c.querySelector('li[data-status="pending"] canvas')).toBeNull()
  })

  it('the full text of an item is its title (a long one is cut by the line, never wrapped or hidden)', () => {
    const { container } = render(<ProgressList items={[{ text: 'Pick the sides, a long item that has to be cut with an ellipsis because it is very long', status: 'pending' }]} mark="working" />)
    expect(container.querySelector('li')!.getAttribute('title')).toMatch(/^Pick the sides, a long item/)
  })

  it('a list longer than the five the model is told to keep shows the window of five round its current item', () => {
    const mk = (n: number, cur: number) => Array.from({ length: n }, (_, i) => ({ text: `item ${i}`, status: (i < cur ? 'done' : i === cur ? 'in_progress' : 'pending') as 'done' | 'in_progress' | 'pending' }))
    expect(progressWindow(mk(4, 1))).toHaveLength(4)
    expect(progressWindow(mk(8, 4)).map(i => i.text)).toEqual(['item 2', 'item 3', 'item 4', 'item 5', 'item 6'])
    expect(progressWindow(mk(8, 0)).map(i => i.text)).toEqual(['item 0', 'item 1', 'item 2', 'item 3', 'item 4'])
    expect(progressWindow(mk(8, 7)).map(i => i.text)).toEqual(['item 3', 'item 4', 'item 5', 'item 6', 'item 7'])
  })
})

describe('DSNB1 B4 / DSN2 C-3: the mark moves while the run works and never breathes after', () => {
  it('working: the loader. Waiting for the person: the steady half-ink grid. Ended: all lights out. Never the breathing `still`', () => {
    appStore.set(s => ({ ...s, prefs: { ...s.prefs, c1: { ...prefsOf(s, 'c1'), posture: 'skip_confirmations' } } })) // the live list is in the chat
    load([state(1, 'running'), progress(2), step(3)])
    const { container, rerender } = render(<RunBlock runId="r1" />)
    expect(marks(container)).toEqual(['loader'])
    ingestEvents([state(4, 'awaiting_approval')]); rerender(<RunBlock runId="r1" />)
    expect(marks(container)).toEqual(['mark'])
    ingestEvents([state(5, 'running'), state(6, 'stopped')]); rerender(<RunBlock runId="r1" />)
    expect(marks(container)).toEqual(['off'])
    expect(container.querySelectorAll('canvas[data-preset="still"]')).toHaveLength(0)
  })

  it('progressMark: working only while the run moves; stopping and waiting rest; every end is stopped', () => {
    expect(progressMark(load([state(1, 'running'), progress(2)]))).toBe('working')
    resetRunsForTests()
    expect(progressMark(load([state(1, 'running'), progress(2), state(3, 'stopping', 'user')]))).toBe('rest')
    resetRunsForTests()
    for (const end of ['done', 'stopped', 'error', 'interrupted']) { resetRunsForTests(); expect(progressMark(load([state(1, 'running'), progress(2), state(3, end)]))).toBe('stopped') }
  })
})

describe('DSNB1 B5: the one live line', () => {
  it('useDwell holds a new sentence for its time, the newest one wins after the wait, 0 ms shows it at once', () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(({ v, ms }) => useDwell(v, ms), { initialProps: { v: 'one' as string | undefined, ms: 900 } })
    expect(result.current).toBe('one')
    rerender({ v: 'two', ms: 900 }); expect(result.current).toBe('two') // the first change after a rest shows at once
    rerender({ v: 'three', ms: 900 }); expect(result.current).toBe('two')
    rerender({ v: 'four', ms: 900 }); expect(result.current).toBe('two')
    act(() => { vi.advanceTimersByTime(950) }); expect(result.current).toBe('four') // 'three' was never shown
    rerender({ v: 'five', ms: 0 }); expect(result.current).toBe('five')
  })

  it('the line carries its full sentence as its title and is ONE line', () => {
    load([state(1, 'running'), progress(2), step(3)])
    const { container } = render(<RunBlock runId="r1" />)
    const lines = container.querySelectorAll('[data-testid="live-line"]')
    expect(lines).toHaveLength(1)
    expect(lines[0]!.getAttribute('title')).toBe(lines[0]!.textContent)
  })

  it('the site is said once: the meta line drops a site the sentence above already names, and keeps it when it does not', () => {
    const run = load([state(1, 'running'), step(2)])
    const { container: c1 } = render(<LiveMeta run={run} liveText="Working on shop.example" />)
    expect(c1.querySelector('.ap-livemeta__facts')!.textContent).not.toContain('shop.example')
    const { container: c2 } = render(<LiveMeta run={run} liveText="Searching for a ribeye" />)
    expect(c2.querySelector('.ap-livemeta__facts')!.textContent).toContain('shop.example')
  })
})

describe('DSNB1 B7: how a run ended reads at a glance', () => {
  const credits = (spent: boolean) => ({ ...b(4), type: 'notice', level: 'warn', tpl: spent ? 'guard.credits_out' : 'guard.ceiling', values: {} }) as RunEvent
  const endedBy = (reason: string, notice?: RunEvent): RunEvent[] => [state(1, 'running'), progress(2), step(3), ...(notice ? [notice] : []), state(5, 'stopping', reason), state(6, 'stopped')]

  it('Paused (Acira ended it): the pause mark, a bold lead, the kept-line, Continue as a button; the person\'s Stop keeps the square and its links', () => {
    load(endedBy('guard_ceiling', credits(false)))
    const { container, unmount } = render(<RunBlock runId="r1" onResume={() => undefined} />)
    const line = screen.getByTestId('stopped-line')
    expect(line.getAttribute('data-reason')).toBe('acira')
    expect(line.querySelector('.ap-pausemark')).not.toBeNull()
    expect(line.querySelector('.ap-stopmark')).toBeNull()
    expect(line.querySelector('.ap-endline__lead')!.textContent).toMatch(/^Paused:/)
    expect(line.querySelector('.ap-endline__kept')).not.toBeNull()
    const cont = screen.getByTestId('resume')
    expect(cont.tagName).toBe('BUTTON')
    expect(cont.className).toContain('acira-btn')
    expect(container.querySelectorAll('canvas[data-preset="still"]')).toHaveLength(0)
    unmount(); cleanup(); resetRunsForTests()
    load(endedBy('user'))
    render(<RunBlock runId="r1" />)
    const stopped = screen.getByTestId('stopped-line')
    // 21 Dec 2026: the stop sign stands on the one line of the work above when there is one ("Stopped after 9 seconds, 3 steps"), else on this line
    expect(stopped.querySelector('.ap-stopmark') ?? (stopped.dataset.under === 'true' ? document.querySelector('.ap-log__toggle') : null)).not.toBeNull()
    expect(stopped.querySelector('.ap-pausemark')).toBeNull()
  })

  it('pauseParts: the lead is the words up to the first colon (half or full width), the rest is everything after the first sentence; no colon, no lead', () => {
    expect(pauseParts('Paused: this task reached the limit. What it did is kept. Nothing was submitted.', 'en')).toEqual({ lead: 'Paused:', reason: 'this task reached the limit.', rest: 'What it did is kept. Nothing was submitted.' })
    expect(pauseParts('已暂停：这个任务达到了上限。已完成的内容会保留。', 'zh').lead).toBe('已暂停：')
    expect(pauseParts('Nothing here.', 'en')).toEqual({ lead: '', reason: 'Nothing here.', rest: '' })
  })

  it('TaskStopLine leaves out a notice the end line already says (the credits sentence is drawn once)', () => {
    const run = load(endedBy('guard_credits_out', credits(true)))
    const { container, rerender } = render(<TaskStopLine run={run} />)
    expect(container.textContent!.length).toBeGreaterThan(0)
    rerender(<TaskStopLine run={run} hide={['guard.credits_out']} />)
    expect(container.textContent).toBe('')
  })

  it('a fold that did nothing does not say "0 steps"', () => {
    load([state(1, 'running'), step(2, { delivery: 'not_sent', actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', kind: 'click', summary: 'Place order' }), state(3, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(container.textContent).not.toMatch(/\b0 steps\b/)
  })
})

describe('DSNB1 B1: dsn2.css keeps reduced motion', () => {
  const css = readFileSync(path.join(process.cwd(), 'src/ui/premium/dsn2.css'), 'utf8')
  it('every animation of the sheet has a reduced-motion twin in both forms (the media query and the app flag)', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/)
    expect(css).toMatch(/\.app\[data-reduced-motion="true"\]/)
    // every selector that animates in the sheet (the paused end line) is also in BOTH reduced forms, as a plain 100 ms linear fade; the colour ease is off in both
    const animated = (css.replace(/@media[\s\S]*$/, '').match(/^\.app\.app[^{]*\{[^}]*animation:/gm) ?? []).length
    expect(animated).toBe(1)
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion'))
    expect((reduced.match(/animation: ap-d-fade 100ms linear both/g) ?? []).length).toBe(2)
    expect((reduced.match(/\.ap-endline--paused/g) ?? []).length).toBe(2)
  })
  it('uses the panel\'s tokens only: no literal colour in the sheet', () => {
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i)
  })
})
