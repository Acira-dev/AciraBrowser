// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, the founder's own 823-character task was read as a paste by its length alone, so the engine read nothing of it): the composer tells the core when the person TYPED the message.
// A structural fact: every edit since the box was empty came from the keyboard (input method, dictation, spell check), nothing was pasted or dropped, nothing filled the box from outside. Only then does
// the send carry `typed: true`; a paste, a draft put in the box by the app, or an edit with no input kind never does. The full send path against the scripted backend.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Posture } from '@contracts'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { App } from '../app/App'

const LONG = 'look im trying to order pcbs from a few manufacturers and see if they deliver to lebanon and how much it would cost, '.repeat(8).trim()

describe('the composer says when the person typed the message', () => {
  let bridge: MockBridge
  beforeAll(() => {
    bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
    window.aciraAgent = bridge
    setIpcForTests(undefined)
  })
  afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

  async function freshApp(posture: Posture = 'ask_first', draft = '') {
    await bridge.invoke('acira-agent:stopAll')
    await new Promise(r => setTimeout(r, 60))
    resetRunsForTests()
    bridge.calls.length = 0
    const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: { ...defaultPrefs(), posture, draft } } }))
    render(<App />)
    await screen.findByText(/What should I take care of\?/)
    return id
  }
  const field = () => screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
  /** one edit of the box, with the input kind and data the browser gives it */
  const edit = (value: string, inputType: string, data?: string) => { fireEvent.input(field(), { target: { value }, inputType, ...(data !== undefined ? { data } : {}) }) }
  /** typing: one keystroke after another, each adding its own character */
  const typeIn = (text: string) => { let now = field().value; for (const ch of text) { now += ch; edit(now, 'insertText', ch) } }
  const enter = async () => { await act(async () => { fireEvent.keyDown(field(), { key: 'Enter' }) }) }
  const sends = () => bridge.calls.filter(c => c.channel === 'acira-agent:send').map(c => c.payload as { text: string; typed?: boolean })
  const settle = async () => { await bridge.invoke('acira-agent:stopAll'); await new Promise(r => setTimeout(r, 450)) }

  it('typed on the keyboard, longer than 800 characters: the send says typed', async () => {
    await freshApp()
    expect(LONG.length).toBeGreaterThan(800)
    typeIn(LONG)
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).toMatchObject({ text: LONG, typed: true })
    await settle()
  }, 20000)

  it('typed, a word deleted, an input-method word and a line break: still typed', async () => {
    await freshApp()
    typeIn('find the cheapest shipping to lebanon for a smal')
    edit('find the cheapest shipping to lebanon for a ', 'deleteWordBackward')
    edit('find the cheapest shipping to lebanon for a board', 'insertCompositionText', 'board')
    edit('find the cheapest shipping to lebanon for a board\n', 'insertLineBreak')
    typeIn('thanks')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).toMatchObject({ text: 'find the cheapest shipping to lebanon for a board\nthanks', typed: true })
    await settle()
  }, 20000)

  it('what must not change: a replace command (a text service, not the keyboard) is not typing', async () => {
    await freshApp()
    typeIn('find shipping for a smal')
    edit('find shipping for a small board to lebanon please', 'insertReplacementText', 'small board to lebanon please')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)

  it('what must not change: one "keystroke" that adds a whole text (a tool typing the clipboard, an input method committing a copied text) is not typing', async () => {
    await freshApp()
    const copied = 'Dear customer, your order 4411 ships to Beirut on Monday, tracking number 7781-2290-11; the invoice is attached. '.repeat(3)
    edit(copied, 'insertText', copied)
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)

  it('what must not change: an edit that adds more than its own data is not typing', async () => {
    await freshApp()
    typeIn('find ')
    edit('find shipping to lebanon', 'insertText', 's')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)

  it('what must not change: a paste reported as an ordinary keystroke is still a paste (the paste event says so)', async () => {
    await freshApp()
    typeIn('compare ')
    fireEvent.paste(field(), { clipboardData: { getData: () => 'x', files: [] } })
    edit('compare x', 'insertText', 'x')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)

  it('what must not change: a pasted text brought back by undo after the box was emptied is not typing', async () => {
    await freshApp()
    edit('Dear customer, your order ships to Beirut', 'insertFromPaste', 'Dear customer, your order ships to Beirut')
    edit('', 'deleteContentBackward')
    edit('Dear customer, your order ships to Beirut', 'historyUndo')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)

  it('what must not change: words pasted into the box (even with typing around them) are never "typed"', async () => {
    await freshApp()
    typeIn('compare these: ')
    fireEvent.paste(field(), { clipboardData: { getData: () => 'Dear customer, your order 4411 ships to Beirut', files: [] } })
    edit('compare these: Dear customer, your order 4411 ships to Beirut', 'insertFromPaste')
    typeIn(' thanks')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)

  it('what must not change: a dropped text is never "typed"', async () => {
    await freshApp()
    edit('find shipping to lebanon', 'insertFromDrop')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)

  it('what must not change: an edit with no input kind is never "typed"', async () => {
    await freshApp()
    fireEvent.change(field(), { target: { value: 'find shipping to lebanon' } })
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)

  it('what must not change: a draft the app put in the box is not "typed", even with a word typed after it', async () => {
    await freshApp('ask_first', 'find shipping to lebanon for')
    expect(field().value).toBe('find shipping to lebanon for')
    typeIn(' pcbs')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).not.toHaveProperty('typed')
    await settle()
  }, 20000)
})
