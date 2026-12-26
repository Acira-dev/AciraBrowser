// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// END1 (founder, 16 Dec 2026): a task that is done with every step ticked folds its "Progress" checklist into the quiet "Worked for ... steps" row (it opens there); a run that stopped, failed or still has an open step keeps it.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { RunBlock } from './RunBlock'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: `Read page ${seq}`, delivery: 'done', origin: 'https://a.com' } }) as unknown as RunEvent
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const progress = (seq: number, ...items: Array<[string, string]>): RunEvent => ({ ...b(seq), type: 'progress', items: items.map(([text, status]) => ({ text, status })) } as unknown as RunEvent)
const ALL_DONE = progress(3, ['Open the store', 'done'], ['Read the prices', 'done'])

beforeEach(() => {
  resetRunsForTests(); setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': undefined as never }, tabs: [] }))
  vi.useFakeTimers()
})
afterEach(() => { vi.useRealTimers(); setRegistryForTests(undefined); appStore.set(s => ({ ...s, prefs: {} })) })

describe('END1: the checklist of a finished task', () => {
  it('done with every step ticked: it folds (animated: the fold the other blocks use) and is gone after the fold; it opens inside the Worked for row', () => {
    appStore.set(s => ({ ...s, prefs: { ...s.prefs, c1: { ...prefsOf(s, 'c1'), posture: 'skip_confirmations' } } }))
    ingestEvents([state(1, 'running'), progress(2, ['Open the store', 'in_progress'], ['Read the prices', 'pending']), step(4), step(5)])
    const { container, rerender } = render(<RunBlock runId="r1" />)
    expect(container.querySelector('.ap-run__checklist')!.hasAttribute('data-folded')).toBe(false)
    ingestEvents([ALL_DONE, state(6, 'done')])
    rerender(<RunBlock runId="r1" />)
    // the same render the run ends in: the wrapper is folded (grid row 1fr -> 0fr over 260 ms; reduced motion: at once), the list still mounted, so nothing jumps
    expect(container.querySelector('.ap-run__checklist')!.hasAttribute('data-folded')).toBe(true)
    act(() => { vi.advanceTimersByTime(400) })
    expect(container.querySelector('.ap-run__checklist')).toBeNull()
    expect(container.querySelector('.ap-progress')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^2 steps, \d+ (second|minute)s?$/ }))
    expect(container.querySelector('.ap-log__checklist .ap-progress')).not.toBeNull()
    expect(container.querySelectorAll('.ap-log__checklist .ap-progress li[data-status="done"]').length).toBe(2)
  })
  it('a finished run opened from the history shows no checklist in front, only inside its row', () => {
    ingestEvents([state(1, 'running'), step(2), step(3), progress(4, ['Open the store', 'done'], ['Read the prices', 'done']), state(5, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(container.querySelector('.ap-run__checklist')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /steps?, \d+ (second|minute)s?$/ }))
    expect(container.querySelector('.ap-log__checklist .ap-progress')).not.toBeNull()
  })
  // RULED 21 Dec 2026 (the agent's new design): whatever way it ended there is ONE line for the work, and the list is inside it
  it('a step still open, a run that stopped or failed: the same, the checklist is inside the line', () => {
    for (const [end, items] of [['done', [['Open the store', 'done'], ['Read the prices', 'pending']]], ['stopped', [['Open the store', 'done'], ['Read the prices', 'done']]], ['error', [['Open the store', 'done'], ['Read the prices', 'done']]]] as Array<[string, Array<[string, string]>]>) {
      resetRunsForTests()
      ingestEvents([state(1, 'running'), step(2), step(3), progress(4, ...items), state(6, end)])
      const { container, unmount } = render(<RunBlock runId="r1" />)
      expect(container.querySelector('.ap-progress'), end).toBeNull()
      fireEvent.click(container.querySelector('.ap-log__toggle')!)
      expect(container.querySelector('.ap-log__checklist .ap-progress'), end).not.toBeNull()
      unmount()
    }
  })
  it('a task done in no step (a plain answer) has no row to fold into: its checklist stays', () => {
    ingestEvents([state(1, 'running'), progress(2, ['Answer', 'done']), state(3, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(container.querySelector('.ap-run__checklist .ap-progress')).not.toBeNull()
  })
})
