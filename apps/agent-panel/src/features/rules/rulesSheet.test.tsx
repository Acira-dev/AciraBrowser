// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The Rules sheet of a chat (R101 W-RULES B): its three sections in order, the rows in three groups with a control on each unlocked row and none on a locked one, edits as drafts with their effect on
// past actions before Save, a loosening edit that says so ("Save anyway"), Save sending the right plan.apply (and the saved-rule doors), the report in plain words (including what the core refused),
// and the sheet working while a task runs and while none does. The controls are driven with synthetic events: test-setup answers the real-input check "yes" for every test file
// (ui/trustedInput.test.tsx proves a synthetic event does nothing without that).
import type { PlanReport, PlanView } from '@contracts'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { RulesSheet, RulesSheetView } from './RulesSheet'

const view = (over: Partial<PlanView> = {}): PlanView => ({
  chatId: 'c1',
  runId: 'r1',
  live: true,
  sites: ['https://amazon.com', 'https://ebay.com'],
  removed: [],
  only: null,
  rows: [
    { id: 'row-read', actionClass: 'read', label: 'Read and browse pages', decision: 'allow', locked: false, layer: 'task', source: 'default' },
    { id: 'row-click', actionClass: 'click', label: 'Click buttons and links', site: 'https://amazon.com', decision: 'ask', locked: false, layer: 'task', source: 'your_request' },
    { id: 'row-pay', actionClass: 'purchase', label: 'Pay or buy', decision: 'ask', locked: true, lockedReason: 'Acira always asks here.', layer: 'default', source: 'default' },
    { id: 'row-del', actionClass: 'delete', label: 'Delete or cancel', site: 'https://ebay.com', decision: 'block', locked: false, layer: 'task', source: 'your_request' },
  ],
  saved: [
    { id: 's-buy', actionClass: 'purchase', site: 'https://amazon.com', decision: 'ask' },
    { id: 's-only', actionClass: '*', decision: 'block', allowOnly: ['https://wikipedia.org', 'https://example.org'] },
  ],
  floors: [
    { actionClass: 'purchase', label: 'Pay or buy', decision: 'ask', why: '' },
    { actionClass: 'credential_entry', label: 'Type passwords or codes', decision: 'block', why: '' },
  ],
  asks: 0,
  ...over,
})

const savedRules = [
  { id: 's-buy', revision: 1, layer: 'user', scope: 'website', origin: 'https://amazon.com', actionClass: 'purchase', decision: 'ask', locked: false, source: 'user', createdAt: 1 },
  { id: 's-only', revision: 1, layer: 'user', scope: 'general', actionClass: '*', decision: 'block', allowOnly: ['https://wikipedia.org', 'https://example.org'], locked: false, source: 'user', createdAt: 1 },
]
const noEffect = { sample: 200, changed: 0, to: { allow: 0, ask: 0, block: 0 }, loosens: false, items: [] }

let current: PlanView
let report: (change: unknown) => PlanReport
let invoke: ReturnType<typeof vi.fn>

const reportOf = (over: Partial<PlanReport> = {}): PlanReport => ({ ok: true, tightened: [], rows: 0, refused: [], loosened: false, view: current, ...over })

beforeEach(() => {
  current = view()
  report = () => reportOf()
  invoke = vi.fn(async (name: string, payload?: unknown) => {
    if (name === 'plan.get') return current
    if (name === 'plan.apply') return report((payload as { change: unknown }).change)
    if (name === 'rules.list') return { rules: savedRules, defaults: [] }
    if (name === 'rules.backtest') return noEffect
    return { ok: true }
  })
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  appStore.set((s) => ({ ...s, rulesSheetChatId: undefined }))
})
afterEach(() => {
  setIpcForTests(undefined)
  vi.useRealTimers()
})

const open = async (onClose = () => undefined) => {
  const out = render(<RulesSheetView chatId="c1" onClose={onClose} />)
  await screen.findByTestId('plan-sites')
  return out
}
const calls = (name: string) => invoke.mock.calls.filter((c) => c[0] === name).map((c) => c[1] as Record<string, unknown>)
/** Pick a decision for the row whose name starts with `name` (the decision menu keeps its radios in the DOM). */
const pick = (name: string, decision: string) => fireEvent.click(within(screen.getByRole('radiogroup', { name: new RegExp(`^${name}`) })).getByRole('radio', { name: decision }))
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 360)) })

