// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FIX4 item 3 (persona c18a): after the person says no, the activity list says it once.
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { appStore } from '../state/app'
import { WorkLog } from './WorkLog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent>): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'click', profile: HOME, summary: 's', delivery: 'done', ...over } })
const approval = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' } as const, profile: HOME, actionClass: 'purchase' as const, tpl: 't', values: {}, origin: 'https://a.com', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once' as const, 'deny' as const, 'deny_note' as const], notInRequest: false }

// RULED 14 Dec 2026 (founder: too much jargon, fold it): a live run's steps are folded by default; this file reads the rows of the person who chose "Expanded"
beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } })) })
afterEach(() => setRegistryForTests(undefined))

const denied = (seq: number) => step(seq, { summary: 'Asked to click the “Continue to checkout” button: you said no', say: { id: 'say.step.out.denied', p: { do: { id: 'say.step.do.click' } } } as never, actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', delivery: 'not_sent', code: 'denied_by_user' } as never)
const said = (text: string) => (text.match(/you said no/gi) ?? []).length

describe('a denial is said once', () => {
  it('a plain no reads once: the step names it, no rule line repeats it, no second record', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      { ...b(2), type: 'approval.requested', approval },
      { ...b(3), type: 'approval.resolved', id: 'a1', choice: 'deny', via: 'panel' },
      denied(4),
    ])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(said(container.textContent ?? '')).toBe(1)
    expect(container.querySelector('[data-approval-record="a1"]')).toBeNull()
    expect(container.querySelector('.ap-step__rule')).toBeNull()
    expect(container.textContent).toContain('Denied')
  })

  it('a no with a note keeps its record (the note is new), and still no rule line', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      { ...b(2), type: 'approval.requested', approval },
      { ...b(3), type: 'approval.resolved', id: 'a1', choice: 'deny_note', via: 'panel' },
      denied(4),
    ])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelector('[data-approval-record="a1"]')).not.toBeNull()
    expect(container.querySelector('.ap-step__rule')).toBeNull()
  })

  it('a denied step that carries no sentence of its own still shows its rule line (nothing else says no)', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2, { summary: 'Place order', actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', delivery: 'not_sent' })])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelector('.ap-step__rule')?.textContent).toBe('You said no')
  })

  it('a deny answered for another action leaves that record alone', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      { ...b(2), type: 'approval.requested', approval },
      { ...b(3), type: 'approval.resolved', id: 'a1', choice: 'deny', via: 'panel' },
    ])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelector('[data-approval-record="a1"]')).not.toBeNull()
  })
})
