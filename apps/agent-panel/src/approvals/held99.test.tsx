// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 pass 2 (F1), D6: while the person holds the tab ("You have the tab") the approval's answers that let the step run are off; the card says
// "Hand back to the agent to continue" with the way back. Deny and the choices that only ask or block stay. UI only: the engine is unchanged.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const base = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const req: ApprovalRequest = {
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase',
  values: { kind: 'click', role: 'button', name: 'Place order', label: 'Place order', site: 'https://s2-fx.test:5000' },
  origin: 'https://s2-fx.test:5000', ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny', 'deny_note', 'allow_task', 'always_site', 'never_element'], notInRequest: false,
} as unknown as ApprovalRequest

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  invoke = vi.fn(async () => ({ ok: true, status: 'applied' }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })
const arm = () => act(() => { vi.advanceTimersByTime(350) })
const events = (state: string): RunEvent[] => [
  { ...base(1), type: 'run.state', state: 'running' },
  { ...base(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' },
  { ...base(3), type: 'takeover', tabId: 't1', profile: HOME, state: 'user_control', reason: 'user_input_detected' } as unknown as RunEvent,
  { ...base(4), type: 'run.state', state } as RunEvent,
]

describe('D6: the person holds the tab', () => {
  it('Allow once is off, the line says what to do, Hand back gives the run back; Deny stays', async () => {
    ingestEvents(events('user_control'))
    render(<ApprovalCard approval={req} />)
    arm()
    const allow = screen.getByRole('button', { name: /^Pay/ }) as HTMLButtonElement
    expect(allow.disabled).toBe(true)
    expect(screen.getByTestId('held-by-person')).toHaveTextContent('Give back to the agent to continue')
    expect((screen.getByRole('button', { name: 'Not now' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(allow)
    expect(invoke).not.toHaveBeenCalledWith('approval.answer', expect.anything())
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Give back' })) })
    expect(invoke).toHaveBeenCalledWith('takeover.handback', { runId: 'r1', tabId: 't1' })
  })

  it('every scope keeps Block (even "Always here") and Allow stays off, whatever scope is picked', () => {
    ingestEvents(events('user_control'))
    render(<ApprovalCard approval={req} />)
    arm()
    fireEvent.click(screen.getByRole('button', { name: /For how long\? This time/ }))
    fireEvent.click(screen.getByText('Always here'))
    act(() => { vi.advanceTimersByTime(400) })
    expect((screen.getByRole('button', { name: /^Pay/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Not now' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('Deny still answers while the person holds the tab', async () => {
    ingestEvents(events('user_control'))
    render(<ApprovalCard approval={req} />)
    arm()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Not now' })) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'deny', via: 'panel' })
  })

  it('once the run is handed back the card is as before: Allow once answers, no line', async () => {
    ingestEvents([...events('user_control'), { ...base(5), type: 'takeover', tabId: 't1', profile: HOME, state: 'handed_back', reason: 'user_handback' } as unknown as RunEvent, { ...base(6), type: 'run.state', state: 'awaiting_approval' } as RunEvent])
    render(<ApprovalCard approval={req} />)
    arm()
    expect(screen.queryByTestId('held-by-person')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Pay/ })) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'allow_once', via: 'panel' })
  })
})
