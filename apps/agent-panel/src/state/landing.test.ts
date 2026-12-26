// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FIX4 (item 1): which chat an open panel shows when the browser says "new chat" on a tab that has none of its own: the state that decides it (state/landing.ts, with the unread
// memory of state/finished.ts). The rows are the two real-run defects: (c11) the agent opened tabs, the person opens the panel on one of them; (c14) the panel was closed while a
// task ran, the task ended, the panel is opened again. Both showed an empty New chat with the task / its answer behind a toast.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { setIpcForTests } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { appStore } from './app'
import { installFinishedWatcher, setPanelOpen, unreadFinishedChats } from './finished'
import { arrivalOf, type LandingFacts } from './landing'
import { ingestEvents, resetRunsForTests, runsStore } from './runs'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const base = (seq: number, runId: string, chatId: string) => ({ runId, chatId, seq, at: 1000 + seq })
const state = (runId: string, chatId: string, s: 'running' | 'done' | 'error' | 'stopped' | 'awaiting_approval', seq = 1): RunEvent => ({ ...base(seq, runId, chatId), type: 'run.state', state: s } as RunEvent)
const chat = (id: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({ id, title: id, updatedAt: 1, state: 'idle', ...extra })
const facts = (over: Partial<LandingFacts> = {}): LandingFacts => ({ current: 'empty', currentIsEmpty: true, chats: [], runs: runsStore.get(), unread: [], ...over })

beforeEach(() => { resetRunsForTests(); setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never }); appStore.set(s => ({ ...s, chatId: 'empty', chats: [], toast: undefined, replayRunId: undefined, replayChatId: undefined, settings: {} })) })
afterEach(() => { setIpcForTests(undefined) })

describe('arrivalOf: what an open panel shows on "new chat"', () => {
  it('nothing running, nothing unread: an empty chat is right', () => {
    expect(arrivalOf(facts())).toBeUndefined()
    ingestEvents([state('r1', 'old', 'running'), state('r1', 'old', 'done', 2)])
    expect(arrivalOf(facts()), 'a chat that ended and was seen is not a reason to leave the empty one').toBeUndefined()
  })

  it('c11: a chat whose task is running is shown, with its run, not an empty chat', () => {
    ingestEvents([state('r1', 'tabs-task', 'running')])
    expect(arrivalOf(facts())).toEqual({ chatId: 'tabs-task', atCard: false, why: 'running' })
  })

  it('with several running chats it is the one that started last', () => {
    ingestEvents([{ ...state('r1', 'first', 'running'), at: 1000 } as RunEvent, { ...state('r2', 'second', 'running'), at: 5000 } as RunEvent])
    expect(arrivalOf(facts())).toMatchObject({ chatId: 'second', why: 'running' })
  })

  it('a running chat the panel has no event of yet (the run began before this panel loaded) is found in the chat list', () => {
    expect(arrivalOf(facts({ chats: [chat('c-listed', { state: 'running', updatedAt: 9 })] }))).toEqual({ chatId: 'c-listed', atCard: false, why: 'running' })
    expect(arrivalOf(facts({ chats: [chat('c-done', { state: 'done', updatedAt: 9 })] })), 'a listed chat that is not running does not count').toBeUndefined()
  })

  it('c14: a chat whose task ended while the panel was closed and was not in front since is shown (its answer), after the running one', () => {
    expect(arrivalOf(facts({ unread: ['older', 'ended-closed'] }))).toEqual({ chatId: 'ended-closed', atCard: false, why: 'unread' })
    ingestEvents([state('r1', 'busy', 'running')])
    expect(arrivalOf(facts({ unread: ['ended-closed'] })), 'a running chat comes before an unread one').toMatchObject({ chatId: 'busy' })
  })

  it('the chat that waits on the person comes first (RA-3) and only on a panel that holds nothing yet', () => {
    ingestEvents([state('r1', 'busy', 'running')])
    expect(arrivalOf(facts({ chats: [chat('needs', { needsYou: true, state: 'awaiting_approval' })], unread: ['x'] }))).toEqual({ chatId: 'needs', atCard: true, why: 'needs-you' })
    expect(arrivalOf(facts({ currentIsEmpty: false, chats: [chat('needs', { needsYou: true, state: 'awaiting_approval' })] })), 'a chat with content is not replaced by the needs-you rule').toMatchObject({ chatId: 'busy' })
  })

  it('the chat on screen stays when it is itself running or ended unseen (never replaced by an empty chat)', () => {
    ingestEvents([state('r1', 'mine', 'running')])
    expect(arrivalOf(facts({ current: 'mine', currentIsEmpty: false }))).toBe('stay')
    resetRunsForTests()
    ingestEvents([state('r2', 'mine', 'running'), state('r2', 'mine', 'done', 2)])
    expect(arrivalOf(facts({ current: 'mine', currentIsEmpty: false }))).toBeUndefined()
    expect(arrivalOf(facts({ current: 'mine', currentIsEmpty: false, unread: ['mine'] }))).toBe('stay')
  })

  it('a finished chat that was read, on screen, with another one running elsewhere: the running one', () => {
    ingestEvents([state('r1', 'read', 'running'), state('r1', 'read', 'done', 2), state('r2', 'busy', 'running')])
    expect(arrivalOf(facts({ current: 'read', currentIsEmpty: false }))).toMatchObject({ chatId: 'busy', why: 'running' })
  })
})

