// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB12 (RULED 16 Dec 2026, founder: "the design of this card sucks ... it reads like a settings leaflet"): the plan card is ONE idea: what will happen and where (one slab), Options, Run. The sentences that only explain are the LAST rows of
// Options (reachable, unchanged, never deleted); what matters to a decision (the company reading the pages, a site that stays on this computer, "no questions") stays on the card. Presentation only: the same rows, the same answers.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRow, PermissionCard as Card, Rule } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { PermissionCard } from './PermissionCard'
import { openMay, openChange } from './testMay'

const rule = (over: Partial<Rule>): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0, ...over })
const row = (over: Partial<Rule>, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'acira_default', suggested: false, ...extra })
const ROWS: CardRow[] = [
  row({ id: 'w', layer: 'default', actionClass: 'nav_new_origin', decision: 'ask' }, { role: 'where', what: 'other_sites', source: 'default', label: 'Open a new website' }),
  row({ id: 'nav', layer: 'user', actionClass: 'nav_new_origin', decision: 'allow' }, { source: 'default', label: 'Open a new website' }),
  row({ id: 'buy', actionClass: 'purchase', decision: 'block' }, { role: 'risk', source: 'not_asked', label: 'Pay or buy' }),
]
const card = (over: Partial<Card> = {}): Card => ({ cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://amazon.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: ROWS, title: 'Order steak on amazon.com', seenBy: { model: 'local-model', local: true, stays: [] }, ...over } as Card)

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  appStore.set(s => ({ ...s, chatId: 'c1' }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })
const rules = () => screen.queryByTestId('card-options-body')

describe('DSNB12: the plan card is what / where / Run; the explaining sentences are rows of Options', () => {
  it('the plan: the task, its sites, one line for the rules, Run and Not now; the rules are not on it', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    for (const id of ['card-task', 'card-sites', 'card-options-toggle']) expect(screen.getByTestId(id)).toBeInTheDocument()
    expect(rules()).toBeNull()
    expect(screen.getByRole('button', { name: 'Run' })).not.toBeNull()
  })

  it('who reads the pages ("on this computer"), why you see this card and "never inside a page" are the last rows of Options, not lines of the card', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    openMay()
    const notes = screen.getByTestId('card-notes')
    expect(rules()!.contains(notes)).toBe(true)
    expect(notes.contains(screen.getByTestId('card-seen-by'))).toBe(true)
    expect(notes.contains(screen.getByTestId('never-in-page'))).toBe(true)
    expect(notes.contains(screen.getByTestId('card-provenance'))).toBe(true) // "Set by Acira's rules"
    expect(rules()!.contains(screen.getByTestId('card-where'))).toBe(true)
  })

  it('what matters to the decision stays ON the card: the model\'s company reads the pages, a site stays on this computer, "no questions"', () => {
    render(<PermissionCard card={card({ seenBy: { model: 'claude-sonnet-4-5', local: false, stays: ['https://bank.example'] }, noAsk: true })} chatId="c1" interactive />)
    openChange()
    expect(rules()).toBeNull()
    expect(screen.getByTestId('card-seen-by').textContent).toContain('bank.example')
    expect(screen.getByTestId('card-no-ask')).toBeInTheDocument()
  })

  it('a card that is only a record shows who read the pages as before (no Options)', () => {
    render(<PermissionCard card={card({ state: 'applied' })} chatId="c1" interactive={false} />)
    expect(screen.queryByTestId('card-options-toggle')).toBeNull()
  })

  it('"Other websites: Ask" and "Open a new website: Allow" no longer read as a contradiction: the allow row says it is about the task\'s own sites', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    fireEvent.click(screen.getByTestId('card-options-toggle'))
    const text = rules()!.textContent ?? ''
    expect(text).toContain('Other websites')
    expect(text).toContain('Open the sites of this task')
    expect(text).not.toContain('Open a new website')
  })
})
