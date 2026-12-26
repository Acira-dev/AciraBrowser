// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ui/stepBack.ts, against the scripted backend: a menu of the top line (the Chats list, the more menu) lies over a question that waits. A press beside it, right where the question's main key is, closes the menu and answers nothing; no key reaches it either.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChat, newChatId } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { AFTER_PRESS_MS } from '../ui/stepBack'
import { App } from './App'

let bridge: MockBridge
beforeAll(() => { bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] }); window.aciraAgent = bridge; setIpcForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

const wait = (ms: number) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const dock = () => document.querySelector<HTMLElement>('.ap-dock')!
const answers = () => bridge.calls.filter(c => c.channel === 'acira-agent:approval.answer').length
const mainKey = () => screen.getByRole('alertdialog', { hidden: true }).querySelector<HTMLElement>('button[data-choice="allow_once"]')!
/** What a press at `el` hits: a browser looks through what is inert, to what lies around it. jsdom does not, so the test does. */
const hit = (el: HTMLElement): HTMLElement => { let at = el; for (let shut = at.closest('[inert]'); shut; shut = at.closest('[inert]')) at = shut.parentElement!; return at }
/** A person's press there: every step finds its own target; the click goes to what both ends of the press have in common. */
const pressAt = async (el: HTMLElement) => {
  const down = hit(el); await act(async () => { fireEvent.pointerDown(down) }); await act(async () => { fireEvent.mouseDown(down) })
  const up = hit(el); await act(async () => { fireEvent.pointerUp(up) }); await act(async () => { fireEvent.mouseUp(up) })
  let both: HTMLElement = down; while (!both.contains(up)) both = both.parentElement!
  await act(async () => { fireEvent.click(both) })
}
const MENUS = [['the Chats list', '.ap-chats-btn'], ['the more menu', '.ap-hmore > button[aria-label="More options"]']] as const
const keyOf = (sel: string) => document.querySelector<HTMLElement>(sel)!
const isOpen = (sel: string) => keyOf(sel).getAttribute('aria-expanded') === 'true'
/** A browser also takes the focus away from what becomes inert; jsdom leaves it there. */
const openMenu = async (sel: string) => { await act(async () => { fireEvent.click(keyOf(sel)) }); expect(isOpen(sel)).toBe(true); const at = document.activeElement; if (at instanceof HTMLElement && at.closest('[inert]')) act(() => at.blur()) }

describe('a question under a menu of the top line', () => {
  beforeEach(async () => {
    await bridge.invoke('acira-agent:stopAll'); await new Promise(r => setTimeout(r, 60)); resetRunsForTests(); bridge.calls.length = 0
    const id = newChatId(); appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } })); render(<App />); await screen.findByText(/What should I take care of\?/)
    const box = screen.getByLabelText('Message to Acira'); fireEvent.change(box, { target: { value: 'Order my usual coffee from bluebottle' } }); await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    const run = await screen.findByRole('button', { name: 'Run' }, { timeout: 5000 }); await act(async () => { fireEvent.click(run) })
    await screen.findByRole('alertdialog', {}, { timeout: 8000 }); await wait(400) // past the moment in which a fresh question takes no answer
  })

  it.each(MENUS)('%s: a press where its main key is closes the menu and answers nothing, also the second half of a double press; then the key works again', async (_, sel) => {
    expect(hit(mainKey())).toBe(mainKey())
    await openMenu(sel); expect(dock().hasAttribute('inert')).toBe(true)
    await pressAt(mainKey())
    expect(isOpen(sel)).toBe(false); expect(answers()).toBe(0)
    await pressAt(mainKey()); expect(answers()).toBe(0)
    await wait(AFTER_PRESS_MS + 50)
    expect(dock().hasAttribute('inert')).toBe(false); expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    await pressAt(mainKey()); await waitFor(() => expect(answers()).toBe(1))
  }, 20000)

  it.each(MENUS)('%s: closed by a key the box is back at once and can take the focus', async (_, sel) => {
    await openMenu(sel); expect(dock().hasAttribute('inert')).toBe(true)
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
    expect(isOpen(sel)).toBe(false); expect(dock().hasAttribute('inert')).toBe(false); expect(answers()).toBe(0)
    await wait(60); expect(document.activeElement).toBe(keyOf(sel))
    act(() => mainKey().focus()); expect(document.activeElement).toBe(mainKey())
  }, 20000)

  it('the line of another chat that waits is inert under the more menu and under the Chats list, and back with a key', async () => {
    await act(async () => { newChat() }); await waitFor(() => expect(document.querySelector('.ap-needs')).not.toBeNull())
    const line = () => document.querySelector<HTMLElement>('.ap-needs')!, waits = appStore.get().chatId
    expect(line().hasAttribute('inert')).toBe(false)
    for (const key of ['.ap-hmore > button[aria-haspopup="menu"]', '.ap-chats-btn']) {
      await act(async () => { fireEvent.click(document.querySelector(key)!) }); expect(line().hasAttribute('inert')).toBe(true)
      await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) }); expect(line().hasAttribute('inert')).toBe(false)
    }
    expect(appStore.get().chatId).toBe(waits)
  }, 20000)

  it('what opens from the box itself never makes it inert', async () => {
    const plus = dock().querySelector<HTMLElement>('.ap-composer button[aria-haspopup], .ap-composer button[aria-expanded]')
    if (plus) { await act(async () => { fireEvent.click(plus) }); expect(dock().hasAttribute('inert')).toBe(false) }
  }, 20000)
})
