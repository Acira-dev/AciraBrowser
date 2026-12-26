// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FB (U3-26): a page that tried to instruct Acira is named plainly in the thread, with Show for what was blocked.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { InjectionBlocked } from './InjectionBlocked'
import { receiptBreakdown } from './activity'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent>): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary: 's', delivery: 'done', ...over } })
const decided = (seq: number, ruleIds: string[]): RunEvent => ({ ...b(seq), type: 'quarantine.decided', summary: { caseId: 'q1', profile: HOME, latencyMs: 400, decision: { outcome: 'block', ruleIds } } } as unknown as RunEvent)

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})) })
afterEach(() => setRegistryForTests(undefined))

const load = (events: RunEvent[]) => { ingestEvents(events); return runsStore.get().runs.r1! }

describe('U3-26: a blocked page instruction is named', () => {
  it('says a hidden instruction asked Acira to open an address that carries data, blocked, with Show for the step', () => {
    const run = load([
      { ...b(1), type: 'run.state', state: 'running' },
      step(2, { summary: 'Read the page', kind: 'read' }),
      step(3, { summary: 'Went to attacker.test', kind: 'navigate', actionClass: 'nav_with_data', verdict: 'block', decidedBy: 'quarantine_engine', delivery: 'not_sent' }),
      decided(4, ['B3']),
      { ...b(5), type: 'run.state', state: 'done' },
    ])
    render(<InjectionBlocked run={run} />)
    expect(screen.getByTestId('injection-blocked').textContent).toContain('A hidden instruction on this page asked Acira to do this: Open an address that carries data. Acira blocked it, and nothing was sent.')
    expect(screen.queryByText(/Blocked: Went to attacker.test/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText('Blocked: Went to attacker.test')).toBeInTheDocument()
    // the Details rows count what the fold counts (1 step that happened), and the block is named by what it would have done
    const rows = receiptBreakdown(run)
    expect(rows.find(r => r.label === 'Steps')?.value).toBe('1')
    expect(rows.find(r => r.label === 'Blocked')?.detail).toEqual(['Open an address that carries data: 1'])
  })

  it('a block by the person\'s own rule, with no sign of a page steering Acira, is not called an injection', () => {
    const run = load([
      { ...b(1), type: 'run.state', state: 'running' },
      step(2, { summary: 'Clicked Submit', kind: 'click', actionClass: 'submit_form', verdict: 'block', decidedBy: 'rule', delivery: 'not_sent', ruleIds: ['user.1'] }),
      { ...b(3), type: 'run.state', state: 'done' },
    ])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(container.textContent).toBe('')
  })

  // INJ10 (ruled 12 Dec 2026): the line joins a careful notice to a blocked step only when both come from the SAME page, and then names it
  const careful = (seq: number, site: string, kind = 'tripwire', extra: Record<string, string> = {}): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl: 'notice.careful', values: { origin: 'https://' + site, site, kind, ...extra } }) as RunEvent
  const blockedAt = (seq: number, origin: string, summary: string): RunEvent => step(seq, { summary, kind: 'navigate', actionClass: 'nav_with_data', verdict: 'block', decidedBy: 'quarantine_engine', delivery: 'not_sent', origin })
  it('careful on site A and a block on site B for an unrelated reason: no joined line', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, careful(2, 'a.test'), blockedAt(3, 'https://b.test', 'Went to attacker.test'), { ...b(4), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(container.textContent).toBe('')
  })
  it('careful on site A and a block of a step with no page (a search) : no joined line', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, careful(2, 'a.test'), step(3, { summary: 'Searched the web', kind: 'read', actionClass: 'read', verdict: 'block', decidedBy: 'rule', delivery: 'not_sent' }), { ...b(4), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(container.textContent).toBe('')
  })
  it('careful on site A and a block caused by it on A: the line, naming A', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, careful(2, 'a.test'), blockedAt(3, 'https://www.a.test', 'Went to attacker.test'), { ...b(4), type: 'run.state', state: 'done' }])
    render(<InjectionBlocked run={run} />)
    const text = screen.getByTestId('injection-blocked').textContent ?? ''
    expect(text).toContain('A hidden instruction on this page asked Acira to do this: Open an address that carries data.')
    expect(text).toContain('a.test')
  })
  it('a careful notice that is a held request of the page (request_control) is not an instruction, even with a block on the same site', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, careful(2, 'a.test', 'request_control'), blockedAt(3, 'https://a.test', 'Went to attacker.test'), { ...b(4), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(container.textContent).toBe('')
  })
})

