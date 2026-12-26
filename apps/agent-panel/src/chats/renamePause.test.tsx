// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The pause after a rename with about 2,500 chats (co-founder, 17 Dec: still about 1.2 s on live73, the goal under 0.5 s). LISTFAST builds only the changed row again, but two things still rebuilt
// every row: the list's clock was the minute (a list read in a new minute built all 2,500 rows, though a row's note and its day group only change with the day), and a chat that carries its sites or
// its import marker was built again by every list read (each read makes a new array / object for them). A row that is built formats its date too, and that was the costliest part of each row.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatsButton, rowRenders } from './ChatsPopover'
import { dateNote } from './rowWords'

const N = 400
beforeEach(() => { resetRunsForTests() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

async function openList(chats: () => ChatSummary[]) {
  setIpcForTests({ invoke: (async (name: string) => (name === 'chats.list' ? chats() : { ok: true })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never })
  appStore.set((s) => ({ ...s, chats: chats(), chatId: 'current' }))
  render(<ChatsButton />)
  fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
  await screen.findByText('Chat number 7')
}

describe('the rename pause: a list read builds only the rows that changed', () => {
  it('a list read in a new minute of the same day builds no row again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 17, 10, 0, 30))
    const base = new Date(2026, 11, 17, 9, 0, 0).getTime()
    let chats: ChatSummary[] = Array.from({ length: N }, (_, i) => ({ id: `c${i}`, title: `Chat number ${i}`, updatedAt: base - i * 3_600_000, state: 'done' as const }))
    await openList(() => chats)
    const before = rowRenders.n
    vi.setSystemTime(new Date(2026, 11, 17, 10, 1, 30)) // a minute later, the same day
    chats = chats.map((c) => (c.id === 'c7' ? { ...c, title: 'Renamed seven' } : { ...c }))
    await act(async () => { appStore.set((s) => ({ ...s, chats })) })
    await screen.findByText('Renamed seven')
    expect(rowRenders.n - before, `rows built after a rename of one chat of ${N}, in the next minute`).toBeLessThanOrEqual(3)
  })

  it('chats that carry their sites or an import marker are not built again by an equal list read', async () => {
    const base = Date.now()
    const mk = (): ChatSummary[] => Array.from({ length: N }, (_, i) => ({
      id: `c${i}`, title: `Chat number ${i}`, updatedAt: base - i * 1000, state: 'done' as const,
      ...(i % 2 === 0 ? { sites: ['shop.example', 'docs.example'] } : { readOnly: true, aiHistoryImport: { source: 'codex' as const, batchId: 'b1', sourceId: `s${i}`, importedAt: 1_700_000_000_000 } }),
    }))
    let chats = mk()
    await openList(() => chats)
    const before = rowRenders.n
    chats = mk().map((c) => (c.id === 'c7' ? { ...c, title: 'Renamed seven' } : c)) // a list read: new arrays and objects for every row, one title changed
    await act(async () => { appStore.set((s) => ({ ...s, chats })) })
    await screen.findByText('Renamed seven')
    expect(rowRenders.n - before, `rows built after a rename of one chat of ${N}`).toBeLessThanOrEqual(3)
  })

  it('opening another chat (or deleting the open one) builds only the two rows whose "current" mark changes', async () => {
    const base = Date.now()
    const chats: ChatSummary[] = Array.from({ length: N }, (_, i) => ({ id: `c${i}`, title: `Chat number ${i}`, updatedAt: base - i * 1000, state: 'done' as const }))
    await openList(() => chats)
    await act(async () => { appStore.set((s) => ({ ...s, chatId: 'c3' })) })
    const before = rowRenders.n
    await act(async () => { appStore.set((s) => ({ ...s, chatId: 'c9' })) })
    expect(rowRenders.n - before, `rows built when the open chat changed, of ${N}`).toBeLessThanOrEqual(3)
    expect(document.querySelector('.ap-chatrow[data-current]')?.textContent).toContain('Chat number 9')
  })

  it('the row\'s date note says exactly what it said before (the time today, Yesterday, the weekday, the date)', () => {
    const now = new Date(2026, 11, 17, 15, 0, 0).getTime()
    const at = [new Date(2026, 11, 17, 9, 5).getTime(), new Date(2026, 11, 16, 23, 59).getTime(), new Date(2026, 11, 13, 8, 0).getTime(), new Date(2026, 10, 2, 8, 0).getTime(), new Date(2025, 0, 30, 8, 0).getTime()]
    for (const t of at) {
      const d = new Date(t), diff = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000)
      const want = diff <= 0 ? d.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' }) : diff === 1 ? 'Yesterday' : diff < 7 ? d.toLocaleDateString('en', { weekday: 'short' }) : d.toLocaleDateString('en', { day: 'numeric', month: 'short' })
      expect(dateNote(t, now)).toBe(want)
      expect(dateNote(t, now)).toBe(want) // the second call (a kept formatter) says the same
    }
  })
})
