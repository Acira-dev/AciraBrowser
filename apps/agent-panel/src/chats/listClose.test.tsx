// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LISTCLOSE (live68, 2,478 chats): "Rename..." and "Delete chat..." on a row of the Chats list closed the whole list a moment later, before the name could be typed or Delete pressed. The row's More menu is an
// anchored popover drawn through a portal into the panel's top layer, so it is not inside the list's DOM, and the press on it counted as a press OUTSIDE the list (the list's document handler).
// These tests press the way a mouse does (pointerdown, mousedown, mouseup, click on the row's text), which the older tests (a bare click) never did.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatsButton } from './ChatsPopover'

const DAY = 86_400_000
const chat = (id: string, title: string, updatedAt: number): ChatSummary => ({ id, title, updatedAt, state: 'done' })
const settle = (ms = 400) => act(async () => { await new Promise((r) => setTimeout(r, ms)) }) // longer than a popover's exit animation

/** A real mouse press on a control: pointerdown and mousedown on the element's own text, then mouseup and click. */
const press = async (el: HTMLElement) => {
  const target = (el.querySelector('.acira-menu-title') as HTMLElement | null) ?? el
  await act(async () => {
    fireEvent.pointerDown(target); fireEvent.mouseDown(target); fireEvent.pointerUp(target); fireEvent.mouseUp(target); fireEvent.click(target)
  })
}

let chats: ChatSummary[]
const setup = () => {
  const invoke = vi.fn(async (name: string) => (name === 'chats.list' ? chats : { ok: true }))
  setIpcForTests({ invoke: invoke as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never })
  appStore.set((s) => ({ ...s, chats, chatId: 'current' }))
  render(<ChatsButton />)
  fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
  return invoke
}
const listIsOpen = () => screen.queryByRole('dialog', { name: 'Chats' }) !== null
const openRowMenu = async (title: string) => { await act(async () => { fireEvent.click(await screen.findByRole('button', { name: `More for ${title}` })) }) }

beforeEach(() => {
  resetRunsForTests()
  chats = [chat('c1', 'Compare prices', Date.now() - 1000), chat('c2', 'Plan the trip', Date.now() - 2000)]
})
afterEach(() => setIpcForTests(undefined))

describe('the Chats list stays open while a row is renamed or deleted', () => {
  it('a mouse press on Rename in the row menu leaves the list open with the name box focused and keeping what is typed', async () => {
    setup()
    await openRowMenu('Compare prices')
    await press(await screen.findByRole('button', { name: 'Rename chat Compare prices' }))
    await settle()
    expect(listIsOpen()).toBe(true)
    const box = screen.getByRole('textbox', { name: /Rename chat/ }) as HTMLInputElement
    expect(document.activeElement).toBe(box)
    fireEvent.change(box, { target: { value: 'Headphones for the gym' } })
    await settle()
    expect(listIsOpen()).toBe(true)
    expect((screen.getByRole('textbox', { name: /Rename chat/ }) as HTMLInputElement).value).toBe('Headphones for the gym')
  })

  it('a mouse press on Delete chat in the row menu leaves the list open and the question stays until Delete or Cancel is pressed', async () => {
    setup()
    await openRowMenu('Compare prices')
    await press(await screen.findByRole('button', { name: 'Delete chat Compare prices' }))
    await settle()
    expect(listIsOpen()).toBe(true)
    expect(document.querySelector('.ap-chatrow-confirm')).not.toBeNull()
    expect(screen.getByRole('dialog', { name: /Actions for/ })).toBeTruthy()
  })

  it('Escape cancels the name first; the list closes on the next Escape', async () => {
    setup()
    await openRowMenu('Compare prices')
    await press(await screen.findByRole('button', { name: 'Rename chat Compare prices' }))
    await settle()
    const box = screen.getByRole('textbox', { name: /Rename chat/ })
    fireEvent.keyDown(box, { key: 'Escape' })
    await settle()
    expect(screen.queryByRole('textbox', { name: /Rename chat/ })).toBeNull()
    expect(listIsOpen()).toBe(true)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await settle()
    expect(listIsOpen()).toBe(false)
  })

  it('Escape with the row menu open closes the menu first and leaves the list', async () => {
    setup()
    await openRowMenu('Compare prices')
    expect(screen.getByRole('dialog', { name: /Actions for/ })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await settle()
    expect(screen.queryByRole('dialog', { name: /Actions for/ })).toBeNull()
    expect(listIsOpen()).toBe(true)
  })

  it('a press away from the list and its menu still closes it', async () => {
    setup()
    await openRowMenu('Compare prices')
    await press(document.body)
    await settle()
    expect(listIsOpen()).toBe(false)
  })

  it('a refresh that rebuilds the row (the chat moves to another day group) keeps the typed name, the focus and the caret', async () => {
    setup()
    await openRowMenu('Compare prices')
    await press(await screen.findByRole('button', { name: 'Rename chat Compare prices' }))
    await settle()
    const box = screen.getByRole('textbox', { name: /Rename chat/ }) as HTMLInputElement
    fireEvent.change(box, { target: { value: 'Headphones for the gym' } })
    box.setSelectionRange(5, 5)
    fireEvent.select(box)
    // the list arrives again with this chat three days older: it is in another group now, so its row is a new component
    await act(async () => { appStore.set((s) => ({ ...s, chats: [chat('c1', 'Compare prices', Date.now() - 3 * DAY), chat('c2', 'Plan the trip', Date.now() - 2000)] })) })
    await settle()
    expect(listIsOpen()).toBe(true)
    const again = screen.getByRole('textbox', { name: /Rename chat/ }) as HTMLInputElement
    expect(again.value).toBe('Headphones for the gym')
    expect(document.activeElement).toBe(again)
    expect([again.selectionStart, again.selectionEnd]).toEqual([5, 5])
  })

  it('the chat being renamed deleted elsewhere: the row goes cleanly and the list stays', async () => {
    setup()
    await openRowMenu('Compare prices')
    await press(await screen.findByRole('button', { name: 'Rename chat Compare prices' }))
    await settle()
    await act(async () => { appStore.set((s) => ({ ...s, chats: [chat('c2', 'Plan the trip', Date.now() - 2000)] })) })
    await settle()
    expect(screen.queryByRole('textbox', { name: /Rename chat/ })).toBeNull()
    expect(listIsOpen()).toBe(true)
    expect(screen.getByText('Plan the trip')).toBeTruthy()
  })
})
