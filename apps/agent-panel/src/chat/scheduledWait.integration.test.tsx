// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// review CL-1 (RULED 23 Dec 2026 by the team): while a schedule's run works in this chat, what the person types is never handed INTO that run. The box says so in one quiet line
// ("A scheduled run is working here. Your message goes right after it."), the tray holds the words with no Send now, and the moment the scheduled run ends (done, or stopped with the
// existing Stop) the words go out as the person's own task. A run the person started keeps 14.11's tray as it was (Send now, and a stopped task keeps the tray).
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { App } from '../app/App'

let bridge: MockBridge
configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 40_000 })
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { configure({ asyncUtilTimeout: 1000 }); delete window.aciraAgent; setIpcForTests(undefined) })

const WAITING = 'A scheduled run is working here. Your message goes right after it.'
const CLOSED = 'Not sent yet: Acira closed while a scheduled run was working'
const storedTray = async (chatId: string) => (((await bridge.invoke('acira-agent:settings.get' as never, { key: 'chats.queue' } as never)) ?? {}) as Record<string, Array<Record<string, unknown>>>)[chatId] ?? []
async function freshApp(before?: (chatId: string) => Promise<void>) {
  await bridge.invoke('acira-agent:stopAll')
  await new Promise(r => setTimeout(r, 60))
  resetRunsForTests()
  bridge.calls.length = 0
  const id = newChatId()
  await before?.(id)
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
const sends = (text: string) => bridge.calls.filter(c => c.channel === 'acira-agent:send' && (c.payload as { text?: string }).text === text).map(c => c.payload as { trayId?: unknown; queued?: boolean; text: string })
let seq = 0
const ev = (chatId: string, runId: string, e: Record<string, unknown>): RunEvent => ({ runId, chatId, seq: ++seq, at: Date.now(), ...e }) as RunEvent
function scheduledRunStarts(chatId: string, runId = 'rs1') {
  act(() => { ingestEvents([ev(chatId, runId, { type: 'run.state', state: 'running' }), ev(chatId, runId, { type: 'schedule.fired', scheduleId: 's-hourly' })]) })
}

describe('hunt2 CL-1: a message typed while a schedule works in the chat', () => {
  it('the box says the scheduled run works and the message goes right after it; the tray offers no Send now and nothing is sent into the run', async () => {
    const chatId = await freshApp()
    scheduledRunStarts(chatId)
    const box = await screen.findByPlaceholderText(WAITING)
    expect(box).toBe(screen.getByLabelText('Message to Acira'))
    await send('also look at the new replies')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    expect(within(tray).getByText('also look at the new replies')).toBeInTheDocument()
    expect(within(tray).queryByRole('button', { name: 'Send now' })).toBeNull()
    // Edit and Remove stay (the words have not left the panel)
    expect(within(tray).getAllByRole('button').length).toBe(2)
    await new Promise(r => setTimeout(r, 400))
    expect(sends('also look at the new replies')).toHaveLength(0)
    // the empty box keeps the line while the run works
    expect(screen.getByLabelText('Message to Acira')).toHaveAttribute('placeholder', WAITING)
    act(() => { ingestEvents([ev(chatId, 'rs1', { type: 'run.state', state: 'done' })]) })
  }, 60000)

  it('Stop ends the scheduled run and the waiting message goes out at once, as the person\'s own message with its row id', async () => {
    const chatId = await freshApp()
    scheduledRunStarts(chatId, 'rs2')
    await screen.findByPlaceholderText(WAITING)
    await send('and then sort them by date')
    await screen.findByRole('region', { name: 'Waiting messages' })
    const rowId = prefsOf(appStore.get(), chatId).queued[0]!.id
    expect(sends('and then sort them by date')).toHaveLength(0)
    // the existing Stop (the core ends the run; here its stopped state arrives)
    act(() => { ingestEvents([ev(chatId, 'rs2', { type: 'run.state', state: 'stopped', reason: 'user' })]) })
    await waitFor(() => expect(sends('and then sort them by date')).toHaveLength(1), { timeout: 10000 })
    const sent = sends('and then sort them by date')[0]!
    expect(sent.trayId).toBe(rowId)
    // a new message of the chat, not one handed into a live run
    expect(sent.queued).not.toBe(true)
    await waitFor(() => expect(prefsOf(appStore.get(), chatId).queued).toHaveLength(0))
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  it('when the scheduled run finishes on its own, the waiting message goes out the same way', async () => {
    const chatId = await freshApp()
    scheduledRunStarts(chatId, 'rs3')
    await screen.findByPlaceholderText(WAITING)
    await send('summarise what changed')
    await screen.findByRole('region', { name: 'Waiting messages' })
    act(() => { ingestEvents([ev(chatId, 'rs3', { type: 'run.state', state: 'done' })]) })
    await waitFor(() => expect(sends('summarise what changed')).toHaveLength(1), { timeout: 10000 })
    expect(sends('summarise what changed')[0]!.queued).not.toBe(true)
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  it('a run the person started keeps 14.11\'s box and tray: the usual line and Send now', async () => {
    await freshApp()
    await send('Compare prices for running shoes on my account')
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 20000 })
    expect(screen.getByLabelText('Message to Acira').getAttribute('placeholder')).not.toBe(WAITING)
    await send('also check store C')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    expect(within(tray).getByRole('button', { name: 'Send now' })).toBeInTheDocument()
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)
})

describe('hunt2 CL-1 follow-up: what waits for a scheduled run survives Acira closing', () => {
  it('the waiting row is stored at once, with the run it waits for', async () => {
    const chatId = await freshApp()
    scheduledRunStarts(chatId, 'rs-store')
    await screen.findByPlaceholderText(WAITING)
    await send('keep a list of who answered')
    await screen.findByRole('region', { name: 'Waiting messages' })
    await waitFor(async () => expect(await storedTray(chatId)).toEqual([expect.objectContaining({ text: 'keep a list of who answered', afterSchedule: 'rs-store' })]))
    act(() => { ingestEvents([ev(chatId, 'rs-store', { type: 'run.state', state: 'done' })]) })
    await waitFor(() => expect(sends('keep a list of who answered')).toHaveLength(1), { timeout: 10000 })
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)

  it('the scheduled run cut off by Acira closing (interrupted) sends nothing: the row stays as a draft that says so, with Send now', async () => {
    const chatId = await freshApp()
    scheduledRunStarts(chatId, 'rs-cut')
    await screen.findByPlaceholderText(WAITING)
    await send('check the new replies too')
    await screen.findByRole('region', { name: 'Waiting messages' })
    act(() => { ingestEvents([ev(chatId, 'rs-cut', { type: 'run.state', state: 'interrupted', reason: 'restart' })]) })
    const tray = screen.getByRole('region', { name: 'Waiting messages' })
    expect(await within(tray).findByText(CLOSED)).toBeInTheDocument()
    await new Promise(r => setTimeout(r, 900))
    expect(sends('check the new replies too')).toHaveLength(0)
    expect(within(tray).getByRole('button', { name: 'Send now' })).toBeInTheDocument()
    expect(prefsOf(appStore.get(), chatId).queued).toEqual([expect.objectContaining({ text: 'check the new replies too', closed: true })])
    expect('afterSchedule' in prefsOf(appStore.get(), chatId).queued[0]!).toBe(false)
  }, 60000)

  it('after a restart the draft is back in the tray with its line; a task of the chat that finishes never sends it; Send now does', async () => {
    const chatId = await freshApp(async id => { await bridge.invoke('acira-agent:settings.set' as never, { key: 'chats.queue', value: { [id]: [{ id: 'q-closed', text: 'which comments still need an answer?', at: 1, closed: true }] } } as never) })
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    expect(within(tray).getByText('which comments still need an answer?')).toBeInTheDocument()
    expect(within(tray).getByText(CLOSED)).toBeInTheDocument()
    expect(within(tray).queryByText('Sends when the task ends')).toBeNull()
    // a task of the person's own, finished: the draft does not go by itself
    await send('Compare prices for running shoes')
    await waitFor(() => expect(sends('Compare prices for running shoes')).toHaveLength(1))
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /^Stop/ })).toHaveLength(0), { timeout: 30000 })
    await new Promise(r => setTimeout(r, 1500))
    expect(sends('which comments still need an answer?')).toHaveLength(0)
    // the person sends it
    fireEvent.click(within(screen.getByRole('region', { name: 'Waiting messages' })).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(sends('which comments still need an answer?')).toHaveLength(1))
    await bridge.invoke('acira-agent:stopAll')
  }, 60000)
})
