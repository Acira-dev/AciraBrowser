// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// CH-2: while the permission card is open, free text typed in the composer refines the card (card.discuss); it is not queued for the agent. A sentence the engine cannot use
// says so and offers "Send to the agent". CH-1 (draft kept when the New Tab has no model) is the shell's job; the panel side is the `draft` push.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard, ProfileRef, RunEvent } from '@contracts'
import { App } from '../app/App'
import { setIpcForTests, type IpcClient, type ShellPush } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const card: PermissionCard = { cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://shop.example'], profiles: [HOME], rows: [], hiddenDefaults: 0, state: 'draft', target: 'task' }
let chatId = ''
let invoke: ReturnType<typeof vi.fn>
let push: (m: ShellPush) => void = () => undefined

function install(discuss: unknown = { understood: true, notes: [] }) {
  invoke = vi.fn(async (name: string) => {
    if (name === 'providers.list') return [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }]
    if (name === 'card.discuss') return discuss
    if (name === 'chats.list' || name === 'tabs.list') return []
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: (fn: (m: ShellPush) => void) => { push = fn; return () => undefined } })
}

beforeEach(() => {
  resetRunsForTests()
  chatId = newChatId()
  appStore.set(s => ({ ...s, chatId, view: 'chat', toast: undefined, prefs: { [chatId]: defaultPrefs() } }))
})
afterEach(() => setIpcForTests(undefined))

const base = (seq: number) => ({ runId: 'r1', chatId, seq, at: 1000 + seq })
const openEvents = (): RunEvent[] => [
  { ...base(1), type: 'run.state', state: 'running' },
  { ...base(2), type: 'card', card },
  { ...base(3), type: 'run.state', state: 'awaiting_rules' },
]

async function typeAndSend(text: string) {
  const box = await screen.findByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}

describe('typing while the permission card is open', () => {
  it('goes to the card, the placeholder says so, and nothing is queued for the agent', async () => {
    install()
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => ingestEvents(openEvents()))
    await waitFor(() => expect(screen.getByLabelText('Message to Acira')).toHaveAttribute('placeholder', 'Or just tell me what to change'))
    await typeAndSend('also never let it send emails')
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('card.discuss', { cardId: 'k1', text: 'also never let it send emails' }))
    expect(invoke.mock.calls.some(c => c[0] === 'send')).toBe(false)
    expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe('')
  })

  it('a sentence that cannot become a rule change says so and offers to send it to the agent instead', async () => {
    install({ understood: false, notes: [{ text: "I didn’t find a rule in that." }], source: 'none' })
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => ingestEvents(openEvents()))
    await typeAndSend('how are you')
    await waitFor(() => expect(appStore.get().toast?.text).toBe('The agent can read this when the task starts.')) // 14.11: never a rule error; the words stand in the thread with one plain line
    expect(appStore.get().toast?.action?.label).toBe('Send to the agent')
    await act(async () => { appStore.get().toast!.action!.run() })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('send', expect.objectContaining({ text: 'how are you', queued: true })))
  })

  it('once the card is applied, typing is an ordinary message again (it waits in the tray while the run works; Send now hands it over)', async () => {
    install()
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => ingestEvents([...openEvents(), { ...base(4), type: 'card', card: { ...card, state: 'applied' } }, { ...base(5), type: 'run.state', state: 'running' }]))
    await typeAndSend('also check the second tab')
    const tray = await screen.findByRole('region', { name: 'Waiting messages' })
    expect(invoke.mock.calls.some(c => c[0] === 'send')).toBe(false) // nothing has left the panel
    await act(async () => { fireEvent.click(within(tray).getByRole('button', { name: 'Send now' })) })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('send', expect.objectContaining({ text: 'also check the second tab', queued: true })))
    expect(invoke.mock.calls.some(c => c[0] === 'card.discuss')).toBe(false)
  })
})

describe('a New Tab task with no model', () => {
  it('the shell pushes the request as a draft in a fresh chat; with a model in the panel it runs at once (never typed twice)', async () => {
    install()
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => push({ type: 'draft', text: 'Find the three best laptops under $900', reason: 'no-model' }))
    const id = appStore.get().chatId
    expect(id).not.toBe(chatId)
    expect(appStore.get().toast?.text).toMatch(/Connect an AI model/)
    expect(appStore.get().prefs[id]?.posture).toBe('ask_first')
    // main had no model yet when it was typed; the panel has one now (connected meanwhile), so the request goes out by itself
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('send', expect.objectContaining({ text: 'Find the three best laptops under $900' })))
    expect(appStore.get().prefs[id]?.sendWhenConnected).toBe(false)
  })

  it('an Ask from the New Tab stays read-only: the draft chat starts Read only and its run is sent read_only', async () => {
    install()
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => push({ type: 'draft', text: 'What is on sale this week?', reason: 'no-model', posture: 'read_only' }))
    const id = appStore.get().chatId
    expect(appStore.get().prefs[id]?.posture).toBe('read_only')
    const box = await screen.findByLabelText('Message to Acira')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('send', expect.objectContaining({ text: 'What is on sale this week?', posture: 'read_only' })))
  })

  it('a draft can never raise the posture (only read_only is honoured)', async () => {
    install()
    render(<App />)
    await screen.findByLabelText('Message to Acira')
    act(() => push({ type: 'draft', text: 'Buy it', reason: 'no-model', posture: 'skip_confirmations' }))
    expect(appStore.get().prefs[appStore.get().chatId]?.posture).toBe('ask_first')
  })
})
