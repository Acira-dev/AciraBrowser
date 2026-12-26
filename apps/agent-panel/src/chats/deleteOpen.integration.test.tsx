// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Problem 2 (co-founder, 17 Dec, live73 with about 2,500 chats): the open chat, with a finished task, was deleted from its row menu; the row went and the header said "New chat", but the old conversation stayed.
// Its words leave in the same moment as its row, and nothing brings the deleted chat back as the open chat: not main sending the view back to it (the put-back of a tab's chat, a tab switch to a tab that
// was bound to it), not the arrival rule or a toast's Open. The header's own Delete leaves the same way as the row's.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, openChat } from '../state/app'
import { resetRunsForTests, runsOfChat, runsStore } from '../state/runs'
import { App } from '../app/App'
import { deleteChat } from './ChatsPopover'
import { isDeleted } from './marks'

let bridge: MockBridge
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterEach(() => cleanup())
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

const ANSWER = /Cheapest is/
/** A chat on screen whose task has finished, its answer in the thread. */
async function finishedChat(): Promise<string> {
  await bridge.invoke('acira-agent:stopAll')
  resetRunsForTests()
  bridge.calls.length = 0
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', surface: 'side', prefs: { [id]: defaultPrefs() }, pageContext: undefined, chats: [] }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: 'Compare prices for running shoes' } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
  await waitFor(() => expect(runsOfChat(runsStore.get(), id).at(-1)?.state).toBe('done'), { timeout: 10_000 })
  await screen.findAllByText(ANSWER)
  return id
}

describe('problem 2: the deleted open chat never comes back on screen', () => {
  it('main sending the view back to the deleted chat (open-chat) is not taken: its words stay gone', async () => {
    const x = await finishedChat()
    act(() => deleteChat(x))
    expect(appStore.get().chatId).not.toBe(x)
    await waitFor(() => expect(screen.queryAllByText(ANSWER)).toHaveLength(0))
    act(() => bridge.emitShell({ type: 'open-chat', chatId: x }))
    await new Promise(r => setTimeout(r, 150))
    expect(appStore.get().chatId).not.toBe(x)
    expect(screen.queryAllByText(ANSWER)).toHaveLength(0)
    expect(screen.queryAllByText(/Compare prices for running shoes/)).toHaveLength(0)
  }, 20_000)

  it('no other way opens it again either (the arrival rule, a finished toast\'s Open, a notice)', async () => {
    const x = await finishedChat()
    act(() => deleteChat(x))
    const fresh = appStore.get().chatId
    act(() => openChat(x))
    expect(appStore.get().chatId).toBe(fresh)
  }, 20_000)

  it('the header\'s Delete leaves like the row\'s: the words go at once (not when the core answers) and the chat is gone for this view', async () => {
    const x = await finishedChat()
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ap-hmore > button')!) // the header's More options
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete chat' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete this chat for good' }))
    expect(appStore.get().chatId).not.toBe(x) // in the same moment as the click
    expect(isDeleted(x)).toBe(true) // a late list or run event never brings it back as a row
    await waitFor(() => expect(screen.queryAllByText(ANSWER)).toHaveLength(0))
    await waitFor(() => expect(bridge.calls.some(c => c.channel === 'acira-agent:chats.delete' && (c.payload as { chatId?: string })?.chatId === x)).toBe(true))
  }, 20_000)
})
