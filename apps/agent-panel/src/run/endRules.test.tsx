// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL51): the "Rules · N" line of a task is where it stays from the frame the task ends in. It was missing for the 300 ms the block folds away and came back as one more row at the end of them, and the answer was pushed down
// a row a second time, in the middle of the end of the task.
import { fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PermissionCard, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { RunBlock } from './RunBlock'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, summary: `Read page ${seq}`, delivery: 'done', outcome: 'ok', timing: { startedAt: 1, endedAt: 2 } } } as unknown as RunEvent)
const plan = { cardId: 'k1', runId: 'r1', revision: 1, sites: [], profiles: [], rows: [{ rule: { id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'input_text', decision: 'allow', locked: false, runId: 'r1', source: 'default', createdAt: 1 }, provenance: 'default' }], hiddenDefaults: 0, state: 'draft' } as unknown as PermissionCard

beforeEach(() => {
  resetRunsForTests(); setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, tabs: [] }))
})
afterEach(() => setRegistryForTests(undefined))

describe('the rules line at the end of a task', () => {
  it('is inside the one line of the work, once; a count of nothing is no line', () => {
    ingestEvents([state(1, 'running'), { ...b(2), type: 'card', card: plan } as RunEvent, step(3), step(4)])
    const { container, rerender } = render(<RunBlock runId="r1" />)
    const lines = () => container.querySelectorAll('[data-testid="card-collapsed"]')
    expect(lines()).toHaveLength(1) // UX audit (22 Dec 2026): as in 14.11, while it works its rules are the block's last quiet line
    expect(container.querySelector('.ap-slab__rules')!.contains(lines()[0]!)).toBe(true)
    fireEvent.click(container.querySelector('.ap-log__toggle')!)
    ingestEvents([state(5, 'done')])
    rerender(<RunBlock runId="r1" />)
    if (container.querySelector('.ap-log__toggle')!.getAttribute('aria-expanded') === 'false') fireEvent.click(container.querySelector('.ap-log__toggle')!)
    expect(lines()).toHaveLength(1) // over: once, inside the line of the work
    expect(container.querySelector('.ap-log__more')!.contains(lines()[0]!)).toBe(true)
  })
})
