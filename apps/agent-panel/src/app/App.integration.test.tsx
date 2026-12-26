// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// End to end against the scripted backend: streaming chat, permission card, approval, receipt, Stop, queue, Esc.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { App } from './App'

let bridge: MockBridge
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

async function freshApp() {
  // End runs left over from the previous test (the panel follows a run that starts elsewhere while it is idle).
  await bridge.invoke('acira-agent:stopAll')
  await new Promise(r => setTimeout(r, 60))
  resetRunsForTests()
  bridge.calls.length = 0
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } }))
  const utils = render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return utils
}

async function send(text: string) {
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}

const called = (name: string) => bridge.calls.filter(c => c.channel === `acira-agent:${name}`)
/** The thread's one stopped line, found by its test id. StoppedLine (run/RunBlock.tsx) words it by how far the run got: with steps "Stopped · <what was sent>" (here: nothing was submitted); with none,
 *  "Stopped. It had opened N tab(s)." (a tab is not a step) or "Stopped before it did anything." (RA-4, pinned by run/hostedProgress.test.tsx). Which of them reads depends on whether the stop lands before the run's first step. */
const STOPPED_LINE = /^(Nothing was submitted|Stopped( · nothing was submitted|\. It had opened \d+ tabs?\.| before it did anything\.))/
async function stoppedLine(timeout: number) {
  const line = await screen.findByTestId('stopped-line', {}, { timeout })
  await waitFor(() => expect(line.textContent).toMatch(STOPPED_LINE), { timeout })
  return line
}

