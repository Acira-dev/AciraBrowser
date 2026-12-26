// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// SIMPLE1 item 9 (design lab bug 37): a replay belongs to the chat it was opened from. It closes on New chat (the header button and the browser's "New chat" doors), on switching to another chat and on a new
// message, so it never stays over the new chat's composer; Escape and Back keep closing it.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, closeReplay, defaultPrefs, newChatId, openChat, openReplay } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { App } from './App'

let bridge: MockBridge
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

async function freshApp() {
  await bridge.invoke('acira-agent:stopAll')
  await new Promise(r => setTimeout(r, 60))
  resetRunsForTests()
  bridge.calls.length = 0
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', replayRunId: undefined, chats: [], prefs: { [id]: defaultPrefs() } }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return id
}

const replayShown = () => screen.queryByRole('dialog', { name: 'Replay' })

describe('SIMPLE1 item 9: the replay closes when its chat is left', () => {
  it('New chat in the header closes it, and the composer is there to type in', async () => {
    const id = await freshApp()
    await act(async () => { openReplay('run-x') })
    await waitFor(() => expect(replayShown()).not.toBeNull())
    expect(appStore.get().chatId).toBe(id)
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[0]!) })
    await waitFor(() => expect(replayShown()).toBeNull())
    expect(appStore.get().replayRunId).toBeUndefined()
    expect(screen.getByLabelText('Message to Acira')).toBeInTheDocument()
  })

  it('the browser\'s "New chat" doors (force) close it even when this chat is in no list and has no run in the panel', async () => {
    const id = await freshApp()
    await act(async () => { openReplay('run-x') })
    await waitFor(() => expect(replayShown()).not.toBeNull())
    await act(async () => { bridge.emitShell({ type: 'new-chat', force: true }) })
    await waitFor(() => expect(replayShown()).toBeNull())
    expect(appStore.get().replayRunId).toBeUndefined()
    expect(appStore.get().chatId).not.toBe(id) // a chat with a replay is not an empty one: the door starts a fresh conversation
    expect(screen.getByLabelText('Message to Acira')).toBeInTheDocument()
  })

  it('opening another chat closes it', async () => {
    await freshApp()
    await act(async () => { openReplay('run-x') })
    await waitFor(() => expect(replayShown()).not.toBeNull())
    await act(async () => { openChat(newChatId()) })
    await waitFor(() => expect(replayShown()).toBeNull())
  })

  it('a chat change by any other path closes it too (the replay is tied to the chat it was opened from)', async () => {
    await freshApp()
    await act(async () => { openReplay('run-x') })
    await waitFor(() => expect(replayShown()).not.toBeNull())
    await act(async () => { appStore.set(s => ({ ...s, chatId: newChatId() })) })
    await waitFor(() => expect(replayShown()).toBeNull())
    expect(appStore.get().replayRunId).toBeUndefined()
  })

  it('a message sent from the chat the replay was opened from closes it', async () => {
    await freshApp()
    await act(async () => { openReplay('run-x') })
    await waitFor(() => expect(replayShown()).not.toBeNull())
    await act(async () => { bridge.emitShell({ type: 'draft', text: 'hello there' }) })
    await waitFor(() => expect(replayShown()).toBeNull())
  })

  it('Escape and Back still close it, and a replay opened for the chat on screen stays', async () => {
    await freshApp()
    await act(async () => { openReplay('run-x') })
    await waitFor(() => expect(replayShown()).not.toBeNull())
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }) })
    await waitFor(() => expect(replayShown()).toBeNull())
    await act(async () => { openReplay('run-y') })
    await waitFor(() => expect(replayShown()).not.toBeNull())
    await new Promise(r => setTimeout(r, 120))
    expect(replayShown()).not.toBeNull() // still there: it is its own chat's replay
    await act(async () => { closeReplay() })
    expect(replayShown()).toBeNull()
  })
})

// FIX3 (12 Dec 2026): the SIMPLE1 test above clicked the chat head's New chat button, which jsdom lets you click although the replay sheet covers it; in the real app a person cannot reach it, and the replay's own header had
// no way to a new chat. The replay's header carries the chat's own New chat button: these tests reach it only THROUGH the replay (inside the dialog), as a person does.
describe('FIX3: the replay is never a dead end', () => {
  for (const surface of ['page', 'side'] as const) {
    it(`the replay's own header has Back and New chat (${surface}); New chat leaves the replay and the composer takes typing`, async () => {
      const id = await freshApp()
      appStore.set(s => ({ ...s, surface }))
      await act(async () => { openReplay('run-x') })
      await waitFor(() => expect(replayShown()).not.toBeNull())
      const sheet = replayShown()!
      expect(within(sheet).getByRole('button', { name: /Close replay|Back to the chat/ })).toBeInTheDocument()
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'New chat' })) })
      await waitFor(() => expect(replayShown()).toBeNull())
      expect(appStore.get().chatId).not.toBe(id)
      const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
      await act(async () => { fireEvent.change(box, { target: { value: 'hello' } }) })
      expect(box.value).toBe('hello')
    })
  }
})
