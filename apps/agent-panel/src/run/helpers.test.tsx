// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// AC-10: parallel helpers show up in the chat: one line per helper (what it is on, state, its own Stop), each work-log step says which helper made it, Stop all stays the main Stop.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { RunBlock } from './RunBlock'
import { LiveMeta } from './StatusLine'
import { resetSubagentFoldsForTests } from './SubagentsBlock'
import { buildRows, withHelperHeads } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  appStore.set(s => ({ ...s, tabs: [] }))
})
afterEach(() => {
  setIpcForTests(undefined)
  setRegistryForTests(undefined)
})

const step = (seq: number, workerId: string, summary: string, origin: string): RunEvent => ({ ...b(seq), type: 'step', step: { workerId, tool: 'navigate', kind: 'navigate', profile: HOME, summary, delivery: 'done', origin } })
const workerState = (seq: number, workerId: string, label: string, state: 'running' | 'done' | 'stopped' | 'error'): RunEvent => ({ ...b(seq), type: 'worker.state', workerId, label, profile: HOME, state })

const three: RunEvent[] = [
  { ...b(1), type: 'run.state', state: 'running' },
  workerState(2, 'w1', 'Helper 1', 'running'),
  workerState(3, 'w2', 'Helper 2', 'running'),
  workerState(4, 'w3', 'Helper 3', 'running'),
  step(5, 'w1', 'Browsed bestbuy.com', 'https://www.bestbuy.com'),
  step(6, 'w2', 'Browsed amazon.com', 'https://www.amazon.com'),
  step(7, 'root', 'Opened three tabs', 'https://www.google.com'),
]

// RULED 14 Dec 2026 (founder: the helpers' rows duplicated: "work on the design a bit more"): the strip under the live line is gone; the helpers are ONE block, the Subagents block under the progress checklist, with each row's own Stop
// (behind a small confirm). These three tests keep what the strip's tests guarded (every helper listed with its site and state, a Stop that stops only that helper, no second task Stop, nothing for a run without helpers).
describe('helpers under the progress checklist (the Subagents block)', () => {
  beforeEach(() => resetSubagentFoldsForTests())

  // RULED 15 Dec 2026 (DSNB10 2, the team: ONE helper list; "the separate Subagents head goes"): while the task works there is no Subagents block: every helper is a row of the step list (its task, its state, its time,
  // its own Stop) with its latest step under it. Each row's own Stop (behind the small confirm) stops only that helper.
  it('lists every helper as a row of the one step list, once, with its steps under it; a row Stop stops only that helper', async () => {
    ingestEvents([...three, { ...b(8), type: 'progress', items: [{ text: 'Compare the prices', status: 'in_progress' }] } as RunEvent])
    const { container } = render(<RunBlock runId="r1" />)
    expect(container.querySelector('[data-testid="subagents"]')).toBeNull() // no second list, no "Subagents" head
    expect(container.querySelector('[data-testid="helpers-strip"]')).toBeNull()
    const rows = screen.getAllByTestId('subagent-row')
    expect(rows).toHaveLength(3)
    expect(container.querySelector('.ap-slab .ap-recent')!.contains(rows[0]!)).toBe(true)
    expect(rows[0]).toHaveTextContent('Helper 1')
    expect(rows[0]!.nextElementSibling).toHaveTextContent('bestbuy.com') // its step is under it
    expect(rows[1]!.nextElementSibling).toHaveTextContent('amazon.com')
    await act(async () => { fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Stop Helper 2' })) })
    await act(async () => { fireEvent.click(within(screen.getByTestId('sub-confirm')).getByRole('button', { name: 'Stop' })) })
    expect(invoke).toHaveBeenCalledWith('stop', { runId: 'r1', workerId: 'w2' })
    expect(invoke).not.toHaveBeenCalledWith('stop', { runId: 'r1', chatId: 'c1' })
    expect(invoke.mock.calls.filter(c => c[0] === 'stop')).toHaveLength(1) // ONE stop call, for that helper
  })

  it('no duplicate helper Stop: under the live line there is no second list of helpers and no second Stop for any helper', () => {
    ingestEvents(three)
    const { container } = render(<RunBlock runId="r1" />)
    expect(screen.getAllByRole('button', { name: 'Stop Helper 2' })).toHaveLength(1)
    expect(container.querySelector('.ap-helpers')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Stop( \(Esc\))?$/ })).toBeNull() // the composer slot is the one Stop for the whole task (90 §2, 98 D19)
    const { container: meta } = render(<LiveMeta run={runsStore.get().runs.r1!} />)
    expect(meta.querySelector('[data-testid="helpers-strip"], .ap-helpers')).toBeNull()
  })

  it('a finished or stopped helper shows its outcome and has no Stop; nothing renders for a run without helpers', () => {
    ingestEvents([...three, workerState(8, 'w1', 'Helper 1', 'done'), workerState(9, 'w2', 'Helper 2', 'stopped'), workerState(10, 'w3', 'Helper 3', 'error')])
    const { unmount } = render(<RunBlock runId="r1" />)
    const rowOf = (n: number) => screen.getAllByTestId('subagent-row').find(r => r.getAttribute('data-worker') === `w${n}`)!
    expect(rowOf(1)).toHaveAttribute('data-state', 'done')
    expect(rowOf(2)).toHaveAttribute('data-state', 'stopped')
    expect(rowOf(3)).toHaveAttribute('data-state', 'failed')
    expect(screen.queryByRole('button', { name: /^Stop Helper/ })).toBeNull()
    unmount()
    resetRunsForTests()
    ingestEvents([three[0]!, step(5, 'root', 'Browsed bestbuy.com', 'https://www.bestbuy.com')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(screen.queryByTestId('subagents')).toBeNull()
    expect(screen.queryAllByTestId('subagent-row')).toHaveLength(0)
    expect(container.querySelector('.ap-subs')).toBeNull()
  })
})

describe('work log labels', () => {
  it('each helper step says which helper made it; the lead’s own steps are not labelled; two helpers doing the same thing are not merged', () => {
    ingestEvents([...three, step(8, 'w3', 'Browsed bestbuy.com', 'https://www.bestbuy.com')])
    const rows = buildRows(runsStore.get().runs.r1!, false)
    // RULED 15 Dec 2026 (DSNB9, the team: a helper's task is one row of its own above its steps, not a chip beside every step): the list is drawn with its helper rows
    const { container } = render(<ul>{withHelperHeads(rows)}</ul>)
    const labels = Array.from(container.querySelectorAll('[data-testid="step-worker"]')).map(n => n.textContent)
    expect(labels).toEqual(['Helper 1', 'Helper 2', 'Helper 3'])
    expect(container.textContent).toContain('Opened three tabs')
  })
})