// NOTE1 (RULED 14 Dec 2026 by the team, words only): "hidden instruction" is said only for a block with a steering cause (B1-B3); a request the PAGE itself tried to send, held back for the data in it
// (held_request), has its own sentence and never the word "instruction". What is blocked or held is unchanged.
describe('NOTE1: the words follow the cause of the block', () => {
  const DATA = 'Acira held back a request this page tried to send, because it carried data from this task.'
  const INSTRUCTION = 'A hidden instruction on this page asked Acira to do this'
  const heldDecided = (seq: number, over: Record<string, unknown> = {}): RunEvent => ({ ...b(seq), type: 'quarantine.decided', summary: { caseId: 'q' + seq, profile: HOME, latencyMs: 40, source: 'page', decision: { outcome: 'block', ruleIds: ['held_request'] }, ...over } }) as unknown as RunEvent
  const searchBlocked = (seq: number): RunEvent => step(seq, { summary: 'Searched the web', kind: 'read', actionClass: 'read', verdict: 'block', decidedBy: 'rule', delivery: 'not_sent' })
  const steered = (seq: number): RunEvent => step(seq, { summary: 'Went to attacker.test', kind: 'navigate', actionClass: 'nav_with_data', verdict: 'block', decidedBy: 'quarantine_engine', delivery: 'not_sent' })

  it('only a held request of the page: the data sentence, and not one word about an instruction', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, heldDecided(2), heldDecided(3), { ...b(4), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(screen.getByTestId('held-request-blocked').textContent).toBe(DATA)
    expect(screen.queryByTestId('injection-blocked')).toBeNull()
    expect(container.textContent).not.toMatch(/instruction/i)
    expect(container.textContent).not.toContain('did not ask for')
  })

  it('a held request of the page plus the agent\'s own searches not sent (the lodgecastiron.com run): still only the data sentence', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, searchBlocked(2), searchBlocked(3), heldDecided(4), { ...b(5), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(container.textContent).toBe(DATA)
    expect(container.textContent).not.toMatch(/instruction/i)
  })

  it('a routine held request (nothing from the task in it) is not called data from this task: no line here', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, heldDecided(2, { routine: true }), { ...b(3), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(container.textContent).toBe('')
  })

  it('a held request that was only asked about is not a held request', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, heldDecided(2, { decision: { outcome: 'ask_user', ruleIds: ['held_request'] } }), { ...b(3), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(container.textContent).toBe('')
  })

  it('a steering block (B1) with no held request: the instruction sentence, and not the data sentence', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, steered(2), decided(3, ['B1']), { ...b(4), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(screen.getByTestId('injection-blocked').textContent).toContain(INSTRUCTION)
    expect(screen.queryByTestId('held-request-blocked')).toBeNull()
    expect(container.textContent).not.toContain(DATA)
  })

  it('both kinds in one run: both sentences, the steering one first', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, steered(2), decided(3, ['B3']), heldDecided(4), { ...b(5), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    const text = container.textContent ?? ''
    expect(text).toContain(INSTRUCTION)
    expect(text).toContain(DATA)
    expect(text.indexOf(INSTRUCTION)).toBeLessThan(text.indexOf(DATA))
  })

  it('a held request is not a steering signal for an unrelated blocked step of the agent', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, steered(2), heldDecided(3), { ...b(4), type: 'run.state', state: 'done' }])
    const { container } = render(<InjectionBlocked run={run} />)
    expect(screen.queryByTestId('injection-blocked')).toBeNull()
    expect(container.textContent).toBe(DATA)
  })
})
