// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The Before -> After rule-change card (R101 W-RULES C): the table drawn from `PermissionCard.change` (what goes away struck through in the lighter ink, an arrow, what comes in full ink), the scope
// chips "This chat" / "Always" pre-selected from the change and sent with Apply, the caution tone and the effect on past actions for a loosening (a tightening is one click), one line per kind of
// action that can never change, Cancel, and the plain after-Apply state. A card without `change` keeps today's look. Driven with synthetic events: test-setup answers the real-input check "yes".
import type { CardRow, PermissionCard, Rule, RuleChangeView } from '@contracts'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { RuleChangeCard } from './RuleChangeCard'

const rule = (o: Partial<Rule> = {}): Rule => ({ id: 'rulechange_run1_1:1', revision: 1, layer: 'task', scope: 'website', origin: 'https://amazon.com', actionClass: 'purchase', decision: 'block', locked: false, source: 'user', createdAt: 1, ...o })
const row = (o: Partial<Rule> = {}): CardRow => ({ provenance: 'from_message', suggested: false, rule: rule(o) })
const card = (change: RuleChangeView | undefined, rows: CardRow[] = [], o: Partial<PermissionCard> = {}): PermissionCard => ({
  cardId: 'rulechange_run1_1', runId: 'r1', revision: 1, sites: [], profiles: [], rows, hiddenDefaults: 0, state: 'draft', target: 'saved', raisedBy: 'engine', ...(change ? { change } : {}), ...o,
})
const ONLY: RuleChangeView = { scope: 'saved', only: { before: null, after: ['https://wikipedia.org'] }, rows: [], loosens: false }

function mockIpc(handlers: Record<string, (p: any) => unknown> = {}) {
  const calls: Array<{ name: string; payload: any }> = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (handlers[name]) return handlers[name]!(payload)
    if (name === 'rules.list') return { rules: [], defaults: [] }
    return undefined
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  return { invoke, calls }
}
const applied = (change: RuleChangeView) => ({ applied: 1, saved: 0, card: card(change, [], { state: 'applied' }), undo: [] as string[] })

beforeEach(() => {
  resetRunsForTests()
  appStore.set((s) => ({ ...s, toast: undefined, tabs: [] }))
})
afterEach(() => setIpcForTests(undefined))

describe('the Before -> After table', () => {
  it('an allow-list reads "Before: any site, After: only wikipedia.org": the old struck through in a lighter tone, an arrow, the new in full ink', () => {
    mockIpc()
    render(<RuleChangeCard card={card(ONLY)} />)
    const table = screen.getByTestId('change-table')
    expect(within(table).getByText('Before')).toBeInTheDocument()
    expect(within(table).getByText('After')).toBeInTheDocument()
    const line = within(table).getByTestId('change-row')
    expect(line).toHaveTextContent('Sites')
    expect(line.querySelector('s')).toHaveTextContent('Any site')
    expect(line.querySelector('.rc-after')).toHaveTextContent('Only wikipedia.org')
    expect(line.querySelector('.rc-arrow')).not.toBeNull()
    expect(screen.getByRole('region', { name: 'Change to your rules' })).toBeInTheDocument()
    expect(screen.getByText('Nothing changes until you press Apply.')).toBeInTheDocument()
  })

  it('a site taken away reads "can use" struck through, then "won\'t use"; a row reads its old decision struck through, then the new one (no rule before reads "No rule")', () => {
    mockIpc()
    const change: RuleChangeView = {
      scope: 'task',
      removeSites: ['https://amazon.com'],
      rows: [
        { actionClass: 'purchase', site: 'https://ebay.com', before: 'ask', after: 'block' },
        { actionClass: 'click', before: 'none', after: 'ask' },
      ],
      loosens: false,
    }
    render(<RuleChangeCard card={card(change)} />)
    const lines = screen.getAllByTestId('change-row')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toHaveTextContent('amazon.com')
    expect(lines[0]!.querySelector('s')).toHaveTextContent('Can use')
    expect(lines[0]!.querySelector('.rc-after')).toHaveTextContent('Won’t use')
    expect(lines[1]).toHaveTextContent('On ebay.com: Pay or buy')
    expect(lines[1]!.querySelector('s')).toHaveTextContent('Ask')
    expect(lines[1]!.querySelector('.rc-after')).toHaveTextContent('Block')
    expect(lines[2]).toHaveTextContent('On every site: Click buttons and links')
    expect(lines[2]!.querySelector('s')).toHaveTextContent('No rule')
  })

  it('names every kind of action that can never change, one sentence each', () => {
    mockIpc()
    render(<RuleChangeCard card={card({ scope: 'task', rows: [], loosens: false, locked: ['purchase', 'credential_entry'] })} />)
    const locked = screen.getAllByTestId('change-locked')
    expect(locked.map((l) => l.textContent)).toEqual([
      'Acira always asks before “Pay or buy”. That cannot be turned off.',
      'Acira always blocks “Type passwords or codes”. That cannot be turned off.',
    ])
  })
})

