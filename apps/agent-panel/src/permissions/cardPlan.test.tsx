// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD (founder: "the card barely has anything"): the plan card shows WHERE the task may go as a row, what the person asked for, what the task can reach that they did NOT ask for
// ("Not asked"), what the AI's own check added ("Suggested by the AI", softly highlighted once) and a quiet "Checking what else this task needs..." line while that check runs.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRow, PermissionCard as Card, Rule } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'
import { choiceOf, openMay, openChange } from './testMay'

const rule = (over: Partial<Rule>): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0, ...over })
const row = (over: Partial<Rule>, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'acira_default', suggested: false, ...extra })

// the card as the engine builds it for: "go to amazon and add everything i need to make a delicious steak to cart without asking me for anything"
const HIS_ROWS: CardRow[] = [
  row({ id: 'w', layer: 'default', actionClass: 'nav_new_origin', decision: 'ask' }, { role: 'where', what: 'other_sites', source: 'default', label: 'Open a new website' }),
  row({ id: 'basket', scope: 'website', origin: 'https://amazon.com', actionClass: 'cart_add', decision: 'allow', source: 'from_message' }, { role: 'need', provenance: 'from_message', source: 'your_request', label: 'Add items to the basket', site: 'https://amazon.com' }),
  row({ id: 'fields', layer: 'default', actionClass: 'input_text', decision: 'allow' }, { source: 'default', label: 'Type into fields' }),
  row({ id: 'signin', actionClass: 'credential_fill', decision: 'ask' }, { role: 'handover', what: 'sign_in', source: 'not_asked', label: 'Fill a saved login' }),
  row({ id: 'buy', actionClass: 'purchase', decision: 'block' }, { role: 'risk', source: 'not_asked', label: 'Pay or buy' }),
  row({ id: 'sub', actionClass: 'subscribe', decision: 'block' }, { role: 'risk', what: 'subscription', source: 'not_asked', label: 'Subscribe or unsubscribe' }),
  row({ id: 'addr', actionClass: 'account_change', decision: 'block' }, { role: 'risk', what: 'address_payment', source: 'not_asked', label: 'Change account settings' }),
  row({ id: 'pw', layer: 'floor', actionClass: 'credential_entry', decision: 'block', locked: true }, { source: 'default', label: 'Type passwords or codes', lockedReason: 'Always on.' }),
]
const card = (over: Partial<Card> = {}): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://amazon.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: HIS_ROWS, ...over })

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const rowsOf = (el: HTMLElement) => within(el).getAllByTestId('rule-row').map(r => r.textContent ?? '')

