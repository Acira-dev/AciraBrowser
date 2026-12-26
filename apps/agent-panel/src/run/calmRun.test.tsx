// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: "way too much jargon ... a drop down rather than the whole thing"): the RUNNING view is as calm as the finished one.
// A live run: the progress list on top (updated in place, never a log row), ONE live line, the steps folded behind one row, no housekeeping rows inside,
// the safety notes as ONE quiet line with a drop-down, blocks and anything that needs the person still in view. The dot matrix moves only while the run works.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, QuarantineCaseSummary, RunEvent, StepEvent, Trigger } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as quarantine } from '../features/quarantine'
import { appStore, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { isRealSentence } from './calm'
import { RunBlock, UNDER_PROGRESS } from './RunBlock'
import { WorkLog } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed amazon.com', delivery: 'done', origin: 'https://amazon.com', ...over } as StepEvent })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const progress = (seq: number): RunEvent => ({ ...b(seq), type: 'progress', items: [{ text: 'Open the store', status: 'done' }, { text: 'Find the coffee', status: 'in_progress' }, { text: 'Compare the prices', status: 'pending' }] } as RunEvent)
const decided = (seq: number, o: { caseId: string; outcome: 'allow' | 'block'; source?: 'agent' | 'effect' | 'page'; routine?: boolean }): RunEvent => ({
  ...b(seq), type: 'quarantine.decided',
  summary: { caseId: o.caseId, workerId: 'w0', profile: HOME, triggers: ['new_origin_egress'] as Trigger[], decision: { outcome: o.outcome, ruleIds: ['A3'], tpl: 'x', caseId: o.caseId }, decidedBy: 'engine', latencyMs: 900, ...(o.source ? { source: o.source } : {}), ...(o.routine ? { routine: true } : {}) } as QuarantineCaseSummary,
})
const opened = (seq: number, caseId: string): RunEvent => ({ ...b(seq), type: 'quarantine.opened', caseId, workerId: 'w0', profile: HOME, triggers: ['unknown_action'] as Trigger[], stage: 'evidence' } as RunEvent)

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } })); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': undefined as never } })) })
afterEach(() => { setRegistryForTests(undefined); appStore.set(s => ({ ...s, prefs: {} })) })

const load = (events: RunEvent[]) => { ingestEvents(events); return runsStore.get().runs.r1! }
const rowsOf = (c: HTMLElement) => [...c.querySelectorAll('li.ap-step')]
/** Act freely in this chat: the plan is a live list there */
const free = () => appStore.set(s => ({ ...s, prefs: { ...s.prefs, c1: { ...prefsOf(s, 'c1'), posture: 'skip_confirmations' } } }))
const presets = (c: HTMLElement) => [...c.querySelectorAll('canvas[data-preset]')].map(e => e.getAttribute('data-preset'))

