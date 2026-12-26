// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// UPLOAD1 (founder, 17 Dec 2026): on the plan card the row "Upload a file: You asked, Block" offered Allow, Ask and Block, and Allow did nothing: the policy engine kept the row because the choice was looser than
// a locked verdict of the kind, and the menu did not know. The engine now says the loosest choice it takes on each row (`CardRow.loosest`): the menu offers nothing looser and says why, in the card's words.
// A row the engine lets go to Allow is still one press to Allow.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRow, PermissionCard as Card, Rule } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'
import { choiceOf, openMay } from './testMay'

const rule = (over: Partial<Rule>): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'file_upload', decision: 'block', locked: false, source: 'user', createdAt: 0, ...over })
const row = (over: Partial<Rule>, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'from_message', suggested: false, source: 'your_request', label: 'Upload a file', ...extra })
const card = (rows: CardRow[], over: Partial<Card> = {}): Card => ({ cardId: 'k1_1', runId: 'r1', revision: 1, sites: ['https://careers.example.com'], profiles: [], hiddenDefaults: 2, state: 'draft', raisedBy: 'engine', rows, ...over } as Card)

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const of = (name: RegExp) => choiceOf(name)
/** what can be chosen: a lock is not a choice */
const choices = (name: RegExp) => of(name).getAllByRole('radio').filter(n => n.getAttribute('aria-disabled') !== 'true').map(n => n.textContent)
const lock = (name: RegExp) => fireEvent.click(of(name).getAllByRole('radio').find(n => n.getAttribute('aria-disabled') === 'true')!)

describe('UPLOAD1: the menu offers what the engine takes, and says why it offers no more', () => {
  it('"Upload a file: You asked, Block" that may be allowed: Allow, Ask, Block; one press of Allow sends it and the row shows what comes back', async () => {
    const upload = row({ id: 'limit:r1:file_upload:all' })
    render(<PermissionCard card={card([upload])} chatId="c1" interactive />)
    openMay()
    expect(choices(/Upload a file/)).toEqual(['Allow', 'Ask', 'Block'])
    expect(screen.queryByTestId('row-why')).toBeNull()
    invoke.mockResolvedValueOnce({ card: card([row({ id: 'limit:r1:file_upload:all', decision: 'allow' }, { previousDecision: 'block' })], { cardId: 'k1_2', revision: 2 }) })
    await act(async () => { fireEvent.click(of(/Upload a file/).getByRole('radio', { name: 'Allow' })) })
    expect(invoke).toHaveBeenCalledWith('card.edit', { cardId: 'k1_1', edits: [{ ruleId: 'limit:r1:file_upload:all', decision: 'allow' }] })
    expect(of(/Upload a file/).getByRole('radio', { name: 'Allow' })).toHaveAttribute('aria-checked', 'true')
  })

  it('a row the engine keeps at Ask or stricter (a locked verdict of its kind): no Allow in the menu, and the menu says why', () => {
    render(<PermissionCard card={card([row({ id: 'limit:r1:file_upload:all' }, { loosest: 'ask' })])} chatId="c1" interactive />)
    openMay()
    expect(choices(/Upload a file/)).toEqual(['Ask', 'Block'])
    lock(/Upload a file/)
    expect(invoke).not.toHaveBeenCalled()
    expect(screen.getByTestId('row-why')).toHaveTextContent('Acira always asks here. It can’t be set to Always.')
  })

  it('"Pay or buy: Not asked, Block" (paying always asks): Ask and Block, never an Allow that does nothing', () => {
    render(<PermissionCard card={card([row({ id: 'card_r1_1:plan:risk:purchase', actionClass: 'purchase', source: 'acira_default' }, { source: 'not_asked', provenance: 'acira_default', label: 'Pay or buy', role: 'risk', loosest: 'ask' })])} chatId="c1" interactive />)
    openMay()
    expect(choices(/Pay/)).toEqual(['Ask', 'Block'])
  })

  it('the person\'s own saved Block: no menu (a card only makes a saved rule stricter), and where to change it', () => {
    render(<PermissionCard card={card([row({ id: 'u1', layer: 'user', scope: 'website', origin: 'https://careers.example.com' }, { source: 'your_rule', provenance: 'your_default', loosest: 'block', site: 'https://careers.example.com' })])} chatId="c1" interactive />)
    openMay()
    expect(screen.queryByRole('radiogroup', { name: /Upload a file/ })).toBeNull()
    const still = document.querySelector('.au-rule__still') as HTMLElement
    expect(still.getAttribute('title')).toBe('Your rule. You can change this in Settings > Your AI > Rules.')
  })

  it('a saved Ask: Ask and Block only, and the menu says where the rule is changed', () => {
    render(<PermissionCard card={card([row({ id: 'u2', layer: 'user', decision: 'ask' }, { source: 'your_rule', provenance: 'your_default', loosest: 'ask' })])} chatId="c1" interactive />)
    openMay()
    expect(choices(/Upload a file/)).toEqual(['Ask', 'Block'])
    lock(/Upload a file/)
    expect(screen.getByTestId('row-why')).toHaveTextContent('Your rule. You can change this in Settings > Your AI > Rules.')
  })
})