describe('R101 CARD: the plan card', () => {
  it('has a WHERE block ("Stay on amazon.com" over "Other websites: Ask"); every other row says who it comes from: asked, not asked', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    openMay()
    const where = screen.getByTestId('card-where')
    expect(where).toHaveAccessibleName('Stay on amazon.com')
    expect(rowsOf(where)).toHaveLength(1)
    expect(rowsOf(where)[0]).toMatch(/Other websites.*Ask/)
    const chosen = (name: RegExp) => { const li = screen.getAllByTestId('rule-row').find(r => name.test(r.textContent ?? ''))!; return [li.dataset.decision, li.textContent] }
    expect(chosen(/Add items to the basket/)[0]).toBe('allow'); expect(chosen(/Add items to the basket/)[1]).toMatch(/You asked/)
    expect(chosen(/Sign in/)[0]).toBe('ask'); expect(chosen(/Sign in/)[1]).toMatch(/Not asked/)
    for (const n of [/Pay or buy/, /Start a subscription or repeat order/, /Change address or payment method/]) { expect(chosen(n)[0]).toBe('block'); expect(chosen(n)[1]).toMatch(/Not asked/) }
    expect(chosen(/Type passwords or codes/)[0]).toBe('block')
    // about 9 rows, never a wall
    expect(screen.getAllByTestId('rule-row').length).toBeLessThanOrEqual(9)
  })

  it('the paragraph about floors is one short line: "You asked not to be asked, so these start as Allow."', () => {
    render(<PermissionCard card={card({ noAsk: true })} chatId="c1" interactive />)
    openChange()
    expect(screen.getByTestId('card-no-ask')).toHaveTextContent('You asked not to be asked, so these start as Allow.')
    expect(screen.queryByText(/Paying, passwords, sending and deleting still ask/)).toBeNull()
  })

  it('"Other websites" offers Ask and Block, never Allow; a pick goes through card.edit', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    openMay()
    const other = choiceOf(/Other websites/)
    expect(other.getAllByRole('radio').map(n => n.textContent)).toEqual(['Ask', 'Block'])
    fireEvent.click(other.getByRole('radio', { name: 'Block' }))
    expect(invoke).toHaveBeenCalledWith('card.edit', { cardId: 'k1', edits: [{ ruleId: 'w', decision: 'block' }] })
  })

  it('a task with no named site says so in the WHERE block', () => {
    render(<PermissionCard card={card({ sites: [], rows: [row({ id: 'w', layer: 'default', actionClass: 'nav_new_origin', decision: 'ask' }, { role: 'where', what: 'any_site', source: 'default', label: 'x' }), ...HIS_ROWS.slice(1)] })} chatId="c1" interactive />)
    openChange()
    openMay()
    expect(screen.getByTestId('card-where')).toHaveAccessibleName('Wherever the task goes')
    expect(rowsOf(screen.getByTestId('card-where'))[0]).toMatch(/Banking and other sensitive websites/)
  })

  it('the checking line shows while the AI\'s check runs, only on an open card, and the footer says who set what', () => {
    const { rerender } = render(<PermissionCard card={card({ proposal: { state: 'checking', count: 0 } })} chatId="c1" interactive />)
    openChange()
    expect(screen.getByTestId('card-checking')).toHaveTextContent('Checking what else this task needs…')
    rerender(<PermissionCard card={card({ proposal: { state: 'none', count: 0 } })} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-checking')).toBeNull()
    rerender(<PermissionCard card={card({ proposal: { state: 'done', count: 2, model: 'openai/gpt-6.1-sol' }, revision: 2 })} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-checking')).toBeNull()
    expect(screen.getByText(/Acira’s rules, plus 2 suggestions from /)).toBeInTheDocument()
    rerender(<PermissionCard card={card({ proposal: { state: 'done', count: 1, model: 'openai/gpt-6.1-sol' }, revision: 2 })} chatId="c1" interactive />)
    openChange()
    expect(screen.getByText(/Acira’s rules, plus 1 suggestion from /)).toBeInTheDocument()
    rerender(<PermissionCard card={card({ proposal: { state: 'none', count: 0 }, revision: 3 })} chatId="c1" interactive />)
    openChange()
    openMay()
    expect(screen.getByText('Set by Acira’s rules')).toBeInTheDocument()
  })

  it('rows the AI\'s check added are marked "Suggested by the AI" and highlighted (data-added); the engine\'s rows are untouched', () => {
    const added = row({ id: 'ai1', actionClass: 'file_download', decision: 'ask', source: 'ai_suggested' }, { provenance: 'ai_suggestion', source: 'suggested', label: 'Download a file', added: true })
    render(<PermissionCard card={card({ rows: [...HIS_ROWS, added], revision: 2, proposal: { state: 'done', count: 1, model: 'openai/gpt-6.1-sol' } })} chatId="c1" interactive />)
    openChange()
    openMay()
    const el = screen.getAllByTestId('rule-row').find(r => r.getAttribute('data-added') !== null)!
    expect(el).toHaveTextContent(/Download a file.*Suggested by the AI.*Ask/)
    expect(screen.getAllByTestId('rule-row').filter(r => r.getAttribute('data-added') !== null)).toHaveLength(1)
  })

  it('a card of an older core (no role, no what, no proposal) still draws as before', () => {
    const old = HIS_ROWS.slice(1).map(r => { const { role: _r, what: _w, ...rest } = r; void _r; void _w; return rest as CardRow })
    render(<PermissionCard card={card({ rows: old })} chatId="c1" interactive />)
    openChange()
    expect(screen.queryByTestId('card-where')).toBeNull()
    expect(screen.getByTestId('card-sites')).toBeInTheDocument()
    openMay()
    expect(screen.getAllByTestId('rule-row')).toHaveLength(old.length)
  })
})
