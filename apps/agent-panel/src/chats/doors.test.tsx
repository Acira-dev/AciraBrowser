// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 (B10), §26.3 and the chats annex: the column that comes by itself, the All chats view, pin / archive / delete, the banner that can be acted on, and the notices.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { setIpcForTests } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { appStore, newChat, openChat } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { ChatsColumn, ChatsColumnToggle } from './ChatsColumn'
import { ChatsButton, deleteChat, groupChats } from './ChatsPopover'
import { cleanMarks, marksStore, togglePin, toggleArchive } from './marks'
import { NeedsYouBanner } from './NeedsYouBanner'
import { NOTICE_MS, checkRuns, installChatNotices, noticesStore, resetNoticesForTests } from './notices'
import { ALL_CHATS_DOOR_GRACE_MS, ARRIVAL, COLUMN, allChatsStore, arrivalStore, chatsColumnStore, columnState, leaveAllChats, noteAllChatsAsked, paneStore, setAllChats, sidebarStore } from './rowWords'

const chat = (id: string, title: string, updatedAt: number, extra: Partial<ChatSummary> = {}): ChatSummary => ({ id, title, updatedAt, state: 'done', ...extra })
const ev = (runId: string, chatId: string, seq: number) => ({ runId, chatId, seq, at: seq })
const runState = (runId: string, chatId: string, seq: number, state: 'running' | 'done' | 'stopped' | 'error'): RunEvent => ({ ...ev(runId, chatId, seq), type: 'run.state', state } as RunEvent)