describe('panel against the scripted backend', () => {
  it('runs a read-only task: streams the answer, shows the work log and the control receipt', async () => {
    await freshApp()
    await send('Compare prices for running shoes')
    expect(called('send')[0]!.payload).toMatchObject({ text: 'Compare prices for running shoes', posture: 'ask_first', providerId: 'p1' })
    await screen.findByText(/Cheapest is/, {}, { timeout: 8000 })
    await screen.findByTestId('receipt', {}, { timeout: 8000 })
    fireEvent.click(screen.getByRole('button', { name: /steps?, \d+ (second|minute)s?$/ })) // what there is to say about the work is inside its one line
    expect(await screen.findByTestId('receipt-facts')).toHaveTextContent('nothing sent without your OK')
    expect(screen.getByRole('button', { name: /steps?, \d+ (second|minute)s?$/ })).toBeInTheDocument()
  }, 15000)

  it('order task: nothing runs before Run, then an approval pins above the composer and resolves to a record', async () => {
    await freshApp()
    await send('Order my usual coffee from bluebottle')
    expect(await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })).toBeInTheDocument()
    // Rules are shown, the run waits: no steps, no approval yet.
    expect(screen.queryByRole('alertdialog')).toBeNull()
    // 90 §4: the rules card itself asks (its Run is the only primary); no dock line restates it
    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    const card = await screen.findByRole('alertdialog', {}, { timeout: 8000 })
    expect(within(card).getByText(/^Pay /)).toBeInTheDocument() // 21 Dec 2026: a paying question says "Pay <shop>?"
    expect(within(card).getByText('Click “Place order”')).toBeInTheDocument()
    // RULED 15 Dec 2026 (DSNB8 B1): the clock's digits are the panel's digit roll, so the header is no longer one text node; the same words are found by the toggle's accessible name (same assertion, same wording)
    expect(screen.getByRole('button', { name: /Waiting for you · \d+ steps?/ })).toBeInTheDocument() // U2-15: the header says it once; the row under it is what is asked (the approval card says the rest)
    // 98 §C.9 i: the card takes the composer's place: one surface, the card first, then the "Tell Claude what to do instead" field
    const slot = card.closest('[data-testid="approval-slot"]') as HTMLElement
    expect(slot).not.toBeNull()
    const reply = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    expect(slot).toContainElement(reply)
    expect(card.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(reply.placeholder).toBe('Or tell me what to change') // 21 Dec 2026: under a paying question the field says it this way (it still goes with Not now as the note)
    expect(document.querySelector('[data-coach="approval-card"]')).toBeNull() // 98 D20: no coach paragraph
    // Esc is still Stop (never Deny) and the composer's Stop stays (Stop ≠ Deny)
    expect(within(slot).getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    await act(async () => { await new Promise(r => setTimeout(r, 400)) }) // inert window
    await act(async () => { fireEvent.click(card.querySelector('button[data-choice="allow_once"]')!) })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 5000 })
    expect(called('approval.answer')[0]!.payload).toMatchObject({ choice: 'allow_once', via: 'panel' })
    expect(await screen.findByText(/Your order for the usual coffee is placed/, {}, { timeout: 8000 })).toBeInTheDocument()
    // The finished run folds its work log; the answered record is inside it, in place.
    fireEvent.click(await screen.findByRole('button', { name: /steps?, \d+ (second|minute)s?$/ }))
    expect(await screen.findByText(/allowed once/)).toBeInTheDocument()
    expect(document.querySelector('.ap-step[data-tone="blocked"]')?.textContent).toContain('Rule: Passwords and card numbers')
  }, 30000)

  it('Esc twice while a card asks never stops the task and never approves (build 36: Esc leaves the card; Stop is its own key)', async () => {
    await freshApp()
    await send('Order my usual coffee from bluebottle')
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    await screen.findByRole('alertdialog', {}, { timeout: 8000 })
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
    expect(called('stop')).toHaveLength(0)
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
    expect(called('stop')).toHaveLength(0)
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^Stop/ })[0]!) })
    await waitFor(() => expect(called('stop').length).toBeGreaterThan(0))
    expect(called('approval.answer')).toHaveLength(0)
    expect(await stoppedLine(5000)).toBeInTheDocument() // 90 §9 / THR-6: the ledger's line in the thread (once), no dock line
    expect(screen.queryByRole('alertdialog')).toBeNull()
  }, 30000)

  it('the Stop button ends a running task within a second and the composer is usable again', async () => {
    await freshApp()
    await send('Compare prices for running shoes')
    const stop = (await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 5000 }))[0]!
    const t0 = Date.now()
    await act(async () => { fireEvent.click(stop) })
    expect(await stoppedLine(3000)).toBeInTheDocument()
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(screen.getByLabelText('Message to Acira')).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled() // empty draft
  }, 20000)

  it('98 D19/D21/D22/D28: while Acira works there is no run bar and no state words in the head; the split head has no title', async () => {
    await freshApp()
    // the side head names a new chat "New chat" (never "Acira")
    expect(document.querySelector('.ap-head__name')).toHaveTextContent('New chat')
    await send('Compare prices for running shoes')
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 5000 })
    await screen.findByTestId('live-meta', {}, { timeout: 5000 })
    expect(document.querySelector('.ap-runbar')).toBeNull()
    expect(document.querySelector('.ap-header__state')).toBeNull()
    const head = document.querySelector('.ap-header')!
    // (the chat's own name is the person's words, so it may contain any word: only the controls are checked)
    expect([...head.children].filter(el => !el.classList.contains('ap-sr-only') && !el.matches('.ap-chip-wrap, .ap-head__name')).map(el => el.textContent).join(' ')).not.toMatch(/running|need/)
    // the chat page beside its site (split): the browser's ribbon names the chat, the row is controls only
    act(() => { appStore.set(s => ({ ...s, surface: 'page', split: true })) })
    expect(document.querySelector('.ap-pagehead__title')).toBeNull()
    expect(screen.getByRole('button', { name: 'Hide the page' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Your chats' })).toBeInTheDocument() // New chat is the first thing in it
    act(() => { appStore.set(s => ({ ...s, surface: 'side', split: false })) })
  }, 20000)

  it('typing while a run is active queues the message instead of starting another run', async () => {
    await freshApp()
    await send('Compare prices for running shoes')
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 5000 })
    const box = screen.getByLabelText('Message to Acira')
    fireEvent.change(box, { target: { value: 'also check store C' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    // R101 E6: it waits in the tray above the composer (nothing has left the panel) until Send now, Edit or Remove, or until the task finishes
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    expect(within(tray).getByText('also check store C')).toBeInTheDocument()
    const sentText = () => called('send').filter(c => (c.payload as { text?: string }).text === 'also check store C')
    expect(sentText()).toHaveLength(0) // nothing has left the panel
    fireEvent.click(within(tray).getByRole('button', { name: 'Send now' }))
    // handed over while the task runs it is read before the next step (queued); if the fast mock run has already finished, it goes out as the next message
    await waitFor(() => expect(sentText()).toHaveLength(1))
  }, 20000)

  it('cross-profile: the account-access card pins above the composer, then the step carries the other account badge', async () => {
    await freshApp()
    await send('Check my work account for the invoice')
    await waitFor(() => expect(Object.values(runsStore.get().runs).some(r => !!r.pendingGrant)).toBe(true), { timeout: 5000 })
    expect(document.querySelector('.ap-pinned')).not.toBeNull()
    const requestId = Object.values(runsStore.get().runs).find(r => r.pendingGrant)!.pendingGrant!.request.requestId
    await act(async () => { await bridge.invoke('acira-agent:grants.answer', { requestId, allow: true }) })
    await waitFor(() => expect(Object.values(runsStore.get().runs).some(r => !!r.pendingGrant)).toBe(false), { timeout: 3000 })
    await screen.findByTestId('receipt', {}, { timeout: 10000 })
    fireEvent.click(await screen.findByRole('button', { name: /steps?, \d+ (second|minute)s?$/ }))
    expect(document.querySelector('.ap-step [data-profile="p-work"]')).not.toBeNull()
    expect(screen.getByTestId('receipt-facts')).toHaveTextContent('used Work (B)')
  }, 30000)

  it('first run: with no model the Connect entry replaces the idle screen and there is no composer', async () => {
    const b = createMockBridge({ speed: 25, providers: [] })
    window.aciraAgent = b
    setIpcForTests(undefined)
    resetRunsForTests()
    appStore.set(s => ({ ...s, chatId: newChatId(), providers: [], providersLoaded: false, view: 'chat' }))
    render(<App />)
    expect(await screen.findByText('Connect your AI to start')).toBeInTheDocument()
    expect(screen.queryByLabelText('Message to Acira')).toBeNull() // R101 D2: no AI, no composer: one calm entry with one Connect button
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument()
    window.aciraAgent = bridge
    setIpcForTests(undefined)
  }, 15000)

  it('REP-7: beside a site, Watch replay takes the chat to a tab and says so, with a way back to the page; going back closes the replay first', async () => {
    await freshApp()
    expect(appStore.get().surface).toBe('side')
    await act(async () => { appStore.set(s => ({ ...s, replayRunId: 'run-rep7' })) })
    await waitFor(() => expect(called('shell.expand').some(c => c.payload === true)).toBe(true))
    expect(await screen.findByTestId('replay-moved')).toHaveTextContent('Opened in a new tab.')
    bridge.calls.length = 0
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to the page you were on' })) })
    expect(appStore.get().replayRunId).toBeUndefined()
    expect(called('shell.expand').some(c => c.payload === false)).toBe(true)
    expect(screen.queryByTestId('replay-moved')).toBeNull()
  })
})

