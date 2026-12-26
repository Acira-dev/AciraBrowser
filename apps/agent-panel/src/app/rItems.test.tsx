// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R's items: the order card's facts, plan limits (notice and the schedules failure), the agent chip on replay and Activity.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { ApprovalCard } from '../approvals/ApprovalCard'
import { cardText, renderApproval } from '../approvals/templates'
import { feature as replayFeature } from '../features/replay'
import { normalizePlan } from '../features/replay/plan'
import { samplePlan } from '../features/replay/fixture'
import { ReplayView } from '../features/replay/ReplayView'
import { ScheduleProposalEvent } from '../features/schedules/ScheduleEvents'
import { SchedulesSection } from '../features/schedules/SchedulesSection'
import { buildRegistry, setRegistryForTests } from './registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ActivitySheet } from '../run/ActivitySheet'
import { PlanLimitNotice, planLimitFailure, planLimitMax, planLimitText } from '../run/planNotice'
import { principalOfRun } from '../run/principal'
import { runsStore } from '../state/runs'
import { PrincipalChip, principalLabel } from '../ui/PrincipalChip'
import { WorkLog } from '../run/WorkLog'

void replayFeature
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useRealTimers()
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const order = (values: ApprovalRequest['values'], over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase', values,
  origin: 'https://www.bluebottle.com', ruleIds: ['floor.purchase'], whyTpl: 'why.default.purchase', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...over,
})

describe('order card facts (merchant, amount, card, label)', () => {
  it('shows who is paid, how much, with which saved card at the first look, and the button one press away', () => {
    // 21 Dec 2026 (the founder's design of paying): "Pay <shop>?", the amount large, the card under it; the button under "Why am I asked?"
    render(<ApprovalCard approval={order({ merchant: 'bluebottle.com', amount: '$18.40', card: 'Visa ending 4242', label: 'Place order', name: 'Place order' })} />)
    expect(document.querySelector('.ap-approval__title')!.textContent).toContain('Pay bluebottle.com?')
    expect(screen.getByTestId('ask-amount')).toHaveTextContent('$18.40')
    expect(screen.getByTestId('ask-card')).toHaveTextContent('Visa ending 4242')
    expect(screen.getByRole('button', { name: 'Pay $18.40' }).getAttribute('data-kind')).toBe('main') // the paying key is the primary button and carries the amount
    fireEvent.click(screen.getByTestId('approval-details-toggle'))
    const block = screen.getByTestId('ask-facts')
    expect(within(block).getByText('Store').nextSibling).toHaveTextContent('bluebottle.com')
    expect(within(block).getByText('Button').nextSibling).toHaveTextContent('“Place order”')
    // the amount is not repeated as a generic row
    expect(screen.queryAllByText('Amount')).toHaveLength(0)
  })

  it('shows only what is known: no card line when no saved card was used', () => {
    const r = renderApproval(order({ merchant: 'bluebottle.com', amount: '$18.40', label: 'Place order' }))
    expect(r.order).toEqual({ merchant: 'bluebottle.com', amountLabel: 'Total', amount: '$18.40', card: undefined, button: 'Place order' })
    const none = renderApproval(order({ label: 'Place order' }))
    expect(none.order).toBeUndefined()
  })

  it('a transfer says Amount; other cards keep the generic Amount row', () => {
    expect(renderApproval(order({ amount: '$50.00', merchant: 'bank.example' }, { actionClass: 'transfer' })).order?.amountLabel).toBe('Amount')
    const other = renderApproval(order({ amount: '$9' }, { actionClass: 'subscribe' }))
    expect(other.order?.amountLabel).toBe('Total')
    const generic = renderApproval({ ...order({ amount: '$9' }), actionClass: 'delete' })
    expect(generic.order).toBeUndefined()
    expect(generic.rows).toContainEqual({ label: 'Amount', value: '$9' })
  })

  it('a look-alike store name shows as punycode and a full card number never shows beyond its last four', () => {
    const r = renderApproval(order({ merchant: 'bаnk.example', card: 'Visa 4242 4242 4242 4242' }))
    expect(r.order?.merchant).toMatch(/^xn--/)
    expect(r.order?.card).toBe('Visa ending 4242')
    expect(cardText('Mastercard ending 5454')).toBe('Mastercard ending 5454')
    expect(cardText('Visa 4242')).toBe('Visa 4242')
    expect(cardText('4111111111111111')).toBe('ending 1111')
  })

  it('values are text: no markup, no bidi or invisible characters', () => {
    const { container } = render(<ApprovalCard approval={order({ merchant: 'shop.example', card: '<img src=x> Visa ‮4242', label: '<b>Place order</b>', amount: '$1​8' })} />)
    expect(container.querySelector('img, b')).toBeNull()
    expect(container.textContent).not.toMatch(/[‮​]/)
    fireEvent.click(screen.getByTestId('approval-details-toggle'))
    expect(screen.getByTestId('ask-facts').textContent).toContain('<b>Place order</b>')
    expect(screen.getByTestId('ask-facts').querySelector('img, b')).toBeNull()
  })
})

