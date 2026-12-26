// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 F2/F3 (spec 2.10): the card shows ALL its rules at once, grouped by site, each with where it comes from; the decision is a menu; nothing runs before Run.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRow, PermissionCard as Card, Rule } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { cardGroups, PermissionCard } from './PermissionCard'
import { appStore } from '../state/app'
import { choiceOf, openMay, openChange } from './testMay'

const rule = (over: Partial<Rule>): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0, ...over })
const row = (over: Partial<Rule>, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'acira_default', suggested: false, ...extra })
const card = (over: Partial<Card> = {}): Card => ({
  cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://bluebottle.com'], profiles: [], hiddenDefaults: 2, state: 'draft',
  rows: [
    row({ id: 'r1', actionClass: 'input_text', decision: 'allow' }, { provenance: 'your_default' }),
    row({ id: 'r2', actionClass: 'purchase', decision: 'ask', locked: true }, { lockedReason: 'Asked every time.' }),
    row({ id: 'r3', actionClass: 'credential_entry', decision: 'block', locked: true, layer: 'floor' }, { lockedReason: 'Always on.' }),
  ],
  ...over,
})

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('FIX-4: the person’s own request for a named site and the general default for the other sites are ONE thing', () => {
  const asked = () => row({ id: 'sf1', scope: 'website', origin: 'https://form.example', actionClass: 'submit_form', decision: 'allow' }, { source: 'your_request', label: 'Submit a form', site: 'https://form.example' })
  const general = (over: Partial<Rule> = {}, extra: Partial<CardRow> = {}) => row({ id: 'sf2', actionClass: 'submit_form', decision: 'ask', layer: 'default', ...over }, { source: 'default', label: 'Submit a form', ...extra })
  it('shows the "You asked" row once, with the general default as its quiet second line, and no second "Submit a form" row', () => {
    const groups = [{ site: 'https://form.example', label: 'form.example', ruleIds: ['sf1'] }, { label: 'All websites', ruleIds: ['sf2'] }]
    render(<PermissionCard card={card({ sites: ['https://form.example'], rows: [asked(), general()], groups, raisedBy: 'engine' })} chatId="c1" interactive />)
    openChange()
    openMay()
    const rows = screen.getAllByTestId('rule-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveAttribute('data-source', 'your_request')
    expect(within(rows[0]!).getByTestId('row-elsewhere')).toHaveTextContent('Elsewhere: asks first')
    expect(screen.queryByText('Default')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Will ask you first' })).toBeNull()
  })
  it('says what the general rule does: a saved Block elsewhere reads "won’t do it", nothing is invented when there is no general row', () => {
    render(<PermissionCard card={card({ sites: ['https://form.example'], rows: [asked(), general({ decision: 'block', layer: 'user' }, { source: 'your_rule' })], raisedBy: 'engine' })} chatId="c1" interactive />)
    openChange()
    openMay()
    expect(screen.getByTestId('row-elsewhere')).toHaveTextContent('Elsewhere: won’t do it')
  })
  it('does not fold a general row of ANOTHER kind of action, a task row of the model, or a general row that says the same', () => {
    const other = row({ id: 'u1', actionClass: 'file_upload', decision: 'ask', layer: 'default' }, { source: 'default', label: 'Upload files' })
    render(<PermissionCard card={card({ sites: ['https://form.example'], rows: [asked(), other, general({ decision: 'allow' })], raisedBy: 'engine' })} chatId="c1" interactive />)
    openChange()
    openMay()
    expect(screen.getAllByTestId('rule-row')).toHaveLength(3)
    expect(screen.queryByTestId('row-elsewhere')).toBeNull()
  })
})

describe('PermissionCard shell', () => {
  it('shows EVERY rule at once: no fold, no "more rules", one row layout, the decision fixed at one width', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    openMay()
    expect(screen.getAllByTestId('rule-row')).toHaveLength(3)
    expect(screen.queryByText(/more rule/)).toBeNull()
    // a rule that is simply the default says nothing about it; any other says where it comes from
    expect(screen.queryByText('Default')).toBeNull()
    expect(screen.getByText('Your rule')).toBeInTheDocument()
  })

  it('R101 land2: the card names THIS task: a follow-up task in an older chat shows its own words (no pencil); the first task keeps the chat title and its pencil', () => {
    appStore.set(s => ({ ...s, chats: [{ id: 'c1', title: 'Find a flight to Lyon', updatedAt: 1 }] as never }))
    const first = render(<PermissionCard card={card()} chatId="c1" task="Find a flight to Lyon for Friday" interactive />)
    openChange()
    expect(screen.getByTestId('card-task')).toHaveTextContent('Find a flight to Lyon')
    expect(screen.getByLabelText('Edit what Acira will do')).toBeInTheDocument()
    first.unmount()
    render(<PermissionCard card={card()} chatId="c1" task="Add the first product on the shop to my cart" interactive />)
    openChange()
    expect(screen.getByTestId('card-task')).toHaveTextContent('Add the first product on the shop to my cart')
    expect(screen.queryByLabelText('Edit what Acira will do')).toBeNull()
    appStore.set(s => ({ ...s, chats: [] }))
  })

  it('14.10: a chat title the core cut from this task (no mark of its own) ends in "…" on the card; a title that is the whole task does not', () => {
    appStore.set(s => ({ ...s, chats: [{ id: 'c1', title: 'Open the shop, find the braided USB-C cable of two', updatedAt: 1 }] as never }))
    const cut = render(<PermissionCard card={card()} chatId="c1" task="Open the shop, find the braided USB-C cable of two metres and add it to the cart" interactive />)
    openChange()
    expect(screen.getByTestId('card-task').textContent).toBe('Open the shop, find the braided USB-C cable of two…')
    expect(screen.getByLabelText('Edit what Acira will do')).toBeInTheDocument()
    cut.unmount()
    appStore.set(s => ({ ...s, chats: [{ id: 'c1', title: 'Open the shop and add the cable to the cart', updatedAt: 1 }] as never }))
    render(<PermissionCard card={card()} chatId="c1" task="Open the shop and add the cable to the cart" interactive />)
    openChange()
    expect(screen.getByTestId('card-task').textContent).toBe('Open the shop and add the cable to the cart')
    appStore.set(s => ({ ...s, chats: [] }))
  })

  it('R101 W-UX (108 M3): the rules are one list, what is asked first on top; a change moves nothing; a rule of the one site does not name it again', () => {
    const a = row({ id: 'a1', scope: 'website', origin: 'https://booking.com', actionClass: 'purchase', decision: 'ask' }, { source: 'your_rule', label: 'Pay or buy', site: 'https://booking.com' })
    const b = row({ id: 'b1', scope: 'website', origin: 'https://booking.com', actionClass: 'read', decision: 'allow' }, { source: 'your_request', label: 'Read pages', site: 'https://booking.com' })
    const c = row({ id: 'c1', actionClass: 'file_upload', decision: 'ask', layer: 'default' }, { source: 'default', label: 'Upload files' })
    const groups = [{ site: 'https://booking.com', label: 'booking.com', ruleIds: ['a1', 'b1'] }, { label: 'All websites', ruleIds: ['c1'] }]
    render(<PermissionCard card={card({ sites: ['https://booking.com'], rows: [a, b, c], groups, raisedBy: 'engine' })} chatId="c1" interactive />)
    openChange()
    expect(screen.getByTestId('card-sites')).toHaveTextContent('booking.com')
    openMay()
    const names = () => screen.getAllByTestId('rule-row').map(n => n.querySelector('.au-rule__words > span')!.textContent)
    expect(names()).toEqual(['Pay or buy', 'Upload a file', 'Read and browse pages'])
    expect(screen.getByText('You asked')).toBeInTheDocument()
    expect(screen.getByText('Set by Acira’s rules')).toBeInTheDocument() // raisedBy engine: the footer says so
  })

  it('a card without `groups` is grouped here the same way; no row is ever dropped', () => {
    const g = cardGroups(card({ sites: ['https://bluebottle.com'], rows: [row({ id: 'x1', scope: 'website', origin: 'https://other.test', actionClass: 'read' }), row({ id: 'x2', actionClass: 'delete', decision: 'block' }), row({ id: 'x3', scope: 'website', origin: 'https://bluebottle.com', actionClass: 'submit_form', decision: 'ask' })] }))
    expect(g.map(x => x.label)).toEqual(['bluebottle.com', 'other.test', 'All websites'])
    expect(g.flatMap(x => x.rows).map(r => r.rule.id).sort()).toEqual(['x1', 'x2', 'x3'])
  })

  it('a model-made card says so in the footer; a looser offer is an unticked box and the decision is one of three beside it', async () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(screen.getByText('Suggested by the AI, checked by Acira')).toBeInTheDocument()
    openMay()
    expect(choiceOf(/Type into fields/).getAllByRole('radio').map(n => n.textContent)).toEqual(['Allow', 'Ask', 'Block'])
  })

  it('rendering it runs nothing: card.apply is sent only when Run is pressed', async () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(invoke).not.toHaveBeenCalled()
    expect(screen.getByTitle('Until you press Run, Acira only opens and reads pages.')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('card.apply', { cardId: 'k1', dontShowFor: [] })
  })

  it('Q-UX: once the run is over, a card in the history has no greyed Run button or pre-run footer', () => {
    const { unmount } = render(<PermissionCard card={card()} chatId="c1" interactive={false} />)
    expect(screen.getByTestId('card-collapsed')).toHaveTextContent(/^What it may do · 3/) // 98 §A: after Run the card is one disclosure line
    unmount()
    render(<PermissionCard card={card()} chatId="c1" interactive={false} ended />)
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
    expect(screen.queryByTitle('Until you press Run, Acira only opens and reads pages.')).toBeNull()
  })

  it('PLAN2: a card the person answered is never drawn as a pending question again: opened read-only it says "What it may do", has no Run / Not now / "Starting…", and is marked answered', async () => {
    const { rerender } = render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Here’s how I’d do it')
    expect(document.querySelector('.au-plan')).not.toHaveAttribute('data-answered')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) }) // the person answers; the run moves on (the card stays a draft in the panel's store: no event says "applied")
    rerender(<PermissionCard card={card()} chatId="c1" interactive={false} />)
    fireEvent.click(screen.getByTestId('card-collapsed')) // the person opens the rules to look at them
    expect(document.querySelector('.ap-permcard')).toHaveAttribute('data-answered')
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull()
    expect(screen.getByRole('button', { name: 'Fold the rules' })).toHaveTextContent('What it may do')
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Starting/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull()
    expect(screen.queryByTestId('never-in-page')).toBeNull()
  })

  it('names the site in the skip row, and the defaults in Settings are one button for assistive tech too', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    openMay()
    expect(screen.getByText(/Skip this review next time on bluebottle.com/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Edit defaults in Settings\. 2 more defaults in Settings/ })).toBeInTheDocument()
  })

  it('locked rows cannot be loosened from the card: a locked Block has no choice, a locked Ask shows a lock where Allow would be', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    openMay()
    expect(screen.queryByRole('radiogroup', { name: /Passwords|passwords/ })).toBeNull()
    const pay = choiceOf(/Pay/)
    expect(pay.getAllByRole('radio').map(n => n.getAttribute('aria-disabled'))).toEqual(['true', null, null])
    fireEvent.click(pay.getByRole('radio', { name: 'Allow' })) // the lock: it says why and changes nothing
    expect(invoke).not.toHaveBeenCalled()
    expect(screen.getByTestId('row-why')).toBeInTheDocument()
  })

  it('edits go to the policy engine and the card shows what comes back (the panel never decides)', async () => {
    const clamped = card()
    invoke.mockResolvedValueOnce(clamped) // engine refused to loosen/changed nothing
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    openMay()
    const at = () => choiceOf(/Type into fields/).getAllByRole('radio').find(n => n.getAttribute('aria-checked') === 'true')!.textContent
    await act(async () => { fireEvent.click(choiceOf(/Type into fields/).getByRole('radio', { name: 'Block' })) })
    expect(invoke).toHaveBeenCalledWith('card.edit', { cardId: 'k1', edits: [{ ruleId: 'r1', decision: 'block' }] })
    // Engine returned the unchanged card: still Allow on screen.
    expect(at()).toBe('Allow')
    const blocked = card({ revision: 2, rows: [row({ id: 'r1', actionClass: 'input_text', decision: 'block' }, { previousDecision: 'allow' }), ...card().rows.slice(1)] })
    invoke.mockResolvedValueOnce({ card: blocked })
    await act(async () => { fireEvent.click(choiceOf(/Type into fields/).getByRole('radio', { name: 'Ask' })) })
    expect(at()).toBe('Block')
  })

  it('suggested (AI) rows are unchecked until the user opts in', async () => {
    const c = card({ rows: [row({ id: 'r9', actionClass: 'submit_form', decision: 'allow' }, { suggested: true, provenance: 'ai_suggestion' })] })
    render(<PermissionCard card={c} chatId="c1" interactive />)
    openChange()
    openMay()
    const box = screen.getByRole('checkbox', { name: /Use this AI suggestion/ })
    expect(box).not.toBeChecked()
    await act(async () => { fireEvent.click(box) })
    expect(invoke).toHaveBeenCalledWith('card.edit', { cardId: 'k1', edits: [{ ruleId: 'r9', enabled: true }] })
  })

  it('collapses to one line when applied or covered by saved rules', () => {
    const { rerender } = render(<PermissionCard card={card({ state: 'applied' })} chatId="c1" interactive={false} />)
    expect(screen.getByTestId('card-applied').textContent).toContain('applied')
    rerender(<PermissionCard card={card({ state: 'covered' })} chatId="c1" interactive={false} />)
    expect(screen.getByText('Using your saved rules.')).toBeInTheDocument()
  })

  it('passes "Don’t show this again" for the sites when ticked', async () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    openChange()
    openMay()
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Skip this review next time on bluebottle.com/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    expect(invoke).toHaveBeenCalledWith('card.apply', { cardId: 'k1', dontShowFor: ['bluebottle.com'] })
  })

  it('U3-17: the count after Run is the rules in force (a saved Block replaces the default Ask for the same kind of action), while the open card lists every rule', () => {
    const saved = row({ id: 's1', actionClass: 'submit_form', decision: 'block', layer: 'user', scope: 'website', origin: '*.bluebottle.com', source: 'user' }, { provenance: 'your_default' })
    const def = row({ id: 'd1', actionClass: 'submit_form', decision: 'ask', layer: 'default' })
    const cred = row({ id: 'c1', actionClass: 'credential_entry', decision: 'block', locked: true, layer: 'floor' }, { lockedReason: 'Always on.' })
    const { unmount } = render(<PermissionCard card={card({ rows: [saved, def, cred] })} chatId="c1" interactive />)
    openChange()
    openMay()
    expect(screen.getAllByTestId('rule-row')).toHaveLength(3) // F2: nothing is hidden behind a fold
    unmount()
    render(<PermissionCard card={card({ rows: [saved, def, cred] })} chatId="c1" interactive={false} />)
    expect(screen.getByTestId('card-collapsed')).toHaveTextContent(/^What it may do · 2/)
  })
})
