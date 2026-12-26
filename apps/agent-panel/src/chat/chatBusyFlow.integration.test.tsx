// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Build 36 (d), through the whole panel against the scripted backend: the core refuses a message because a task is still working in this chat (`acp_busy`). The person reads the calm card,
// the message that was not sent is not left as a bubble nobody will answer, and its words are back in the box.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { App } from '../app/App'

let bridge: MockBridge
let refuse: false | 'busy' | 'failed' | 'stopped' = false
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  const real = bridge.invoke.bind(bridge)
  bridge.invoke = (async (channel: string, payload: unknown) => {
    if (refuse && channel === 'acira-agent:send') {
      const how = refuse; refuse = false
      throw new Error("Error invoking remote method 'acira-agent:invoke': Error: " + (how === 'busy' ? 'acp_busy: A task is still working in this chat. Wait for it to finish, or press Stop.' : how === 'stopped' ? 'start_stopped: The task was stopped before it started.' : 'send_failed: The task could not start.'))
    }
    return real(channel as never, payload as never)
  }) as typeof bridge.invoke
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

describe('build 36 (d): a refused message in the panel', () => {
  it('the calm card, no bubble left behind, the words back in the box', async () => {
    resetRunsForTests()
    const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } }))
    const { container } = render(<App />)
    await screen.findByText(/What should I take care of\?/)
    refuse = 'busy'
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'And the cheapest one too' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await screen.findByText('This chat is still working', {}, { timeout: 5000 })
    expect(screen.getByText('Wait until it’s done, or press Stop.')).toBeInTheDocument()
    expect(screen.queryByText(/Something went wrong/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /change model/i })).toBeNull()
    await waitFor(() => expect(container.querySelectorAll('.ap-bubble--user')).toHaveLength(0))
    await waitFor(() => expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe('And the cheapest one too'))
  })

  // Build 37: "Try again" resends a message that is already in the chat (chat.regenerate). If THAT is refused as busy, the message stays: it was sent long ago and is stored, and after a restart
  // its words could not even be given back. Only a send of its own takes its bubble back.
  it('Try again refused as busy: the message that is already in the chat stays, and the box is not filled', async () => {
    resetRunsForTests()
    const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } }))
    const { container, unmount } = render(<App />)
    await screen.findByText(/What should I take care of\?/)
    refuse = 'failed' // the first send fails for another reason: its bubble stays, with Try again
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Compare the two prints' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    const again = await screen.findByRole('button', { name: 'Try again' }, { timeout: 5000 })
    expect(container.querySelectorAll('.ap-bubble--user')).toHaveLength(1)
    refuse = 'busy'
    await act(async () => { fireEvent.click(again) })
    await screen.findByText('This chat is still working', {}, { timeout: 5000 })
    await new Promise(r => setTimeout(r, 150)) // past the effect that would take a bubble out
    expect(container.querySelectorAll('.ap-bubble--user'), 'the message sent before is still in the chat').toHaveLength(1)
    expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe('')
    unmount()
  })

  // The same rule for the person's own Stop while a retry was starting (the core's `start_stopped`): the message stood in the chat before the press, so it stays; no error card (a Stop is no failure).
  it('Try again stopped while it was starting: the message stays in the chat, the box is left alone, and no error card is shown', async () => {
    resetRunsForTests()
    const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } }))
    const { container, unmount } = render(<App />)
    await screen.findByText(/What should I take care of\?/)
    refuse = 'failed'
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Find the cheapest frame' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    const again = await screen.findByRole('button', { name: 'Try again' }, { timeout: 5000 })
    refuse = 'stopped'
    await act(async () => { fireEvent.click(again) })
    await waitFor(() => expect(screen.queryByTestId('error-card')).toBeNull(), { timeout: 5000 }) // the Stop cleared the card
    await new Promise(r => setTimeout(r, 150))
    expect(container.querySelectorAll('.ap-bubble--user'), 'the message sent before is still in the chat').toHaveLength(1)
    expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe('')
    unmount()
  })
  it('a send of its own that is stopped while it starts still takes its bubble back and gives the words back (as before)', async () => {
    resetRunsForTests()
    const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } }))
    const { container, unmount } = render(<App />)
    await screen.findByText(/What should I take care of\?/)
    refuse = 'stopped'
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Frame the blue bay' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await waitFor(() => expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe('Frame the blue bay'), { timeout: 5000 })
    expect(container.querySelectorAll('.ap-bubble--user')).toHaveLength(0)
    expect(screen.queryByTestId('error-card')).toBeNull()
    unmount()
  })
})