// RULED 2026-12-23: PAY2 spec 3.3: the words name the plan the person is on and what Plus and Pro hold; "See plans" instead of a purchase key
describe('plan limits', () => {
  it('notice.plan_limit {limit, max} says what the plans hold; included AI is not promised', async () => {
    ingestEvents([
      { runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'running' },
      { runId: 'r1', chatId: 'c1', seq: 2, at: 2, type: 'notice', level: 'info', tpl: 'notice.plan_limit', values: { limit: 'workers', max: 1 } } as RunEvent,
      { runId: 'r1', chatId: 'c1', seq: 3, at: 3, type: 'notice', level: 'info', tpl: 'notice.plan_limit', values: { limit: 'included_ai' } } as RunEvent,
    ])
    render(<WorkLog run={runsStore.get().runs.r1!} />)
    const notes = screen.getAllByRole('note')
    expect(notes[0]).toHaveAttribute('data-plan-limit', 'workers')
    expect(notes[0]).toHaveTextContent('This task used one helper. Plus runs 2 at once, Pro 3.')
    expect(notes[1]).toHaveAttribute('data-plan-limit', 'included_ai')
    expect(notes[1]).not.toHaveTextContent(/part of Pro|included AI/i)
    expect(notes[1]).toHaveTextContent(planLimitText('included_ai'))
    expect(screen.queryByRole('button', { name: /Upgrade/ })).toBeNull()
  })

  it('words follow the cap the plan really has', () => {
    expect(planLimitMax({ max: 3 })).toBe(3)
    expect(planLimitMax({ max: 'x' })).toBeUndefined()
    expect(planLimitMax({ max: 0 })).toBeUndefined()
    expect(planLimitText('schedules', 3)).toBe('Free includes 3 scheduled tasks. Plus and Pro have no limit.')
    expect(planLimitText('schedules')).toBe('Free includes 3 scheduled tasks. Plus and Pro have no limit.')
    expect(planLimitText('workers')).toBe('This task used one helper. Plus runs 2 at once, Pro 3.')
  })

  it('recognizes the IPC failure shape and nothing else', () => {
    expect(planLimitFailure({ ok: false, code: 'plan_limit', limit: 'schedules', upgrade: true, message: 'Free includes 3 schedules.' })).toEqual({ limit: 'schedules', message: 'Free includes 3 schedules.' })
    expect(planLimitFailure({ ok: false, code: 'whatever', upgrade: true })).toEqual({ limit: 'other' })
    expect(planLimitFailure({ ok: false, code: 'not_found', message: 'x' })).toBeUndefined()
    expect(planLimitFailure({ ok: true, code: 'plan_limit' })).toBeUndefined()
    expect(planLimitFailure(undefined)).toBeUndefined()
    const { container } = render(<PlanLimitNotice limit="schedules" message={'Free includes 3 schedules.'} />)
    expect(container).toHaveTextContent('Free includes 3 scheduled tasks.')
  })

  it('Settings > Schedules: a plan_limit failure on save shows the limit with See plans, not a bare error', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'schedules.list') return { ok: true, schedules: [], missed: [], proposals: [], startAtLogin: false }
      if (name === 'schedules.upsert') return { ok: false, code: 'plan_limit', limit: 'schedules', upgrade: true, message: 'Free includes 3 schedules. Upgrade to Pro for unlimited schedules.' }
      return []
    })
    render(<SchedulesSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'New scheduled task' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Digest' } })
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Summarize my inbox' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const note = await screen.findByRole('note')
    expect(note).toHaveAttribute('data-plan-limit', 'schedules')
    expect(note).toHaveTextContent('Free includes 3 scheduled tasks. Plus and Pro have no limit.')
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { fireEvent.click(within(note).getByRole('button', { name: 'See plans' })) })
    expect(invoke).not.toHaveBeenCalledWith('account.upgrade', expect.anything())
    // the next attempt starts clean
    invoke.mockImplementation(async (name: string) => (name === 'schedules.list' ? { ok: true, schedules: [], missed: [], proposals: [], startAtLogin: false } : { ok: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull())
  })

  it('the Save / Cancel schedule card shows the same note when Save is over the cap', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'schedules.list') return { ok: true, schedules: [], missed: [], proposals: [{ id: 'sprop_1', title: 'Digest', prompt: 'Summarize my inbox', rrule: '' }], startAtLogin: false }
      if (name === 'schedules.answer') return { ok: false, code: 'plan_limit', limit: 'schedules', upgrade: true, message: 'Free includes 3 schedules.' }
      return { ok: true }
    })
    const schedule = { id: 'sprop_1', title: 'Digest', prompt: 'Summarize my inbox', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first' as const, nextRunAt: Date.now() + 3_600_000, enabled: true }
    render(<ScheduleProposalEvent event={{ type: 'schedule.proposed', runId: 'r1', chatId: 'c1', seq: 5, at: 1, schedule }} chatId="c1" runId="r1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
    const note = await screen.findByRole('note')
    expect(note).toHaveTextContent('Free includes 3 scheduled tasks.')
    expect(within(note).getByRole('button', { name: 'See plans' })).toBeInTheDocument()
    // still open: nothing was saved
    expect(screen.queryByTestId('schedule-record')).toBeNull()
  })
})

