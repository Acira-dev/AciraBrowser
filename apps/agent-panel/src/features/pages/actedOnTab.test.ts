// SPDX-License-Identifier: AGPL-3.0-only
// FOLLOW: the live page card (Watch beside / Take over / Keep as tab) is about the run's working tab, never the page it left.
import { describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { reduceRun } from '../../state/runs'
import { actedOnTab } from './pagesApi'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const fold = (events: RunEvent[]) => events.reduce<ReturnType<typeof reduceRun> | undefined>((run, e) => reduceRun(run, e), undefined)
const step = (seq: number, tabId: string): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'read', kind: 'read', profile: HOME, summary: 'Looked at the page', delivery: 'done', tabId } })
const web = new Set(['t1', 't2'])

describe('actedOnTab follows the working tab', () => {
  const base: RunEvent[] = [
    { ...b(1), type: 'run.state', state: 'running' },
    { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' },
    { ...b(3), type: 'tab.working', tabId: 't1', workerId: 'w0' },
    step(4, 't1'),
  ]

  it('is the tab of the latest step while nothing else was said', () => {
    expect(actedOnTab(fold(base), web)).toBe('t1')
  })

  it('moves to the new tab the moment the run goes there, before any step on it', () => {
    const run = fold([...base, { ...b(5), type: 'tab.claimed', tabId: 't2', profile: HOME, workerId: 'w0', mode: 'owned' }, { ...b(6), type: 'tab.working', tabId: 't2', workerId: 'w0', from: 't1' }])
    expect(actedOnTab(run, web)).toBe('t2')
  })

  it('a tab that is not a web page yet gives no card, not the old page', () => {
    const run = fold([...base, { ...b(5), type: 'tab.claimed', tabId: 't2', profile: HOME, workerId: 'w0', mode: 'owned' }, { ...b(6), type: 'tab.working', tabId: 't2', workerId: 'w0', from: 't1' }])
    expect(actedOnTab(run, new Set(['t1']))).toBeUndefined()
  })

  it('a working tab that was released falls back to the tab of the latest step it still holds', () => {
    const run = fold([...base, { ...b(5), type: 'tab.claimed', tabId: 't2', profile: HOME, workerId: 'w0', mode: 'owned' }, { ...b(6), type: 'tab.working', tabId: 't2', workerId: 'w0', from: 't1' }, { ...b(7), type: 'tab.released', tabId: 't2' }])
    expect(actedOnTab(run, web)).toBe('t1')
  })
})
