// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB5 1: each helper row: a status chip (Working / Needs you / Waiting / Done / Stopped; red only for a problem), the helper's latest action in plain words on ONE line (the same words the lead's live line uses,
// never a raw tool name), and its step count, counted from the run's own step events. Synthetic events only.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { stepWords } from './format'
import { resetSubagentFoldsForTests, SubagentsBlock } from './SubagentsBlock'
import { buildSubRows } from './subagents'

const css = readFileSync(resolve(process.cwd(), 'src/run/subagents.css'), 'utf8')
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let seq = 0
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: 1000 + seq * 10, ...e }) as RunEvent
const worker = (no: number, state: string, extra: Record<string, unknown> = {}): RunEvent =>
  ev({ type: 'worker.state', workerId: `w${no}`, label: `Helper ${no}`, profile: HOME, state, goal: `Task of helper ${no}`, site: `site${no}.test`, startedAt: 1000, ...extra })
const stepEv = (no: number, summary: string, kind: string, tool: string): RunEvent =>
  ev({ type: 'step', step: { workerId: `w${no}`, tool, kind, profile: HOME, summary, delivery: 'done', origin: `https://site${no}.test` } })
const run = () => runsStore.get().runs.r1!
const row = (no: number): HTMLElement => document.querySelector<HTMLElement>(`[data-testid="subagent-row"][data-worker="w${no}"]`)!

beforeEach(() => {
  seq = 0
  setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never })
  setRegistryForTests(buildRegistry({}))
  resetRunsForTests()
  resetSubagentFoldsForTests()
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', settings: {} }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('DSNB5 1: helper rows', () => {
  it('three helpers in different states: a chip each, the latest action in the lead\'s own words, the step count from the step events', () => {
    const first = [ev({ type: 'run.state', state: 'running' }), worker(1, 'running'), worker(2, 'idle'), worker(3, 'done', { endedAt: 43_000, resultLine: 'Found 3 steaks' }), stepEv(1, 'Open the product page', 'navigate', 'browser_navigate')]
    const read = stepEv(1, 'Read the page', 'read', 'read_page')
    ingestEvents([...first, read, stepEv(3, 'Opened', 'navigate', 'browser_navigate')])
    render(<SubagentsBlock run={run()} />)
    const chip = (n: number): string => row(n).querySelector('[data-testid="sub-chip"]')!.textContent!
    expect([chip(1), chip(2), chip(3)]).toEqual(['Working', 'Waiting', 'Done'])
    const lead = stepWords(read.type === 'step' ? read.step : (undefined as never))
    expect(row(1).querySelector('.ap-sub__line')!.textContent).toBe(lead)
    expect(row(1).querySelector('.ap-sub__line')!.textContent).not.toMatch(/read_page|browser_navigate/)
    expect(row(1).querySelector('[data-testid="sub-steps"]')!.textContent).toBe('2 steps')
    expect(row(3).querySelector('[data-testid="sub-steps"]')!.textContent).toBe('1 step')
    expect(row(2).querySelector('[data-testid="sub-steps"]')!.textContent).toBe('') // no step yet: an empty slot (the chips stay in one column), nothing invented
    expect(buildSubRows(run()).map(r => r.steps).sort()).toEqual([0, 1, 2])
  })
  it('a helper that needs the person says so on its chip; a stopped one says Stopped', () => {
    ingestEvents([ev({ type: 'run.state', state: 'running' }), worker(1, 'awaiting_approval'), worker(2, 'stopped')])
    render(<SubagentsBlock run={run()} />)
    expect(row(1).querySelector('[data-testid="sub-chip"]')!.textContent).toBe('Needs you')
    expect(row(2).querySelector('[data-testid="sub-chip"]')!.textContent).toBe('Stopped')
  })
  it('the chip is red only for a problem; the step count is right-aligned with tabular figures', () => {
    expect(css).toMatch(/\.ap-sub\[data-state="failed"\] \.ap-sub__chip \{ color: var\(--danger\); \}/)
    const chipRules = css.split('\n').filter(l => l.includes('.ap-sub__chip') && l.includes('--danger'))
    expect(chipRules).toHaveLength(1)
    const steps = /\.ap-sub__steps \{([^}]*)\}/.exec(css)![1]!
    expect(steps).toMatch(/text-align: right/)
    expect(steps).toMatch(/font-variant-numeric: tabular-nums/)
  })
})
