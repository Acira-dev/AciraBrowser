// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// NIGHT2-A row 3: Escape and a click away close every menu of the panel (one shared behaviour, ui/Popover.tsx) and focus goes back to the button that opened it.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { Popover } from './Popover'

function Menu({ children }: { children?: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const t = useRef<HTMLButtonElement>(null)
  return <><button ref={t} data-testid="trig" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>More</button><button data-testid="away">away</button>
    <Popover open={open} onClose={() => setOpen(false)} triggerRef={t} side="bottom" label="More">{children ?? <button data-testid="row">Row</button>}</Popover></>
}
const raf = () => act(async () => { await new Promise(r => setTimeout(r, 40)) })
afterEach(cleanup)

describe('every menu: Escape and click-away close it and give focus back', () => {
  it('Escape on the focused row closes it; the opener has focus', async () => {
    render(<Menu />)
    fireEvent.click(screen.getByTestId('trig')); await raf()
    expect(screen.getByTestId('trig').getAttribute('aria-expanded')).toBe('true')
    const row = screen.getByTestId('row'); row.focus()
    fireEvent.keyDown(row, { key: 'Escape' }); await raf()
    expect(screen.getByTestId('trig').getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(screen.getByTestId('trig'))
  })
  it('Escape with focus on the page body (a real click on the trigger can leave it there) still closes it', async () => {
    render(<Menu />)
    fireEvent.click(screen.getByTestId('trig')); await raf()
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(document.body, { key: 'Escape' }); await raf()
    expect(screen.getByTestId('trig').getAttribute('aria-expanded')).toBe('false')
  })
  it('a press away closes it (mouse and pen/touch)', async () => {
    render(<Menu />)
    fireEvent.click(screen.getByTestId('trig')); await raf()
    fireEvent.pointerDown(screen.getByTestId('away')); await raf()
    expect(screen.getByTestId('trig').getAttribute('aria-expanded')).toBe('false')
  })
})
