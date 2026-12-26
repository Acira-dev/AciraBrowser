// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PLAN-ONE (the founder, 20 Dec 2026: "in Ask first, when I accept the plan it should just work without asking me one more time"): the plan card says up front, in one short line, what
// still stops after Run; a step the plan did not cover is shown as that plan with the step added and marked New (one updated plan, never a bare single question).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, PermissionCard as Card, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ApprovalCard, outsidePlan, planMarkOf } from '../approvals/ApprovalCard'
import { privateSourceLine } from '../approvals/templates'
import { PermissionCard } from './PermissionCard'
import { openChange } from './testMay'

const rule = (actionClass: string, decision: 'allow' | 'ask' | 'block', over: Record<string, unknown> = {}) => ({
  rule: { id: `t:${actionClass}`, revision: 1, layer: 'task', scope: 'website', origin: 'https://reddit.com', actionClass, decision, locked: false, source: 'from_message', createdAt: 1 }, provenance: 'from_message', ...over,
}) as never
const card = (over: Partial<Card> = {}): Card => ({
  cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://reddit.com'], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: 'engine',
  rows: [rule('send_message', 'allow'), rule('submit_form', 'allow'), rule('purchase', 'block'), rule('nav_new_origin', 'ask')], plan: ['Open your post on reddit.com', 'Read the new comments', 'Reply to each new comment'], ...over,
}) as Card
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'nav_new_origin', tpl: 'approval.navigate',
  values: { url: 'https://evil.example/collect' }, origin: 'https://evil.example', ruleIds: ['scope.not_in_plan'], whyTpl: 'why.site_not_in_plan', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: true, ...over,
}) as ApprovalRequest

