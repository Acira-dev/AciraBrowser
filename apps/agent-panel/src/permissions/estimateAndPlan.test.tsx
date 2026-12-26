// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Competitor report item 6 in the panel: the task card shows the estimate (a range plus "estimate", or "cost unknown"), the model's plan (editable, not
// enforced) and, for a bulk task, the "run on the first 3 first" checkbox; the checkpoint card projects the rest.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, PermissionCard as Card, ProfileRef, RunEstimate } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { ApprovalCard } from '../approvals/ApprovalCard'
import { renderApproval } from '../approvals/templates'
import { formatEstimate, stepsRange, timeRange } from '../run/format'
import { PermissionCard } from './PermissionCard'
import { openChange } from './testMay'

const est = (over: Partial<RunEstimate> = {}): RunEstimate => ({ steps: { low: 8, high: 25 }, seconds: { low: 40, high: 200 }, costUsd: { low: 0.12, high: 0.6 }, model: 'anthropic/claude-sonnet-5-5', basis: 'default', estimate: true, ...over })
const card = (over: Partial<Card> = {}): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://shop.test'], profiles: [], rows: [], hiddenDefaults: 0, state: 'draft', ...over })

describe('formatEstimate: a range plus "estimate", never one figure', () => {
  it('steps, time and cost as ranges, the model, and where the numbers come from', () => {
    const t = formatEstimate(est())
    expect(t.line).toBe('Estimate: 8 to 25 steps, 1 to 3 min, $0.12 to $0.60 with claude-sonnet-5-5')
    expect(t.basis).toBe('A rough guess: no similar earlier run yet.')
    expect(formatEstimate(est({ basis: 'history', basedOn: 3 })).basis).toBe('From 3 similar earlier runs.')
    expect(formatEstimate(est({ basis: 'history', basedOn: 1 })).basis).toBe('From 1 similar earlier run.')
  })

  it('the cap that is enforced is named; tiny ends read "<$0.01"; equal ends read "about"', () => {
    expect(formatEstimate(est({ capUsd: 2 })).line).toContain(', limit $2.00')
    expect(formatEstimate(est({ costUsd: { low: 0.0004, high: 0.003 } })).line).toContain('<$0.01')
    expect(stepsRange({ low: 12, high: 12 })).toBe('about 12 steps')
    expect(timeRange({ low: 40, high: 60 })).toBe('40 to 60 sec')
  })

  it('REPORT: an unpriced model says "cost unknown" and names the token cap, with no dollar figure at all', () => {
    const t = formatEstimate(est({ costUsd: undefined, costUnknown: true, capTokens: 333_333, model: 'openrouter/vendor/x' }))
    expect(t.line).toContain('cost unknown, capped at about 333,333 tokens')
    expect(t.line).not.toContain('$')
    expect(formatEstimate(est({ costUsd: undefined, costUnknown: true })).line).toContain('cost unknown')
  })
})

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the task card', () => {
  it('shows the estimate under the sites', () => {
    render(<PermissionCard card={card({ estimate: est({ basis: 'history', basedOn: 2 }) })} chatId="c1" interactive />)
    openChange()
    const line = screen.getByTestId('card-estimate')
    expect(line.textContent).toContain('Estimate: 8 to 25 steps')
    expect(line.textContent).toContain('From 2 similar earlier runs.')
  })

  it('shows the plan as editable lines; Run sends the plan as the person left it (blank lines dropped)', async () => {
    render(<PermissionCard card={card({ plan: ['Open the site', 'Pick the cheapest flight', 'Fill the passenger form'] })} chatId="c1" interactive />)
    openChange()
    fireEvent.click(screen.getByRole('button', { name: 'Pick the cheapest flight' }))
    fireEvent.change(screen.getByLabelText('Plan step 2'), { target: { value: 'Pick the cheaper of the two flights' } })
    fireEvent.keyDown(screen.getByLabelText('Plan step 2'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Fill the passenger form' }))
    fireEvent.click(screen.getByLabelText('Delete plan step 3'))
    fireEvent.click(screen.getByRole('button', { name: 'Add a step' })) // left empty: it is dropped
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    expect(invoke).toHaveBeenCalledWith('card.apply', { cardId: 'k1', dontShowFor: [], plan: ['Open the site', 'Pick the cheaper of the two flights'] })
  })

  it('its steps are the plan the person sees; the rules, and that only they are enforced, are one press away', () => {
    const rule = { id: 'r1', revision: 1, layer: 'task', scope: 'general', actionClass: 'input_text', decision: 'allow', locked: false, runId: 'r1', source: 'default', createdAt: 1 }
    render(<PermissionCard card={card({ plan: ['Open the site', 'Search the cheapest steak'], rows: [{ rule, provenance: 'default' }] as never })} chatId="c1" interactive />)
    openChange()
    expect(screen.getByText('Press a step to change it')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open the site' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('card-options-toggle'))
    expect(screen.getByText('Written by the AI and not checked by Acira. Only the rules below are enforced.')).toBeInTheDocument()
    expect(screen.getAllByTestId('rule-row').length).toBeGreaterThan(0)
  })

  it('a card without plan, estimate or bulk keeps the old apply payload exactly', async () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-estimate')).toBeNull()
    expect(screen.queryByTestId('card-plan')).toBeNull()
    expect(screen.queryByTestId('card-sample')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    expect(invoke).toHaveBeenCalledWith('card.apply', { cardId: 'k1', dontShowFor: [] })
  })

  it('REPORT: a bulk task offers "run on the first 3 first"; ticking it sends sample:true; the same rules and limits apply', async () => {
    const bulkCard = card({ bulk: { items: 30, sample: 3, noun: 'emails' } })
    const first = render(<PermissionCard card={bulkCard} chatId="c1" interactive />)
    openChange()
    const box = screen.getByTestId('card-sample')
    expect(box.textContent).toContain('Run on the first 3 emails first, then ask me before the other 27 ones')
    expect(box.textContent).toContain('The same rules and limits apply')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    expect(invoke).toHaveBeenLastCalledWith('card.apply', { cardId: 'k1', dontShowFor: [] }) // unticked: nothing extra
    invoke.mockClear()
    first.unmount()
    render(<PermissionCard card={bulkCard} chatId="c1" interactive />)
    openChange()
    fireEvent.click(screen.getByTestId('card-sample'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    expect(invoke).toHaveBeenCalledWith('card.apply', { cardId: 'k1', dontShowFor: [], sample: true })
  })

  it('an applied or covered card shows none of it (the run is under way)', () => {
    const { container } = render(<PermissionCard card={card({ state: 'applied', estimate: est(), plan: ['x'], bulk: { items: 30, sample: 3 } })} chatId="c1" interactive={false} />)
    expect(container.textContent).not.toContain('Estimate')
    expect(container.querySelector('input')).toBeNull()
  })
})

describe('the checkpoint card after the first items', () => {
  const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
  const sample = (values: ApprovalRequest['values']): ApprovalRequest => ({
    id: 'a9', runId: 'r1', workerId: 'root', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl: 'approval.sample_continue', values, origin: '',
    ruleIds: [], whyTpl: 'why.sample_continue', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false,
  })
  const values = { done: 3, total: 30, remaining: 27, noun: 'emails', sampleSteps: 9, sampleCost: 0.3, stepsLow: 65, stepsHigh: 101, secondsLow: 160, secondsHigh: 250, costLow: 2.16, costHigh: 3.38 }

  it('what was done, what is left, and the rest as an estimated range', () => {
    const r = renderApproval(sample(values))
    expect(r.title).toBe('Continue with the remaining 27 emails')
    expect(r.rows).toEqual([
      { label: 'Done so far', value: '3 of 30 emails (cost $0.30)' },
      { label: 'Still to do', value: '27 emails' },
      { label: 'The rest, estimated', value: '65 to 101 steps, 3 to 4 min, $2.16 to $3.38' },
    ])
    expect(r.summary).toContain('this does not allow anything new')
  })

  it('an unpriced model: "cost unknown", no dollar figure', () => {
    const { costLow: _l, costHigh: _h, sampleCost: _s, ...rest } = values
    const r = renderApproval(sample({ ...rest, costUnknown: true }))
    expect(r.rows.at(-1)!.value).toContain('cost unknown (this model has no known price)')
    expect(JSON.stringify(r.rows)).not.toContain('$')
  })

  it('the buttons say what they do: continue with the rest, or stop here', () => {
    vi.useFakeTimers()
    render(<ApprovalCard approval={sample(values)} />)
    expect(screen.getByText('Continue with the rest')).toBeInTheDocument()
    expect(screen.getByText('Stop here')).toBeInTheDocument()
    expect(screen.queryByText('Allow once')).toBeNull()
    vi.useRealTimers()
  })
})