describe('a running run is folded like a finished one', () => {
  const live = () => load([state(1, 'running'), progress(2), step(3), step(4, { kind: 'meta', tool: 'set_progress', summary: 'Updated the progress list' }), step(5, { kind: 'meta', tool: 'propose_task_rules', summary: 'Proposed rules for this task' }), step(6, { kind: 'click', tool: 'act', summary: "Clicked 'Search'" })])

  it('shows the steps behind ONE row (count and chevron) and ONE live line; opening is the person\'s choice and holds', () => {
    const { container: c } = render(<WorkLog run={live()} />)
    // RULED 21 Dec 2026 (the agent's new design): the count comes first, what it does now is the last line, right over the box; the steps themselves are behind the count and nowhere else
    expect(c.querySelectorAll('li.ap-step')).toHaveLength(0)
    const toggle = c.querySelector('.ap-log__toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('title')).toMatch(/^\d+ steps?$/) // 22 Dec 2026 (the drawing): the line says what it did last; the count is its title
    expect(toggle.textContent).not.toMatch(/Proposed rules|progress list/) // never the agent's own bookkeeping
    expect(c.querySelectorAll('[data-testid="live-line"]')).toHaveLength(1)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(rowsOf(c).length).toBeGreaterThan(0)
  })

  it('has no housekeeping rows in the opened steps ("Updated the progress list", "Proposed rules for this task"): they stay in the record', () => {
    const run = live()
    const { container } = render(<WorkLog run={run} />)
    fireEvent.click(container.querySelector('.ap-log__toggle')!)
    const text = rowsOf(container).map(r => r.textContent).join(' | ')
    expect(text).not.toMatch(/progress list|Proposed rules/i)
    expect(run.timeline.filter(t => t.kind === 'step')).toHaveLength(4) // the record keeps all four
  })

  it('Act freely: the plan is a live list in the chat; the current item moves while the run works. Ask first: the list is the line on top of the box, and its words are in the opened steps', () => {
    live()
    const ask = render(<RunBlock runId="r1" />)
    expect(ask.container.querySelector('.ap-progress')).toBeNull()
    fireEvent.click(ask.container.querySelector('.ap-log__toggle')!)
    expect(ask.container.querySelector('.ap-log__checklist .ap-progress')).not.toBeNull()
    ask.unmount()
    free()
    const { container } = render(<RunBlock runId="r1" />)
    // RULED 16 Dec 2026 (the team, END1: the checklist sits in a fold of its own, so a finished task can fold it away): the first block of the run holds the list
    expect(container.querySelector('.ap-run > :first-child')!.querySelector('.ap-progress')).not.toBeNull()
    expect(container.querySelectorAll('.ap-progress__mark canvas[data-preset="loader"]')).toHaveLength(1)
    expect([...container.querySelectorAll('.ap-log li')].map(r => r.textContent).join(' | ')).not.toMatch(/progress list/i)
  })

  it('keeps one place for a further block: the order is progress list, the folded steps row, THE BLOCK, the live line', () => {
    live(); free()
    UNDER_PROGRESS.push(({ run }) => <p data-testid="subagents">{run.runId}</p>)
    try {
      const { container } = render(<RunBlock runId="r1" />)
      const at = (sel: string) => container.querySelector(sel)!
      const before = (a: string, b: string) => expect(at(a).compareDocumentPosition(at(b)) & Node.DOCUMENT_POSITION_FOLLOWING, `${a} before ${b}`).toBeTruthy()
      before('.ap-progress', '.ap-log__toggle')
      before('.ap-log__toggle', '[data-testid="subagents"]')
      before('[data-testid="subagents"]', '[data-testid="live-line"]')
    } finally { UNDER_PROGRESS.pop() }
  })

  it('an expanded choice in Settings still opens the steps while the run works', () => {
    appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } }))
    const run = live()
    const { container } = render(<WorkLog run={run} />)
    expect(rowsOf(container).length).toBeGreaterThan(0)
  })
})

