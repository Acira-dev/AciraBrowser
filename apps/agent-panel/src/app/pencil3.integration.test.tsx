// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL3 (SEC-R108b follow-up), the whole panel against the scripted backend: a typed "stop" in the composer while the save's own Stop is still on its way is a Stop of the person's: the edited words are not sent.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { ingestEvents, resetRunsForTests, runsOfChat, runsStore } from '../state/runs'
import { stopStampOf } from '../chat/useAgentChat'
import { App } from './App'

let bridge: MockBridge
let gate: Promise<void> | undefined
let stopsSeen = 0
let renameGate: Promise<void> | undefined
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  const real = bridge.invoke.bind(bridge)
  ;(bridge as { invoke: MockBridge['invoke'] }).invoke = (async (channel: string, payload?: unknown) => {
    if (channel === 'acira-agent:stop') { stopsSeen += 1; if (gate) await gate }
    if (channel === 'acira-agent:chats.rename' && renameGate) await renameGate
    return real(channel, payload)
  }) as MockBridge['invoke']
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

const called = (name: string) => bridge.calls.filter(c => c.channel === `acira-agent:${name}`)
const ORIGINAL = 'Order my usual coffee from bluebottle'
const EDITED = 'Order my usual tea from bluebottle and say ZEBRA7'

async function startEditedTask(): Promise<{ id: string; field: HTMLElement; release: () => void }> {
  gate = undefined
  await bridge.invoke('acira-agent:stopAll')
  await new Promise(r => setTimeout(r, 60))
  resetRunsForTests()
  bridge.calls.length = 0
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: ORIGINAL } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
  await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
  fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
  const field = screen.getByRole('textbox', { name: 'What Acira will do' })
  fireEvent.change(field, { target: { value: EDITED } })
  let release!: () => void
  gate = new Promise<void>(r => { release = r })
  return { id, field, release }
}

describe('PENCIL3 (REAL53): from Enter on, Stop is there and the old turn is one quiet line', () => {
  it('right after Enter: the composer already offers Stop (the old run is still ending), the old turn reads "You changed this task", not "Stopped before it did anything"; Stop ends the edit: the words are not sent', async () => {
    const { field, release } = await startEditedTask()
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    await waitFor(() => expect(stopsSeen).toBeGreaterThanOrEqual(1))
    // the old run's own Stop is still on its way: the person already sees what they need
    const stop = await screen.findByRole('button', { name: 'Stop' })
    expect(stop.hasAttribute('disabled')).toBe(false)
    expect(screen.getByTestId('edited-divider')).toHaveTextContent('You changed this task before it started.')
    expect(screen.queryByText(/Stopped before/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Run again/ })).toBeNull()
    fireEvent.click(stop)
    gate = undefined
    release()
    await act(async () => { await new Promise(r => setTimeout(r, 1500)) })
    expect(called('send').filter(c => (c.payload as { text?: string }).text === EDITED)).toHaveLength(0)
    expect(called('card.apply')).toHaveLength(0)
    expect(screen.queryByTestId('edited-divider')).toBeNull() // the edit is over: nothing was replaced, the old turn is as it was
  }, 40000)
})

describe('PENCIL3 (REAL53): the old run is already over, the call into main is slow', () => {
  it('Stop pressed in that gap (nothing of the new task is known yet): offered at once, ends the edit, nothing is sent', async () => {
    const { id, field, release } = await startEditedTask()
    gate = undefined
    let releaseRename!: () => void
    renameGate = new Promise<void>(r => { releaseRename = r }) // "every call into main hangs on its first try right after the save"
    release()
    const oldRun = runsOfChat(runsStore.get(), id)[0]!
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    act(() => { ingestEvents([{ runId: oldRun.runId, chatId: id, seq: 9100, at: Date.now(), type: 'run.state', state: 'stopping', reason: 'edit' } as never]) })
    act(() => { ingestEvents([{ runId: oldRun.runId, chatId: id, seq: 9101, at: Date.now() + 1, type: 'run.state', state: 'stopped' } as never]) })
    // no run is active and no message has been submitted: before this fix the composer had no Stop here
    const stop = await screen.findByRole('button', { name: 'Stop' })
    expect(screen.getByTestId('edited-divider')).toBeTruthy()
    fireEvent.click(stop)
    renameGate = undefined
    releaseRename()
    await act(async () => { await new Promise(r => setTimeout(r, 1500)) })
    expect(called('send').filter(c => (c.payload as { text?: string }).text === EDITED)).toHaveLength(0)
    expect(called('card.apply')).toHaveLength(0)
  }, 40000)
})

describe('PENCIL3: a typed stop is a Stop', () => {
  it('"stop" typed in the composer while the save waits for its own Stop: the edited words are not sent', async () => {
    gate = undefined
    await bridge.invoke('acira-agent:stopAll')
    await new Promise(r => setTimeout(r, 60))
    resetRunsForTests()
    bridge.calls.length = 0
    const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } }))
    render(<App />)
    await screen.findByText(/What should I take care of\?/)
    const box = screen.getByLabelText('Message to Acira')
    fireEvent.change(box, { target: { value: ORIGINAL } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
    const field = screen.getByRole('textbox', { name: 'What Acira will do' })
    fireEvent.change(field, { target: { value: EDITED } })
    let release!: () => void
    gate = new Promise<void>(r => { release = r }) // the save's own Stop is on its way
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    await waitFor(() => expect(stopsSeen).toBeGreaterThanOrEqual(1))
    // the core's answer to the save's Stop is at once: the old run reads 'stopping' (its card is no longer open: what is typed now is not about the card)
    const oldRun = runsOfChat(runsStore.get(), id)[0]!
    act(() => { ingestEvents([{ runId: oldRun.runId, chatId: id, seq: 9000, at: Date.now(), type: 'run.state', state: 'stopping', reason: 'edit' } as never]) })
    // the person types "stop" in the composer: the run is still there (its Stop is not through yet), so it goes to the core as a Stop
    const before = stopStampOf(id)
    fireEvent.change(box, { target: { value: 'stop' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(stopStampOf(id)).not.toBe(before) // the typed stop is counted as the person's Stop (whatever the core reports of it)
    gate = undefined
    release()
    await act(async () => { await new Promise(r => setTimeout(r, 1500)) })
    expect(called('send').filter(c => (c.payload as { text?: string }).text === EDITED)).toHaveLength(0) // the edited words never went out
    expect(called('card.apply')).toHaveLength(0)
  }, 40000)
})
