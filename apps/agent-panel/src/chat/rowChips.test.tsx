// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The mode in the message box says how far the AI may go; pressing it shows all three modes at once, each with what it means.
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import type { Posture } from '@contracts'
import { MODE_STAYS_MS, ModeButton, ModeSheet, POSTURE_CHIP } from './ChipRow'

function Both({ onChange, onDone = () => undefined }: { onChange: (p: Posture) => void; onDone?: () => void }) {
  const [open, setOpen] = useState(false)
  return <><ModeButton posture="ask_first" open={open} onToggle={next => setOpen(o => next ?? !o)} />{open && <ModeSheet posture="ask_first" onChange={onChange} onDone={onDone} />}</>
}

describe('the mode', () => {
  it('shows the mode and opens the three, each with what it means; the chosen one is marked', () => {
    expect(POSTURE_CHIP).toEqual({ read_only: 'Read only', ask_first: 'Ask first', skip_confirmations: 'Act freely' })
    const onChange = vi.fn()
    render(<Both onChange={onChange} />)
    const button = screen.getByRole('button', { name: 'Before acting: Ask first' })
    expect(button).toHaveTextContent('Ask first')
    fireEvent.click(button)
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.map(r => r.textContent)).toEqual(['Ask firstShows you the plan and its rules before it acts.', 'Read onlyReads and answers. Never clicks or types.', 'Act freelyStarts right away, no plan card. Payments and passwords still ask you.'])
    expect(rows.map(r => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(rows[2]!)
    expect(onChange).toHaveBeenCalledWith('skip_confirmations')
  })
  it('the list stays a moment after a press, so the mark is seen moving; a choice by key closes at once', () => {
    vi.useFakeTimers()
    try {
      const onDone = vi.fn()
      render(<Both onChange={() => undefined} onDone={onDone} />)
      fireEvent.click(screen.getByRole('button', { name: 'Before acting: Ask first' }))
      const rows = screen.getAllByRole('menuitemradio')
      fireEvent.keyDown(rows[1]!, { key: 'Enter' }); fireEvent.click(rows[1]!)
      expect(onDone).toHaveBeenCalledTimes(1)
      fireEvent.pointerDown(rows[2]!); fireEvent.click(rows[2]!)
      vi.advanceTimersByTime(MODE_STAYS_MS + 10)
      expect(onDone).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })
  it('the arrows move between the three and never choose', () => {
    const onChange = vi.fn()
    render(<Both onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Before acting: Ask first' }))
    const rows = screen.getAllByRole('menuitemradio')
    rows[0]!.focus()
    fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[1])
    fireEvent.keyDown(rows[1]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows[0])
    expect(onChange).not.toHaveBeenCalled()
  })
})