describe('the sheet and its sections', () => {
  it('opens over the chat with This chat, Always and Never changeable, in that order, and says the task that runs is changed at once', async () => {
    await open()
    const sections = screen.getByRole('dialog', { name: 'Rules' }).querySelectorAll('section[data-section]')
    expect([...sections].map((s) => s.getAttribute('data-section'))).toEqual(['chat', 'always', 'never'])
    expect(screen.getByRole('heading', { name: 'This chat' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Always' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Never changeable' })).toBeInTheDocument()
    expect(screen.getByTestId('rs-live')).toHaveTextContent('Changes apply right away to the task that is running.')
    expect(calls('plan.get')).toEqual([{ chatId: 'c1' }])
  })

  it('works when no task runs: it edits what the chat carries to its next task', async () => {
    current = view({ live: false, runId: undefined })
    await open()
    expect(screen.getByTestId('rs-live')).toHaveTextContent('Changes apply to this chat’s next task.')
  })

  it('lists the sites as chips and the rows in three groups, the first one folded', async () => {
    await open()
    expect(screen.getAllByTestId('site-chip').map((c) => c.textContent)).toEqual(['amazon.com', 'ebay.com'])
    const free = screen.getByTestId('group-free')
    const ask = screen.getByTestId('group-ask')
    const never = screen.getByTestId('group-never')
    expect(within(free).getByRole('button', { name: /Will do without asking/ })).toHaveAttribute('aria-expanded', 'false')
    expect(within(ask).getByText('Will ask you first')).toBeInTheDocument()
    expect(within(never).getByText('Won’t do')).toBeInTheDocument()
    // the scope first: "On amazon.com: Click buttons and links"
    expect(within(ask).getByText('On amazon.com: Click buttons and links')).toBeInTheDocument()
    expect(within(free).getByText('On every site: Read and browse pages')).toBeInTheDocument()
    expect(within(never).getByText('On ebay.com: Delete or cancel')).toBeInTheDocument()
    fireEvent.click(within(free).getByRole('button', { name: /Will do without asking/ }))
    expect(within(free).getByRole('button', { name: /Will do without asking/ })).toHaveAttribute('aria-expanded', 'true')
  })

  it('a locked row has no control and says why; its sentence is the one the card uses', async () => {
    await open()
    const row = screen.getAllByTestId('plan-row').find((r) => r.getAttribute('data-class') === 'purchase')!
    expect(row).toHaveAttribute('data-locked')
    expect(within(row).queryByRole('radio')).toBeNull()
    expect(within(row).getByTestId('plan-row-why')).toHaveTextContent('Paying always asks first. A spending limit you set for one website is shown on the question: within it, or over it.')
    // an unlocked row does have the Allow / Ask / Block control
    const clickRow = screen.getAllByTestId('plan-row').find((r) => r.getAttribute('data-class') === 'click')!
    expect(within(clickRow).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Allow', 'Ask', 'Block'])
  })

  it('a saved Allow rule that has not decided anything for a month says so quietly on its row; a recent one, an Ask rule and a Block rule say nothing (SEC-L2b)', async () => {
    const day = 86_400_000
    const withRule = (over: Record<string, unknown>) => {
      const base = invoke.getMockImplementation()!
      invoke.mockImplementation(async (name: string, payload?: unknown) => (name === 'rules.list' ? { rules: [{ ...savedRules[0], ...over }, savedRules[1]], defaults: [] } : base(name, payload)))
    }
    withRule({ decision: 'allow', lastTriggeredAt: Date.now() - 120 * day })
    await open()
    expect(within(screen.getByRole('region', { name: 'Always' })).getByTestId('rule-unused')).toHaveTextContent('Not used for 120 days')
  })

  it('a recent Allow rule, an Ask rule and a Block rule carry no unused line', async () => {
    const day = 86_400_000
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (name: string, payload?: unknown) => (name === 'rules.list' ? { rules: [{ ...savedRules[0], decision: 'allow', lastTriggeredAt: Date.now() - 5 * day }, savedRules[1]], defaults: [] } : base(name, payload)))
    await open()
    expect(screen.queryByTestId('rule-unused')).toBeNull()
  })

  it('Always lists the saved rules that apply (an allow-list reads "Only these sites: ...") with "Open all rules"; Never changeable lists the floors, locked', async () => {
    await open()
    const always = screen.getByRole('region', { name: 'Always' })
    expect(within(always).getByTestId('saved-limit')).toHaveTextContent('Only these sites: wikipedia.org, example.org')
    expect(within(always).getByTestId('saved-row')).toHaveTextContent('On amazon.com: Pay or buy')
    expect(within(always).getByRole('button', { name: 'Open all rules' })).toBeInTheDocument()
    const never = screen.getByRole('region', { name: 'Never changeable' })
    expect(within(never).getByRole('button', { name: /Show the 2 kinds of action/ })).toHaveAttribute('aria-expanded', 'false')
    const floors = within(never).getByTestId('floors')
    expect(within(floors).getByText('Pay or buy')).toBeInTheDocument()
    expect(within(floors).getByText('Always asks')).toBeInTheDocument()
    expect(within(floors).getByText('Always blocked')).toBeInTheDocument()
    expect(within(floors).queryByRole('radio')).toBeNull()
  })

  it('shows the chat\'s own allow-list and the sites taken away earlier', async () => {
    current = view({ only: ['https://wikipedia.org'], removed: ['https://old.test'] })
    await open()
    expect(screen.getByTestId('plan-only')).toHaveTextContent('Only these sites: wikipedia.org')
    expect(screen.getByTestId('plan-removed')).toHaveTextContent('old.test was taken away from this chat')
  })

  it('Esc closes the sheet', async () => {
    const onClose = vi.fn()
    await open(onClose)
    fireEvent.keyDown(screen.getByTestId('rules-sheet'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('the gate mounts the sheet only while a chat\'s Rules are open', async () => {
    render(<RulesSheet />)
    expect(screen.queryByTestId('rules-sheet')).toBeNull()
    act(() => appStore.set((s) => ({ ...s, rulesSheetChatId: 'c1' })))
    expect(await screen.findByTestId('rules-sheet')).toBeInTheDocument()
  })
})

describe('edits are drafts until Save', () => {
  it('removing a site is one click and Save sends exactly that (tightening: no "anyway"); the report says what happened in plain words', async () => {
    report = () => reportOf({ tightened: [{ runId: 'r1', sites: ['https://ebay.com'], closed: 1, released: 0, withdrawn: 2, cancelled: 1, sent: ['act'] }] })
    await open()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove ebay.com' }))
    expect(screen.getAllByTestId('site-chip')[1]).toHaveAttribute('data-removed')
    expect(screen.getByText('Nothing changes until you press Save.')).toBeInTheDocument()
    expect(screen.queryByTestId('rs-loosens')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByTestId('rs-report')
    expect(calls('plan.apply')).toEqual([{ chatId: 'c1', change: { removeSites: ['https://ebay.com'] } }])
    const said = screen.getByTestId('rs-report')
    expect(said).toHaveTextContent('Acira closed its tab on ebay.com.')
    expect(said).toHaveTextContent('2 questions waiting on ebay.com were withdrawn.')
    expect(said).toHaveTextContent('1 step in progress was canceled.')
    expect(said).toHaveTextContent('One step had already been sent, so it went through.')
  })

  it('a site the plan lists under two origins (as the card saw it, as a tab opened it) is one chip, and removing it removes both', async () => {
    current = view({ sites: ['http://shop.test:8080', 'https://shop.test', 'https://ebay.com'] })
    report = () => reportOf({ tightened: [{ runId: 'r1', sites: ['http://shop.test:8080', 'https://shop.test'], closed: 1, released: 0, withdrawn: 0, cancelled: 0, sent: [] }] })
    await open()
    expect(screen.getAllByTestId('site-chip').map((c) => c.textContent)).toEqual(['shop.test', 'ebay.com'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove shop.test' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const said = await screen.findByTestId('rs-report')
    expect(calls('plan.apply')[0]).toEqual({ chatId: 'c1', change: { removeSites: ['http://shop.test:8080', 'https://shop.test'] } })
    expect(said).toHaveTextContent('Acira closed its tab on shop.test.')
  })

  it('a site removed by mistake can be kept again before Save, which then has nothing to send', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Remove ebay.com' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep ebay.com' }))
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('changing a row shows its effect on past actions first; a loosening says so, and Save reads "Save anyway" and sends the changed row only', async () => {
    current = view()
    invoke.mockImplementation(async (name: string, payload?: unknown) => {
      if (name === 'plan.get') return current
      if (name === 'plan.apply') return reportOf({ rows: 1, loosened: true })
      if (name === 'rules.list') return { rules: savedRules, defaults: [] }
      if (name === 'rules.backtest') return { sample: 200, changed: 4, to: { allow: 4, ask: 0, block: 0 }, loosens: true, items: [] }
      return { ok: true }
    })
    await open()
    pick('On amazon.com: Click buttons and links', 'Allow')
    await settle()
    expect(calls('rules.backtest')[0]).toMatchObject({ scope: 'website', origin: 'amazon.com', actionClass: 'click', decision: 'allow' })
    expect(await screen.findByTestId('rule-effect')).toHaveAttribute('data-loosens', 'true')
    expect(screen.getByText('Was Ask')).toBeInTheDocument()
    expect(screen.getByTestId('rs-loosens')).toHaveTextContent('This lets Acira do more than before.')
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }))
    await screen.findByTestId('rs-report')
    expect(calls('plan.apply')).toEqual([{ chatId: 'c1', change: { rows: [{ actionClass: 'click', site: 'https://amazon.com', decision: 'allow' }] } }])
    expect(screen.getByTestId('rs-report')).toHaveTextContent('1 rule saved for this chat.')
  })

  it('a tightening row edit is neutral: plain Save, effect shown first', async () => {
    await open()
    pick('On amazon.com: Click buttons and links', 'Block')
    await settle()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.queryByTestId('rs-loosens')).toBeNull()
    expect(screen.getByTestId('rule-effect')).not.toHaveAttribute('data-loosens')
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByText('Was Ask')).toBeNull()
  })

  it('adding a site: what is typed becomes the site\'s name; it is a loosening; Save sends it', async () => {
    await open()
    const field = screen.getByRole('textbox', { name: 'Add a site' })
    fireEvent.change(field, { target: { value: 'not a site' } })
    fireEvent.submit(field.closest('form')!)
    expect(screen.getByRole('alert')).toHaveTextContent('Type a website, like example.com.')
    fireEvent.change(field, { target: { value: 'https://www.Wikipedia.org/wiki/Cats' } })
    fireEvent.submit(field.closest('form')!)
    expect(screen.getByTestId('site-chip-added')).toHaveTextContent('wikipedia.org')
    expect(screen.getByTestId('rs-loosens')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }))
    await screen.findByTestId('rs-report')
    expect(calls('plan.apply')[0]).toEqual({ chatId: 'c1', change: { addSites: ['wikipedia.org'] } })
  })

  it('lifting the chat\'s own allow-list is a loosening and sends only: null', async () => {
    current = view({ only: ['https://wikipedia.org'] })
    await open()
    fireEvent.click(within(screen.getByTestId('plan-only')).getByRole('button', { name: 'Remove the limit' }))
    expect(screen.getByTestId('plan-only')).toHaveAttribute('data-removed')
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }))
    await screen.findByTestId('rs-report')
    expect(calls('plan.apply')[0]).toEqual({ chatId: 'c1', change: { only: null } })
  })

  it('what the core refused is shown plainly, beside what it did', async () => {
    report = () => reportOf({
      rows: 0,
      refused: [
        { what: 'row', actionClass: 'purchase', why: 'locked' },
        { what: 'site', site: 'https://amazon.com', why: 'saved_block' },
        { what: 'site', site: 'https://ebay.com', why: 'allow_list' },
        { what: 'row', actionClass: 'click', site: 'bad', why: 'invalid' },
      ],
    })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Remove ebay.com' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const said = await screen.findByTestId('rs-report')
    expect(said).toHaveTextContent('“Pay or buy” always asks, so it was not changed.')
    expect(said).toHaveTextContent('amazon.com is blocked in your saved rules, so this chat cannot add it back.')
    expect(said).toHaveTextContent('ebay.com is not on this chat’s list of allowed sites, so it was not added.')
    expect(said).toHaveTextContent('could not be read, so it was not changed.')
    expect(said.querySelectorAll('[data-refused]')).toHaveLength(4)
  })

  it('a failed save says so and leaves the edits where they are', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'plan.get') return current
      if (name === 'plan.apply') throw new Error('invalid_plan')
      if (name === 'rules.list') return { rules: savedRules, defaults: [] }
      return noEffect
    })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Remove ebay.com' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save. The rules shown are what is in force now.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
  })
})

