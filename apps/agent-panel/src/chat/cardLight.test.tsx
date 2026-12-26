// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES A (the card light): the small plan-card icon after the mode chip says, before Enter, whether a plan card comes first for the words in the box, and lets the person ask for one for THIS message.
// Component tests of every state and click, then the send path against the scripted backend: only the forced states put `forceCard` (and the per-message posture) on the request; the next message goes back to the chosen mode.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Posture } from '@contracts'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { App } from '../app/App'
import { CardLight, useCardForceReset } from './CardLight'
import { cardForceOf, setCardForce, takeCardForce } from './cardForce'

const ACT = 'Cancel my netflix subscription' // an acting message
const ASK = 'What is the capital of France?' // a question: no card under Ask first

/** The switch as the message box has it: the reset is always there, the switch only while the mode choice is open. */
function Box({ chatId, draft, posture }: { chatId: string; draft: string; posture: Posture }) { useCardForceReset(chatId, draft); return <CardLight chatId={chatId} draft={draft} posture={posture} /> }
function mount(draft: string, posture: Posture, chatId = 'chat-light') {
  const view = render(<Box chatId={chatId} draft={draft} posture={posture} />)
  const again = (next: string, p: Posture = posture) => view.rerender(<Box chatId={chatId} draft={next} posture={p} />)
  return { ...view, again, button: () => screen.getByRole('menuitemcheckbox') }
}
const state = (b: HTMLElement) => b.getAttribute('data-state')
const none = () => expect(screen.queryByRole('menuitemcheckbox')).toBeNull()

afterEach(() => { vi.useRealTimers(); setCardForce('chat-light', false) })

describe('the plan switch under the modes: it is there only where there is a choice', () => {
  it('an acting message under Ask first gets its plan anyway, and Read only has nothing to plan: no switch', () => {
    const { again } = mount(ACT, 'ask_first')
    none()
    again(ACT, 'read_only')
    none()
  })

  it('a question under Ask first has no plan: the switch is off; on asks for one for this message, off withdraws it', async () => {
    const { button } = mount(ASK, 'ask_first')
    expect(state(button())).toBe('dim')
    expect(button()).toHaveTextContent('Show me the plan first')
    expect(button()).toHaveTextContent('Only for this message')
    expect(button()).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(button())
    expect(cardForceOf('chat-light')).toBe(true)
    await waitFor(() => expect(state(button())).toBe('forced'))
    expect(button()).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(button())
    expect(cardForceOf('chat-light')).toBe(false)
    await waitFor(() => expect(state(button())).toBe('dim'))
  })

  it('Act freely: off; on plans THIS message first (Ask first for it), off undoes', async () => {
    const { button } = mount(ACT, 'skip_confirmations')
    expect(state(button())).toBe('free')
    expect(button()).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(button())
    await waitFor(() => expect(state(button())).toBe('free_on'))
    expect(button()).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(button())
    await waitFor(() => expect(state(button())).toBe('free'))
  })

  it('the flag is per message: it goes when the words are emptied', async () => {
    const { button, again } = mount(ASK, 'ask_first')
    fireEvent.click(button())
    await waitFor(() => expect(state(button())).toBe('forced'))
    again('')
    expect(cardForceOf('chat-light')).toBe(false)
    await waitFor(() => none()) // nothing to choose about in an empty box
    again(ASK)
    await waitFor(() => expect(state(button())).toBe('dim'))
  })

  it('takeCardForce reads and clears (the send takes it with the message)', () => {
    setCardForce('chat-x', true)
    expect(takeCardForce('chat-x')).toBe(true)
    expect(takeCardForce('chat-x')).toBe(false)
  })
})

describe('the card light: what the send carries', () => {
  let bridge: MockBridge
  beforeAll(() => {
    bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
    window.aciraAgent = bridge
    setIpcForTests(undefined)
  })
  afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

  async function freshApp(posture: Posture) {
    await bridge.invoke('acira-agent:stopAll')
    await new Promise(r => setTimeout(r, 60))
    resetRunsForTests()
    bridge.calls.length = 0
    const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: { ...defaultPrefs(), posture } } }))
    render(<App />)
    await screen.findByText(/What should I take care of\?/)
    return id
  }
  const field = () => screen.getByLabelText('Message to Acira')
  const light = () => document.querySelector<HTMLButtonElement>('.ap-cardlight')!
  const type = async (text: string) => { fireEvent.change(field(), { target: { value: text } }); await act(async () => { await Promise.resolve() }) }
  const openMode = () => { if (!document.querySelector('.ap-modes-pop')) fireEvent.click(screen.getByRole('button', { name: /^Before acting:/ })) }
  const enter = async () => { await act(async () => { fireEvent.keyDown(field(), { key: 'Enter' }) }) }
  const sends = () => bridge.calls.filter(c => c.channel === 'acira-agent:send').map(c => c.payload as { text: string; posture: string; forceCard?: boolean })
  const settle = async () => { await bridge.invoke('acira-agent:stopAll'); await new Promise(r => setTimeout(r, 450)) }

  it('Ask first, a question, the light pressed: the message carries forceCard; the next one does not', async () => {
    const id = await freshApp('ask_first')
    await type(ASK)
    openMode()
    await waitFor(() => expect(state(light())).toBe('dim'))
    fireEvent.click(light())
    await waitFor(() => expect(state(light())).toBe('forced'))
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).toMatchObject({ text: ASK, posture: 'ask_first', forceCard: true })
    expect(cardForceOf(id)).toBe(false)
    await settle()
    await type('And of Spain?')
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(2))
    expect(sends()[1]!.posture).toBe('ask_first')
    expect(sends()[1]).not.toHaveProperty('forceCard')
  }, 20000)

  it('Act freely, the light pressed: THIS message goes out as Ask first with forceCard; the chip stays Act freely and the next message goes back to it', async () => {
    const id = await freshApp('skip_confirmations')
    await type(ACT)
    openMode()
    await waitFor(() => expect(state(light())).toBe('free'))
    fireEvent.click(light())
    await waitFor(() => expect(state(light())).toBe('free_on'))
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).toMatchObject({ text: ACT, posture: 'ask_first', forceCard: true })
    expect(appStore.get().prefs[id]!.posture).toBe('skip_confirmations')
    await settle()
    await type('Cancel my hulu subscription')
    openMode()
    await waitFor(() => expect(state(light())).toBe('free'))
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(2))
    expect(sends()[1]!.posture).toBe('skip_confirmations')
    expect(sends()[1]).not.toHaveProperty('forceCard')
  }, 20000)

  it('nothing pressed: no forceCard and the chosen mode, for a question, an acting message under Ask first (the engine cards it itself) and in Act freely', async () => {
    await freshApp('ask_first')
    await type(ACT)
    openMode()
    await waitFor(() => expect(light()).toBeNull()) // its plan comes anyway: no switch
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]!.posture).toBe('ask_first')
    expect(sends()[0]).not.toHaveProperty('forceCard')
    await settle()
    await type(ASK)
    await enter()
    await waitFor(() => expect(sends()).toHaveLength(2))
    expect(sends()[1]).not.toHaveProperty('forceCard')
  }, 20000)
})
