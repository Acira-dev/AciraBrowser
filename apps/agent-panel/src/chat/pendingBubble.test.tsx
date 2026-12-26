// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 review (founder-confusion report): words typed at the plan card that are not a rule change, and a message handed to the agent while it works, are ALWAYS the person's own bubble in the thread
// with one quiet line under it (nothing has started yet / will be read when the task starts, after this step, when you answer the question above). The line goes once the agent has read the words;
// the bubble stays where it was typed. No model is called for the plan card's answer.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard, ProfileRef, RunEvent } from '@contracts'
import { App } from '../app/App'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { TAIL, withDeliveries, type DeliveredMessage } from './deliveries'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const card: PermissionCard = { cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://shop.example'], profiles: [HOME], rows: [], hiddenDefaults: 0, state: 'draft', target: 'task' }
let chatId = ''
let invoke: ReturnType<typeof vi.fn>

function install() {
  invoke = vi.fn(async (name: string) => {
    if (name === 'providers.list') return [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }]
    if (name === 'card.discuss') return { understood: false, notes: [{ text: 'I did not find a rule in that.' }], source: 'none' }
    if (name === 'chats.list' || name === 'tabs.list') return []
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
}
beforeEach(() => {
  resetRunsForTests()
  chatId = newChatId()
  appStore.set(s => ({ ...s, chatId, view: 'chat', toast: undefined, prefs: { [chatId]: defaultPrefs() } }))
})
afterEach(() => setIpcForTests(undefined))

const base = (seq: number) => ({ runId: 'r1', chatId, seq, at: 1000 + seq })
const planCard = (): RunEvent[] => [{ ...base(1), type: 'run.state', state: 'running' }, { ...base(2), type: 'card', card }, { ...base(3), type: 'run.state', state: 'awaiting_rules' }]
const working = (): RunEvent[] => [{ ...base(4), type: 'card', card: { ...card, state: 'applied' } }, { ...base(5), type: 'run.state', state: 'running' }]
async function typeAndSend(text: string) {
  const box = await screen.findByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}
const lines = () => screen.queryAllByTestId('pending-note').map(n => n.textContent)

describe('a plain question at the plan card', () => {
  it('is the person\'s bubble with one plain line, calls no model and queues nothing; the toast hands it over and the bubble stays one', async () => {
    install()
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => ingestEvents(planCard()))
    await typeAndSend('did you do it?')
    expect(await screen.findByText('did you do it?')).toBeInTheDocument()
    await waitFor(() => expect(lines()).toEqual(['Nothing has started yet. It starts when you press Run.']))
    expect(invoke.mock.calls.some(c => c[0] === 'send')).toBe(false)
    await act(async () => { appStore.get().toast!.action!.run() })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('send', expect.objectContaining({ text: 'did you do it?', queued: true })))
    await waitFor(() => expect(lines()).toEqual(['Will be read when the task starts']))
    expect(screen.getAllByText('did you do it?')).toHaveLength(1)
  })

  it('once the task has started without them the line says they were not sent', async () => {
    install()
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => ingestEvents(planCard()))
    await typeAndSend('how are you')
    await waitFor(() => expect(lines()).toEqual(['Nothing has started yet. It starts when you press Run.']))
    act(() => ingestEvents(working()))
    await waitFor(() => expect(lines()).toEqual(['Not sent to the agent']))
  })
})

describe('a message handed to the agent while it works', () => {
  it('stays in the thread with the line for what the task is doing, the line follows the question, and goes when the agent reads it', async () => {
    install()
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => ingestEvents([...planCard(), ...working(), { ...base(6), type: 'run.state', state: 'awaiting_approval' }]))
    await typeAndSend('also check the second tab')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    await act(async () => { fireEvent.click(within(tray).getByRole('button', { name: 'Send now' })) })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('send', expect.objectContaining({ text: 'also check the second tab', queued: true })))
    await waitFor(() => expect(lines()).toEqual(['Will be read when you answer the question above']))
    expect(screen.getByText('also check the second tab')).toBeInTheDocument()
    // the question is answered: it is read after this step
    act(() => ingestEvents([{ ...base(7), type: 'run.state', state: 'running' }]))
    await waitFor(() => expect(lines()).toEqual(['Will be read after this step']))
    // the agent reads it
    act(() => ingestEvents([{ ...base(8), type: 'notice', level: 'info', tpl: 'notice.queue_delivered', values: { count: 1, id: 'm-1', text: 'also check the second tab', afterParts: 0 } } as RunEvent]))
    await waitFor(() => expect(lines()).toEqual([]))
    expect(screen.getAllByText('also check the second tab')).toHaveLength(1)
    expect((prefsOf(appStore.get(), chatId).delivered ?? []).filter(d => d.text === 'also check the second tab')).toHaveLength(1)
  })

  it('a refused hand-over takes the bubble back', async () => {
    install()
    const real = invoke.getMockImplementation()!
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => ingestEvents([...planCard(), ...working()]))
    await typeAndSend('one more thing')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    invoke.mockImplementation(async (name: string) => { if (name === 'send') throw new Error('refused'); return real(name) })
    await act(async () => { fireEvent.click(within(tray).getByRole('button', { name: 'Send now' })) })
    await waitFor(() => expect(prefsOf(appStore.get(), chatId).queued.length).toBe(1))
    expect(lines()).toEqual([])
    expect(prefsOf(appStore.get(), chatId).delivered ?? []).toEqual([])
  })
})

describe('where the bubble stands (withDeliveries)', () => {
  const live = [
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'task' }] },
    { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] },
  ] as never
  it('a pending bubble sits after the parts the agent had when it was typed, and the agent\'s later words come after it', () => {
    const out = withDeliveries(live, [{ id: 'h-1', text: 'hello', anchorId: 'a1', afterParts: 1, note: 'step' }] as DeliveredMessage[])
    expect(out.map(m => m.id)).toEqual(['u1', 'a1', 'h-1', 'a1~1'])
    expect((out[2]!.metadata as { pendingNote?: string }).pendingNote).toBe('step')
  })
  it('one with no assistant message yet goes last and is marked as the thread\'s tail', () => {
    const out = withDeliveries([live[0]!] as never, [{ id: 'h-2', text: 'hi', anchorId: TAIL, afterParts: 0, note: 'start' }] as DeliveredMessage[])
    expect(out.map(m => m.id)).toEqual(['u1', 'h-2'])
    expect(out[1]!.metadata).toEqual({ pendingNote: 'start', tail: true })
  })
  it('a read message has no line', () => {
    const out = withDeliveries(live, [{ id: 'h-3', text: 'read', anchorId: 'a1', afterParts: 2 }] as DeliveredMessage[])
    expect(out[2]!.metadata).toBeUndefined()
  })
})
