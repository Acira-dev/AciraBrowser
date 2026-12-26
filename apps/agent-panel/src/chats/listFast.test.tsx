// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LISTFAST (live71, 2,481 chats): a rename, or a status change of ONE chat, rebuilt every row of the list (groupChats makes new row objects each time) and the panel stood still for 3 to 5 s.
// Only the changed row is built again now.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatsButton, rowRenders } from './ChatsPopover'

const N = 400
const mk = (): ChatSummary[] => Array.from({ length: N }, (_, i) => ({ id: `c${i}`, title: `Chat number ${i}`, updatedAt: Date.now() - i * 1000, state: 'done' as const }))
beforeEach(() => { resetRunsForTests() })
afterEach(() => { vi.restoreAllMocks() })

describe('LISTFAST: one changed chat rebuilds one row', () => {
  it(`with ${N} chats a rename and a status change build only the changed rows, and the names still show`, async () => {
    let chats = mk()
    setIpcForTests({ invoke: (async (name: string) => (name === 'chats.list' ? chats : { ok: true })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never })
    appStore.set((s) => ({ ...s, chats, chatId: 'current' }))
    render(<ChatsButton />)
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    await screen.findByText('Chat number 7')
    const before = rowRenders.n
    expect(before).toBeGreaterThanOrEqual(N)
    chats = chats.map((c) => (c.id === 'c7' ? { ...c, title: 'Renamed seven' } : { ...c })) // a list reload: NEW objects for every row, one title changed
    await act(async () => { appStore.set((s) => ({ ...s, chats })) })
    await screen.findByText('Renamed seven')
    const built = rowRenders.n - before
    expect(built, `rows built after a rename of one chat of ${N}`).toBeLessThanOrEqual(3)
    const mid = rowRenders.n
    chats = chats.map((c) => (c.id === 'c9' ? { ...c, state: 'stopped' as const } : { ...c }))
    await act(async () => { appStore.set((s) => ({ ...s, chats })) })
    expect(rowRenders.n - mid, 'rows built after a status change of one chat').toBeLessThanOrEqual(3)
  })
})
