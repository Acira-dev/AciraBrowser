// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// HI-3: the Chats popover finds chats by what was said (chats.search), exports everything, and deletes all history after asking.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatsButton, groupChats } from './ChatsPopover'
import { HistoryTools } from './HistoryTools'

beforeEach(() => resetRunsForTests())
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined) })

const CHATS = [
  { id: 'c1', title: 'Compare prices', updatedAt: 5, state: 'done' },
  { id: 'c2', title: 'Trip ideas', updatedAt: 4, state: 'done' },
]

/** 90 §10: Export all and Delete all history live in Settings > Privacy & recording (HistoryTools), not in the popover. */
function setupTools(extra: (name: string, payload?: unknown) => unknown = () => undefined) {
  const invoke = vi.fn(async (name: string, payload?: unknown) => {
    const custom = extra(name, payload)
    if (custom !== undefined) return custom
    return name === 'chats.list' ? CHATS : { ok: true }
  })
  setIpcForTests({ invoke: invoke as never })
  appStore.set(s => ({ ...s, chats: CHATS as never, chatId: 'other' }))
  render(<HistoryTools />)
  return invoke
}

function setup(extra: (name: string, payload?: unknown) => unknown = () => undefined) {
  const invoke = vi.fn(async (name: string, payload?: unknown) => {
    const custom = extra(name, payload)
    if (custom !== undefined) return custom
    return name === 'chats.list' ? CHATS : { ok: true }
  })
  setIpcForTests({ invoke: invoke as never })
  appStore.set(s => ({ ...s, chats: CHATS as never, chatId: 'other' }))
  render(<ChatsButton />)
  fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
  return invoke
}

describe('groupChats with content hits', () => {
  it('a chat whose TITLE does not match still shows when what was said in it does', () => {
    const runs = { order: [], runs: {} } as never
    const hits = new Map([['c2', { id: 'c2', where: 'message' as const, snippet: 'cheapest flight to Lisbon' }]])
    expect(groupChats(CHATS as never, runs, 'lisbon').map(r => r.id)).toEqual([])
    expect(groupChats(CHATS as never, runs, 'lisbon', hits).map(r => r.id)).toEqual(['c2'])
    expect(groupChats(CHATS as never, runs, 'compare', hits).map(r => r.id)).toEqual(['c1', 'c2'].filter(id => id === 'c1' || hits.has(id)))
  })
})

describe('search by content in the popover', () => {
  it('asks the core once typing settles, then shows the chat with the matching snippet', async () => {
    vi.useFakeTimers()
    const invoke = setup((name) => (name === 'chats.search' ? [{ id: 'c2', where: 'message', snippet: 'cheapest flight to Lisbon', title: 'Trip ideas', updatedAt: 4 }] : undefined))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search chats' }), { target: { value: 'lisbon' } })
    expect(invoke.mock.calls.some(c => c[0] === 'chats.search')).toBe(false) // debounced
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(invoke).toHaveBeenCalledWith('chats.search', { query: 'lisbon' })
    expect(screen.getByText('Trip ideas')).toBeTruthy()
    expect(screen.getByTestId('chat-snippet').textContent).toContain('cheapest flight to Lisbon')
    expect(screen.queryByText('Compare prices')).toBeNull()
  })

  it('a one-letter query asks nothing; a failing search falls back to the title filter', async () => {
    vi.useFakeTimers()
    const invoke = setup((name) => { if (name === 'chats.search') throw new Error('boom'); return undefined })
    fireEvent.change(screen.getByRole('textbox', { name: 'Search chats' }), { target: { value: 'l' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(invoke.mock.calls.some(c => c[0] === 'chats.search')).toBe(false)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search chats' }), { target: { value: 'compare' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(screen.getByText('Compare prices')).toBeTruthy()
    expect(screen.queryByText('Trip ideas')).toBeNull()
  })
})

describe('Export all and Delete all history', () => {
  it('Export all builds the file from every chat with the messages and saves it through the shell', async () => {
    const invoke = setupTools((name) => (name === 'audit.export' ? { version: 1, chats: [] } : name === 'files.saveAs' ? { ok: true, path: 'C:/x.json' } : undefined))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export all' })) })
    expect(invoke).toHaveBeenCalledWith('audit.export', { messages: true })
    const save = invoke.mock.calls.find(c => c[0] === 'files.saveAs')
    expect(save?.[1]).toMatchObject({ mediaType: 'application/json' })
    expect(String((save?.[1] as { suggestedName: string }).suggestedName)).toMatch(/^acira-history-\d{4}-\d{2}-\d{2}\.json$/)
  })

  it('Delete all history asks first; Cancel deletes nothing', async () => {
    const invoke = setupTools()
    fireEvent.click(screen.getByRole('button', { name: 'Delete all history' }))
    expect(screen.getByRole('alertdialog', { name: 'Delete all history' })).toBeTruthy()
    expect(invoke.mock.calls.some(c => c[0] === 'chats.deleteAll')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog', { name: 'Delete all history' })).toBeNull()
    expect(invoke.mock.calls.some(c => c[0] === 'chats.deleteAll')).toBe(false)
  })

  it('confirming deletes, reloads the list and says how many went and how many were kept because they are running', async () => {
    const invoke = setupTools((name) => (name === 'chats.deleteAll' ? { ok: true, deleted: 4, skipped: 1 } : undefined))
    fireEvent.click(screen.getByRole('button', { name: 'Delete all history' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete everything' })) })
    expect(invoke).toHaveBeenCalledWith('chats.deleteAll')
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Deleted 4 chats; 1 still running was kept.'))
    expect(invoke.mock.calls.filter(c => c[0] === 'chats.list').length).toBeGreaterThanOrEqual(2)
  })

  it('the two buttons are disabled when there is no history', () => {
    setIpcForTests({ invoke: (async () => []) as never })
    appStore.set(s => ({ ...s, chats: [], chatId: 'x' }))
    render(<HistoryTools />)
    expect((screen.getByRole('button', { name: 'Export all' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Delete all history' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
