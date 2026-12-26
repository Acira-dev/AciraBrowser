// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// agent review (OPEN-2, panel side): a message that waited in the tray goes out carrying the tray row's id as `trayId`, whichever way it leaves (Send now while the task works, or as the next message when the
// task finishes). The tray is stored and comes back in every view that opens the chat, so two views can hold the same row; the core drops a send whose (chat, trayId) it already accepted. Nothing else carries one.
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, prefsOf } from '../state/app'
import { activeRunOfChat, resetRunsForTests, runsStore } from '../state/runs'
import { App } from '../app/App'

let bridge: MockBridge
// these tests wait on a scripted run in real time: a loaded machine (the whole suite on the bench) must not turn a slow frame into a red test
configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 40_000 })
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { configure({ asyncUtilTimeout: 1000 }); delete window.aciraAgent; setIpcForTests(undefined) })

async function freshApp() {
  await bridge.invoke('acira-agent:stopAll')
  await new Promise(r => setTimeout(r, 60))
  resetRunsForTests()
  bridge.calls.length = 0
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, pageContext: undefined }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return id
}
async function send(text: string) {
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}
// a task that waits on the person (the mock asks for a grant on a work account) stays in progress until stopAll: the tests that click Send now WHILE the task works must not race the mock's ~0.1 s run
// (under load the whole run ended before the click, and the send took the after-the-task path)
const LONG_TASK = 'Compare prices for running shoes on my account'
const sends = (text: string) => bridge.calls.filter(c => c.channel === 'acira-agent:send' && (c.payload as { text?: string }).text === text).map(c => c.payload as { trayId?: unknown; queued?: boolean; text: string })

describe('a message from the tray carries its row id', () => {
  it('Send now while the task works: the send has the row\'s id as trayId', async () => {
    const chatId = await freshApp()
    await send(LONG_TASK)
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 20000 })
    await send('also check store C')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    const rowId = prefsOf(appStore.get(), chatId).queued[0]!.id
    expect(rowId).toMatch(/^q-/)
    expect(activeRunOfChat(runsStore.get(), chatId)).toBeDefined()
    fireEvent.click(within(tray).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(sends('also check store C')).toHaveLength(1))
    expect(sends('also check store C')[0]!.trayId).toBe(rowId)
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  it('left in the tray until the task finishes: it goes out as the next message with the row\'s id', async () => {
    const chatId = await freshApp()
    await send('Compare prices for running shoes')
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 20000 })
    await send('and the shipping time')
    await screen.findByRole('region', { name: 'Waiting messages' })
    const rowId = prefsOf(appStore.get(), chatId).queued[0]!.id
    await waitFor(() => expect(sends('and the shipping time')).toHaveLength(1), { timeout: 30000 })
    expect(sends('and the shipping time')[0]!.trayId).toBe(rowId)
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  it('the id is for that one send: the next message typed after a tray message went out carries none', async () => {
    const chatId = await freshApp()
    await send(LONG_TASK)
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 20000 })
    await send('also check store C')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    expect(activeRunOfChat(runsStore.get(), chatId)).toBeDefined()
    fireEvent.click(within(tray).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(sends('also check store C')).toHaveLength(1))
    await act(async () => { await bridge.invoke('acira-agent:stopAll') })
    await waitFor(() => expect(activeRunOfChat(runsStore.get(), chatId)).toBeUndefined(), { timeout: 20000 })
    await send('a plain message afterwards')
    await waitFor(() => expect(sends('a plain message afterwards')).toHaveLength(1))
    expect('trayId' in sends('a plain message afterwards')[0]!).toBe(false)
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  // release reds (19 Dec 2026): the full panel list under load ended the task before the click, and the row went out twice (Send now on the idle path left it in the tray, the run-end flush sent it again)
  it('Send now in the moment the task has just finished: the row goes out once, with its id', async () => {
    const chatId = await freshApp()
    await send('Compare prices for running shoes')
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 20000 })
    await send('and the delivery cost')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    const rowId = prefsOf(appStore.get(), chatId).queued[0]!.id
    await waitFor(() => expect(activeRunOfChat(runsStore.get(), chatId)).toBeUndefined(), { timeout: 30000, interval: 5 })
    fireEvent.click(within(tray).getByRole('button', { name: 'Send now' }))
    await new Promise(r => setTimeout(r, 1500))
    expect(sends('and the delivery cost')).toHaveLength(1)
    expect(sends('and the delivery cost')[0]!.trayId).toBe(rowId)
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  it('Send now refused in the moment the task has just finished: the words stay in the thread (its error and Retry), the tray does not send them again', async () => {
    const chatId = await freshApp()
    await send('Compare prices for running shoes')
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 20000 })
    await send('and the return policy')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    const rowId = prefsOf(appStore.get(), chatId).queued[0]!.id
    await waitFor(() => expect(activeRunOfChat(runsStore.get(), chatId)).toBeUndefined(), { timeout: 30000, interval: 5 })
    const real = bridge.invoke
    let refused = 0
    bridge.invoke = (async (channel: string, payload?: unknown) => { if (channel === 'acira-agent:send' && (payload as { text?: string })?.text === 'and the return policy' && refused++ === 0) throw new Error('busy'); return real(channel, payload as never) }) as typeof bridge.invoke
    fireEvent.click(within(tray).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(refused).toBe(1))
    await new Promise(r => setTimeout(r, 1000))
    bridge.invoke = real
    // after the task, a released row is a new message like a typed one: a refusal shows on that message in the thread, as for typed words, so the row is not also put back in the tray
    expect(prefsOf(appStore.get(), chatId).queued.map(q => q.id)).not.toContain(rowId)
    expect(sends('and the return policy')).toHaveLength(0)
    expect(screen.getAllByText('and the return policy').length).toBeGreaterThan(0)
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  it('a message typed into an idle chat carries no trayId', async () => {
    await freshApp()
    await send('Compare prices for running shoes')
    expect(sends('Compare prices for running shoes')).toHaveLength(1)
    expect('trayId' in sends('Compare prices for running shoes')[0]!).toBe(false)
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  it('a Send now that fails puts the row back with the same id (a retry is the same message to the core)', async () => {
    const chatId = await freshApp()
    await send(LONG_TASK)
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 20000 })
    await send('also check store C')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    const rowId = prefsOf(appStore.get(), chatId).queued[0]!.id
    const real = bridge.invoke
    let refused = 0
    expect(activeRunOfChat(runsStore.get(), chatId)).toBeDefined()
    bridge.invoke = (async (channel: string, payload?: unknown) => { if (channel === 'acira-agent:send' && (payload as { trayId?: string })?.trayId === rowId && refused++ === 0) throw new Error('busy'); return real(channel, payload as never) }) as typeof bridge.invoke
    fireEvent.click(within(tray).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(refused).toBe(1))
    await waitFor(() => expect(prefsOf(appStore.get(), chatId).queued.map(q => q.id)).toContain(rowId))
    bridge.invoke = real
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)
})