describe('the live line', () => {
  it('is there while planning (no card, no step yet), between steps and while a check of an action runs; the check says so', () => {
    load([state(1, 'planning')])
    const { container, rerender } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(1)
    ingestEvents([state(2, 'running'), step(3)])
    rerender(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(1)
    ingestEvents([state(4, 'quarantined'), opened(5, 'k1')])
    rerender(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(1)
    expect(container.querySelector('[data-testid="live-line"]')!.textContent).toMatch(/check/i)
  })

  it('is not there while a card waits for the person, and not after the end', async () => {
    load([state(1, 'running'), step(2), state(3, 'awaiting_approval')])
    const { container, rerender } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(0)
    ingestEvents([state(4, 'stopped')])
    rerender(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(0)
  })

  // RULED 15 Dec 2026 (DSNB9, founder: "steps fold into Worked for ... without a jump"): the head of a run that works folds away in 260 ms (inside a folded block) when the run ends, it is not removed in one frame
  it('keeps its sentence for the 300 ms the block folds away in after the end, then is gone', async () => {
    load([state(1, 'running'), step(2)])
    const { container, rerender } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(1)
    ingestEvents([state(3, 'done')])
    rerender(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(1)
    expect(container.querySelector('.ap-fold')!.hasAttribute('data-folded')).toBe(true)
    await waitFor(() => expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(0), { timeout: 1500 })
  })
})

describe('the safety notes of a live run are ONE quiet line', () => {
  const events = [state(1, 'running'), step(2), decided(3, { caseId: 'a', outcome: 'allow' }), decided(4, { caseId: 'b', outcome: 'allow' }), decided(5, { caseId: 'c', outcome: 'block', source: 'page', routine: true }), decided(6, { caseId: 'd', outcome: 'block', source: 'effect' }), decided(7, { caseId: 'e', outcome: 'block', source: 'effect' })]

  it('folds cleared, skipped and held notes into one line with a count; the details and "Let it through this once" are inside it', () => {
    const run = load(events)
    const { container } = render(<WorkLog run={run} />)
    const fold = container.querySelector('[data-testid="protection-fold"]')!
    expect(fold).not.toBeNull()
    expect(fold.textContent).toContain('5')
    expect(container.querySelector('.ap-q')).toBeNull() // nothing of them drawn before the person opens the line
    fireEvent.click(fold.querySelector('button')!)
    expect(container.querySelector('[data-testid="q-ok-sum"]')!.textContent).toMatch(/safe to go ahead/i)
    expect(container.querySelector('[data-testid="q-routine"]')).not.toBeNull()
    const effect = container.querySelector('[data-testid="q-effect"]')!
    expect(effect.textContent).toMatch(/2/)
    expect(effect.textContent).toMatch(/through this once/i)
    expect(run.timeline.filter(t => t.kind === 'event' && t.event.type === 'quarantine.decided')).toHaveLength(5) // the record keeps all five
  })

  it('keeps a block of an action in view, also while the steps are folded; folds nothing the person must decide', () => {
    const run = load([state(1, 'running'), step(2), decided(3, { caseId: 'x', outcome: 'block', source: 'agent' }), decided(4, { caseId: 'y', outcome: 'allow' })])
    const { container } = render(<WorkLog run={run} />)
    expect(container.querySelector('[data-testid="log-alerts"] .ap-q[data-tone="blocked"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="protection-fold"]')).toBeNull() // only checked and cleared: inside the line of the work
    fireEvent.click(container.querySelector('.ap-log__toggle')!)
    expect(container.querySelector('[data-testid="protection-fold"]')!.textContent).toContain('1')
    expect(container.querySelector('[data-testid="log-alerts"]')).toBeNull() // opened: the block is in the list, not twice
  })

  it('keeps a blocked or denied step in view while the steps are folded', () => {
    const run = load([state(1, 'running'), step(2), step(3, { kind: 'type', summary: 'Typing a card number', verdict: 'block', decidedBy: 'rule', delivery: 'not_sent', actionClass: 'payment_entry', ruleIds: ['floor.payment_entry'] })])
    const { container } = render(<WorkLog run={run} />)
    expect(container.querySelector('[data-testid="log-alerts"] li[data-tone="blocked"]')).not.toBeNull()
    fireEvent.click(container.querySelector('.ap-log__toggle')!)
    expect(container.querySelector('[data-testid="log-alerts"]')).toBeNull() // opened: it is in the list, not twice
    expect(container.querySelectorAll('li[data-tone="blocked"]')).toHaveLength(1)
  })

  it('a finished run keeps its notes in the steps as before', () => {
    const run = load([...events, state(8, 'done')])
    const { container } = render(<WorkLog run={run} />)
    expect(container.querySelector('[data-testid="protection-fold"]')).toBeNull()
  })
})

describe('the steps list when it is open', () => {
  it('"asked you to take over" and the hand-over are ONE row', () => {
    const run = load([state(1, 'running'), step(2), step(3, { kind: 'meta', tool: 'request_user_help', summary: 'Asked you to take over' }), { ...b(4), type: 'takeover', tabId: 't1', profile: HOME, state: 'requested', reason: 'login' } as RunEvent])
    appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } }))
    const { container } = render(<WorkLog run={run} />)
    expect(rowsOf(container).filter(r => /take over|help/i.test(r.textContent ?? ''))).toHaveLength(1)
  })

  it('a hand-over with only the "asked for help" notice (no take-over event) is also ONE row; a hand-over step alone stays a row', () => {
    appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } }))
    const help = (c: HTMLElement) => rowsOf(c).filter(r => /take over|help/i.test(r.textContent ?? '')).length
    const both = load([state(1, 'running'), step(2), step(3, { kind: 'meta', tool: 'request_user_help', summary: 'Asked you to take over' }), { ...b(4), type: 'notice', level: 'info', tpl: 'notice.help_requested', values: {} } as RunEvent])
    const first = render(<WorkLog run={both} />)
    expect(help(first.container)).toBe(1)
    first.unmount()
    resetRunsForTests()
    const alone = load([state(1, 'running'), step(2), step(3, { kind: 'meta', tool: 'request_user_help', summary: 'Asked you to take over' })])
    expect(help(render(<WorkLog run={alone} />).container)).toBe(1)
  })

  it('shows the model\'s label of a group of steps only when it is a real sentence', () => {
    const batch = (purpose: string) => ({ id: 'g1', index: 0, total: 2, purpose })
    appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } }))
    const bare = load([state(1, 'running'), step(2, { batch: batch('step') as never }), step(3, { batch: { id: 'g1', index: 1, total: 2, purpose: 'step' } as never, summary: 'Browsed bestbuy.com' })])
    const first = render(<WorkLog run={bare} />)
    expect(first.container.querySelector('[data-testid="batch-heading"]')!.textContent).not.toMatch(/step"|Agent says/i)
    first.unmount()
    resetRunsForTests()
    const real = load([state(1, 'running'), step(2, { batch: batch('Compare the two shops for the same coffee') as never }), step(3, { batch: { id: 'g1', index: 1, total: 2, purpose: 'Compare the two shops for the same coffee' } as never, summary: 'Browsed bestbuy.com' })])
    const second = render(<WorkLog run={real} />)
    expect(second.container.querySelector('[data-testid="batch-heading"]')!.textContent).toContain('Compare the two shops')
  })

  it('isRealSentence is a general rule: three words in the person\'s script, no word list', () => {
    for (const bare of ['step', 'go', 'do it', '', undefined, '  step  ']) expect(isRealSentence(bare)).toBe(false)
    for (const real of ['Compare the two shops', 'Open the checkout page.', 'Search for blue running shoes']) expect(isRealSentence(real)).toBe(true)
  })
})