describe('the scope chips and Apply', () => {
  it('"This chat" / "Always" are pre-selected from the change and Apply sends the scope', async () => {
    const m = mockIpc({ 'card.apply': () => applied(ONLY) })
    render(<RuleChangeCard card={card(ONLY)} />)
    const group = screen.getByRole('radiogroup', { name: 'Where this applies' })
    expect(within(group).getByRole('radio', { name: 'Always' })).toHaveAttribute('aria-checked', 'true')
    expect(within(group).getByRole('radio', { name: 'This chat' })).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(m.calls.find((c) => c.name === 'card.apply')).toBeDefined())
    expect(m.calls.find((c) => c.name === 'card.apply')!.payload).toEqual({ cardId: 'rulechange_run1_1', scope: 'saved' })
    expect(await screen.findByTestId('rule-change-applied')).toHaveTextContent('Saved to your rules.')
  })

  it('switching to "This chat" sends scope task, and the card then says it was applied to this chat, in its own words', async () => {
    const m = mockIpc({ 'card.apply': () => applied({ ...ONLY, scope: 'task' }) })
    render(<RuleChangeCard card={card(ONLY)} />)
    fireEvent.click(screen.getByRole('radio', { name: 'This chat' }))
    expect(screen.getByRole('radio', { name: 'This chat' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    const done = await screen.findByTestId('rule-change-applied')
    expect(m.calls.find((c) => c.name === 'card.apply')!.payload).toEqual({ cardId: 'rulechange_run1_1', scope: 'task' })
    expect(done).toHaveTextContent('Applied to this chat.')
    expect(done).toHaveTextContent('Sites → Only wikipedia.org')
  })

  it('a card that starts in this chat is pre-selected so', () => {
    mockIpc()
    render(<RuleChangeCard card={card({ ...ONLY, scope: 'task' })} />)
    expect(screen.getByRole('radio', { name: 'This chat' })).toHaveAttribute('aria-checked', 'true')
  })

  it('Cancel leaves one quiet line and sends nothing', () => {
    const m = mockIpc()
    render(<RuleChangeCard card={card(ONLY)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId('rule-change-cancelled')).toHaveTextContent('Not applied.')
    expect(m.calls.filter((c) => c.name === 'card.apply')).toEqual([])
  })
})

describe('loosening and tightening', () => {
  it('a tightening is one click: no effect check, plain Apply', async () => {
    const m = mockIpc({ 'card.apply': () => applied(ONLY) })
    render(<RuleChangeCard card={card(ONLY, [row({ scope: 'general', origin: undefined, actionClass: '*', decision: 'block', allowOnly: ['https://wikipedia.org'] })])} />)
    expect(screen.queryByTestId('rule-change-effect')).toBeNull()
    expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled()
    expect(screen.getByRole('region', { name: 'Change to your rules' })).not.toHaveAttribute('data-tone')
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(m.calls.some((c) => c.name === 'card.apply')).toBe(true))
    expect(m.calls.some((c) => c.name === 'rules.backtest')).toBe(false)
  })

  it('a loosening is in the caution tone, says so, shows the effect on past actions first and renames Apply "Apply anyway"', async () => {
    const m = mockIpc({ 'rules.backtest': () => ({ sample: 200, changed: 3, to: { allow: 3, ask: 0, block: 0 }, loosens: true, items: [] }) })
    const change: RuleChangeView = { scope: 'task', rows: [{ actionClass: 'purchase', site: 'https://amazon.com', before: 'ask', after: 'allow' }], loosens: true }
    render(<RuleChangeCard card={card(change, [row({ decision: 'allow', amountCapMinor: 5000 })])} />)
    const section = screen.getByRole('region', { name: 'Change to your rules' })
    expect(section).toHaveAttribute('data-tone', 'caution')
    expect(within(section).getByRole('note')).toHaveTextContent('This lets Acira do more than before.')
    expect(screen.getByTestId('change-row')).toHaveAttribute('data-loosens')
    const effect = await screen.findByTestId('rule-change-effect')
    await waitFor(() => expect(within(effect).getByTestId('rule-effect')).toHaveAttribute('data-loosens', 'true'))
    expect(m.calls.some((c) => c.name === 'rules.backtest')).toBe(true)
    expect(screen.getByRole('button', { name: 'Apply anyway' })).toBeInTheDocument()
  })
})

describe('the effect check', () => {
  it('covers only the rows the change moves: a locked row the engine kept as it was is not checked', async () => {
    const m = mockIpc({ 'rules.backtest': () => ({ sample: 200, changed: 0, to: { allow: 0, ask: 0, block: 0 }, loosens: false, items: [] }) })
    const change: RuleChangeView = { scope: 'task', rows: [{ actionClass: 'submit_form', site: 'https://shop.test', before: 'ask', after: 'allow' }], loosens: true, locked: ['purchase'] }
    render(<RuleChangeCard card={card(change, [row({ actionClass: 'submit_form', origin: 'https://shop.test', decision: 'allow' }), row({ id: 'rulechange_run1_1:2', actionClass: 'purchase', origin: 'https://shop.test', decision: 'ask' })])} />)
    await waitFor(() => expect(screen.getAllByTestId('rule-change-effect')).toHaveLength(1))
    await waitFor(() => expect(m.calls.filter((c) => c.name === 'rules.backtest')).toHaveLength(1))
    expect(m.calls.find((c) => c.name === 'rules.backtest')!.payload).toMatchObject({ actionClass: 'submit_form', decision: 'allow' })
  })
})

describe('a card without a Before -> After keeps today\'s look', () => {
  it('shows its rows (no table, no chips) and Apply sends only the card id', async () => {
    const m = mockIpc({ 'card.apply': () => ({ applied: 0, saved: 1, card: card(undefined, [row()], { state: 'applied' }), undo: [] }) })
    render(<RuleChangeCard card={card(undefined, [row()])} />)
    expect(screen.getByRole('region', { name: 'Proposed rule' })).toBeInTheDocument()
    expect(screen.queryByTestId('change-table')).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: 'Where this applies' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(m.calls.some((c) => c.name === 'card.apply')).toBe(true))
    expect(m.calls.find((c) => c.name === 'card.apply')!.payload).toEqual({ cardId: 'rulechange_run1_1' })
  })

  it('a saved allow-list row reads "Only these sites: ...", never "Everything: Block"', () => {
    mockIpc()
    render(<RuleChangeCard card={card(undefined, [row({ scope: 'general', origin: undefined, actionClass: '*', decision: 'block', allowOnly: ['https://a.com', 'https://b.com'] })])} />)
    expect(screen.getByTestId('rule-only')).toHaveTextContent('Only these sites: a.com, b.com')
    expect(screen.getByTestId('rule-sentence')).toHaveTextContent('Only these sites: a.com, b.com')
    expect(screen.queryByText(/Everything/)).toBeNull()
  })
})
