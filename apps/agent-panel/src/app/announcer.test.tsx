// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 ERR-6: a decision that was answered is not read out again, and neither is anything from the chat that was on screen before.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Announcer } from './Announcer'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const approval: ApprovalRequest = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 't', values: { name: 'Place order' }, origin: 'https://shop.example', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once'], notInRequest: false }
const base = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: seq })
const assertive = () => screen.getByTestId('announce-assertive').textContent

describe('Announcer (ERR-6)', () => {
  beforeEach(() => { vi.useFakeTimers(); resetRunsForTests(); appStore.set(s => ({ ...s, chatId: 'c1' })) })
  afterEach(() => { vi.useRealTimers(); resetRunsForTests() })

  it('the decision message is cleared as soon as nothing waits on the person any more', () => {
    render(<Announcer />)
    act(() => { ingestEvents([{ ...base(1), type: 'run.state', state: 'running' }, { ...base(2), type: 'approval.requested', approval } as RunEvent]) })
    act(() => { vi.advanceTimersByTime(100) })
    expect(assertive()).toMatch(/The agent needs your decision/)
    act(() => { ingestEvents([{ ...base(3), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' }]) })
    act(() => { vi.advanceTimersByTime(100) })
    expect(assertive()).toBe('')
  })

  it('a message still waiting to be said is dropped when the decision comes first', () => {
    render(<Announcer />)
    act(() => { ingestEvents([{ ...base(1), type: 'run.state', state: 'running' }, { ...base(2), type: 'approval.requested', approval } as RunEvent]) })
    act(() => { ingestEvents([{ ...base(3), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' }]) })
    act(() => { vi.advanceTimersByTime(200) })
    expect(assertive()).toBe('')
  })

  it('switching to another chat clears both regions', () => {
    render(<Announcer />)
    act(() => { ingestEvents([{ ...base(1), type: 'run.state', state: 'running' }, { ...base(2), type: 'approval.requested', approval } as RunEvent]) })
    act(() => { vi.advanceTimersByTime(100) })
    expect(assertive()).toMatch(/needs your decision/)
    act(() => { appStore.set(s => ({ ...s, chatId: 'c2' })) })
    expect(assertive()).toBe('')
    expect(screen.getByTestId('announce-polite').textContent).toBe('')
  })
})