const setWidth = (width: number) => { Object.defineProperty(window, 'innerWidth', { value: width, configurable: true }); paneStore.set(() => ({ width })) }
const quiet = () => setIpcForTests({ invoke: (async () => null) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
beforeEach(() => {
  resetRunsForTests(); resetNoticesForTests()
  marksStore.set(() => ({ pinned: [], archived: [] }))
  allChatsStore.set(() => ({ open: false }))
  chatsColumnStore.set(() => ({ choice: undefined }))
  arrivalStore.set(() => ({ key: '', since: 0, others: 0, box: false }))
  sidebarStore.set(() => ({ open: false }))
  setWidth(1200)
  appStore.set(s => ({ ...s, chats: [], chatId: 'current', surface: 'page', split: false }))
  quiet()
})
afterEach(() => { setIpcForTests(undefined); vi.useRealTimers() })

describe('the column comes by itself (26.3)', () => {
  const base = { surface: 'page', width: 1200, split: false, sidebarSection: false, chats: 3, choice: undefined as 'open' | 'closed' | undefined }
  it('is open at 900 px or wider with more than one chat to list, closed below, in a split, and while the sidebar shows its Chats section', () => {
    expect(columnState(base)).toEqual({ available: true, open: true })
    expect(columnState({ ...base, width: COLUMN.minWidth })).toEqual({ available: true, open: true })
    expect(columnState({ ...base, width: COLUMN.minWidth - 1 })).toEqual({ available: false, open: false })
    expect(columnState({ ...base, split: true })).toEqual({ available: false, open: false })
    expect(columnState({ ...base, sidebarSection: true })).toEqual({ available: false, open: false })
    expect(columnState({ ...base, surface: 'side' })).toEqual({ available: false, open: false })
  })
  it('stays shut while the page arrives from the New Tab box (the hand-off is a pure move) and opens when it has landed', () => {
    expect(columnState({ ...base, entering: true })).toEqual({ available: true, open: false })
    expect(columnState({ ...base, choice: 'open', entering: true })).toEqual({ available: true, open: false })
    expect(columnState({ ...base, entering: false })).toEqual({ available: true, open: true })
  })
  it('stays shut for a list of one chat; the person\'s own choice wins either way', () => {
    expect(columnState({ ...base, chats: 1 })).toEqual({ available: true, open: false })
    expect(columnState({ ...base, chats: 1, choice: 'open' })).toEqual({ available: true, open: true })
    expect(columnState({ ...base, choice: 'closed' })).toEqual({ available: true, open: false })
    expect(columnState({ ...base, width: 700, choice: 'open' })).toEqual({ available: false, open: false })
  })

  it('S6: the toggle is ON the column (the far edge of its top row, beside New chat) while it is open, and at the top left of the thread (where the column was) while it is closed', async () => {
    appStore.set(s => ({ ...s, chats: [chat('a', 'First chat', 2), chat('b', 'Second chat', 1)] }))
    vi.useFakeTimers()
    render(<><ChatsColumnToggle where="page" /><ChatsColumn /></>) // the first is in the page's head (App.tsx), before the sign
    const col = screen.getByTestId('chats-column')
    const hide = screen.getByRole('button', { name: 'Hide all chats' })
    expect(hide.dataset.where).toBe('column')
    expect(col.contains(hide)).toBe(true)
    const top = hide.parentElement!
    expect(top.className).toContain('ap-chatcol__top')
    expect(top.firstElementChild!.textContent).toContain('New chat')
    expect(top.lastElementChild).toBe(hide) // the far edge
    expect(screen.getAllByRole('button', { name: /(Hide|Show) all chats/ })).toHaveLength(1)
    fireEvent.click(hide)
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.queryByTestId('chats-column')).toBeNull()
    const show = screen.getByRole('button', { name: 'Show all chats' })
    expect(show.dataset.where).toBe('page')
    expect(show.closest('[data-testid="chats-column"]')).toBeNull()
    expect(screen.getAllByRole('button', { name: /(Hide|Show) all chats/ })).toHaveLength(1)
    fireEvent.click(show)
    expect(screen.getByRole('button', { name: 'Hide all chats' }).dataset.where).toBe('column')
    vi.useRealTimers()
  })
  it('renders the column on a wide page with two chats, and the toggle with it', () => {
    appStore.set(s => ({ ...s, chats: [chat('a', 'First chat', 2), chat('b', 'Second chat', 1)] }))
    render(<ChatsColumn />)
    expect(screen.getByTestId('chats-column')).toBeInTheDocument()
    expect(document.documentElement.dataset.chatsColumn).toBe('open')
    expect(screen.getByRole('button', { name: 'Hide all chats' })).toBeInTheDocument()
  })
  it('is not drawn in a narrow pane or beside the sidebar\'s Chats section, and then there is no toggle either', () => {
    appStore.set(s => ({ ...s, chats: [chat('a', 'First chat', 2), chat('b', 'Second chat', 1)] }))
    setWidth(640)
    const { unmount } = render(<ChatsColumn />)
    expect(screen.queryByTestId('chats-column')).toBeNull()
    expect(screen.queryByRole('button', { name: /all chats/i })).toBeNull()
    unmount()
    setWidth(1200)
    sidebarStore.set(() => ({ open: true }))
    render(<ChatsColumn />)
    expect(screen.queryByTestId('chats-column')).toBeNull()
  })
  it('follows html[data-entering="box"]: shut while it is set; a hand-off with a task on screen is not joined by the column afterwards (D5), the person\'s own choice is', async () => {
    appStore.set(s => ({ ...s, chats: [chat('a', 'First chat', 2), chat('b', 'Second chat', 1)] }))
    document.documentElement.dataset.entering = 'box'
    const { unmount } = render(<ChatsColumn />)
    expect(screen.queryByTestId('chats-column')).toBeNull()
    await act(async () => { delete document.documentElement.dataset.entering; await Promise.resolve() })
    expect(screen.queryByTestId('chats-column')).toBeNull()
    unmount()
    // a remembered "open" slides in once the hand-off has landed
    arrivalStore.set(() => ({ key: '', since: 0, others: 0, box: false }))
    chatsColumnStore.set(() => ({ choice: 'open' }))
    document.documentElement.dataset.entering = 'box'
    render(<ChatsColumn />)
    expect(screen.queryByTestId('chats-column')).toBeNull()
    await act(async () => { delete document.documentElement.dataset.entering; await Promise.resolve() })
    expect(await screen.findByTestId('chats-column')).toBeInTheDocument()
  })
  it('never slides in while a chat is on screen: a chat that joins the list after the arrival (the one on screen being saved, another tab\'s run) does not open it (D5)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    appStore.set(s => ({ ...s, chats: [] }))
    render(<ChatsColumn />)
    expect(screen.queryByTestId('chats-column')).toBeNull()
    // the chat on screen is saved when its run starts: still no column, however soon it happens
    act(() => appStore.set(s => ({ ...s, chats: [chat('current', 'Task', 1)] })))
    expect(screen.queryByTestId('chats-column')).toBeNull()
    // another chat appears long after the arrival: nothing moves
    vi.setSystemTime(1_000_000 + ARRIVAL.settleMs + 500)
    act(() => appStore.set(s => ({ ...s, chats: [chat('current', 'Task', 1), chat('other', 'Other', 2)] })))
    expect(screen.queryByTestId('chats-column')).toBeNull()
    // the person goes to another chat: that is an arrival, and the column opens by itself there
    act(() => appStore.set(s => ({ ...s, chatId: 'other' })))
    expect(await screen.findByTestId('chats-column')).toBeInTheDocument()
  })
  it('the list that loads just after the page does open it (the arrival settles for a moment)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(2_000_000)
    appStore.set(s => ({ ...s, chats: [] }))
    render(<ChatsColumn />)
    expect(screen.queryByTestId('chats-column')).toBeNull()
    vi.setSystemTime(2_000_000 + 200)
    act(() => appStore.set(s => ({ ...s, chats: [chat('a', 'First chat', 2), chat('b', 'Second chat', 1)] })))
    expect(await screen.findByTestId('chats-column')).toBeInTheDocument()
  })
  it('never takes the focus: the column and its search stay out of the way of the composer and the card (D14); only All chats, opened by the person, focuses its search', () => {
    appStore.set(s => ({ ...s, chats: [chat('a', 'First chat', 2), chat('b', 'Second chat', 1)] }))
    const box = document.createElement('textarea')
    document.body.appendChild(box)
    box.focus()
    render(<ChatsColumn />)
    expect(screen.getByTestId('chats-column')).toBeInTheDocument()
    expect(document.activeElement).toBe(box)
    expect(document.activeElement).not.toBe(screen.getAllByRole('textbox', { name: 'Search all chats' })[0])
    act(() => setAllChats(true))
    expect(document.activeElement).toBe(screen.getByTestId('all-chats').querySelector('input'))
    box.remove()
  })
  it('All chats is a view the person leaves: arriving at a chat ends it, except a moment after the browser door asked for it (UX pass FA, U1-01)', () => {
    setAllChats(true)
    noteAllChatsAsked(1_000)
    leaveAllChats(1_000 + ALL_CHATS_DOOR_GRACE_MS - 1)
    expect(allChatsStore.get().open).toBe(true) // the door's own message and the surface it brought forward can arrive in either order
    leaveAllChats(1_000 + ALL_CHATS_DOOR_GRACE_MS + 1)
    expect(allChatsStore.get().open).toBe(false)
    noteAllChatsAsked(0)
    setAllChats(true)
    openChat('some-chat') // a hand-off from the New Tab, a Continue row, a chat row, the toolbar menu
    expect(allChatsStore.get().open).toBe(false)
    setAllChats(true)
    newChat()
    expect(allChatsStore.get().open).toBe(false)
  })
  it('a live row has no Stop (Stop lives in the composer, the pill and the presence menus), only More', () => {
    appStore.set(s => ({ ...s, chats: [chat('w', 'Working task', 5, { state: 'running' }), chat('a', 'Old task', 1)] }))
    ingestEvents([runState('r', 'w', 1, 'running')])
    render(<ChatsColumn />)
    expect(screen.getByText('Working task')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(screen.getByRole('button', { name: 'More for Working task' })).toBeInTheDocument()
  })
  it('W-GLIDE (e): "New chat" is a cut: a column that arrives with it is in its place (data-still, no slide in); one the person opens by hand still slides, and the cut flag clears', () => {
    vi.useFakeTimers()
    appStore.set(s => ({ ...s, chats: [chat('a', 'First chat', 2), chat('b', 'Second chat', 1)] }))
    chatsColumnStore.set(() => ({ choice: 'closed' }))
    const { unmount } = render(<ChatsColumn />)
    expect(screen.queryByTestId('chats-column')).toBeNull()
    act(() => { newChat(); chatsColumnStore.set(() => ({ choice: 'open' })) }) // the new chat arrives and the column comes with it
    expect(document.documentElement.dataset.chatCut).toBeDefined()
    expect(screen.getByTestId('chats-column').hasAttribute('data-still')).toBe(true)
    act(() => { vi.advanceTimersByTime(300) })
    expect(document.documentElement.dataset.chatCut).toBeUndefined() // the swap is drawn: the flag is gone, the column keeps standing still
    expect(screen.getByTestId('chats-column').hasAttribute('data-still')).toBe(true)
    unmount()
    chatsColumnStore.set(() => ({ choice: 'closed' }))
    render(<ChatsColumn />)
    act(() => chatsColumnStore.set(() => ({ choice: 'open' }))) // the person's own Chats button: no cut, it slides
    expect(screen.getByTestId('chats-column').hasAttribute('data-still')).toBe(false)
  })
  it('leaving, it stays mounted for 340 ms with data-leaving so it can slide out with the conversation', () => {
    vi.useFakeTimers()
    appStore.set(s => ({ ...s, chats: [chat('a', 'First chat', 2), chat('b', 'Second chat', 1)] }))
    render(<ChatsColumn />)
    fireEvent.click(screen.getByRole('button', { name: 'Hide all chats' }))
    expect(screen.getByTestId('chats-column').hasAttribute('data-leaving')).toBe(true)
    expect(document.documentElement.dataset.chatsColumn).toBeUndefined()
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.queryByTestId('chats-column')).toBeNull()
  })
})

