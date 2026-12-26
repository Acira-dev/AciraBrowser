// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FIX3 (PERSONA1 P2-10): a dropped connection while a task runs says one plain sentence after a few seconds, and the line goes when the connection is back.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionLine, CONNECTION_LOST_AFTER_MS } from './ConnectionLine'

const setOnline = (on: boolean): void => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => on })
  window.dispatchEvent(new Event(on ? 'online' : 'offline'))
}

beforeEach(() => { vi.useFakeTimers(); setOnline(true) })
afterEach(() => { cleanup(); vi.useRealTimers(); setOnline(true) })

describe('FIX3: the dropped-connection line', () => {
  it('says nothing while the connection is up', () => {
    render(<ConnectionLine active />)
    act(() => { vi.advanceTimersByTime(CONNECTION_LOST_AFTER_MS * 3) })
    expect(screen.queryByTestId('connection-line')).toBeNull()
  })

  it('says one plain sentence a few seconds after the connection drops, and not before', () => {
    render(<ConnectionLine active />)
    act(() => setOnline(false))
    act(() => { vi.advanceTimersByTime(CONNECTION_LOST_AFTER_MS - 200) })
    expect(screen.queryByTestId('connection-line')).toBeNull()
    act(() => { vi.advanceTimersByTime(400) })
    const line = screen.getByTestId('connection-line')
    expect(line.getAttribute('role')).toBe('status')
    expect(line.textContent).toBe('The connection dropped. The agent will continue when it is back.')
  })

  it('a short drop that is back before the delay never shows a line', () => {
    render(<ConnectionLine active />)
    act(() => setOnline(false))
    act(() => { vi.advanceTimersByTime(1500) })
    act(() => setOnline(true))
    act(() => { vi.advanceTimersByTime(CONNECTION_LOST_AFTER_MS * 2) })
    expect(screen.queryByTestId('connection-line')).toBeNull()
  })

  it('clears the moment the connection is back', () => {
    render(<ConnectionLine active />)
    act(() => setOnline(false))
    act(() => { vi.advanceTimersByTime(CONNECTION_LOST_AFTER_MS + 100) })
    expect(screen.getByTestId('connection-line')).toBeTruthy()
    act(() => setOnline(true))
    expect(screen.queryByTestId('connection-line')).toBeNull()
  })

  it('shows nothing for a task that is not running (finished, stopped or waiting on the person)', () => {
    render(<ConnectionLine active={false} />)
    act(() => setOnline(false))
    act(() => { vi.advanceTimersByTime(CONNECTION_LOST_AFTER_MS * 3) })
    expect(screen.queryByTestId('connection-line')).toBeNull()
  })

  it('a connection that is already down when the task starts is read at once', () => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false })
    render(<ConnectionLine active />)
    act(() => { vi.advanceTimersByTime(CONNECTION_LOST_AFTER_MS + 100) })
    expect(screen.getByTestId('connection-line')).toBeTruthy()
  })
})
