// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-6 (N3, spec 105 §4.3): forking a chat. The panel asks the core for `chats.fork` (the whole chat from a menu, up to one answer from its More menu), gives the fork the
// parent's model and posture (nothing else of its composer), opens it through the "new chat tab" door, and says it is a fork: a glyph in the chats lists, a quiet line at the top
// of the thread that links back. A deleted parent leaves a plain line. Nothing here sends a message or starts a run.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { buildTurns, Messages } from '../chat/Messages'
import { setIpcForTests } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { normalizeChat } from '../ipc/normalize'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore, defaultPrefs } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ChatsButton } from './ChatsPopover'
import { forkChat, forkPrefsOf } from './fork'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const receipt = (): Receipt => ({ durationMs: 43_000, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 })
const base = { runId: 'r1', chatId: 'c1' }
const doneRun = (): RunEvent[] => [
  { ...base, seq: 1, at: 1000, type: 'run.state', state: 'running' },
  { ...base, seq: 2, at: 2000, type: 'receipt', receipt: receipt() },
  { ...base, seq: 3, at: 3000, type: 'run.state', state: 'done' },
] as RunEvent[]

const PARENT: ChatSummary = { id: 'c1', title: 'Compare flights', updatedAt: 50, state: 'done', runId: 'r1' }
const FORK: ChatSummary = { id: 'c-fork', title: 'Compare flights', updatedAt: 60, state: 'idle', forkOf: 'c1', forkOfTitle: 'Compare flights', forkedAt: 60 }

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, chats: [PARENT, FORK], chatId: 'c1', prefs: {}, toast: undefined })) })
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

function ipcWith(handlers: Record<string, (payload?: unknown) => unknown> = {}) {
  const invoke = vi.fn(async (name: string, payload?: unknown) => {
    if (handlers[name]) return handlers[name]!(payload)
    if (name === 'chats.fork') return { chatId: 'c-new' }
    if (name === 'chats.list') return appStore.get().chats // what the core would say: the chats the test set up
    if (name === 'shell.expand') return { ok: true }
    return undefined
  })
  setIpcForTests({ invoke: invoke as never })
  return invoke
}

describe('the chat list the core sends', () => {
  it('keeps who a fork came from, and nothing else of the kind', () => {
    expect(normalizeChat({ id: 'f', title: 'T', updatedAt: 1, forkOf: 'p', forkOfTitle: 'Parent', forkedAt: 9 })).toMatchObject({ forkOf: 'p', forkOfTitle: 'Parent', forkedAt: 9 })
    for (const bad of [7, '', null, {}, 'x'.repeat(201)]) expect(normalizeChat({ id: 'f', title: 'T', forkOf: bad })).not.toHaveProperty('forkOf')
    expect(normalizeChat({ id: 'f', title: 'T' })).not.toHaveProperty('forkOf')
  })
})

