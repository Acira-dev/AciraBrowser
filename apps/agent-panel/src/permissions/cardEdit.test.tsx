// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL1 (the real-AI tester, live61: the person edited the task on the plan card to "Say ZEBRA7 and tell me the heading of example.org", pressed Run, and the ORIGINAL message ran: only the chat's title took the edit; and the
// field cut the words at 120 characters without saying so): what the card shows is what runs. The edited words are the task. The sites and rules on the card were proposed for the OLD words, so a save that changes them ends
// THIS proposal (Stop: nothing has run) and sends the words as a NEW message of the chat through its normal send path, which raises a fresh card with sites and rules for them. From the save on the old card cannot be run,
// edited or left again. An unchanged save, an emptied field and Esc change nothing; "Not now" still stops at once.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { editCarryOf, registerEditedSender, rememberRide } from '../chat/useAgentChat'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { PermissionCard } from './PermissionCard'
import { openChange } from './testMay'

const mk = (over: Partial<Card> = {}): Card => ({ cardId: 'k1_1', runId: 'r1', revision: 1, sites: ['https://example.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: [], ...over } as unknown as Card)
const OLD = 'Tell me the heading of example.com'
let invoke: ReturnType<typeof vi.fn>
let sent: ReturnType<typeof vi.fn>
let off: () => void
let order: string[]
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  resetRunsForTests()
  order = []
  invoke = vi.fn(async (name: string) => { order.push(name); return undefined })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
  sent = vi.fn(async (text: string) => { order.push(`sent:${text.length}`) })
  off = registerEditedSender('c1', sent)
  appStore.set(s => ({ ...s, chatId: 'c1', chats: [{ id: 'c1', title: OLD, updatedAt: 1, state: 'idle' } as never] }))
})
afterEach(() => { off(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const calls = (name: string) => invoke.mock.calls.filter(c => c[0] === name)
const pencil = () => document.querySelector('.au-plan__step') as HTMLElement
const field = () => screen.getByRole('textbox') as HTMLTextAreaElement
const runBtn = () => screen.getByRole('button', { name: /^Run/ })
const notNow = () => screen.getByRole('button', { name: 'Not now' })
const open = () => { fireEvent.click(pencil()); return field() }
/** Types `value` into the open field and presses Enter. */
const save = (value: string) => { const f = field(); fireEvent.change(f, { target: { value } }); fireEvent.keyDown(f, { key: 'Enter' }) }

describe('PENCIL1: the edited words are the task', () => {
  it('a changed save stops the proposal FIRST, then sends the words as a new message (nothing is applied, the chat is named by them)', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    open(); save('Say ZEBRA7 and tell me the heading of example.org')
    await waitFor(() => expect(sent).toHaveBeenCalledWith('Say ZEBRA7 and tell me the heading of example.org', 'r1', expect.any(Function))) // …and says WHICH proposal it ends (its turn is drawn as one quiet line)
    expect(order).toEqual(['stop', 'chats.rename', 'sent:49']) // the old run ends before anything new starts
    expect(calls('stop')[0]![1]).toMatchObject({ chatId: 'c1' })
    expect(calls('chats.rename')[0]![1]).toEqual({ chatId: 'c1', title: 'Say ZEBRA7 and tell me the heading of example.org' })
    expect(calls('card.apply')).toHaveLength(0)
    expect(calls('card.edit')).toHaveLength(0)
  })

  it('the field opens with the person\'s WHOLE message (not the chat\'s cut title) and nothing limits its length: 1,000 characters arrive whole', async () => {
    const long = `Tell me the heading of example.com and then ${'read the next paragraph and tell me about it. '.repeat(30)}`.trim()
    expect(long.length).toBeGreaterThan(1000)
    render(<PermissionCard card={mk()} chatId="c1" task={long} interactive />)
    openChange()
    const f = open()
    expect(f.value).toBe(long) // the full words, not the title
    expect(f.hasAttribute('maxlength')).toBe(false)
    const edited = `Say ZEBRA7. ${'x'.repeat(1000)}`
    save(edited)
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
    expect(sent.mock.calls[0]![0]).toBe(edited)
    expect((sent.mock.calls[0]![0] as string).length).toBe(1012)
  })

  it('from the save on the old card cannot be run, edited or left: pointer, Enter on Run, a second save, Not now, the pencil', async () => {
    const { container } = render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const run = runBtn(), nn = notNow()
    open(); save('A different task on example.org')
    expect(container.querySelector('.au-plan[data-leaving]')).not.toBeNull() // hidden at once, in the save itself
    expect(run.hasAttribute('disabled') || container.querySelector('.au-plan')?.hasAttribute('data-leaving')).toBe(true)
    run.click(); fireEvent.click(run); fireEvent.keyDown(run, { key: 'Enter' }); fireEvent.keyUp(run, { key: 'Enter' })
    nn.click(); fireEvent.click(nn)
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
    expect(calls('card.apply')).toHaveLength(0)
    expect(calls('stop')).toHaveLength(1) // the one Stop of the edit; Not now added none
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it('a newer revision of the proposal that arrives after the save is not a card to run (the card stays gone, nothing is applied)', async () => {
    const { rerender, container } = render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    open(); save('A different task on example.org')
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
    // the model's own check of the sites lands a second revision (a new card id) of the SAME run while its Stop is settling
    rerender(<PermissionCard card={mk({ cardId: 'k1_2', revision: 2, sites: ['https://example.com', 'https://example.org'] })} chatId="c1" task={OLD} interactive />)
    openChange()
    expect(container.querySelector('.au-plan[data-leaving]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /^Run/ })?.hasAttribute('disabled') ?? true).toBe(true)
    act(() => { screen.queryByRole('button', { name: /^Run/ })?.click() })
    expect(calls('card.apply')).toHaveLength(0)
    expect(container.querySelector('.au-plan__step')).toBeNull()
  })

  it('an unchanged save (also with other spacing), an emptied field and Esc do nothing', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    open(); fireEvent.keyDown(field(), { key: 'Enter' }) // the words as they were
    open(); save(`  ${OLD.replace(' ', '   ')} `) // the same words, other spacing
    open(); save('   ')
    const f = open(); fireEvent.change(f, { target: { value: 'something else' } }); fireEvent.keyDown(f, { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(order).toEqual([])
    expect(sent).not.toHaveBeenCalled()
    expect(runBtn().hasAttribute('disabled')).toBe(false) // the card is as it was
  })

  it('Esc is not a save even when the removed field blurs (Chrome fires blur when a focused field is removed)', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = open(); fireEvent.change(f, { target: { value: 'something else' } })
    fireEvent.keyDown(f, { key: 'Escape' })
    fireEvent.blur(f)
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(order).toEqual([])
  })

  it('Enter while an input method is composing (a candidate being confirmed) is not a save', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = open(); fireEvent.change(f, { target: { value: 'something else' } })
    fireEvent.keyDown(f, { key: 'Enter', isComposing: true })
    expect(screen.getByRole('textbox')).toBe(f)
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(order).toEqual([])
  })

  // PENCIL2 (SEC-R108, was: clicking away saved the change): leaving the field sends NOTHING. A click on Stop, the composer or the page must never start a task; only Enter in the field, or Run with changed words, sends them.
  it('clicking away from the field sends nothing: the field stays open with the words', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = open(); fireEvent.change(f, { target: { value: 'Say ZEBRA7 and tell me the heading of example.org' } })
    fireEvent.blur(f)
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(sent).not.toHaveBeenCalled()
    expect(order).toEqual([])
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Say ZEBRA7 and tell me the heading of example.org')
  })

  it('"Not now" still wins: pressed while the field has a change, it only stops (the edit is dropped, nothing is sent)', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = open(); fireEvent.change(f, { target: { value: 'Say ZEBRA7 and tell me the heading of example.org' } })
    const nn = notNow()
    fireEvent.blur(f, { relatedTarget: nn }) // the press on Not now takes the focus from the field first
    fireEvent.click(nn)
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(order).toEqual(['stop'])
    expect(sent).not.toHaveBeenCalled()
    expect(calls('chats.rename')).toHaveLength(0)
  })

  // PENCIL2 (was: the first press wins, Run before the save ran the OLD words): the words in an open field are the task. A press on Run while they are open is the save (what a click away from the field does first, in the browser):
  // the words go as the new task, the old words never run, and the Enter that comes in the same tick changes nothing more.
  it('Run while the field holds changed words: the words are the task (sent once), the old task is not started', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = open(); fireEvent.change(f, { target: { value: 'something else entirely' } })
    const run = runBtn()
    act(() => { run.click(); fireEvent.keyDown(f, { key: 'Enter' }) })
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(calls('card.apply')).toHaveLength(0)
    expect(calls('stop')).toHaveLength(1)
    expect(sent).toHaveBeenCalledTimes(1)
    expect(sent).toHaveBeenCalledWith('something else entirely', 'r1', expect.any(Function))
  })

  it('Run while the field is open with the words unchanged: the field closes and the card is applied once', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    open()
    act(() => { runBtn().click() })
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(calls('card.apply')).toHaveLength(1)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(sent).not.toHaveBeenCalled()
  })

  it('an edit in progress is not overwritten when the same card is handed in again (a refresh)', () => {
    const first = mk()
    const { rerender } = render(<PermissionCard card={first} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = open(); fireEvent.change(f, { target: { value: 'half of a new sentence' } })
    rerender(<PermissionCard card={{ ...first }} chatId="c1" task={OLD} interactive />) // a new object for the same card (an event)
    openChange()
    rerender(<PermissionCard card={mk({ revision: 1, hiddenDefaults: 5 })} chatId="c1" task={OLD} interactive />)
    openChange()
    expect(screen.getByRole('textbox')).toBe(f)
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('half of a new sentence')
  })

  it('the Stop did not end the run (it is still waiting on the card): the card is back with the person\'s words, nothing was sent', async () => {
    vi.useFakeTimers()
    try {
      // the chat has a run that stays in 'awaiting_rules' whatever is asked of it
      ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1000, type: 'run.state', state: 'awaiting_rules' } as never])
      render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
      openChange()
      open(); save('Say ZEBRA7 and tell me the heading of example.org')
      await act(async () => { await vi.advanceTimersByTimeAsync(6500) })
      expect(sent).not.toHaveBeenCalled()
      expect(calls('chats.rename')).toHaveLength(0)
      expect(screen.getByRole('alert').textContent).toMatch(/could not start/i)
      expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Say ZEBRA7 and tell me the heading of example.org') // the words are not lost
      expect(runBtn().hasAttribute('disabled')).toBe(false) // and the card is usable again
    } finally { vi.useRealTimers() }
  })

  it('no chat on screen to send through: nothing is stopped', async () => {
    off() // the chat's own submit is not there
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    open(); save('Say ZEBRA7 and tell me the heading of example.org')
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(calls('stop')).toHaveLength(0)
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})

describe('an answer to an edit of an earlier card never replaces the card in view', () => {
  const withSite = (id: string, revision: number, sites: string[]): Card => mk({ cardId: id, revision, sites, proposedSites: sites.slice(1) } as never)
  it('late answer for card A after card B is shown: B stays, and B\'s Run works', async () => {
    let answer!: (c: Card) => void
    invoke = vi.fn(async (name: string) => (name === 'card.edit' ? new Promise<Card>(r => { answer = r }) : undefined))
    setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
    const A = withSite('k1_1', 1, ['https://example.com', 'https://shop.example'])
    const { rerender } = render(<PermissionCard card={A} chatId="c1" task={OLD} interactive />)
    openChange()
    // the person removes the assistant's site: an edit of card A is on its way
    fireEvent.click(screen.getByRole('button', { name: /shop\.example/i }))
    await waitFor(() => expect(invoke.mock.calls.some(c => c[0] === 'card.edit')).toBe(true))
    // the core's newest card (B) arrives by its event before the answer does
    const B = withSite('k1_3', 3, ['https://example.com'])
    rerender(<PermissionCard card={B} chatId="c1" task={OLD} interactive />)
    openChange()
    expect(document.querySelector('.au-plan')?.getAttribute('data-card-id')).toBe('k1_3')
    await act(async () => { answer(withSite('k1_2', 2, ['https://example.com'])) }) // the late answer for A
    expect(document.querySelector('.au-plan')?.getAttribute('data-card-id')).toBe('k1_3')
    expect(document.querySelector('.au-plan')?.getAttribute('data-revision')).toBe('3')
    await act(async () => { fireEvent.click(runBtn()) })
    const applies = invoke.mock.calls.filter(c => c[0] === 'card.apply')
    expect(applies).toHaveLength(1)
    expect(applies[0]![1]).toMatchObject({ cardId: 'k1_3' })
  })

  it('a late REFUSAL for card A ("no longer open") is not said over card B', async () => {
    let refuse!: (e: Error) => void
    invoke = vi.fn(async (name: string) => (name === 'card.edit' ? new Promise<Card>((_, r) => { refuse = r }) : undefined))
    setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
    const A = withSite('k1_1', 1, ['https://example.com', 'https://shop.example'])
    const { rerender } = render(<PermissionCard card={A} chatId="c1" task={OLD} interactive />)
    openChange()
    fireEvent.click(screen.getByRole('button', { name: /shop\.example/i }))
    await waitFor(() => expect(invoke.mock.calls.some(c => c[0] === 'card.edit')).toBe(true))
    rerender(<PermissionCard card={withSite('k1_3', 3, ['https://example.com'])} chatId="c1" task={OLD} interactive />)
    openChange()
    await act(async () => { refuse(new Error('not_found: That card is no longer open.')) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('the answer arrives while the card is still the one in view: it is shown (the normal case)', async () => {
    invoke = vi.fn(async (name: string) => (name === 'card.edit' ? withSite('k1_2', 2, ['https://example.com']) : undefined))
    setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
    render(<PermissionCard card={withSite('k1_1', 1, ['https://example.com', 'https://shop.example'])} chatId="c1" task={OLD} interactive />)
    openChange()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /shop\.example/i })) })
    await waitFor(() => expect(document.querySelector('.au-plan')?.getAttribute('data-card-id')).toBe('k1_2'))
  })
})

// PENCIL1: what belonged to the ORIGINAL message goes along with the edited words; what cannot, is said BEFORE the save
describe('what the edited task takes along from the original message', () => {
  const b64 = (s: string) => btoa(s)
  const user = (parts: unknown[], metadata?: unknown) => ({ id: 'u1', role: 'user', parts, ...(metadata ? { metadata } : {}) }) as never
  const text = (t: string) => ({ type: 'text', text: t })
  const stored = (name: string, body: string) => ({ type: 'file', mediaType: 'text/csv', filename: name, url: `data:text/csv;base64,${b64(body)}` })
  const dropped = (name: string) => ({ type: 'file', mediaType: 'image/png', filename: name, url: '', providerMetadata: { acira: { size: 9_000_000, stored: false } } })

  it('its files and the text it selected on the page (as the core keeps them on the message) come along; nothing is lost', () => {
    const c = editCarryOf('cx', user([stored('a.csv', 'a,b\n'), text(OLD)], { selection: { preview: 'The quick', chars: 19, url: 'https://news.example/s', text: 'The quick brown fox' } }))
    expect(c.files.map(f => f.filename)).toEqual(['a.csv'])
    expect(c.selection).toEqual({ text: 'The quick brown fox', tabId: null, url: 'https://news.example/s' })
    expect(c.lost).toBe(false)
  })

  it('the chosen skill and the selection as the panel sent them are remembered for the message they went with, and only for it', () => {
    // every send records what rode with it (the composer clears it at the send)
    rememberRide('cx', OLD, { skillId: 'sk1', selection: { text: 'picked', tabId: 't1', url: 'https://news.example/s' } })
    const same = editCarryOf('cx', user([text(OLD)]))
    expect(same.skillId).toBe('sk1')
    expect(same.selection).toEqual({ text: 'picked', tabId: 't1', url: 'https://news.example/s' })
    const other = editCarryOf('cx', user([text('another message')]))
    expect(other.skillId).toBeUndefined()
    expect(other.selection).toBeUndefined()
  })

  it('a file the core did not keep (too big to store) or a selection whose text is no longer known cannot come along: lost', () => {
    expect(editCarryOf('cy', user([dropped('big.png'), stored('a.csv', 'x'), text(OLD)])).lost).toBe(true)
    expect(editCarryOf('cy', user([dropped('big.png'), stored('a.csv', 'x'), text(OLD)])).files.map(f => f.filename)).toEqual(['a.csv'])
    expect(editCarryOf('cy', user([text(OLD)], { selection: { preview: 'x', chars: 1 } })).lost).toBe(true)
    expect(editCarryOf('cy', user([text(OLD)])).lost).toBe(false)
    expect(editCarryOf('cy', undefined).lost).toBe(false)
  })

  it('the pencil says so BEFORE the save when something cannot come along, and says nothing when all of it can', () => {
    off()
    off = registerEditedSender('c1', sent, () => user([dropped('big.png'), text(OLD)]))
    const first = render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    expect(screen.queryByTestId('card-edit-lost')).toBeNull() // not until the pencil is pressed
    open()
    expect(screen.getByTestId('card-edit-lost')).toHaveTextContent('cannot be sent again')
    first.unmount()
    off()
    off = registerEditedSender('c1', sent, () => user([stored('a.csv', 'x'), text(OLD)]))
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    open()
    expect(screen.queryByTestId('card-edit-lost')).toBeNull()
  })
})