describe('the list: pinned, archived, deleted', () => {
  const runs = () => runsStore.get()
  it('a pinned chat is marked, an archived one is left out except under the Archived filter, and a live chat is never archived', () => {
    ingestEvents([runState('r1', 'live', 1, 'running')])
    const chats = [chat('a', 'Alpha', 3), chat('b', 'Beta', 2), chat('live', 'Live one', 1, { state: 'running' })]
    const marks = { pinned: ['b'], archived: ['a', 'live'] }
    const rows = groupChats(chats, runs(), '', undefined, { marks })
    expect(rows.map(r => r.id)).toEqual(['b', 'live'])
    expect(rows.find(r => r.id === 'b')!.pinned).toBe(true)
    expect(groupChats(chats, runs(), '', undefined, { marks, filter: 'archived' }).map(r => r.id)).toEqual(['a'])
  })
  it('status filters: needs you, running, done, stopped', () => {
    ingestEvents([runState('r1', 'run', 1, 'running')])
    const chats = [chat('run', 'Run', 5, { state: 'running' }), chat('ok', 'Ok', 4), chat('st', 'Stopped', 3, { state: 'stopped' }), chat('er', 'Err', 2, { state: 'error' })]
    const ids = (filter: 'running' | 'done' | 'stopped') => groupChats(chats, runs(), '', undefined, { marks: { pinned: [], archived: [] }, filter }).map(r => r.id)
    expect(ids('running')).toEqual(['run'])
    expect(ids('done')).toEqual(['ok'])
    expect(ids('stopped')).toEqual(['st', 'er'])
  })
  it('a deleted chat never reappears, and an ended run of a chat the list does not hold is not a new chat (CHTP-2)', () => {
    ingestEvents([runState('r2', 'gone', 1, 'running'), runState('r2', 'gone', 2, 'stopped')])
    expect(groupChats([], runs(), '').map(r => r.id)).toEqual([])
    const invoke = vi.fn(async () => ({ ok: true }))
    setIpcForTests({ invoke: invoke as never })
    appStore.set(s => ({ ...s, chats: [chat('x', 'To delete', 1)] }))
    deleteChat('x')
    expect(invoke).toHaveBeenCalledWith('chats.delete', { chatId: 'x' })
    expect(groupChats([chat('x', 'To delete', 1)], runs(), '').map(r => r.id)).toEqual([])
  })
  it('the delete asks in one sentence, with a way out, and nothing is deleted until it is confirmed', async () => {
    const invoke = vi.fn(async (name: string) => (name === 'chats.list' ? [{ id: 'old', title: 'Compare prices', updatedAt: 5 }] : { ok: true }))
    setIpcForTests({ invoke: invoke as never })
    appStore.set(s => ({ ...s, chats: [chat('old', 'Compare prices', 5)] }))
    render(<ChatsButton />)
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'More for Compare prices' })) })
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat Compare prices' }))
    expect(screen.getByText('Delete this chat? Its messages and activity are removed from this computer.')).toBeInTheDocument() // no recorded replay: it does not say "recording" (UX pass FA, U1-27; R101 W8: the sentence is the shared one, browser/src/ui/agentChatMenu.ts)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(invoke.mock.calls.some(c => c[0] === 'chats.delete')).toBe(false)
    expect(screen.getByRole('button', { name: 'Pin to the top' })).toBeInTheDocument()
  })
})

