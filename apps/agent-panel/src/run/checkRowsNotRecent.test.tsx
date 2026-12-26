// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 review (nav-heavy run): the progress of a check of an action draws nothing once a later stage or the decision supersedes it (and for its first moments), and these empty rows took the places of the
// last steps: the list of the last steps looked empty for seconds. While the run works they are no rows at all (the live line says "Checking this action"); a run that has ended still lists them.
import { fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as quarantine } from '../features/quarantine'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { WorkLog, buildAll } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, summary: string): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary, delivery: 'done' } as StepEvent })
const opened = (seq: number, caseId: string): RunEvent => ({ ...b(seq), type: 'quarantine.opened', caseId, workerId: 'w0', profile: HOME, triggers: ['new_origin_egress'], stage: 'evidence' } as RunEvent)
beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({ quarantine } as never)) })
afterEach(() => setRegistryForTests(undefined))

describe('the last steps while a check runs', () => {
  it('a live run lists its steps, not the check rows that draw nothing', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2, 'Opened the docs'), step(3, 'Read the page'), step(4, 'Opened the shop'), opened(5, 'c1'), opened(6, 'c1'), opened(7, 'c2')])
    const run = runsStore.get().runs.r1!
    expect(buildAll(run, true).rows.map(r => r.key).length).toBe(3)
    const { container } = render(<WorkLog run={run} />)
    fireEvent.click(container.querySelector('.ap-log__toggle')!)
    const list = container.querySelector('ul.ap-log__list')!
    expect([...list.children].filter(li => li.textContent).length).toBe(3)
    expect(list.children.length).toBe(3)
  })
  it('a run that has ended still lists them', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2, 'Opened the docs'), opened(3, 'c1'), { ...b(4), type: 'run.state', state: 'done' }])
    expect(buildAll(runsStore.get().runs.r1!, false).rows.length).toBe(2)
  })
})
