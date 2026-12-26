// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// App.tsx UnderLayers, against the scripted backend: whatever lies over the chat, the chat under it is not live, and it is back (with the focus where it was) when the layer has gone.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { closeScheduleSheet, openScheduleSheet } from '../features/schedules/chatSchedules'
import { appStore, defaultPrefs, newChat, newChatId } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { AFTER_PRESS_MS } from '../ui/stepBack'
import { App } from './App'

let bridge: MockBridge
beforeAll(() => { bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] }); window.aciraAgent = bridge; setIpcForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })
const wait = (ms: number) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const live = () => document.querySelector('.ap-chat')!.closest('[inert]') === null
const set = (p: Record<string, unknown>) => act(async () => { appStore.set(s => ({ ...s, ...p })) })

describe('the chat under a layer', () => {
  beforeEach(async () => {
    resetRunsForTests(); const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, activityRunId: undefined, replayRunId: undefined, replayChatId: undefined, viewHelper: undefined, rulesSheetChatId: undefined, shortcutsOpen: false }))
    closeScheduleSheet(); render(<App />); await screen.findByText(/What should I take care of\?/)
  })
  it('is not live under any of them, and live again in the same moment they are closed', async () => {
    const chatId = appStore.get().chatId; expect(live()).toBe(true)
    const layers: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [{ activityRunId: 'r1' }, { activityRunId: undefined }], [{ rulesSheetChatId: chatId }, { rulesSheetChatId: undefined }], [{ shortcutsOpen: true }, { shortcutsOpen: false }],
      [{ viewHelper: { chatId, runId: 'r1', workerId: 'w1' } }, { viewHelper: undefined }], [{ replayRunId: 'r1', replayChatId: chatId }, { replayRunId: undefined, replayChatId: undefined }],
    ]
    for (const [open, shut] of layers) { await set(open); expect(live(), JSON.stringify(open)).toBe(false); await set(shut); expect(live(), JSON.stringify(open)).toBe(true) }
    await act(async () => { openScheduleSheet() }); expect(live()).toBe(false); await act(async () => { closeScheduleSheet() }); expect(live()).toBe(true)
  }, 20000)
  it('a layer of another chat covers nothing', async () => {
    await set({ viewHelper: { chatId: 'another', runId: 'r1', workerId: 'w1' } }); expect(live()).toBe(true)
    await set({ replayRunId: 'r1', replayChatId: 'another' }); expect(live()).toBe(true)
  })
  it('gets the focus back when the layer has left, closed by a key', async () => {
    const box = screen.getByLabelText('Message to Acira'); box.focus(); await set({ shortcutsOpen: true }); expect(document.activeElement).not.toBe(box)
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }) }); expect(live()).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(box), { timeout: 2000 })
  })
  it('a press beside a layer closes it and meets nothing of the chat until the press is over; then the focus comes back', async () => {
    const box = screen.getByLabelText('Message to Acira'); box.focus(); await set({ rulesSheetChatId: appStore.get().chatId }); expect(live()).toBe(false)
    await act(async () => { fireEvent.pointerDown(document.querySelector('.ap-main')!) }); expect(appStore.get().rulesSheetChatId).toBeUndefined(); expect(live()).toBe(false)
    await act(async () => { fireEvent.pointerUp(document.querySelector('.ap-main')!) }); expect(live()).toBe(false)
    await wait(AFTER_PRESS_MS + 50); expect(live()).toBe(true); await waitFor(() => expect(document.activeElement).toBe(box), { timeout: 2000 })
  })
  it('a new chat started from under a layer is live as it is drawn, so its box can take the focus', async () => {
    await set({ replayRunId: 'r1', replayChatId: appStore.get().chatId }); expect(live()).toBe(false)
    await act(async () => { newChat() }); expect(live()).toBe(true)
  })
  it('every menu of the top line: the thread under it is not live, nor is the box, the look has its mark for as long, and all of it goes with the menu', async () => {
    const body = () => document.querySelector('.ap-chat__body')!, app = document.querySelector('.ap-app')!, dock = document.querySelector('.ap-dock')!
    const keys = [...document.querySelectorAll<HTMLElement>('.ap-header [aria-haspopup][aria-expanded]')]; expect(keys.length).toBeGreaterThanOrEqual(2) // the Chats list and the more menu; the account's with an account
    for (const key of keys) {
      const what = key.getAttribute('aria-label') ?? ''
      await act(async () => { fireEvent.click(key) }); expect(key.getAttribute('aria-expanded'), what).toBe('true')
      expect(app.hasAttribute('data-head-open'), what).toBe(true); expect(body().hasAttribute('inert'), what).toBe(true); expect(dock.hasAttribute('inert'), what).toBe(true)
      await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }) }); expect(key.getAttribute('aria-expanded'), what).toBe('false')
      expect(app.hasAttribute('data-head-open'), what).toBe(false); expect(app.hasAttribute('data-chats-open'), what).toBe(false); expect(body().hasAttribute('inert'), what).toBe(false); expect(dock.hasAttribute('inert'), what).toBe(false)
    }
  })
})
