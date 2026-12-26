// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10 (the team, 16 Dec 2026): ONE count of steps. The founder's real run said 33 steps in the footer while the store held 38. The two counts left out different steps: the running view left out the refused attempts
// (they never ran) AND the agent's own bookkeeping ("Updated the progress list"); the engine's receipt and the Activity chip left out only some of them. A step the person is told about is a step that happened and is not
// bookkeeping, and every place that says a number says that one: the running view, the end line, the details (the breakdown and the Activity chips), the limit card and a helper's own count.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, Receipt, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { applyFilter, buildActivity, filterCounts, receiptBreakdown } from './activity'
import { receiptLine } from './format'
import { RunBlock } from './RunBlock'
import { LimitCard } from './LimitCard'
import { buildSubRows } from './subagents'
import { countsAsStep, stepCountOf } from './stepCount'
import { WorkLog } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'read_page', kind: 'read', profile: HOME, summary: `Read page ${seq}`, delivery: 'done', ...over } } as RunEvent)
const bookkeeping = (seq: number): RunEvent => step(seq, { kind: 'meta', tool: 'set_progress', summary: 'Updated the progress list' })
const refused = (seq: number): RunEvent => step(seq, { kind: 'meta', tool: 'click', summary: 'Tried a step', delivery: 'not_sent' })
const worker = (seq: number, id: string): RunEvent => ({ ...b(seq), type: 'worker.state', workerId: id, label: 'Helper 1', profile: HOME, state: 'running' } as RunEvent)
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const run = () => runsStore.get().runs.r1!

/** 33 steps that happened (3 of them a helper's), 3 of the agent's bookkeeping, 2 refused attempts: 38 step events in the store; the engine's tally (delivered, bookkeeping included) says 36. */
function founderRun(end: 'done' | 'stopped' = 'done'): RunEvent[] {
  const ev: RunEvent[] = [state(1, 'running'), worker(2, 'w1')]
  let n = 3
  for (let i = 0; i < 30; i++) ev.push(step(n++))
  for (let i = 0; i < 3; i++) ev.push(step(n++, { workerId: 'w1', summary: `Helper read ${i}` }))
  for (let i = 0; i < 3; i++) ev.push(bookkeeping(n++))
  for (let i = 0; i < 2; i++) ev.push(refused(n++))
  const receipt: Receipt = { durationMs: 120_000, steps: 36, approvals: 0, blocked: 2, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 }
  ev.push({ ...b(n++), type: 'receipt', receipt } as RunEvent, state(n++, end))
  return ev
}

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, tabs: [] })) })
afterEach(() => { cleanup(); setRegistryForTests(undefined) })

describe('DSNB10: ONE count of steps', () => {
  it('a step counts when it happened and is not the agent\'s own bookkeeping', () => {
    const steps = (evs: RunEvent[]) => evs.flatMap(e => (e.type === 'step' ? [e.step] : []))
    expect(countsAsStep(steps([step(1)])[0]!)).toBe(true)
    expect(countsAsStep(steps([bookkeeping(1)])[0]!)).toBe(false)
    expect(countsAsStep(steps([refused(1)])[0]!)).toBe(false)
    expect(countsAsStep(steps([step(1, { delivery: 'unknown' })])[0]!)).toBe(true) // sent, the outcome is not confirmed: it happened
  })

  it('the store holds 38 step events; the number is 33 in the running view, the end line, the details, a helper and the limit card', () => {
    ingestEvents(founderRun())
    expect(run().steps).toBe(38) // every step event, as before
    expect(stepCountOf(run())).toBe(33)
    // running view: the fold's header says it
    const { container } = render(<WorkLog run={run()} />)
    expect(screen.getByRole('button', { name: /^33 steps, \d+ (second|minute)s?$/ })).toBeInTheDocument()
    // the end line: the receipt's own line, given the one count (the receipt's tally is 36)
    expect(receiptLine(run().receipt!, 'done', undefined, stepCountOf(run())).parts[1]).toBe('33 steps')
    // details: the breakdown and the Activity chip
    expect(receiptBreakdown(run()).find(r => r.label === 'Steps')!.value).toBe('33')
    const rows = buildActivity(run())
    expect(filterCounts(rows).steps).toBe(33)
    expect(applyFilter(rows, 'steps')).toHaveLength(33) // the chip's list is as long as its number
    expect(applyFilter(rows, 'all')).toHaveLength(38) // the record keeps every one of them
    // a helper's own count leaves out the same two kinds
    expect(buildSubRows(run()).find(r => r.workerId === 'w1')!.steps).toBe(3)
    expect(container).toBeTruthy()
  })

  it('the finished run says the same number in its fold header and in its receipt line (Details)', () => {
    ingestEvents([...founderRun().slice(0, -2), { ...b(60), type: 'approval.requested', approval: { id: 'a1', runId: 'r1', workerId: 'root', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'tab_open', tpl: 't', values: { kind: 'tab_open', destination: 'https://shop.test/' }, origin: 'https://shop.test', expiresAt: 99_999_999, requestedAt: 1 } } as unknown as RunEvent, { ...b(61), type: 'approval.resolved', approvalId: 'a1', choice: 'deny', via: 'panel' } as unknown as RunEvent, { ...b(62), type: 'receipt', receipt: { durationMs: 120_000, steps: 36, approvals: 0, blocked: 2, autoCleared: 0, asked: 1, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 } as Receipt } as RunEvent, state(63, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    const text = container.textContent ?? ''
    expect(text).toMatch(/33 steps/)
    expect(text).not.toMatch(/\b(36|38) steps/)
    // the Activity drawer's chip is the same number
    fireEvent.click(screen.getByRole('button', { name: /steps?, \d+ (second|minute)s?$/ }))
    expect(container.textContent).not.toMatch(/\b(36|38) steps/)
  })

  it('the limit card says the same number', () => {
    ingestEvents(founderRun('stopped'))
    render(<LimitCard run={run()} limit="max_steps" onContinue={() => undefined} />)
    expect(document.body.textContent).toMatch(/after step 33\b/)
    expect(document.body.textContent).not.toMatch(/after step (36|38)\b/)
  })

  it('a run restored from its receipt alone (no step events) says the receipt\'s number; a run of bookkeeping only says none', () => {
    const receipt: Receipt = { durationMs: 5000, steps: 7, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 }
    ingestEvents([state(1, 'running'), { ...b(2), type: 'receipt', receipt } as RunEvent, state(3, 'done')])
    expect(stepCountOf(run())).toBe(7)
    resetRunsForTests()
    ingestEvents([state(1, 'running'), bookkeeping(2), { ...b(3), type: 'receipt', receipt: { ...receipt, steps: 1 } } as RunEvent, state(4, 'done')])
    expect(stepCountOf(run())).toBe(0)
  })
})
