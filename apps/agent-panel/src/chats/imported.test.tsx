// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// I5-B: chats imported from Claude Code / Codex are archives: badged and searchable in the list, deletable, and when one is open there is no composer and
// nothing is sent to the agent; "Start a new chat" is the way on.
import type { UIMessage } from 'ai'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { normalizeChat, normalizeSnapshot } from '../ipc/normalize'
import type { ChatSummary } from '../ipc/types'
import { appStore, defaultPrefs } from '../state/app'
import { resetRunsForTests, runsStore } from '../state/runs'
import { ChatView } from '../chat/ChatView'
import { ChatsButton, groupChats } from './ChatsPopover'
import { importedLabel, importedSearchText } from './imported'

const imported = (over: Partial<ChatSummary> = {}): ChatSummary => ({
  id: 'imp_cc_1', title: 'Fix the login bug', updatedAt: 900, state: 'idle', readOnly: true,
  aiHistoryImport: { source: 'claude-code', batchId: 'B1', sourceId: 's1', importedAt: 5000, messages: 2, project: 'my-app' }, ...over,
})
const plain = (): ChatSummary => ({ id: 'live-1', title: 'Compare prices', updatedAt: 500, state: 'idle' })

beforeEach(() => resetRunsForTests())
afterEach(() => setIpcForTests(undefined))