describe('Watch replay is offered only for a run that recorded something (REP-2)', () => {
  const open = async (frames: number) => {
    const runId = `run-${frames}-${Math.random()}`
    const invoke = vi.fn(async (name: string, payload?: unknown) => (name === 'replay.get' ? { runId: (payload as { runId: string }).runId, frames: Array.from({ length: frames }, (_, i) => ({ seq: i + 1, tMs: i * 100, tabId: 't1', kind: 'after' })), steps: [] } : name === 'chats.list' ? [{ id: 'c1', title: 'Plain question', updatedAt: 5, state: 'done', runId }] : { ok: true }))
    setIpcForTests({ invoke: invoke as never })
    appStore.set(s => ({ ...s, chats: [chat('c1', 'Plain question', 5, { runId })] }))
    render(<ChatsButton />)
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    return invoke
  }
  it('a chat whose run recorded nothing has no play button', async () => {
    const invoke = await open(0)
    expect(invoke).toHaveBeenCalledWith('replay.get', expect.anything())
    expect(screen.queryByRole('button', { name: /Watch replay of/ })).toBeNull()
  })
  it('a chat whose run recorded frames has it (hidden until the answer arrives)', async () => {
    await open(2)
    expect(await screen.findByRole('button', { name: 'Watch replay of Plain question' })).toBeInTheDocument()
  })
})

