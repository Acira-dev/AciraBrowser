// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 B1 (Bencho agent-run / rolling-counter): the work log's header says whether the work is live (it breathes) and settles once when a run that was live in this view ends; a finished run opened
// from the history does not animate. The clock's digits are the panel's own digit roll, and the words stay exactly the catalogue's.
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { WorkLog } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed amazon.com', delivery: 'done' } } as unknown as RunEvent)
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})) })
afterEach(() => setRegistryForTests(undefined))
const run = () => runsStore.get().runs.r1!

describe('the work log header\'s state', () => {
  it('a run that works is live (data-live), not ended', () => {
    ingestEvents([state(1, 'running'), step(2)])
    const { container: c } = render(<WorkLog run={run()} />)
    const log = c.querySelector('.ap-log')!
    expect(log.hasAttribute('data-live')).toBe(true)
    expect(log.hasAttribute('data-ended')).toBe(false)
    expect(c.querySelector('.ap-log__toggle')!.textContent).toMatch(/^1 step$/) // RULED 15 Dec 2026 (DSNB9): "Working · 0:02" is the live line's clock now; the count is the last row of the steps
  })
  it('a run that was live in this view and ends settles once (data-ended); the header keeps the catalogue\'s words', () => {
    ingestEvents([state(1, 'running'), step(2)])
    const { container: c, rerender } = render(<WorkLog run={run()} />)
    ingestEvents([state(3, 'done')])
    rerender(<WorkLog run={run()} />)
    const log = c.querySelector('.ap-log')!
    expect(log.hasAttribute('data-live')).toBe(false)
    expect(log.hasAttribute('data-ended')).toBe(true)
    expect(c.querySelector('.ap-log__toggle')!.textContent).toMatch(/^1 step, \d+ (second|minute)s?$/)
  })
  it('a finished run that was never live here (opened from the history) does not animate', () => {
    ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const { container: c } = render(<WorkLog run={run()} />)
    const log = c.querySelector('.ap-log')!
    expect(log.hasAttribute('data-live')).toBe(false)
    expect(log.hasAttribute('data-ended')).toBe(false)
  })
})
