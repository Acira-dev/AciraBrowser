// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW LOGIC L6 (24 Dec): a leaving surface keeps exactly what it had until it is gone. Chats row › Delete, then Escape, showed the row menu's words again while the plate left; More ›
// What it did left an empty grey plate over Activity (the rows faded 90 ms in, the plate stayed). Now a leaving popover keeps the content of its last open render, its rows leave with
// the plate, and the top line's menus keep their content whole while the glass goes back into its button.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { tr } from './tr'

// motion on: a closing surface is really still there while it leaves (the module's own presence calls its own motion check, so it is given here too)
vi.mock('./usePresence', async (orig) => {
  const { useEffect, useState } = await import('react')
  const usePresence = (show: boolean, exitMs = 140) => {
    const [was, setWas] = useState(show), [closing, setClosing] = useState(false)
    if (show !== was) { setWas(show); setClosing(!show) }
    useEffect(() => { if (!closing) return; const t = setTimeout(() => setClosing(false), exitMs); return () => clearTimeout(t) }, [closing, exitMs])
    return { mounted: show || closing, closing }
  }
  return { ...(await orig<typeof import('./usePresence')>()), motionAllowed: () => true, motionScale: () => 1, usePresence }
})
const { Popover } = await import('./Popover')

let setState: (s: { open: boolean; confirm: boolean }) => void = () => undefined
function Harness() {
  const [s, set] = useState({ open: true, confirm: true })
  setState = set
  return <Popover open={s.open} onClose={() => set({ open: false, confirm: false })} label="Row">{s.confirm ? <p>Delete this chat for good?</p> : <p>Rename</p>}</Popover>
}

describe('a leaving surface keeps exactly what it had until it is gone', () => {
  it('a popover that is closing still shows its last open content, though its owner already took the question back', () => {
    render(<Harness />)
    expect(screen.getByText('Delete this chat for good?')).toBeTruthy()
    act(() => setState({ open: false, confirm: false })) // Escape: the menu closes and the owner resets the question in the same moment
    const plate = document.querySelector('.ap-pop')!
    expect(plate.getAttribute('data-closing')).not.toBeNull() // it is leaving
    expect(plate).toHaveTextContent('Delete this chat for good?')
    expect(plate).not.toHaveTextContent('Rename')
  })
  it('the closing rule lets the rows leave with the plate, never before it', () => {
    const css = readFileSync(join(__dirname, 'motion/d-menu.css'), 'utf8')
    expect(css).not.toMatch(/\[data-closing\] > \* \{ animation: d-menu-kids-out/)
    expect(css).toMatch(/:is\(\.ap-pop, \.ap-ctxmenu\)\[data-closing\] \{ animation: d-menu-out/)
  })
  it('the top line\'s menus keep their content whole while the glass goes back into the button', () => {
    const src = readFileSync(join(__dirname, 'topMenu.ts'), 'utf8')
    const shrink = src.slice(src.indexOf('export function shrinkInto'), src.indexOf('export function', src.indexOf('export function shrinkInto') + 10))
    expect(shrink).not.toMatch(/au-top__in'\)\?\.animate\(\[\{ opacity: 1 \}, \{ opacity: 0 \}\]/)
  })
})

// the kept words are not live: a leaving plate is inert and stops what still reaches it, and the header's "…" opened again while it leaves never comes back armed
describe('what a leaving surface keeps is not live', () => {
  it('"…" › Delete › Escape › "…" at once shows "Delete", never the armed "Delete for good"', async () => {
    const { HeaderMore } = await import('../app/App')
    render(<HeaderMore expanded={false} onToggleExpand={() => undefined} chat={{ id: 'c1', title: 'Trip plans', updatedAt: 0 } as never} />)
    const more = screen.getByRole('button', { name: tr('pn.app.moreOptions') })
    fireEvent.click(more)
    fireEvent.click(screen.getByRole('menuitem', { name: tr('pn.app.deleteChat') }))
    expect(screen.getByRole('menuitem', { name: tr('pn.app.deleteThisChatForGood') })).toBeTruthy() // armed
    fireEvent.keyDown(window, { key: 'Escape' }) // it leaves (still mounted)
    fireEvent.click(more) // at once, while it is leaving
    expect(screen.queryByRole('menuitem', { name: tr('pn.app.deleteThisChatForGood') })).toBeNull()
    expect(screen.getByRole('menuitem', { name: tr('pn.app.deleteChat') })).toBeTruthy()
  })
  it('Enter twice on a confirming row runs the action once: the leaving plate is inert and stops the second press', () => {
    const action = vi.fn()
    function Row() {
      const [open, setOpen] = useState(true)
      return <Popover open={open} onClose={() => setOpen(false)} label="Row"><button type="button" onClick={() => { action(); setOpen(false) }}>Delete for good</button></Popover>
    }
    render(<Row />)
    const key = screen.getByText('Delete for good')
    fireEvent.click(key) // the first Enter: the action runs and the plate starts to leave
    fireEvent.click(key) // a second Enter while it leaves
    expect(action).toHaveBeenCalledTimes(1)
    const plate = document.querySelector('.ap-pop')!
    expect(plate.getAttribute('data-closing')).not.toBeNull()
    expect(plate.hasAttribute('inert')).toBe(true)
  })
})
