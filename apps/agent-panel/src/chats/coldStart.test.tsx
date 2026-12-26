// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A4 row 15 (chat history): on a cold start the list is empty BEFORE the first chats.list answer. That is "not loaded yet", never "No chats yet": no empty state flashes; after the first
// answer (or a failure) it is rows or the empty state.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore, loadChats } from '../state/app'
import { ChatsColumn } from './ChatsColumn'
import { chatsColumnStore, paneStore } from './rowWords'

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true }); paneStore.set(() => ({ width: 1400 })); chatsColumnStore.set(() => ({ choice: 'open' }))
  appStore.set(s => ({ ...s, surface: 'page', chats: [], chatsLoaded: false }))
})
afterEach(() => { vi.useRealTimers() })

describe('chat history on a cold start', () => {
  it('shows no "No chats yet" before the first answer; bars only after ~150 ms; then the rows', async () => {
    let answer: (v: unknown) => void = () => undefined
    let asked = 0 // the first request waits for the answer; one asked again behind it (callers that arrive meanwhile share one more) is answered with the same list
    const list = [{ id: 'c1', title: 'First chat', updatedAt: 5, state: 'done' }]
    setIpcForTests({ invoke: ((name: string) => (name === 'chats.list' ? (asked++ === 0 ? new Promise(r => { answer = r }) : Promise.resolve(list)) : Promise.resolve(null))) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
    const { container } = render(<ChatsColumn />)
    expect(screen.queryByText('No chats yet')).toBeNull()
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
    const pending = loadChats()
    act(() => { vi.advanceTimersByTime(200) })
    expect(screen.queryByText('No chats yet')).toBeNull()
    expect(screen.getByTestId('list-skeleton')).toHaveAttribute('aria-hidden', 'true')
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    await act(async () => { answer([{ id: 'c1', title: 'First chat', updatedAt: 5, state: 'done' }]); await pending })
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
    expect(screen.getByText('First chat')).toBeInTheDocument()
  })
  it('after an answer with no chats (or a failed one) it is the empty state, not bars for ever', async () => {
    setIpcForTests({ invoke: (async () => { throw new Error('offline') }) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
    render(<ChatsColumn />)
    await act(async () => { await loadChats() })
    expect(appStore.get().chatsLoaded).toBe(true)
    expect(screen.getByText('No chats yet')).toBeInTheDocument()
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
  })
})
