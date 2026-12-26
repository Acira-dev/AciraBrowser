// @vitest-environment jsdom
// UX2 item 3 (a): a message whose task start waits for Acira's server shows life within a second (the composer's own "answering" light, no new words); a normal start shows nothing extra.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAfter } from './ChatView'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('useAfter', () => {
  it('is false at first, true once the send has waited the threshold, and false again the moment it ends', () => {
    const { result, rerender } = renderHook(({ on }) => useAfter(on, 700), { initialProps: { on: true } })
    expect(result.current).toBe(false)
    act(() => { vi.advanceTimersByTime(699) })
    expect(result.current).toBe(false)
    act(() => { vi.advanceTimersByTime(2) })
    expect(result.current).toBe(true)
    rerender({ on: false })
    expect(result.current).toBe(false)
  })
  it('a send that started within the threshold never shows the light', () => {
    const { result, rerender } = renderHook(({ on }) => useAfter(on, 700), { initialProps: { on: true } })
    act(() => { vi.advanceTimersByTime(300) })
    rerender({ on: false })
    act(() => { vi.advanceTimersByTime(2000) })
    expect(result.current).toBe(false)
  })
})