describe('the import marker reaches the panel', () => {
  it('normalizeChat keeps readOnly and the marker (a well-formed marker makes the chat read-only), and drops a malformed one', () => {
    const c = normalizeChat({ id: 'imp_cx_1', title: 'T', updatedAt: 3, readOnly: true, aiHistoryImport: { source: 'codex', batchId: 'B', sourceId: 'x', importedAt: 7, messages: 4, toolCalls: 2, project: 'shop', truncated: true, junk: 1 } })!
    expect(c).toMatchObject({ readOnly: true, aiHistoryImport: { source: 'codex', batchId: 'B', sourceId: 'x', importedAt: 7, messages: 4, toolCalls: 2, project: 'shop', truncated: true } })
    expect('junk' in c.aiHistoryImport!).toBe(false)
    expect(normalizeChat({ id: 'a', title: 'T', updatedAt: 1, aiHistoryImport: { source: 'someone-else', batchId: 'B' } })!.aiHistoryImport).toBeUndefined()
    expect(normalizeChat({ id: 'a', title: 'T', updatedAt: 1 })!.readOnly).toBeUndefined()
    expect(normalizeChat({ id: 'a', title: 'T', updatedAt: 1, aiHistoryImport: { source: 'claude-code', batchId: 'B' } })!.readOnly).toBe(true)
    const snap = normalizeSnapshot({ chat: { id: 'imp_cc_1', title: 'T', updatedAt: 1, readOnly: true, aiHistoryImport: { source: 'claude-code', batchId: 'B', sourceId: 's', importedAt: 1 } }, messages: [{ id: 'm1', chatId: 'imp_cc_1', ord: 0, ui: { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hello' }] } }], events: [] })!
    expect(snap.snapshot.chat.readOnly).toBe(true)
    expect(snap.snapshot.messages).toHaveLength(1)
  })

  it('labels the source and offers it to the search', () => {
    expect(importedLabel(imported())).toBe('Imported from Claude Code')
    expect(importedLabel({ aiHistoryImport: { source: 'codex', batchId: 'b', sourceId: 's', importedAt: 1 } })).toBe('Imported from Codex')
    expect(importedLabel(plain())).toBeUndefined()
    expect(importedSearchText(imported()).toLowerCase()).toContain('claude code my-app')
    expect(importedSearchText(plain())).toBe('')
  })
})

describe('chat list', () => {
  it('an imported chat is a Recent row, found by its title, by "claude code", by the project and by "imported"', () => {
    const rows = groupChats([imported(), plain()], runsStore.get(), '')
    expect(Object.fromEntries(rows.map(r => [r.id, r.group]))).toEqual({ 'imp_cc_1': 'recent', 'live-1': 'recent' })
    expect(groupChats([imported(), plain()], runsStore.get(), 'login').map(r => r.id)).toEqual(['imp_cc_1'])
    expect(groupChats([imported(), plain()], runsStore.get(), 'Claude Code').map(r => r.id)).toEqual(['imp_cc_1'])
    expect(groupChats([imported(), plain()], runsStore.get(), 'my-app').map(r => r.id)).toEqual(['imp_cc_1'])
    expect(groupChats([imported(), plain()], runsStore.get(), 'imported').map(r => r.id)).toEqual(['imp_cc_1'])
    expect(groupChats([imported(), plain()], runsStore.get(), 'prices').map(r => r.id)).toEqual(['live-1'])
  })

  it('the popover badges it, offers no Activity for it, and deleting it asks main to delete it', async () => {
    const rows = [{ id: 'imp_cc_1', title: 'Fix the login bug', updatedAt: 900, readOnly: true, aiHistoryImport: { source: 'claude-code', batchId: 'B1', sourceId: 's1', importedAt: 5000, messages: 2, project: 'my-app' } }, { id: 'live-1', title: 'Compare prices', updatedAt: 500 }]
    const invoke = vi.fn(async (name: string) => (name === 'chats.list' ? rows : { ok: true }))
    setIpcForTests({ invoke: invoke as never })
    appStore.set(s => ({ ...s, chats: [imported(), plain()], chatId: 'current' }))
    render(<ChatsButton />)
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    expect(await screen.findByText('Imported from Claude Code')).toBeInTheDocument()
    // the row's menu floats over the list: open each chat's menu to see what it offers
    fireEvent.click(screen.getByRole('button', { name: 'More for Fix the login bug' }))
    expect(screen.queryByRole('button', { name: 'Show what it did for Fix the login bug' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Export this chat Fix the login bug/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More for Compare prices' }))
    expect(screen.getByRole('button', { name: 'Show what it did for Compare prices' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'More for Compare prices' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search chats' }), { target: { value: 'claude code' } })
    expect(screen.queryByText('Compare prices')).toBeNull()
    expect(screen.getByText('Fix the login bug')).toBeInTheDocument()
    const delMore = screen.queryByRole('button', { name: 'More for Fix the login bug' })
    if (delMore && delMore.getAttribute('aria-expanded') !== 'true') fireEvent.click(delMore)
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat Fix the login bug' }))
    expect(screen.getByText('Delete this chat? Its messages and activity are removed from this computer.')).toBeInTheDocument()
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Delete' })) })
    // REVIEW H10: a "deleted · Undo" toast first; the chat is removed for good when it ends, or as the panel closes
    expect(invoke).not.toHaveBeenCalledWith('chats.delete', { chatId: 'imp_cc_1' })
    expect(appStore.get().toast?.action).toBeDefined()
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(invoke).toHaveBeenCalledWith('chats.delete', { chatId: 'imp_cc_1' })
  })
})

describe('opening an imported chat', () => {
  let bridge: MockBridge & { sent: unknown[] }
  const snapshot = {
    chat: { id: 'imp_cc_1', title: 'Fix the login bug', createdAt: 100, updatedAt: 900, readOnly: true, aiHistoryImport: { source: 'claude-code', batchId: 'B1', sourceId: 's1', importedAt: 5000, messages: 2, project: 'my-app', truncated: true } },
    messages: [
      { id: 'imp_cc_1_m0000', chatId: 'imp_cc_1', ord: 0, ui: { id: 'imp_cc_1_m0000', role: 'user', parts: [{ type: 'text', text: 'imported question' }] } satisfies Partial<UIMessage> },
      { id: 'imp_cc_1_m0001', chatId: 'imp_cc_1', ord: 1, ui: { id: 'imp_cc_1_m0001', role: 'assistant', parts: [{ type: 'text', text: 'imported answer' }] } satisfies Partial<UIMessage> },
    ],
    events: [],
  }
  beforeAll(() => {
    const base = createMockBridge({ speed: 0, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
    const sent: unknown[] = []
    bridge = Object.assign({}, base, {
      sent,
      invoke: async (channel: string, payload?: unknown) => {
        if (channel === 'acira-agent:chats.get' && (payload as { chatId?: string })?.chatId === 'imp_cc_1') return snapshot
        if (channel === 'acira-agent:send') sent.push(payload)
        return base.invoke(channel, payload)
      },
    })
    window.aciraAgent = bridge
    setIpcForTests(undefined)
  })
  afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

  it('shows the messages read-only: no composer, a read-only footer, nothing sent, and "Start a new chat" opens a fresh chat', async () => {
    const archived = imported({ aiHistoryImport: { source: 'claude-code', batchId: 'B1', sourceId: 's1', importedAt: 5000, messages: 2, project: 'my-app', truncated: true, redacted: 2 } })
    appStore.set(s => ({ ...s, chats: [archived, plain()], chatId: 'imp_cc_1', view: 'chat', providersLoaded: true, settingsLoaded: true, prefs: { 'imp_cc_1': defaultPrefs() } }))
    render(<ChatView chatId="imp_cc_1" />)
    expect(await screen.findByText('imported question')).toBeInTheDocument()
    expect(screen.getByText('imported answer')).toBeInTheDocument()
    expect(screen.queryByLabelText('Message to Acira')).toBeNull()
    expect(screen.queryByText(/What should I take care of\?/)).toBeNull()
    const footer = screen.getByRole('note', { name: 'Read-only archive' })
    expect(footer).toHaveTextContent('Imported from Claude Code')
    expect(footer).toHaveTextContent('read-only')
    expect(footer).toHaveTextContent('does not continue it or send it to any AI model')
    expect(footer).toHaveTextContent('Only the first part of this long chat was kept')
    expect(footer).toHaveTextContent('2 keys or tokens found in the text were hidden')
    expect(bridge.sent).toEqual([])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start a new chat' })) })
    await waitFor(() => expect(appStore.get().chatId).not.toBe('imp_cc_1'))
    expect(bridge.sent).toEqual([])
  })

  it('an ordinary chat still gets its composer', async () => {
    appStore.set(s => ({ ...s, chats: [imported(), plain()], chatId: 'live-1', view: 'chat', providersLoaded: true, settingsLoaded: true, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a', local: false }], prefs: { 'live-1': defaultPrefs() } }))
    render(<ChatView chatId="live-1" />)
    expect(await screen.findByLabelText('Message to Acira')).toBeInTheDocument()
    expect(screen.queryByRole('note', { name: 'Read-only archive' })).toBeNull()
  })
})