describe('the unread memory (state/finished.ts)', () => {
  const closed = (v: boolean) => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(v ? 'hidden' : 'visible')
  let off: () => void
  beforeEach(() => { off = installFinishedWatcher() })
  afterEach(() => { off(); vi.restoreAllMocks() })

  it('c14: a task that ends while the panel is closed is unread, whatever the notification setting says; it is landed on at the next "new chat"', () => {
    appStore.set(s => ({ ...s, chatId: 'old-empty', settings: { 'behaviour.notifyFinished': false } }))
    ingestEvents([state('r1', 'ended-closed', 'running')])
    setPanelOpen(false)
    ingestEvents([state('r1', 'ended-closed', 'done', 2)])
    expect(unreadFinishedChats()).toEqual(['ended-closed'])
    expect(arrivalOf(facts({ current: 'old-empty', unread: unreadFinishedChats() }))).toMatchObject({ chatId: 'ended-closed', why: 'unread' })
  })

  it('a task that ends while the panel is open and in front, or that the person stopped, is never unread', () => {
    ingestEvents([state('r1', 'seen', 'running'), state('r2', 'stopped', 'running')])
    ingestEvents([state('r1', 'seen', 'done', 2)])
    setPanelOpen(false)
    ingestEvents([state('r2', 'stopped', 'stopped', 2)])
    expect(unreadFinishedChats()).toEqual([])
  })

  it('the chat on screen of a CLOSED panel is not "in front": it stays unread until the panel is open on it', () => {
    appStore.set(s => ({ ...s, chatId: 'mine' }))
    ingestEvents([state('r1', 'mine', 'running')])
    setPanelOpen(false)
    ingestEvents([state('r1', 'mine', 'done', 2)])
    appStore.set(s => ({ ...s, toast: undefined })) // any store change while it is closed
    expect(unreadFinishedChats()).toEqual(['mine'])
    expect(arrivalOf(facts({ current: 'mine', currentIsEmpty: false, unread: unreadFinishedChats() })), 'the chat on screen is the unread one: it stays').toBe('stay')
    setPanelOpen(true) // opened on it: now it has been seen, no toast either
    expect(unreadFinishedChats()).toEqual([])
    expect(appStore.get().toast).toBeUndefined()
  })

  it('opening another chat while the panel is open ends its unread state; the toast and the memory agree', () => {
    appStore.set(s => ({ ...s, chatId: 'elsewhere' }))
    ingestEvents([state('r1', 'ended-closed', 'running')])
    setPanelOpen(false)
    ingestEvents([state('r1', 'ended-closed', 'done', 2)])
    setPanelOpen(true)
    expect(unreadFinishedChats()).toEqual(['ended-closed'])
    expect(appStore.get().toast?.forChats).toEqual(['ended-closed'])
    appStore.set(s => ({ ...s, chatId: 'ended-closed' }))
    expect(unreadFinishedChats()).toEqual([])
    expect(appStore.get().toast).toBeUndefined()
  })

  it('a hidden view counts as closed (document visibility), so a run that ends there is unread too', () => {
    closed(true)
    ingestEvents([state('r1', 'hidden-run', 'running')])
    ingestEvents([state('r1', 'hidden-run', 'error', 2)])
    expect(unreadFinishedChats()).toEqual(['hidden-run'])
  })
})