describe('marks: pin and archive are one agent setting', () => {
  it('cleanMarks keeps only well-formed ids; pin and archive write chats.marks and archiving unpins', async () => {
    expect(cleanMarks({ pinned: ['a', 3, '', 'a'], archived: 'x' })).toEqual({ pinned: ['a'], archived: [] })
    expect(cleanMarks(null)).toEqual({ pinned: [], archived: [] })
    // (a press reads the stored marks, applies the person's intent to them and writes: it is asynchronous inside the panel, the view itself changes at once)
    let stored: unknown
    const invoke = vi.fn(async (name: string, payload?: { value?: unknown }) => { if (name === 'settings.get') return stored; if (name === 'settings.set') { stored = payload?.value; return { ok: true } } return undefined })
    setIpcForTests({ invoke: invoke as never })
    togglePin('c1')
    expect(marksStore.get().pinned).toEqual(['c1'])
    const lastSet = () => invoke.mock.calls.filter(c => c[0] === 'settings.set').at(-1)
    await vi.waitFor(() => expect(lastSet()).toEqual(['settings.set', { key: 'chats.marks', value: { pinned: ['c1'], archived: [] } }]))
    toggleArchive('c1')
    await vi.waitFor(() => expect(lastSet()).toEqual(['settings.set', { key: 'chats.marks', value: { pinned: [], archived: ['c1'] } }]))
    toggleArchive('c1')
    expect(marksStore.get().archived).toEqual([])
    await vi.waitFor(() => expect(stored).toEqual({ pinned: [], archived: [] }))
  })
})