describe('the saved rules (Always) go through the doors Settings uses', () => {
  it('a saved rule\'s new decision is a draft with its effect; Save writes it with rules.upsert (no plan.apply)', async () => {
    await open()
    pick('On amazon.com: Pay or buy', 'Block')
    await settle()
    expect(calls('rules.backtest').some((c) => c.id === 's-buy' && c.decision === 'block')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByTestId('rs-report')
    expect(calls('plan.apply')).toEqual([])
    expect(calls('rules.upsert')[0]).toMatchObject({ id: 's-buy', scope: 'website', actionClass: 'purchase', decision: 'block' })
  })

  it('removing a saved allow-list is a loosening and goes through rules.delete', async () => {
    await open()
    fireEvent.click(within(screen.getByTestId('saved-limit')).getByRole('button', { name: 'Remove the limit' }))
    expect(screen.getByTestId('rs-loosens')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }))
    await screen.findByTestId('rs-report')
    expect(calls('rules.delete')).toEqual([{ id: 's-only' }])
  })

  it('"Open all rules" closes the sheet and opens Settings > Rules', async () => {
    const onClose = vi.fn()
    await open(onClose)
    fireEvent.click(screen.getByRole('button', { name: 'Open all rules' }))
    expect(onClose).toHaveBeenCalled()
    await waitFor(() => expect(invoke.mock.calls.some((c) => c[0] === 'shell.expand')).toBe(true))
  })
})