describe('R101 RA-3: the toolbar button on a panel that holds nothing yet', () => {
  it('lands ON the chat that needs the person (with its card), not on a fresh conversation that lists it as a row to click', async () => {
    await freshApp()
    // another chat waits on the person
    appStore.set(s => ({ ...s, chats: [{ id: 'wait-1', title: 'Compare two laptops', needsYou: true, state: 'awaiting_approval', updatedAt: Date.now() } as never, ...s.chats] }))
    const before = appStore.get().chatId
    await act(async () => { bridge.emitShell({ type: 'new-chat' }) })
    await waitFor(() => expect(appStore.get().chatId).toBe('wait-1'))
    expect(appStore.get().chatId).not.toBe(before)
    // the "new chat" doors (force) still start a fresh conversation
    await act(async () => { bridge.emitShell({ type: 'new-chat', force: true }) })
    await waitFor(() => expect(appStore.get().chatId).not.toBe('wait-1'))
  })
})

describe('FIX4: an open panel on "new chat" is never an empty chat over a running task', () => {
  const runEvent = (runId: string, chatId: string, state: string, seq = 1) => ({ runId, chatId, seq, at: 1000 + seq, type: 'run.state', state }) as never
  it('c11: new-chat on a panel that holds nothing lands on the chat whose task is running (its run, not a fresh chat); the browser\'s New chat door still gives an empty one', async () => {
    await freshApp()
    ingestEvents([runEvent('r-tabs', 'tabs-task', 'running')])
    const before = appStore.get().chatId
    await act(async () => { bridge.emitShell({ type: 'new-chat' }) })
    await waitFor(() => expect(appStore.get().chatId).toBe('tabs-task'))
    expect(appStore.get().chatId).not.toBe(before)
    await act(async () => { bridge.emitShell({ type: 'new-chat', force: true }) })
    await waitFor(() => expect(appStore.get().chatId).not.toBe('tabs-task'))
  })
  it('the person typing in an empty chat is not moved (a draft is left alone)', async () => {
    await freshApp()
    ingestEvents([runEvent('r-tabs', 'tabs-task', 'running')])
    const mine = appStore.get().chatId
    appStore.set(s => ({ ...s, prefs: { ...s.prefs, [mine]: { ...defaultPrefs(), draft: 'half a question' } } }))
    await act(async () => { bridge.emitShell({ type: 'new-chat' }) })
    expect(appStore.get().chatId).toBe(mine)
  })
})
