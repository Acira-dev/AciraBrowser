// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 (B4): the typing card shows the exact text and edits it in place (APQ-1), "Always ask before this button" is a "not now" with one record row and
// an Undo (APQ-12), a permanent choice is confirmed first (APQ-6), the base name of a Windows path (APQ-2), specific titles (APR-3), vault wording (VLT-1),
// the popover placement (APR-1).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests, type ApprovalView } from '../state/runs'
import { placePopover } from '../ui/Popover'
import { AnsweredRecord, ApprovalCard } from './ApprovalCard'
import { renderApproval, searchedFor, splitPath } from './templates'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'input_text', tpl: 'approval.input_text',
  values: { kind: 'type', role: 'textbox', name: 'Full name', label: 'Full name', field: 'Full name', text: 'Riley Quinn, 12 Rue de la Paix, Lyon', form: 'Full name: Riley Test, Ship to: 1 Main St', site: 'https://s2-fx.test:5000' },
  origin: 'https://s2-fx.test:5000', ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny', 'deny_note', 'edit', 'allow_task', 'always_site', 'never_element', 'ask_element'], notInRequest: false, ...over,
})

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  invoke = vi.fn(async () => ({ ok: true, status: 'applied' }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })
const arm = () => act(() => { vi.advanceTimersByTime(350) })

describe('APQ-1: the typing card shows what will be typed', () => {
  it('"Will type" is the first fact: the exact text in a quoted box with a pencil; the form is labelled as what the page holds now', () => {
    render(<ApprovalCard approval={req()} />)
    const typed = screen.getByTestId('typed-text')
    expect(typed.querySelector('dt')!.textContent).toBe('Will type')
    expect(typed.querySelector('q')!.textContent).toBe('Riley Quinn, 12 Rue de la Paix, Lyon')
    expect(typed).toHaveTextContent('Full name') // the field
    expect(document.body).toHaveTextContent('Form so far')
    expect(screen.getByRole('button', { name: 'Edit what it types' })).toBeInTheDocument()
  })

  it('the pencil turns the quote into the edit field in place; "Allow with this text" answers with the edit, nothing else is sent before', async () => {
    render(<ApprovalCard approval={req()} />)
    arm()
    fireEvent.click(screen.getByRole('button', { name: 'Edit what it types' }))
    const box = screen.getByLabelText('Text Acira will use') as HTMLTextAreaElement
    expect(box.value).toBe('Riley Quinn, 12 Rue de la Paix, Lyon')
    fireEvent.change(box, { target: { value: 'Riley Quinn, 1 Main St' } })
    expect(invoke).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow with this text' })) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'edit', via: 'panel', editedText: 'Riley Quinn, 1 Main St' })
  })

  it('a masked value is shown as dots and has no pencil', () => {
    render(<ApprovalCard approval={req({ values: { kind: 'type', name: 'Password', field: 'Password', text: '••••••', site: 'https://s2-fx.test' } })} />)
    expect(screen.getByTestId('typed-text').querySelector('q')!.textContent).toBe('••••••')
    expect(screen.queryByRole('button', { name: 'Edit what it types' })).toBeNull()
  })
})