describe('round 2: the sheet says what applies, can create an allow-list, shows why a floor is a floor, and sits on a scrim', () => {
  it('never says "no rules" under a list of sites: with sites and no rows it says what applies there; with nothing at all it says there are no rules', async () => {
    current = view({ rows: [] })
    const { unmount } = await open()
    expect(screen.queryByText(/No rules for this chat yet/)).toBeNull()
    expect(screen.getByText(/defaults apply on these sites/)).toBeInTheDocument()
    unmount()
    current = view({ rows: [], sites: [], removed: [], only: null })
    await open()
    expect(screen.getByText(/No rules for this chat yet/)).toBeInTheDocument()
  })

  it('"Only use these sites" is a staged edit (an allow-list of the sites the chat has, minus the ones taken away): Save sends it as plan.apply only; undo clears it', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Only use these sites' }))
    expect(screen.getByTestId('plan-only-staged')).toHaveTextContent('amazon.com')
    fireEvent.click(within(screen.getByTestId('plan-only-staged')).getByRole('button', { name: 'Undo' }))
    expect(screen.queryByTestId('plan-only-staged')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Only use these sites' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove ebay.com' })) // the person also takes ebay away
    expect(screen.getByTestId('plan-only-staged')).not.toHaveTextContent('ebay.com')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('plan.apply')).toHaveLength(1))
    const change = (calls('plan.apply')[0] as { change: { only?: string[]; removeSites?: string[] } }).change
    expect(change.only).toEqual(['https://amazon.com'])
    expect(change.removeSites).toEqual(['https://ebay.com'])
  })

  it('the offer is not there while the chat already has an allow-list (it shows the list and "lift")', async () => {
    current = view({ only: ['https://amazon.com'] })
    await open()
    expect(screen.queryByRole('button', { name: 'Only use these sites' })).toBeNull()
    expect(screen.getByTestId('plan-only')).toHaveTextContent('Only these sites')
  })

  it('every floor says why it is a floor, in the catalog\'s words (not the core\'s English)', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: /Show the 2 kinds of action/ }))
    const rows = screen.getAllByTestId('floor-why')
    expect(rows.map((r) => r.textContent)).toEqual([
      'Paying always asks first. A spending limit you set for one website is shown on the question: within it, or over it.',
      'Passwords and codes are never typed by the AI. You or your password manager type them.',
    ])
  })

  it('24 Dec: the house\'s own field, key and switch, never the system\'s checkbox; every function stays', async () => {
    const { container } = await open(vi.fn())
    const sheet = container.querySelector<HTMLElement>('[data-testid=rules-sheet]')!
    expect(sheet.querySelector('.rs-add input.ap-field')).toBeTruthy()
    expect(sheet.querySelector(".rs-add button[type=submit]")?.classList.contains("au-key")).toBe(true)
    expect(sheet.querySelector('input[type=checkbox]')).toBeNull()
    const sw = await within(sheet).findByTestId('learned-switch')
    expect(sw.getAttribute('role')).toBe('switch')
  })

  it('hunt 4 D37: no dark layer behind it; a press outside closes it, a press inside does not', async () => {
    const onClose = vi.fn()
    const { container } = await open(onClose)
    expect(container.querySelector('.ap-rules-scrim')).toBeNull()
    fireEvent.pointerDown(container.querySelector('[data-testid=rules-sheet]')!)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(document.body)
    expect(onClose).toHaveBeenCalled()
  })
})