describe('forkChat', () => {
  it('asks the core for the fork, gives it the parent\'s model and posture only, and opens it as its own chat tab', async () => {
    const invoke = ipcWith()
    appStore.set(s => ({ ...s, prefs: { c1: { ...defaultPrefs(), posture: 'skip_confirmations', providerId: 'prov-1', modelId: 'm-1', draft: 'half a thought', queued: [{ id: 'q', text: 'later' }], contextDismissed: true } } }))
    expect(await forkChat('c1', 'a1')).toBe('c-new')
    expect(invoke).toHaveBeenCalledWith('chats.fork', { chatId: 'c1', uptoMessageId: 'a1' })
    expect(invoke).toHaveBeenCalledWith('shell.expand', { openChat: 'c-new', newTab: true })
    const mine = appStore.get().prefs['c-new']!
    expect(mine).toMatchObject({ posture: 'skip_confirmations', providerId: 'prov-1', modelId: 'm-1', draft: '', queued: [], attachments: [], files: [] })
    expect(mine.selection).toBeUndefined()
    expect(mine.tag).toBeUndefined()
    // the list was read again before the tab was asked for, so the fork says whose it is the moment it shows
    const order = invoke.mock.calls.map(c => c[0])
    expect(order.indexOf('chats.list')).toBeGreaterThan(order.indexOf('chats.fork'))
    expect(order.indexOf('shell.expand')).toBeGreaterThan(order.indexOf('chats.list'))
    expect(appStore.get().chatId).toBe('c1') // this view stays on the parent: the fork has its own tab
  })

  it('the whole chat: no message id is sent', async () => {
    const invoke = ipcWith()
    await forkChat('c1')
    expect(invoke).toHaveBeenCalledWith('chats.fork', { chatId: 'c1' })
  })

  it('no tab could be made: the fork opens in this view instead', async () => {
    ipcWith({ 'shell.expand': () => ({ ok: false }) })
    await forkChat('c1')
    expect(appStore.get().chatId).toBe('c-new')
  })

  it('the core refuses: the person is told, the chat is unchanged, no tab is asked for', async () => {
    const invoke = ipcWith({ 'chats.fork': () => { throw new Error('read_only: imported') } })
    expect(await forkChat('c1')).toBeUndefined()
    expect(appStore.get().toast?.text).toMatch(/Could not fork this chat/)
    expect(invoke.mock.calls.some(c => c[0] === 'shell.expand')).toBe(false)
    expect(appStore.get().chatId).toBe('c1')
  })

  it('a second press while the first is still being made does not make a second fork', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>(r => { release = r })
    const invoke = ipcWith({ 'chats.fork': () => gate.then(() => ({ chatId: 'c-new' })) })
    const first = forkChat('c1', 'a1')
    const second = await forkChat('c1', 'a1')
    release()
    await first
    expect(second).toBeUndefined()
    expect(invoke.mock.calls.filter(c => c[0] === 'chats.fork')).toHaveLength(1)
  })

  it('forkPrefsOf: an unset model stays unset (the fork follows the default model like any new chat)', () => {
    expect(forkPrefsOf('nothing-saved-here')).toEqual({ posture: 'ask_first' })
  })
})

describe('the chats list', () => {
  const open = async () => { fireEvent.click(screen.getByRole('button', { name: /Your chats/ })) }

  it('a fork has the 12px fork glyph before its end note, "Continued from <title>" on hover; the original has none', async () => {
    ipcWith()
    render(<ChatsButton />)
    await open()
    const marks = screen.getAllByRole('img', { name: 'Continued from Compare flights' })
    expect(marks).toHaveLength(1)
    expect(marks[0]).toHaveAttribute('title', 'Continued from Compare flights')
    expect(marks[0]!.closest('.ap-chatrow__note')).not.toBeNull()
    expect(marks[0]!.querySelector('svg')).toHaveAttribute('width', '12')
    const rows = document.querySelectorAll('.ap-chatrow')
    expect(rows).toHaveLength(2)
    expect([...rows].filter(r => r.querySelector('.ap-chatrow__fork'))).toHaveLength(1)
  })

  it('the mark names the parent by its current title, and by the title it had when the parent is gone', async () => {
    ipcWith()
    appStore.set(s => ({ ...s, chats: [{ ...PARENT, title: 'Cheaper flights' }, FORK] }))
    render(<ChatsButton />)
    await open()
    expect(screen.getByRole('img', { name: 'Continued from Cheaper flights' })).toBeInTheDocument()
    appStore.set(s => ({ ...s, chats: [FORK] }))
    await waitFor(() => expect(screen.getByRole('img', { name: 'Continued from Compare flights' })).toBeInTheDocument())
  })

  it('a row\'s menu has Continue in a new chat: it forks that chat and closes the list', async () => {
    const invoke = ipcWith()
    render(<ChatsButton />)
    await open()
    fireEvent.click(screen.getAllByRole('button', { name: /^More for / })[0]!)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^Continue .* in a new chat/ })) })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('chats.fork', expect.objectContaining({ chatId: expect.stringMatching(/^c/) })))
  })
})

