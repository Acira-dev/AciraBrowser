// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LAG-CHAT: a menu key opens on the mouse press (no wait for the release); the click after it does nothing more; Enter/Space (a click with detail 0) still act.
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { Composer } from '../chat/Composer'
import { pressOpens } from './pressOpens'

function Key() {
  const [open, setOpen] = useState(false)
  return <><button type="button" aria-expanded={open} {...pressOpens(() => setOpen(o => !o))}>Chats</button>{open && <div role="dialog">list</div>}</>
}
function Box() {
  const [value, setValue] = useState('')
  return <Composer value={value} onChange={setValue} busy={false} onSubmit={() => undefined} onStop={() => undefined} tabs={[]} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined} onClearTag={() => undefined} onClearSkill={() => undefined}
    aiButton={p => <button type="button" aria-expanded={p.open} onClick={() => p.onToggle()}>Claude</button>} aiSheet={p => <div role="group" aria-label="Your AI"><button type="button" onClick={p.onBack}>Back</button></div>} />
}
const mousePress = (el: Element) => { fireEvent.pointerDown(el, { button: 0, pointerType: 'mouse' }); fireEvent.mouseDown(el, { button: 0 }); fireEvent.mouseUp(el, { button: 0 }); fireEvent.click(el, { button: 0, detail: 1 }) }

describe('LAG-CHAT: menu keys open on the press', () => {
  it('a mouse press opens on pointerdown, and its click does not close it again', () => {
    render(<Key />)
    const key = screen.getByRole('button', { name: 'Chats' })
    fireEvent.pointerDown(key, { button: 0, pointerType: 'mouse' })
    expect(screen.getByRole('dialog')).toBeInTheDocument() // before the release
    fireEvent.click(key, { button: 0, detail: 1 })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    mousePress(key)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('Enter or Space (a click with detail 0) still opens and closes', () => {
    render(<Key />)
    const key = screen.getByRole('button', { name: 'Chats' })
    fireEvent.click(key, { detail: 0 }); expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(key, { detail: 0 }); expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('press, drag onto an item, release: the item is chosen; a release that did not move chooses nothing', () => {
    let chosen = 0
    function Menu() {
      const [open, setOpen] = useState(false)
      return <><button type="button" {...pressOpens(() => setOpen(o => !o))}>More</button>{open && <div role="menu"><button type="button" role="menuitem" onClick={() => { chosen++; setOpen(false) }}>Rename</button></div>}</>
    }
    render(<Menu />)
    const key = screen.getByRole('button', { name: 'More' })
    fireEvent.pointerDown(key, { button: 0, pointerType: 'mouse', clientX: 10, clientY: 10 })
    fireEvent.pointerUp(screen.getByRole('menuitem'), { button: 0, pointerType: 'mouse', clientX: 11, clientY: 12 }) // the menu came up under the pointer: no choice
    expect(chosen).toBe(0); expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(key, { button: 0, pointerType: 'mouse', clientX: 10, clientY: 10 }) // closes
    fireEvent.pointerDown(key, { button: 0, pointerType: 'mouse', clientX: 10, clientY: 10 }) // opens again
    fireEvent.pointerUp(screen.getByRole('menuitem'), { button: 0, pointerType: 'mouse', clientX: 40, clientY: 60 }) // dragged onto it
    expect(chosen).toBe(1)
  })
  it('a touch or pen press waits for its click as before', () => {
    render(<Key />)
    const key = screen.getByRole('button', { name: 'Chats' })
    fireEvent.pointerDown(key, { button: 0, pointerType: 'touch' }); expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(key, { detail: 1 }); expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
  it('in the box, the AI key opens its sheet on the press and the click leaves it open', () => {
    render(<Box />)
    const key = screen.getByRole('button', { name: 'Claude' })
    fireEvent.pointerDown(key, { button: 0, pointerType: 'mouse' })
    expect(screen.getByRole('group', { name: 'Your AI' })).toBeInTheDocument()
    fireEvent.click(key, { button: 0, detail: 1 })
    expect(screen.getByRole('group', { name: 'Your AI' })).toBeInTheDocument()
  })
})
