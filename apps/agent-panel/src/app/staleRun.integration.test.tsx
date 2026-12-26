// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// agent review: the panel follows a run that starts somewhere else only while it shows nothing, and only for a run that is really on its way.
// An older "running" (a late or replayed one) of a run that already ended must not pull the person away from the new chat they are in, and must not leave the old run "running".
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { RunEvent, RunState } from '@contracts'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { activeRunOfChat, badgeCounts, resetRunsForTests, runsStore } from '../state/runs'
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
  bridge.calls.length = 0
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', surface: 'side', prefs: { [id]: defaultPrefs() }, pageContext: undefined, chats: [] }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return id
}

const state = (runId: string, chatId: string, seq: number, s: RunState): RunEvent => ({ runId, chatId, seq, at: 1_000_000 + seq, type: 'run.state', state: s })
const emit = (...events: RunEvent[]) => act(() => { for (const e of events) bridge.emitEvent(e) })

describe('the panel follows a run only when it is really under way', () => {
  it('a run that starts somewhere else while the panel shows nothing is followed (unchanged)', async () => {
    const mine = await freshApp()
    emit(state('ext-run', 'ext-chat', 1, 'planning'))
    await waitFor(() => expect(appStore.get().chatId).toBe('ext-chat'))
    expect(appStore.get().chatId).not.toBe(mine)
  })

  it('an older "running" of a run that already ended does not take the person away from the chat they are in', async () => {
    const mine = await freshApp()
    emit(state('old-run', 'old-chat', 3, 'stopped')) // the panel learns of the run when it has already ended (a chat read, a push of the end)
    expect(appStore.get().chatId).toBe(mine) // an ended run is not followed
    emit(state('old-run', 'old-chat', 2, 'running')) // the older one, delivered late
    await new Promise(r => setTimeout(r, 30))
    expect(appStore.get().chatId).toBe(mine)
    expect(runsStore.get().runs['old-run']!.state).toBe('stopped')
    expect(badgeCounts(runsStore.get()).running).toBe(0)
    expect(activeRunOfChat(runsStore.get(), 'old-chat')).toBeUndefined()
  })

  it('the same for a replay of the old run\'s first events after its end arrived', async () => {
    const mine = await freshApp()
    emit(state('old-run', 'old-chat', 9, 'done'))
    emit(state('old-run', 'old-chat', 2, 'running'), state('old-run', 'old-chat', 3, 'awaiting_approval'))
    await new Promise(r => setTimeout(r, 30))
    expect(appStore.get().chatId).toBe(mine)
    expect(runsStore.get().runs['old-run']!.state).toBe('done')
  })

  it('the new chat then sends as a first message (no tray, no old run in the way)', async () => {
    const mine = await freshApp()
    emit(state('old-run', 'old-chat', 3, 'stopped'))
    emit(state('old-run', 'old-chat', 2, 'running'))
    const box = screen.getByLabelText('Message to Acira')
    fireEvent.change(box, { target: { value: 'Compare prices for running shoes' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(appStore.get().chatId).toBe(mine)
    expect(bridge.calls.filter(c => c.channel === 'acira-agent:send')[0]?.payload).toMatchObject({ chatId: mine, text: 'Compare prices for running shoes' })
    expect(appStore.get().prefs[mine]?.queued ?? []).toHaveLength(0)
    await bridge.invoke('acira-agent:stopAll')
  })

  it('a person who has begun typing is not taken away by a run that starts elsewhere (unchanged)', async () => {
    const mine = await freshApp()
    fireEvent.change(screen.getByLabelText('Message to Acira'), { target: { value: 'Draft words' } })
    emit(state('ext-run', 'ext-chat', 1, 'planning'))
    await new Promise(r => setTimeout(r, 30))
    expect(appStore.get().chatId).toBe(mine)
  })
})
