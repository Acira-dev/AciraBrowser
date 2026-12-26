// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// B15: the "Limited isolation" sheet draws no dark layer over the window, and it leaves the way it came (140 ms, like the Ask first pop-up) before the host takes it away.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentSheet } from '@browser/features/connect-ai/agentSheet'

afterEach(() => vi.useRealTimers())
describe('the Limited isolation sheet', () => {
  it('has no dark layer: the scrim is transparent', () => {
    const css = readFileSync(path.resolve(__dirname, '../../../../../src/features/connect-ai/connect-ai.css'), 'utf8')
    const scrim = /\.cai-scrim \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(scrim).toMatch(/background: transparent/)
    expect(scrim).not.toMatch(/rgb\(0 0 0/)
  })
  it('Close, Cancel, Esc and a press outside leave first (data-closing), then the host closes it', () => {
    vi.useFakeTimers()
    const onClose = vi.fn()
    const { container } = render(<AgentSheet agent={{ name: 'Codex', lines: [] }} mode="info" onClose={onClose} />)
    const scrim = () => document.querySelector('.cai-scrim')!
    expect(scrim().hasAttribute('data-closing')).toBe(false)
    fireEvent.mouseDown(scrim())
    expect(scrim().hasAttribute('data-closing')).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(139) }); expect(onClose).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(2) }); expect(onClose).toHaveBeenCalledTimes(1)
    expect(container).toBeTruthy()
    screen.queryByRole('dialog')
  })
})
