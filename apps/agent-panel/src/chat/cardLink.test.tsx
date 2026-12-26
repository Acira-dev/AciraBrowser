// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// CARD1: the "Acira's safety server can't be reached" card of a refused start turns into a calm "it is back" line with the same Try again button, by itself, when the shell says the link is back. It never starts the task
// (the person may have moved on); a task that is starting or running in the chat makes the old card quiet (no button); nothing is read or polled while no such card is on screen.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { guardLinkStore, setGuardAway } from '../state/guardLink'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import type { RunEvent } from '@contracts'
import { tr } from '../ui/tr'
import { ChatError, isAwayStart } from './ChatError'

const AWAY = new Error('guard_away_limit: Acira\'s safety server can\'t be reached, so the task did not start.')
const OTHER = new Error('guard_device_limit: Your plan allows fewer linked computers.')
const invoke = vi.fn()
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const ev = (runId: string, chatId: string, state: string, at: number, seq = 1): RunEvent => ({ runId, chatId, seq, at, type: 'run.state', state } as RunEvent)
const backTitle = () => tr('pn.chat.ChatError.awayBackTitle')
const awayTitle = () => tr('pn.chat.ChatError.awayStartTitle')

beforeEach(() => {
  invoke.mockReset(); invoke.mockResolvedValue({ away: true })
  setIpcForTests({ available: true, invoke: invoke as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  resetRunsForTests()
  appStore.set(s => ({ ...s, chatId: 'A' }))
  guardLinkStore.set({ away: true })
})
afterEach(() => { setIpcForTests(undefined) })

describe('CARD1 the "can\'t be reached" card follows the link', () => {
  it('away: the card as it always was; back: a calm line with Try again; away again: the old card', async () => {
    const retry = vi.fn()
    render(<ChatError error={AWAY} onRetry={retry} />)
    await flush()
    expect(screen.getByText(awayTitle())).toBeTruthy()
    act(() => setGuardAway(false))
    expect(screen.getByText(backTitle())).toBeTruthy()
    expect(screen.queryByText(awayTitle())).toBeNull()
    expect(screen.getByTestId('error-card').getAttribute('role')).toBe('status')
    fireEvent.click(screen.getByRole('button', { name: tr('error.tryAgain') }))
    expect(retry).toHaveBeenCalledTimes(1) // only the person's press starts it again
    act(() => setGuardAway(true))
    expect(screen.getByText(awayTitle())).toBeTruthy()
    expect(screen.getByTestId('error-card').getAttribute('role')).toBe('alert')
  })

  it('back alone never starts anything', async () => {
    const retry = vi.fn()
    render(<ChatError error={AWAY} onRetry={retry} />)
    await flush()
    act(() => setGuardAway(false))
    await flush()
    expect(retry).not.toHaveBeenCalled()
    expect(invoke.mock.calls.filter(c => c[0] !== 'guard.link')).toEqual([])
  })

  it('a task already sent again (starting) or started after the card: quiet, no button, away or back', async () => {
    const { rerender } = render(<ChatError error={AWAY} onRetry={vi.fn()} quiet />)
    await flush()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(awayTitle())).toBeTruthy()
    act(() => setGuardAway(false))
    expect(screen.getByText(backTitle())).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    rerender(<ChatError error={AWAY} onRetry={vi.fn()} errorAt={1000} />)
    expect(screen.getByRole('button', { name: tr('error.tryAgain') })).toBeTruthy()
    act(() => ingestEvents([ev('r2', 'A', 'running', 5000)])) // the person sent it again: a run began after the card
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('two chats with cards: each reads its own runs; the link flag is shared, the quiet is per chat', async () => {
    act(() => ingestEvents([ev('rB', 'B', 'running', 5000)]))
    const view = render(<ChatError error={AWAY} onRetry={vi.fn()} errorAt={1000} />)
    await flush()
    expect(screen.getByRole('button', { name: tr('error.tryAgain') })).toBeTruthy() // chat A: nothing started there
    act(() => appStore.set(s => ({ ...s, chatId: 'B' })))
    expect(screen.queryByRole('button')).toBeNull() // chat B: a task began after its card
    act(() => setGuardAway(false))
    expect(screen.getByText(backTitle())).toBeTruthy()
    act(() => appStore.set(s => ({ ...s, chatId: 'A' })))
    expect(screen.getByText(backTitle())).toBeTruthy()
    expect(screen.getByRole('button', { name: tr('error.tryAgain') })).toBeTruthy()
    view.unmount()
  })

  it('a card that is not about the safety server is untouched by the link', async () => {
    render(<ChatError error={OTHER} onRetry={vi.fn()} />)
    await flush()
    act(() => setGuardAway(false))
    expect(screen.queryByText(backTitle())).toBeNull()
    expect(isAwayStart(OTHER.message)).toBe(false)
    expect(isAwayStart(AWAY.message)).toBe(true)
    expect(isAwayStart('guard_unavailable: Acira\'s safety server isn\'t ready')).toBe(true)
  })

  it('after a panel reload the card reads the core once; no timer, nothing without a card', async () => {
    vi.useFakeTimers()
    try {
      invoke.mockResolvedValue({ away: false }) // the server is already back when the panel opens
      const { unmount } = render(<ChatError error={AWAY} onRetry={vi.fn()} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(invoke).toHaveBeenCalledTimes(1)
      expect(invoke).toHaveBeenCalledWith('guard.link')
      expect(screen.getByText(backTitle())).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
      expect(invoke).toHaveBeenCalledTimes(1) // no polling while the card is on screen
      unmount()
      invoke.mockClear()
      render(<ChatError error={OTHER} onRetry={vi.fn()} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
      expect(invoke).not.toHaveBeenCalled() // other cards never read the link
    } finally { vi.useRealTimers() }
  })

  it('a failed read keeps the card as it was', async () => {
    invoke.mockRejectedValue(new Error('ipc closed'))
    render(<ChatError error={AWAY} onRetry={vi.fn()} />)
    await flush()
    expect(screen.getByText(awayTitle())).toBeTruthy()
  })
})
