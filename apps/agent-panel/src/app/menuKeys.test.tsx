// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 KBD-3 / KBD-4 / STP-1: menus take focus and walk by keyboard, the shortcuts sheet traps Tab, a stop offers Resume.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appStore } from '../state/app'
import { useMenuKeys } from '../ui/useMenuKeys'
import { ShortcutsSheet } from './ShortcutsSheet'

function Menu() {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useMenuKeys(menu, open, trigger)
  return (
    <div>
      <button ref={trigger} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>More</button>
      {open && (
        <div ref={menu} role="menu" aria-label="Rows" onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }}>
          <button type="button" role="menuitem">One</button>
          <button type="button" role="menuitem" disabled>Off</button>
          <button type="button" role="menuitem">Two</button>
          <button type="button" role="menuitem">Three</button>
        </div>
      )}
    </div>
  )
}

const frame = () => act(async () => { await new Promise(r => requestAnimationFrame(() => r(undefined))) })

describe('menus are focus-managed (KBD-3)', () => {
  it('the first row takes focus, Up / Down / Home / End walk the enabled rows, and focus goes back to the button', async () => {
    render(<Menu />)
    const more = screen.getByRole('button', { name: 'More' })
    more.focus()
    fireEvent.click(more)
    await frame()
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'One' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Two' })) // the disabled row is skipped
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Three' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'One' })) // wraps
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Three' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await frame(); await frame()
    expect(document.activeElement).toBe(more)
  })
})

describe('the shortcuts sheet is a focus trap (KBD-4)', () => {
  it('focus moves into the sheet, Tab stays inside it, Esc closes it and focus returns', async () => {
    render(<button type="button">Behind</button>)
    const behind = screen.getByRole('button', { name: 'Behind' })
    behind.focus()
    const view = render(<ShortcutsSheet />)
    act(() => { appStore.set(s => ({ ...s, shortcutsOpen: true })) })
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    for (let i = 0; i < 4; i++) {
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(behind)
    view.unmount()
  })
})

// A2-22 (the design audit of 25 Dec): the greeting and the starters showed through the sheet's 92 % plate; its close key stood beside the title (at x 165) while the Rules sheet's stands at the far
// right; the full bar of a page stood beside the rows all the time; and a key's chip was centred on a sentence of two lines instead of standing on its first line.
describe('the shortcuts sheet reads like the Rules sheet (A2-22)', () => {
  const sheet = (name: string): string => readFileSync(join(__dirname, '..', 'ui', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  it('its plate is the solid kind of its material, and the chat under it steps back to nothing while it is open', () => {
    expect(sheet('r101-frost.css')).toContain('.app .ap-shortcuts.ap-sheet { --ap-float-bg: var(--ap-float-solid); --ap-float-filter: none; }')
    expect(readFileSync(join(__dirname, 'ShortcutsSheet.tsx'), 'utf8')).toContain("useHeadMenu('menu', !!open)")
  })
  it('the close key is the last thing of the title line, at its far end; the list scrolls with the thin thumb of the Rules sheet, not the bar of a page', async () => {
    const view = render(<ShortcutsSheet />)
    act(() => { appStore.set(s => ({ ...s, shortcutsOpen: true })) })
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    const head = dialog.querySelector('.ap-sheet__head')!, close = screen.getByRole('button', { name: /close/i })
    expect(head.lastElementChild).toBe(close)
    expect(sheet('styles.css')).toContain('.ap-shortcuts .ap-sheet__head > .ap-icon-btn { margin-inline-start: auto; }')
    expect(dialog.querySelector('.ap-sheet__body')!.classList.contains('rs-body')).toBe(true)
    act(() => { appStore.set(s => ({ ...s, shortcutsOpen: false })) })
    view.unmount()
  })
  it('a key\'s chip stands on the first line of its sentence; a row of one line is as high as it was', () => {
    const row = /\.ap-keys div \{([^}]*)\}/.exec(sheet('styles.css'))?.[1] ?? ''
    expect(row).toContain('align-items: baseline;')
    expect(row).toMatch(/box-sizing: border-box; min-height: 32px; padding-block: 6px;/)
  })
})

// R101 W-UX: the STP-1 "Task stopped · Resume" toast is gone: the thread's own stopped line carries the ONE next step (RunBlock StoppedLine)
