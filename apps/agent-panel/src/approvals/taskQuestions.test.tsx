// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B (council 111): the questions about a TASK as a whole, in the chat: a limit passed (5 messages, 2 payments, 10 identical adds), two risky steps in a row, and where a
// site's pages go. Plain words from the sentence catalogs, two or three plain buttons, no reason line and no "more" menu, answered with the choices the core offers.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { renderApproval } from './templates'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest>): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl: 'approval.effect_limit', values: {}, origin: '', ruleIds: [],
  whyTpl: 'approval.why.effect_limit', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...over,
} as ApprovalRequest)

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

describe('a limit passed', () => {
  it('states the count and what continuing means, in the person\'s words, for each kind', () => {
    expect(renderApproval(req({ values: { kind: 'send', count: 5, limit: 5, next: 10, site: 'mail.example', what: 'Send' } }))).toMatchObject({ title: 'This task has sent 5 messages. Send more?', summary: 'Keep going allows up to 10 in all for this task. Stop here keeps it at 5.' })
    expect(renderApproval(req({ values: { kind: 'buy', count: 2, limit: 2, next: 4, site: 'shop.example', what: 'Pay' } })).title).toBe('This task has made 2 payments. Pay again?')
    expect(renderApproval(req({ values: { kind: 'add', count: 10, limit: 10, next: 20, site: 'shop.example', what: 'Add to cart' } })).title).toBe('This task has added the same item 10 times on shop.example. Keep adding?')
  })

  it('is answered with two plain buttons: Keep going (allow once) and Stop here (deny); no reason line, no "More" menu', async () => {
    render(<ApprovalCard approval={req({ values: { kind: 'send', count: 5, limit: 5, next: 10, site: 'mail.example', what: 'Send' } })} />)
    arm()
    expect(screen.getByText(/This task has sent 5 messages\. Send more\?/)).toBeInTheDocument()
    expect(screen.queryByTestId('approval-why')).toBeNull()
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Stop here' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep going' })) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'allow_once', via: 'panel' })
  })
})

describe('two risky steps in a row', () => {
  it('names both steps with the pair\'s own sentence, and is answered with Keep going / Stop here', async () => {
    const a = req({ tpl: 'approval.sequence', whyTpl: 'approval.why.sequence', values: { rule: 'contact_then_credential', say: 'say.seq.contact_credential', site: 'bank.example', first: 'contact_change', second: 'credential_change' } })
    expect(renderApproval(a)).toMatchObject({ title: 'Two steps in a row on bank.example. Go on?' })
    expect(renderApproval(a).summary).toMatch(/contact details of this account were changed\. A password or payout step is next\./)
    render(<ApprovalCard approval={a} />)
    arm()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop here' })) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'deny', via: 'panel' })
  })
})

describe('where a site\'s pages go', () => {
  const a = (over: Record<string, string | number | boolean> = {}, choices: ApprovalRequest['choices'] = ['always_site', 'allow_task', 'allow_once', 'deny']) =>
    req({ tpl: 'approval.content_site', whyTpl: 'approval.why.content_site', choices, values: { site: 'chase.com', model: 'anthropic/claude-sonnet-5-5', localAvailable: true, ...over } })

  it('asks "Let <model> read pages from <site>?" and says what it means', () => {
    const r = renderApproval(a())
    expect(r.title).toMatch(/^Let .+ read pages from chase\.com\?$/)
    expect(r.summary).toMatch(/not on this computer, so what it reads is sent to its company\./)
    expect(r.summary).not.toMatch(/connect a model/) // a local model is connected: no hint
    expect(renderApproval(a({ localAvailable: false }, ['always_site', 'allow_once', 'deny'])).summary).toMatch(/connect a model that runs on it in Settings\./)
  })

  it('offers Allow for this site / Use a local model / Not now, each answering its own choice; Use a local model only when one is connected', async () => {
    const { unmount } = render(<ApprovalCard approval={a()} />)
    arm()
    expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument()
    // the three answers about where the pages go are the "This time" choices, in their own words; the key answers with the picked one
    fireEvent.click(screen.getByTestId('scope-open'))
    expect(screen.getByText('Allow once')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Use a local model'))
    act(() => { vi.advanceTimersByTime(400) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use a local model' })) })
    expect(invoke).toHaveBeenLastCalledWith('approval.answer', { id: 'a1', choice: 'allow_task', via: 'panel' })
    unmount()
    render(<ApprovalCard approval={a()} />)
    arm()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for this site' })) })
    expect(invoke).toHaveBeenLastCalledWith('approval.answer', { id: 'a1', choice: 'always_site', via: 'panel' })
  })

  it('without a local model there is no "Use a local model" button', () => {
    render(<ApprovalCard approval={a({ localAvailable: false }, ['always_site', 'allow_once', 'deny'])} />)
    arm()
    fireEvent.click(screen.getByTestId('scope-open'))
    expect(screen.queryByText('Use a local model')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'Allow for this site' })).toBeInTheDocument()
  })
})
