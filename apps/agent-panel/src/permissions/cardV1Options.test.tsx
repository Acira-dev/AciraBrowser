// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// CARD-V1 (RULED 15 Dec 2026, founder): the plan card's main choice is what it will do, the sites and Run / Not now; the rules, the sites editing and the limits sit behind ONE "Options", closed by default,
// its state kept while the card lives. A card that is a record (not interactive) keeps showing its rules. Presentation only: the same rows, the same answers.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRow, PermissionCard as Card, Rule } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'
import { openChange } from './testMay'

const rule = (over: Partial<Rule>): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0, ...over })
const row = (over: Partial<Rule>, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'acira_default', suggested: false, ...extra })
const ROWS: CardRow[] = [
  row({ id: 'w', layer: 'default', actionClass: 'nav_new_origin', decision: 'ask' }, { role: 'where', what: 'other_sites', source: 'default', label: 'Open a new website' }),
  row({ id: 'buy', actionClass: 'purchase', decision: 'block' }, { role: 'risk', source: 'not_asked', label: 'Pay or buy' }),
]
const card = (over: Partial<Card> = {}): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://amazon.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: ROWS, title: 'Order steak on amazon.com', ...over } as Card)

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })
const rules = () => screen.queryByTestId('card-options-body')

describe('CARD-V1: the plan\'s rules are one press away', () => {
  it('POS: closed by default; what it will do, the sites, Run and Not now are there; the rules and the settings link are behind its line', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(rules()).toBeNull()
    const line = screen.getByTestId('card-options-toggle')
    expect(line).toHaveAccessibleName(/^What it may do\. /)
    expect(screen.getByTestId('card-task').textContent).toContain('amazon.com')
    for (const name of ['Run', 'Not now']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
    fireEvent.click(line)
    expect(rules()!.contains(screen.getByTestId('card-where'))).toBe(true)
    expect(screen.getByRole('button', { name: /Edit defaults in Settings/ })).toBeInTheDocument()
  })

  it('POS: opening it shows the rules and the state is kept while the plan lives (a revision does not close it); Back and Esc close it', () => {
    const { rerender } = render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    fireEvent.click(screen.getByTestId('card-options-toggle'))
    expect(rules()).not.toBeNull()
    rerender(<PermissionCard card={card({ revision: 2 })} chatId="c1" interactive />)
    openChange()
    expect(rules()).not.toBeNull()
    fireEvent.keyDown(rules()!, { key: 'Escape' })
    expect(rules()).toBeNull()
    fireEvent.click(screen.getByTestId('card-options-toggle'))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(rules()).toBeNull()
  })

  it('NEG: a plan that is only a record (not interactive) has no such line', () => {
    render(<PermissionCard card={card({ state: 'applied' })} chatId="c1" interactive={false} />)
    expect(screen.queryByTestId('card-options-toggle')).toBeNull()
  })
})