describe('who started the run (agent chip)', () => {
  it('labels an outside agent and a schedule; a run you started shows no chip', () => {
    expect(principalLabel({ kind: 'mcp', client: 'Claude Code' })).toBe('External - Claude Code')
    expect(principalLabel({ kind: 'mcp' })).toBe('External - another agent')
    expect(principalLabel({ kind: 'schedule', scheduleId: 's1' })).toBe('Scheduled')
    expect(principalLabel({ kind: 'agent' })).toBeUndefined()
    expect(principalLabel(undefined)).toBeUndefined()
    const { container } = render(<PrincipalChip principal={{ kind: 'agent' }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('the client name is the outside agent’s own text: cleaned, short, never markup or a pairing id', () => {
    const label = principalLabel({ kind: 'mcp', client: `<b>Claude‮ Code</b>\n${'x'.repeat(100)}`, pairingId: 'pair-secret-123' })!
    expect(label.startsWith('External - <b>Claude Code</b>')).toBe(true)
    expect(label.length).toBeLessThanOrEqual('External - '.length + 60)
    expect(label).not.toMatch(/[‮\n]|pair-secret/)
    const { container } = render(<PrincipalChip principal={{ kind: 'mcp', client: '<b>x</b>' }} />)
    expect(container.querySelector('b')).toBeNull()
  })

  it('the replay plan carries the principal through normalizePlan', () => {
    const base = { ...samplePlan() }
    expect(normalizePlan({ ...base, principal: { kind: 'mcp', client: 'Claude Code', pairingId: 'p' } })?.principal).toEqual({ kind: 'mcp', client: 'Claude Code' })
    expect(normalizePlan({ ...base, principal: { kind: 'schedule', scheduleId: 's1' } })?.principal).toEqual({ kind: 'schedule', scheduleId: 's1' })
    expect(normalizePlan({ ...base, principal: { kind: 'agent' } })?.principal).toEqual({ kind: 'agent' })
    expect(normalizePlan({ ...base, principal: { kind: 'nonsense' } })?.principal).toBeUndefined()
    expect(normalizePlan(base)?.principal).toBeUndefined()
  })

  it('the replay player shows the chip in its header for an external run, none for your own', async () => {
    setIpcForTests({ invoke: vi.fn(async () => ({ ...samplePlan(), principal: { kind: 'mcp', client: 'Claude Code' } })) as never })
    const { unmount } = render(<ReplayView runId="run1" />)
    expect(await screen.findByTestId('principal-chip')).toHaveTextContent('External - Claude Code')
    unmount()
    setIpcForTests({ invoke: vi.fn(async () => ({ ...samplePlan(), principal: { kind: 'agent' } })) as never })
    render(<ReplayView runId="run1" />)
    await screen.findByText(/Snapshots from the real run/)
    expect(screen.queryByTestId('principal-chip')).toBeNull()
  })

  it('Activity shows the chip, read from the run (approval principal, external session or schedule event)', () => {
    const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      { ...b(2), type: 'external.session', pairingId: 'pair-1', client: 'Claude Code', state: 'started' },
      { ...b(3), type: 'run.state', state: 'done' },
    ] as RunEvent[])
    expect(principalOfRun(runsStore.get().runs.r1!)).toEqual({ kind: 'mcp', client: 'Claude Code' })
    appStore.set(s => ({ ...s, activityRunId: 'r1' }))
    render(<ActivitySheet />)
    expect(screen.getByTestId('principal-chip')).toHaveTextContent('External - Claude Code')
  })

  it('an approval from an outside agent also names it; a schedule event names the schedule; nothing means no chip', () => {
    resetRunsForTests()
    const b = (seq: number) => ({ runId: 'r2', chatId: 'c2', seq, at: 1000 + seq })
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      { ...b(2), type: 'approval.requested', approval: order({}, { runId: 'r2', principal: { kind: 'mcp', pairingId: 'p', client: 'Cursor' } }) },
    ] as RunEvent[])
    expect(principalOfRun(runsStore.get().runs.r2!)).toEqual({ kind: 'mcp', client: 'Cursor' })
    resetRunsForTests()
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'schedule.fired', scheduleId: 's9' }] as RunEvent[])
    expect(principalOfRun(runsStore.get().runs.r2!)).toEqual({ kind: 'schedule', scheduleId: 's9' })
    resetRunsForTests()
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }])
    expect(principalOfRun(runsStore.get().runs.r2!)).toBeUndefined()
  })
})
