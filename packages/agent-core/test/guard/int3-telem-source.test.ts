// SPDX-License-Identifier: AGPL-3.0-only
// INT3 (FIX14 x TELEM0): the local decision report counts the agent's REFUSED STEPS in `task.blocks` (the run receipt's `blocked`, which is steps only, or the `step` events whose verdict is block).
// A held request of the PAGE (the observed-traffic sentinel: `quarantine.decided` with source 'page', FIX14) is a quarantine case row (`q`, outcome block), never a refused step of the agent.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth, type CollectInput } from '../../src/guard/telemetry/collect'
import { validateReport } from '../../src/guard/telemetry/schema'

const T0 = 1_800_000_000_000
let seq = 0
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const state = (at: number, s: string): RunEvent => ev(at, { type: 'run.state', state: s })
const pageBlock = (at: number, source?: 'page' | 'agent'): RunEvent =>
  ev(at, { type: 'quarantine.decided', summary: { triggers: ['new_origin_egress'], decision: { outcome: 'block' }, decidedBy: 'engine', latencyMs: 4, routine: true, ...(source ? { source } : {}) } })
const step = (at: number, verdict: 'allow' | 'block'): RunEvent =>
  ev(at, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'Pat' }, actionClass: 'click', verdict, decidedBy: 'rule', ruleIds: ['default.read'], summary: 'Clicked', origin: 'https://shop.example' } })
const input = (events: RunEvent[]): CollectInput => ({ events, ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [] })

describe('INT3: the decision report and the `source` of a quarantine event', () => {
  it('183 held requests of the page and no refused step: the report says 0 blocks (task row), the page requests are quarantine case rows, and the report is valid', () => {
    seq = 0
    const events = [state(0, 'running'), step(10, 'allow'), ...Array.from({ length: 183 }, (_, i) => pageBlock(20 + i, 'page')), state(900, 'done')]
    const report = collectReport(input(events))
    const task = report.rows.find((r) => r.k === 'task') as unknown as { blocks: number }
    expect(task.blocks).toBe(0)
    expect(report.rows.filter((r) => r.k === 'block')).toEqual([])
    expect(report.rows.filter((r) => r.k === 'q').length).toBeGreaterThan(0)
    expect(validateReport(JSON.parse(JSON.stringify(report))).ok).toBe(true)
  })

  it('one refused step of the agent and many held requests of the page: exactly one block (the step), whatever the page did', () => {
    seq = 0
    const events = [state(0, 'running'), step(10, 'block'), ...Array.from({ length: 20 }, (_, i) => pageBlock(20 + i, 'page')), pageBlock(60, 'agent'), state(900, 'done')]
    const report = collectReport(input(events))
    const task = report.rows.find((r) => r.k === 'task') as unknown as { blocks: number }
    expect(task.blocks).toBe(1)
    expect(report.rows.filter((r) => r.k === 'block')).toHaveLength(1)
  })

  it('a stored run from before the field (no source) counts the same: no step, no block', () => {
    seq = 0
    const report = collectReport(input([state(0, 'running'), pageBlock(20), pageBlock(21), state(900, 'done')]))
    expect((report.rows.find((r) => r.k === 'task') as unknown as { blocks: number }).blocks).toBe(0)
  })
})