describe('All chats', () => {
  it('opens in the page with search and a status filter; Esc closes it', async () => {
    appStore.set(s => ({ ...s, chats: [chat('a', 'Alpha', 3), chat('b', 'Beta', 2, { state: 'stopped' })], surface: 'page' }))
    chatsColumnStore.set(() => ({ choice: 'closed' }))
    render(<ChatsColumn />)
    act(() => setAllChats(true))
    expect(screen.getByTestId('all-chats')).toBeInTheDocument()
    expect(document.documentElement.dataset.allChats).toBe('open')
    expect(screen.getByText('Alpha')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Stopped' }))
    expect(screen.queryByText('Alpha')).toBeNull()
    expect(screen.getByText('Beta')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search all chats' }), { target: { value: 'zzz' } })
    expect(screen.getByText('No chats match “zzz”')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('all-chats')).toBeNull()
    expect(document.documentElement.dataset.allChats).toBeUndefined()
  })
})

describe('the banner can be acted on, and says when another chat ended (CHTP-1, NTF-1)', () => {
  it('a needs-you row names the chat (cleaned) and opens it', () => {
    appStore.set(s => ({ ...s, chats: [chat('w', 'Buy it on http://s2-fx.test:6403/checkout', 5)] }))
    ingestEvents([runState('r', 'w', 1, 'running'), { ...ev('r', 'w', 2), type: 'run.state', state: 'awaiting_rules' } as RunEvent])
    render(<NeedsYouBanner />)
    const row = screen.getByRole('button', { name: /needs your OK/ })
    expect(row.textContent).toContain('Buy it on s2-fx.test')
    fireEvent.click(row)
    expect(appStore.get().chatId).toBe('w')
  })

  it('a chat that ends while another is on screen leaves a row that opens it and goes by itself after 8 s', () => {
    vi.useFakeTimers()
    appStore.set(s => ({ ...s, chats: [chat('other', 'Compare two laptops', 5)] }))
    ingestEvents([runState('r1', 'other', 1, 'running')])
    checkRuns()
    ingestEvents([runState('r1', 'other', 2, 'done')])
    checkRuns()
    expect(noticesStore.get().list).toHaveLength(1)
    render(<NeedsYouBanner />)
    const row = screen.getByRole('button', { name: /is done/ })
    expect(row.textContent).toContain('Compare two laptops')
    expect(row.textContent).toContain('Open')
    act(() => { vi.advanceTimersByTime(NOTICE_MS + 50) })
    expect(noticesStore.get().list).toHaveLength(0)
  })
  it('replaying history, the chat on screen and a task the person stopped are never announced', () => {
    ingestEvents([runState('h', 'old', 1, 'running'), runState('h', 'old', 2, 'done')])
    checkRuns() // first sight is already over: a replay
    ingestEvents([runState('c', 'current', 1, 'running')]); checkRuns()
    ingestEvents([runState('c', 'current', 2, 'done')]); checkRuns() // the chat on screen
    ingestEvents([runState('s', 'other', 1, 'running')]); checkRuns()
    ingestEvents([runState('s', 'other', 2, 'stopped')]); checkRuns() // stopped by the person
    expect(noticesStore.get().list).toEqual([])
  })
  it('opening the chat answers its notice', () => {
    const stop = installChatNotices()
    ingestEvents([runState('r1', 'other', 1, 'running')])
    ingestEvents([runState('r1', 'other', 2, 'error')])
    expect(noticesStore.get().list[0]?.kind).toBe('error')
    act(() => appStore.set(s => ({ ...s, chatId: 'other' })))
    expect(noticesStore.get().list).toEqual([])
    stop()
  })
})
