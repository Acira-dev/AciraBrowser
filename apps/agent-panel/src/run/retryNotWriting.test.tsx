// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (an earlier pass): the provider failed after the model's first words and the run waits to try again (notice.provider_retry). The block took the quiet words for the answer
// being written and folded to "Worked for 1:10 · 1 step" for the whole wait, with no word that the AI was being retried (a 503 retried for over a minute). It stays open, and its
// live line says it is trying again.
import { render, screen } from '@testing-library/react'
import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { WorkLog } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'tab_open', profile: HOME, summary: 'Opened a new tab (docs.test)', delivery: 'done', origin: 'https://docs.test' } as StepEvent })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const retry = (seq: number): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl: 'notice.provider_retry', values: { attempt: 2, max: 3, seconds: 8, reason: 'overloaded', code: 'provider_unavailable' } } as RunEvent)
const run = () => runsStore.get().runs.r1!

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, tabs: [] })) })
afterEach(() => setRegistryForTests(undefined))

describe('a provider retry after the first words', () => {
  it('is not the answer being written: no "Worked for" while the run waits to try again, and the live line shows', () => {
    ingestEvents([state(1, 'running'), step(2), retry(3)])
    const { container } = render(<WorkLog run={run()} answering />)
    expect(container.querySelector('.ap-log')!.hasAttribute('data-writing')).toBe(false)
    expect(screen.queryByRole('button', { name: /steps?, \d+ (second|minute)s?$/ })).toBeNull()
    expect(screen.getByTestId('live-line')).toBeInTheDocument()
  })
  it('the answer itself still folds the block as before (no retry pending)', () => {
    ingestEvents([state(1, 'running'), step(2)])
    render(<WorkLog run={run()} answering />)
    expect(screen.getByRole('button', { name: /^1 step, / })).toBeInTheDocument()
  })
})