describe('APQ-12 / APQ-6: the saved choices (This time, and Why am I asked?)', () => {
  it('"Always ask before…" is worded by what it applies to, never offered on a floor, and answers at once (it is a "not now")', async () => {
    const { unmount } = render(<ApprovalCard approval={req()} />)
    arm()
    fireEvent.click(screen.getByRole('button', { name: 'Why am I asked?' }))
    expect(screen.getByRole('button', { name: 'Always ask before typing in this field' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Always ask before typing in this field' })) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'ask_element', via: 'panel' })
    unmount()
    render(<ApprovalCard approval={req({ actionClass: 'purchase', values: { kind: 'click', role: 'button', name: 'Place order', label: 'Place order', amount: '$12.99' } })} />)
    arm()
    fireEvent.click(screen.getByRole('button', { name: 'Why am I asked?' }))
    expect(screen.queryByRole('button', { name: /Always ask before/ })).toBeNull()
  })

  it('a saved "always" / "never" choice is confirmed on the card before it is answered: Block counts for "Always here"', async () => {
    render(<ApprovalCard approval={req({ actionClass: 'click', values: { kind: 'click', role: 'button', name: 'Place order', label: 'Place order', site: 'https://s2-fx.test' } })} />)
    arm()
    fireEvent.click(screen.getByRole('button', { name: /For how long\? This time/ }))
    fireEvent.click(screen.getByText('Always here'))
    act(() => { vi.advanceTimersByTime(400) })
    fireEvent.click(screen.getByRole('button', { name: 'Block' }))
    expect(invoke).not.toHaveBeenCalled()
    const confirm = screen.getByTestId('confirm-actions')
    expect(confirm).toHaveTextContent('Always block “Place order” on s2-fx.test?')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Block' })) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'never_element', via: 'panel' })
  })
})

describe('APQ-12: one record row, with Undo', () => {
  const view = (choice: ApprovalView['resolved'] extends infer R ? (R extends { choice: infer C } ? C : never) : never): ApprovalView => ({ request: req({ actionClass: 'click', values: { kind: 'click', role: 'button', name: 'Submit', label: 'Submit', site: 'https://s2-fx.test' } }), seq: 1, requestedAt: 0, resolved: { choice, via: 'panel', at: new Date(2026, 10, 18, 15, 17).getTime() } })

  it('says "not now" and that it will always ask, never "denied"; Undo removes the rule that answer saved', async () => {
    invoke.mockImplementation(async (name: string) => (name === 'rules.list' ? { rules: [{ id: 'rule-1', scope: 'element', decision: 'ask', source: 'from_approval', createdAt: 5, element: { origin: 'https://s2-fx.test', role: 'button', namePattern: 'Submit' } }] } : { ok: true }))
    render(<AnsweredRecord approval={view('ask_element')} />)
    const row = document.querySelector('[data-approval-record]')!
    expect(row.textContent).toMatch(/^You said not now\. Acira will always ask before “Submit” · 3:17\s?PM · Undo$/)
    expect(row.textContent).not.toMatch(/denied/i)
    await act(async () => { fireEvent.click(screen.getByTestId('undo-rule')) })
    expect(invoke).toHaveBeenCalledWith('rules.delete', { id: 'rule-1' })
    expect(document.querySelector('[data-approval-record]')!.textContent).toContain('Undone')
  })

  it('a never / always choice is "Rule added: …" with Undo', () => {
    render(<AnsweredRecord approval={view('never_element')} />)
    expect(document.querySelector('[data-approval-record]')!.textContent).toMatch(/^Rule added: never click “Submit” on s2-fx\.test · 3:17\s?PM · Undo$/)
  })
})

describe('titles and facts', () => {
  const r = (actionClass: ApprovalRequest['actionClass'], values: ApprovalRequest['values'], origin = 'https://shop.test') => renderApproval({ tpl: 't', actionClass, values, origin })
  it('APR-3: read, navigate, select and tab-open have their own titles; the fallback is a question', () => {
    expect(r('read', { kind: 'read' }).title).toBe('Read this page')
    expect(r('navigate', { kind: 'navigate', destination: 'https://docs.example.com/x' }).title).toBe('Go to docs.example.com')
    expect(r('select', { kind: 'select', text: 'Evening', name: 'Delivery' }).title).toBe('Choose “Evening”')
    expect(r('tab_open', { kind: 'tab_open', destination: 'https://docs.example.com/x' }).title).toBe('Open docs.example.com in a new tab')
    expect(r('blocked_scheme', {}).title).toBe('Open a blocked link type')
  })

  it('U2-03: the title is the real step and its destination: a search is a search, a new site is named by where it goes, "on <site>" only when it differs', () => {
    const search = r('navigate', { kind: 'press', keys: 'Enter', form: 'Search products: braided usb-c cable, Category: All', destination: 'https://shop-fx.test:57001/search?q=braided' }, 'https://shop-fx.test:57001')
    expect(search.title).toBe('Search for “braided usb-c cable”')
    expect(search.where).toBe('shop-fx.test')
    const site = r('nav_new_origin', { kind: 'navigate', destination: 'http://docs-fx.test:57002/guide' }, 'http://shop-fx.test:57001')
    expect(site.title).toBe('Open docs-fx.test')
    expect(site.where).toBe('from shop-fx.test')
    expect(r('navigate', { kind: 'navigate', destination: 'http://shop-fx.test:57001/cart' }, 'http://shop-fx.test:57001').where).toBe('') // the same site: nothing said twice
    expect(r('navigate', { kind: 'navigate', destination: 'http://shop-fx.test:57001/cart' }, 'http://shop-fx.test:57001').title).toBe('Open a page on shop-fx.test')
    expect(searchedFor('Name: Ana, Email: a@x.com')).toBe('')
    expect(r('mystery' as never, {}).title).toBe('Let Acira continue')
  })

  it('APQ-2: an upload shows the base name of a Windows path, the folder is the hover text', () => {
    expect(splitPath('C:\\Users\\you\\Desktop\\harbour-q3-report.pdf')).toEqual({ name: 'harbour-q3-report.pdf', folder: 'C:\\Users\\you\\Desktop' })
    const up = r('file_upload', { files: 'C:\\Users\\you\\Desktop\\harbour-q3-report.pdf' })
    expect(up.title).toBe('Upload harbour-q3-report.pdf')
    expect(up.rows.find(x => x.label === 'Files')).toMatchObject({ value: 'harbour-q3-report.pdf', title: 'C:\\Users\\you\\Desktop' })
  })

  it('APQ-3: a download is titled by its file and says where it comes FROM', () => {
    const d = r('file_download', { kind: 'download', url: 'https://download-fx.test/files/data.csv' }, 'https://download-fx.test')
    expect(d.title).toBe('Download data.csv')
    expect(d.rows.find(x => x.label === 'From')!.value).toBe('download-fx.test')
    expect(d.rows.find(x => x.label === 'Goes to')).toBeUndefined()
  })

  it('QUA-1/2: the page is the site the button is on; "Sends to" appears only for another site', () => {
    const q = r('unknown', { kind: 'click', name: 'Go', label: 'Go', site: 'https://qua-fx.test:6000', destination: 'https://api-fx.test:64839/x' }, 'https://api-fx.test:64839')
    expect(q.site).toBe('qua-fx.test')
    expect(q.rows.find(x => x.label === 'Sends to')!.value).toContain('api-fx.test')
    const same = r('submit_form', { kind: 'click', name: 'Send', site: 'https://form-fx.test', destination: 'https://form-fx.test/post' }, 'https://form-fx.test')
    expect(same.rows.find(x => x.label === 'Sends to')).toBeUndefined()
  })

  it('VLT-1: a saved-login fill names the site and the account, lists what it fills, shows no screenshot, and carries the clock', () => {
    render(<ApprovalCard approval={req({ actionClass: 'credential_fill', values: { kind: 'vault_fill', label: 'dem...@login.test (1Password)', site: 'https://login-fx.test', vaultPart: undefined as never }, choices: ['allow_once', 'deny'], expiresAt: Date.now() + 9 * 60_000 })} />)
    expect(document.querySelector('.ap-approval__headline')!.textContent).toContain('Sign in to login-fx.test as dem...@login.test?')
    expect(screen.getByTestId('vault-rows')).toHaveTextContent('Account')
    expect(screen.getByTestId('vault-rows')).toHaveTextContent('email and password')
    expect(screen.getByTestId('vault-nopicture')).toHaveTextContent('No picture shown: passwords are never captured.')
    expect(document.querySelector('.ap-approval__kicker')!.textContent).toMatch(/min.left/)
    expect(screen.getByRole('button', { name: 'Don’t fill' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in myself' })).toBeInTheDocument()
  })
})

describe('VAULT4: the card question names the total the approval is bound to', () => {
  it('a saved-card fill shows the "Order total" row next to the card (the amount the guard compares at the fill), and no row when none was read', () => {
    const card = (values: Record<string, string>) => req({ actionClass: 'card_fill', values: { kind: 'vault_fill', label: 'Visa ending 4242 (Fixture Visa)', site: 'https://shop-fx.test', ...values } as never, choices: ['allow_once', 'deny'] })
    const { unmount } = render(<ApprovalCard approval={card({ orderTotal: '$12.99', merchant: 'shop-fx.test' })} />)
    expect(screen.getByTestId('order-total')).toHaveTextContent('Order total')
    expect(screen.getByTestId('order-total')).toHaveTextContent('$12.99')
    expect(screen.getByTestId('vault-rows')).toHaveTextContent('Visa ending 4242')
    unmount()
    render(<ApprovalCard approval={card({})} />)
    expect(screen.queryByTestId('order-total')).toBeNull()
  })
})

describe('APR-1: the popover stays inside the pane', () => {
  const view = { w: 378, h: 600 }
  it('a trigger at the left edge opens the menu towards the right (left edges aligned), inside the pane', () => {
    const p = placePopover({ left: 16, top: 520, right: 76, bottom: 550 }, { w: 240, h: 158 }, view, 'top', 'end')
    expect(p.left).toBe(16)
    expect(p.left + 240).toBeLessThanOrEqual(view.w - 8)
    expect(p.side).toBe('top')
    expect(p.top).toBeGreaterThanOrEqual(8)
  })
  it('flips below when there is no room above, and shifts left when the menu would pass the right edge', () => {
    const p = placePopover({ left: 300, top: 20, right: 360, bottom: 50 }, { w: 240, h: 158 }, view, 'top', 'start')
    expect(p.side).toBe('bottom')
    expect(p.left + 240).toBeLessThanOrEqual(view.w - 8)
    expect(p.left).toBeGreaterThanOrEqual(8)
  })
  it('a 320 px pane: width never exceeds the pane minus the margins', () => {
    for (const left of [0, 40, 120, 250]) {
      const p = placePopover({ left, top: 300, right: left + 60, bottom: 330 }, { w: 400, h: 200 }, { w: 320, h: 600 }, 'top', 'end')
      expect(p.left).toBeGreaterThanOrEqual(8)
      expect(p.left + Math.min(400, 304)).toBeLessThanOrEqual(312)
    }
  })
  it('a tall menu gets a max height inside the space it has and scrolls', () => {
    const p = placePopover({ left: 16, top: 150, right: 76, bottom: 180 }, { w: 240, h: 360 }, { w: 378, h: 400 }, 'top', 'start')
    expect(p.maxHeight).toBeLessThanOrEqual(400 - 8 - 4)
  })
})

// ---- WRK-2 / WRK-3 ---------------------------------------------------------------------------------------------------------------------
import { appStore } from '../state/app'
import { ingestEvents, runsStore } from '../state/runs'
import { HelpersBlocked, blockedHelpers, blockedHelpersText } from './HelpersBlocked'
import { PendingApproval, orderedPending } from './PendingApproval'

describe('WRK-2: waiting questions from several helpers', () => {
  const two = () => {
    resetRunsForTests()
    appStore.set(s => ({ ...s, chatId: 'c1' }))
    const ev = (seq: number, e: Record<string, unknown>) => ({ runId: 'r1', chatId: 'c1', seq, at: seq, ...e })
    ingestEvents([
      ev(1, { type: 'run.state', state: 'running' }),
      ev(2, { type: 'worker.state', workerId: 'w3', label: 'Helper 3', profile: HOME, state: 'awaiting_approval' }),
      ev(3, { type: 'worker.state', workerId: 'w2', label: 'Helper 2', profile: HOME, state: 'awaiting_approval' }),
      ev(4, { type: 'approval.requested', approval: req({ id: 'a3', workerId: 'w3' }) }),
      ev(5, { type: 'approval.requested', approval: req({ id: 'a2', workerId: 'w2' }) }),
    ] as never)
  }
  it('orders them by helper number, shows "1 of 2" with previous / next buttons, and stepping shows the other card', () => {
    two()
    expect(orderedPending(runsStore.get().runs.r1!)).toEqual(['a2', 'a3'])
    render(<PendingApproval chatId="c1" />)
    expect(document.querySelector('[data-approval-id]')!.getAttribute('data-approval-id')).toBe('a2')
    expect(document.querySelector('.ap-approval__queue')!.textContent).toContain('1 of 2')
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(document.querySelector('[data-approval-id]')!.getAttribute('data-approval-id')).toBe('a3')
    expect(document.querySelector('.ap-approval__queue')!.textContent).toContain('2 of 2')
    fireEvent.click(screen.getByRole('button', { name: 'Previous question' }))
    expect(document.querySelector('[data-approval-id]')!.getAttribute('data-approval-id')).toBe('a2')
  })
})

describe('WRK-3: helpers blocked on something only the person decides', () => {
  const step = (seq: number, workerId: string, verdict: string, actionClass: string) => ({ runId: 'r1', chatId: 'c1', seq, at: seq, type: 'step', step: { workerId, tool: 'act', kind: 'click', profile: HOME, actionClass, verdict, summary: 'x', delivery: 'not_sent' } })
  it('says how many helpers need the person to place the order, once, with Review', () => {
    resetRunsForTests()
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'done' }, step(2, 'w1', 'block', 'purchase'), step(3, 'w2', 'block', 'purchase'), step(4, 'w3', 'block', 'purchase'), step(5, 'w1', 'allow', 'click')] as never)
    const run = runsStore.get().runs.r1!
    expect(blockedHelpers(run).workers).toHaveLength(3)
    expect(blockedHelpersText(3, ['purchase'])).toBe('3 helpers need you to place the order themselves.')
    expect(blockedHelpersText(1, ['purchase'])).toBe('1 helper needs you to place the order itself.')
    render(<HelpersBlocked run={run} />)
    expect(screen.getByTestId('helpers-blocked')).toHaveTextContent('3 helpers need you to place the order themselves.')
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument()
  })
  it('says nothing when the main worker or an ordinary rule blocked it', () => {
    resetRunsForTests()
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'done' }, step(2, 'root', 'block', 'purchase'), step(3, 'w1', 'block', 'click')] as never)
    const r = render(<HelpersBlocked run={runsStore.get().runs.r1!} />)
    expect(r.container).toBeEmptyDOMElement()
  })
})