describe('the forked thread', () => {
  const thread = [msg('u1', 'user', 'Find me a flight'), msg('a1', 'assistant', 'The TAP flight at 89 euros.'), msg('u2', 'user', 'Book it'), msg('a2', 'assistant', 'Needs your OK to pay.')]

  it('starts with "Forked from <title>" that opens the chat it came from', () => {
    ipcWith()
    appStore.set(s => ({ ...s, chatId: 'c-fork' }))
    render(<Messages chatId="c-fork" messages={thread} streaming={false} onRunAgain={() => undefined} />)
    const line = screen.getByTestId('forked-from')
    expect(line).toHaveTextContent('Forked from Compare flights')
    expect(line.parentElement!.firstElementChild).toBe(line) // the first thing in the thread
    fireEvent.click(screen.getByRole('button', { name: 'Compare flights' }))
    expect(appStore.get().chatId).toBe('c1')
  })

  it('a deleted parent leaves a plain line: its title, no link', () => {
    ipcWith()
    appStore.set(s => ({ ...s, chats: [FORK], chatId: 'c-fork' }))
    render(<Messages chatId="c-fork" messages={thread} streaming={false} onRunAgain={() => undefined} />)
    expect(screen.getByTestId('forked-from')).toHaveTextContent('Forked from Compare flights')
    expect(screen.queryByRole('button', { name: 'Compare flights' })).toBeNull()
  })

  it('a chat that is no fork has no such line', () => {
    ipcWith()
    render(<Messages chatId="c1" messages={thread} streaming={false} onRunAgain={() => undefined} />)
    expect(screen.queryByTestId('forked-from')).toBeNull()
  })

  it('the copied answers (no run of their own) copy and fork: "New chat from here" forks up to the answer\'s own message', async () => {
    const invoke = ipcWith()
    appStore.set(s => ({ ...s, chatId: 'c-fork' }))
    render(<Messages chatId="c-fork" messages={thread} streaming={false} onRunAgain={() => undefined} />)
    const footers = screen.getAllByTestId('plain-footer')
    expect(footers).toHaveLength(2)
    fireEvent.click(footers[0]!.querySelector('button[aria-label="More"]')!)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Continue from here in a new chat' })) })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('chats.fork', { chatId: 'c-fork', uptoMessageId: 'a1' }))
  })

  it('an imported archive (read-only) and an unsaved chat get no fork actions', () => {
    ipcWith()
    appStore.set(s => ({ ...s, chats: [{ id: 'imp', title: 'From Claude Code', updatedAt: 1, state: 'idle', readOnly: true }], chatId: 'imp' }))
    const { unmount } = render(<Messages chatId="imp" messages={thread} streaming={false} onRunAgain={() => undefined} />)
    expect(screen.queryByTestId('plain-footer')).toBeNull()
    unmount()
    render(<Messages chatId="not-saved-yet" messages={thread} streaming={false} onRunAgain={() => undefined} />)
    expect(screen.queryByTestId('plain-footer')).toBeNull()
  })

  it('a run no message names yet (planning, waiting on a card) belongs to the newest turn, not to the oldest copied one', () => {
    const copied = [msg('u1', 'user', 'Find me a flight'), msg('a1', 'assistant', 'The TAP flight.'), msg('u2', 'user', 'Book it'), msg('a2', 'assistant', 'Needs your OK.'), msg('u3', 'user', 'Now direct flights only')]
    const turns = buildTurns(copied, ['r-new'], {})
    expect(turns.map(t => [t.key, t.runId])).toEqual([['u1', undefined], ['u2', undefined], ['u3', 'r-new']])
    // two unnamed runs go to the two newest turns, in order; a run a message names keeps its own turn
    expect(buildTurns(copied, ['r-a', 'r-b'], {}).map(t => t.runId)).toEqual([undefined, 'r-a', 'r-b'])
    expect(buildTurns(copied, ['r-a', 'r-b'], { a1: 'r-a' }).map(t => t.runId)).toEqual(['r-a', undefined, 'r-b'])
    // more runs than turns: the extra ones still get a block of their own after the last turn, as before
    expect(buildTurns([msg('u1', 'user', 'hi')], ['r1', 'r2'], {}).map(t => t.runId)).toEqual(['r1', 'r2'])
  })

  it('an answer of a run: More has "New chat from here" for the message that turn ends with', async () => {
    const invoke = ipcWith()
    ingestEvents(doneRun())
    const a1 = { ...msg('a-run', 'assistant', 'All done.'), metadata: { runId: 'r1', chatId: 'c1' } } as UIMessage
    render(<Messages chatId="c1" messages={[msg('u-run', 'user', 'Do it'), a1]} streaming={false} onRunAgain={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Continue from here in a new chat' })) })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('chats.fork', { chatId: 'c1', uptoMessageId: 'a-run' }))
  })
})