describe('the dot matrix moves only while the run works', () => {
  const moving = (c: HTMLElement) => c.querySelectorAll('.ap-progress__mark canvas[data-preset="loader"]').length
  // RULED 14 Dec 2026 (founder: "the animation after the end is a bug", DSN2 C-3): the old `still` preset BREATHES every 2.4 s. An ended run's mark is now all lights OUT and steady (`off`), a run waiting on the person rests as the steady half-ink grid (`mark`); neither moves
  const still = (c: HTMLElement) => c.querySelectorAll('.ap-progress__mark canvas[data-preset="off"]').length
  const resting = (c: HTMLElement) => c.querySelectorAll('.ap-progress__mark canvas[data-preset="mark"]').length
  const breathing = (c: HTMLElement) => c.querySelectorAll('.ap-progress__mark canvas[data-preset="still"]').length

  for (const end of ['stopped', 'done', 'error', 'interrupted'] as const) {
    it(`${end}: the progress list's current item has a still mark (all lights out; not done, not moving, not breathing)`, () => {
      load([state(1, 'running'), progress(2), step(3), state(4, end)])
      const { container } = render(<RunBlock runId="r1" />)
      expect(container.querySelector('.ap-progress')).toBeNull() // a task that is over keeps its list inside its one line
      fireEvent.click(container.querySelector('.ap-log__toggle')!)
      expect(moving(container)).toBe(0)
      expect(still(container)).toBe(1)
      expect(breathing(container)).toBe(0)
      expect(container.querySelector('.ap-progress li[data-status="in_progress"]')).not.toBeNull()
      expect(container.querySelector('.ap-progress li[data-status="done"]')).not.toBeNull()
    })
  }

  it('paused by a limit (the run is over) and waiting for a card: still; working again: moving', () => {
    free(); load([state(1, 'running'), progress(2), step(3), state(4, 'awaiting_approval')])
    const { container, rerender } = render(<RunBlock runId="r1" />)
    expect(moving(container)).toBe(0)
    expect(resting(container)).toBe(1)
    expect(breathing(container)).toBe(0)
    ingestEvents([state(5, 'running')])
    rerender(<RunBlock runId="r1" />)
    expect(moving(container)).toBe(1)
    expect(resting(container)).toBe(0)
  })

  it('an ended run has no moving dot matrix anywhere in its view (a check that never got its answer is still too)', () => {
    load([state(1, 'running'), progress(2), step(3), state(4, 'quarantined'), opened(5, 'k1'), state(6, 'stopped')])
    const { container } = render(<RunBlock runId="r1" />)
    fireEvent.click(container.querySelector('.ap-log__toggle')!)
    const kinds = presets(container)
    expect(kinds.filter(k => k === 'loader' || k === 'scan' || k === 'needsYou')).toEqual([])
    screen.getAllByText(/./).length // the view drew
  })
})