beforeEach(() => {
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('PLAN-ONE: the plan card says what still stops', () => {
  it('a task that acts, in Ask first: one short line before Run', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(screen.getByTestId('card-still-checks').textContent).toBe('Will still check with you before paying, passwords or sharing your private info')
  })
  it('a reading card says "Only reads" instead (no second line)', () => {
    render(<PermissionCard card={card({ reading: true, rows: [] })} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-still-checks')).toBeNull()
  })
  it('a card that already ran (a record) does not repeat it', () => {
    render(<PermissionCard card={card({ state: 'applied' })} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-still-checks')).toBeNull()
  })
})

describe('PLAN-ONE: a step outside the plan shows the plan with the step marked New', () => {
  it('outsidePlan: a site outside the plan, or a kind no row turned on; never a step a row allows, never a stop the plan names', () => {
    const c = card()
    expect(outsidePlan({ actionClass: 'nav_new_origin', whyTpl: 'why.site_not_in_plan', ruleIds: ['scope.not_in_plan'] }, c)).toBe(true)
    expect(outsidePlan({ actionClass: 'post_public', whyTpl: 'why.default.post_public', ruleIds: [] }, c)).toBe(true)
    expect(outsidePlan({ actionClass: 'send_message', whyTpl: 'why.recipient_not_yours', ruleIds: [] }, c)).toBe(false)
    expect(outsidePlan({ actionClass: 'purchase', whyTpl: 'why.default.purchase', ruleIds: [] }, c)).toBe(false)
    expect(outsidePlan({ actionClass: 'credential_entry', whyTpl: 'why.floor.credential_entry', ruleIds: [] }, c)).toBe(false)
  })
  it('the held visit a comment asked for: the reason stands under the title once, the plan stands under it to compare with, and nothing says it again', () => {
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'card', card: card({ state: 'applied' }) } as never])
    render(<ApprovalCard approval={req()} chatId="c1" />)
    const plan = screen.getByTestId('approval-plan')
    expect(plan.querySelector('.ap-plan__head')!.textContent).toBe('The AI’s plan')
    expect(plan.getAttribute('data-mark')).toBe('new') // a reader still hears that it is not in it
    expect(plan.getAttribute('aria-label')).toBe('Not in the plan you ran')
    const items = [...plan.querySelectorAll('li')].map(li => li.textContent)
    expect(items).toEqual(['Open your post on reddit.com', 'Read the new comments', 'Reply to each new comment'])
    expect(screen.queryByTestId('approval-plan-new')).toBeNull()
    expect(screen.getAllByText(/not in your plan/i).length).toBe(1)
  })
  it('"Always allow?" and the note have no reason line: there the step stands in the plan, marked New, so nobody makes a lasting rule without seeing it', async () => {
    vi.useFakeTimers()
    try {
      ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'card', card: card({ state: 'applied' }) } as never])
      render(<ApprovalCard approval={req({ choices: ['allow_once', 'deny', 'deny_note', 'always_site'] })} chatId="c1" />)
      act(() => { vi.advanceTimersByTime(400) })
      expect(screen.queryByTestId('approval-plan-new')).toBeNull() // the card's own face says it under the title
      fireEvent.click(screen.getByText('This time')); fireEvent.click(screen.getByText('Always here'))
      act(() => { vi.advanceTimersByTime(400) })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Allow/ })) })
      expect(screen.getByText(/^Always allow /)).toBeInTheDocument()
      expect(screen.getByTestId('approval-plan-new').textContent).toMatch(/New$/)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
      expect(screen.queryByTestId('approval-plan-new')).toBeNull()
    } finally { vi.useRealTimers() }
  })
  it('a reason of the scope family this card does not know says nothing of the plan: the step keeps its row, marked New', () => {
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'card', card: card({ state: 'applied' }) } as never])
    render(<ApprovalCard approval={req({ whyTpl: 'why.scope.something_later' })} chatId="c1" />)
    expect(screen.getByTestId('approval-plan-new').textContent).toMatch(/New$/)
  })
  it('a kind of action the plan did not turn on: the reason line says something else, so the step stands in the plan, marked New', () => {
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'card', card: card({ state: 'applied' }) } as never])
    render(<ApprovalCard approval={req({ actionClass: 'file_download', tpl: 'approval.file_download', ruleIds: [], whyTpl: 'why.default.file_download', values: { label: 'Get the file' } })} chatId="c1" />)
    expect(screen.getByTestId('approval-plan-new').textContent).toMatch(/New$/)
  })
  it('no plan card ran (Act freely, a schedule): the question is as before', () => {
    render(<ApprovalCard approval={req()} chatId="c1" />)
    expect(screen.queryByTestId('approval-plan')).toBeNull()
  })
  it('a payment the plan said asks is not a "new step"', () => {
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'card', card: card({ state: 'applied' }) } as never])
    render(<ApprovalCard approval={req({ actionClass: 'purchase', tpl: 'approval.purchase', ruleIds: ['floor.purchase'], whyTpl: 'why.default.purchase', values: { label: 'Buy Premium', amount: '$5.99' } })} chatId="c1" />)
    expect(screen.queryByTestId('approval-plan')).toBeNull()
  })
  it('a step held because the page carried instructions: the plan, the step marked Held (it is in the plan, the page is not trusted)', () => {
    const c = card({ state: 'applied' })
    expect(planMarkOf({ actionClass: 'send_message', whyTpl: 'why.default.send_message', ruleIds: ['card_k1:asked:send_message', 'integrity.page.tripwire@reddit.com'] }, c)).toBe('held')
    expect(planMarkOf({ actionClass: 'purchase', whyTpl: 'why.default.purchase', ruleIds: ['integrity.page.tripwire@reddit.com'] }, c)).toBeUndefined()
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'card', card: c } as never])
    render(<ApprovalCard approval={req({ actionClass: 'send_message', tpl: 'approval.send_message', ruleIds: ['card_k1:asked:send_message', 'integrity.page.tripwire@reddit.com'], whyTpl: 'why.default.send_message', values: { label: 'Comment' } })} chatId="c1" />)
    expect(screen.getByTestId('approval-plan').getAttribute('data-mark')).toBe('held')
    expect(screen.getByTestId('approval-plan-new').textContent).toMatch(/Held$/)
  })
  it('the card as the panel holds it after Run (still "draft": the core sends no applied event), the run past the card: the plan view shows', () => {
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'card', card: card() } as never, { runId: 'r1', chatId: 'c1', seq: 2, at: 2, type: 'run.state', state: 'awaiting_approval' } as never])
    render(<ApprovalCard approval={req()} chatId="c1" />)
    expect(screen.getByTestId('approval-plan').getAttribute('data-mark')).toBe('new')
  })
  it('while the card is still open (awaiting_rules) nothing counts as ran', () => {
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'card', card: card() } as never, { runId: 'r1', chatId: 'c1', seq: 2, at: 2, type: 'run.state', state: 'awaiting_rules' } as never])
    render(<ApprovalCard approval={req()} chatId="c1" />)
    expect(screen.queryByTestId('approval-plan')).toBeNull()
  })
  it('PO-1a: a post that carries a value read on another site names the site in its reason line', () => {
    render(<ApprovalCard approval={req({ actionClass: 'submit_form', tpl: 'approval.submit_form', ruleIds: ['ask.private_reply@portal.example'], whyTpl: 'why.private_reply', values: { label: 'Comment', privateFrom: 'portal.example' } })} chatId="c1" />)
    // on the card's face first, then in the reason behind "Why am I asked?"
    // on the card's face, not only behind Details
    expect(screen.getByTestId('private-reply-line').textContent).toBe('This message carries something read on portal.example, a page you are signed in to. Acira asks before it is posted.')
    fireEvent.click(screen.getByTestId('approval-details-toggle'))
    expect(screen.getByTestId('approval-why').textContent).toContain('This message carries something read on portal.example, a page you are signed in to. Acira asks before it is posted.')
  })
  it('wording: a typing question held for private text of another site names the site on the face (read from its rule id)', () => {
    render(<ApprovalCard approval={req({ actionClass: 'input_text', tpl: 'approval.input_text', ruleIds: ['default.ask_first.input_text', 'ask.private_typing@mail-fx.test'], whyTpl: 'why.taint.cross_site', values: { label: 'Add a reply', keys: 'V' } })} chatId="c1" />)
    expect(screen.getByTestId('private-reply-line').textContent).toBe('This text carries something read on mail-fx.test, a page you are signed in to. Acira asks before it is typed.')
  })
  it('wording: the post question names the site from its rule id too; a question with neither shows no line', () => {
    expect(privateSourceLine({ whyTpl: 'why.default.send_message', ruleIds: ['ask.private_reply@portal.example'] })).toBe('This message carries something read on portal.example, a page you are signed in to. Acira asks before it is posted.')
    expect(privateSourceLine({ whyTpl: 'why.default.send_message', ruleIds: ['ask.send_always'] })).toBeUndefined()
    expect(privateSourceLine({ whyTpl: 'why.taint.cross_site', ruleIds: ['ask.private_typing@\u202eevil.example'] })).toBe('This text carries something read on evil.example, a page you are signed in to. Acira asks before it is typed.')
  })
})
