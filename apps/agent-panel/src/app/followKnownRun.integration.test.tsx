// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// "The chat list closed by itself about half a second after a running chat changed to Needs you" (co-founder, 17 Dec). The person left a running task with New chat and opened the Chats list; when the
// task changed state (it asked for an approval), the empty panel "followed" it, that chat's new question closed the list (ASK7), and main put the panel back on the empty chat a second later (its rule:
// a side panel never switches chats by itself). The panel follows a run only when it starts somewhere else (the New Tab, a schedule, an outside agent), as the rule says: not a run it already knows.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { RunEvent, RunState } from '@contracts'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChat, newChatId } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { App } from './App'

let bridge: MockBridge
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterEach(() => cleanup())
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

async function freshApp() {
  await bridge.invoke('acira-agent:stopAll')
  resetRunsForTests()
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', surface: 'side', prefs: { [id]: defaultPrefs() }, pageContext: undefined, chats: [] }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return id
}
const state = (runId: string, chatId: string, seq: number, s: RunState): RunEvent => ({ runId, chatId, seq, at: 1_000_000 + seq, type: 'run.state', state: s })
const emit = (...events: RunEvent[]) => act(() => { for (const e of events) bridge.emitEvent(e) })

describe('the empty panel follows a run that starts elsewhere, never one the person left', () => {
  it('a task the person left with New chat does not pull the panel back when it changes state or asks', async () => {
    await freshApp()
    emit(state('run-a', 'chat-a', 1, 'planning')) // a task that starts elsewhere while the panel shows nothing: followed (unchanged)
    expect(appStore.get().chatId).toBe('chat-a')
    let fresh = ''
    act(() => { fresh = newChat() }) // the person leaves it for a new chat (and opens the Chats list there)
    emit(state('run-a', 'chat-a', 2, 'running'))
    emit(state('run-a', 'chat-a', 3, 'awaiting_approval')) // it asks: its row says Needs you; the panel stays where the person is
    await new Promise(r => setTimeout(r, 30))
    expect(appStore.get().chatId).toBe(fresh)
  })

  it('a second task that starts elsewhere while the panel shows nothing is still followed', async () => {
    await freshApp()
    emit(state('run-b', 'chat-b', 1, 'planning'))
    expect(appStore.get().chatId).toBe('chat-b')
    act(() => { newChat() })
    emit(state('run-c', 'chat-c', 1, 'planning'))
    expect(appStore.get().chatId).toBe('chat-c')
  })
})
