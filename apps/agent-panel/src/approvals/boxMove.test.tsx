// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Films of 25 Dec 2026: the error card and a question left the box in one frame, and an empty box closed after them. They now leave as the plan does. The picture is the film's to judge; here is which motion is asked for, with
// which card, and when there is none; and that they come as they always came.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
const box = vi.hoisted(() => ({ comes: vi.fn(), leaves: vi.fn() }))
vi.mock('@browser/features/agent-ui/motion', async original => ({ ...await original<object>(), ...box }))
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ErrorCard, describeError } from '../chat/ChatError'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { resetDraftsForTests } from './drafts'
import { PendingApproval } from './PendingApproval'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let seq = 0
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: 1000 + seq * 10, ...e }) as RunEvent
const ask = (no: number): RunEvent => ev({ type: 'approval.requested', approval: {
  id: `a${no}`, runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'click', tpl: 'approval.click', values: { site: `https://site${no}.test` },
  origin: `https://site${no}.test`, ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } satisfies Partial<ApprovalRequest> })
const send = (...events: RunEvent[]) => act(() => { ingestEvents(events) })
const card = () => document.querySelector<HTMLElement>('.ap-approval-card')
/** the last leaving: the card it was asked for, whether it is a real one by now, and whether the box under it stood there all the time */
const left = () => { const [el, stays, stands] = box.leaves.mock.calls.at(-1) as [HTMLElement, () => boolean, boolean | undefined]; return { el, real: !stays(), stands: !!stands } }

beforeEach(() => {
  seq = 0; box.comes.mockClear(); box.leaves.mockClear(); resetRunsForTests(); resetDraftsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, chatId: 'c1' }))
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true })) as never, onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { expect(box.comes).not.toHaveBeenCalled(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('a question', () => {
  const open = (...asks: RunEvent[]) => { ingestEvents([ev({ type: 'run.state', state: 'awaiting_approval' }), ...asks]); return render(<PendingApproval chatId="c1" />) }
  it('leaves with its words once it is answered', () => {
    open(ask(1)); const it1 = card()!
    expect(box.leaves).not.toHaveBeenCalled()
    send(ev({ type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' }))
    expect(card()).toBeNull(); expect(box.leaves).toHaveBeenCalledTimes(1); expect(left()).toEqual({ el: it1, real: true, stands: false })
  })
  it('leaves the same way when the task is stopped', () => {
    open(ask(1)); const it1 = card()!
    send(ev({ type: 'run.state', state: 'stopped' }))
    expect(card()).toBeNull(); expect(left()).toEqual({ el: it1, real: true, stands: false })
  })
  it('the next question takes its place: that is no leaving', () => {
    open(ask(1), ask(2)); const before = card()!
    send(ev({ type: 'approval.resolved', id: before.dataset.approvalId, choice: 'deny', via: 'panel' }))
    expect(card()).not.toBeNull(); expect(card()).not.toBe(before)
    expect(left().real).toBe(false)
  })
  it('a step to another waiting question answers nothing, so nothing leaves', () => {
    open(ask(1), ask(2)); fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(box.leaves).not.toHaveBeenCalled()
  })
})

describe('the error card', () => {
  const view = (status: string) => describeError(status)
  it('leaves with its words over the box that stands under it', () => {
    const page = render(<ErrorCard view={view('fetch failed')} onRetry={() => undefined} />), it1 = screen.getByTestId('error-card')
    page.rerender(<></>)
    expect(left()).toEqual({ el: it1, real: true, stands: true })
  })
  it('another error in the same frame takes its place: that is no leaving', () => {
    const page = render(<div key="a"><ErrorCard view={view('fetch failed')} onRetry={() => undefined} /></div>)
    page.rerender(<div key="b"><ErrorCard view={view('timed out')} onRetry={() => undefined} /></div>)
    expect(left().real).toBe(false)
  })
})
