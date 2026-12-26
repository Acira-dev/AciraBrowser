// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FIX17 (B): a task that cannot start because the model's sign-in needs renewing says so in the chat: the core's own sentence ("Sign in to ChatGPT (Codex) again in Settings > Model.") and the card's
// button opens Settings > Model. The run's reason used to reach the panel only inside a notice, so the stream's error carried the generic "The task ended with an error" and the card hid the sentence.
import { act, render, screen } from '@testing-library/react'
import type { UIMessage, UIMessageChunk } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import type { IpcClient } from '../ipc/client'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { tr } from '../ui/tr'
import { describeError } from './ChatError'
import { ChunkRouter, IpcChatTransport } from './transport'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))
import { ChatView } from './ChatView'
import { setGateSnapshot as seedGate } from '../features/account/gate'
import { initialSnapshot as seedInitial } from '../features/account/model'

const CHAT = 'c1'
const SENTENCE = 'Sign in to ChatGPT (Codex) again in Settings > Model.'
const GENERIC = tr('pn.announcer.theTaskEndedWithAn')
const ev = (seq: number, at: number) => ({ runId: 'r1', chatId: CHAT, seq, at })
/** The run as the core ends it when the model cannot be built: the reason is on the failure NOTICE; the run.state line carries none. */
const startFailed = (reason?: string): RunEvent[] => [
  { ...ev(1, 1000), type: 'run.state', state: 'running' },
  ...(reason ? [{ ...ev(2, 1500), type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason } } as RunEvent] : []),
  { ...ev(3, 2000), type: 'run.state', state: 'error' },
]

const invoke = vi.fn(async () => ({ ok: true }))
beforeEach(() => {
  seedGate(seedInitial(), false) // INS13: the account is read (a build with no account service): the agent is not held back by an unknown account
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: invoke as never })
  invoke.mockClear()
  resetRunsForTests()
  mock.chat.error = undefined
  mock.chat.errorAt = 0
  mock.chat.clearError = vi.fn(() => { mock.chat.error = undefined })
  finishOnboarding()
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', providers: [{ id: 'p1', kind: 'openai', model: 'gpt-6.2-sol', label: 'ChatGPT (Codex)', hasKey: false, subscription: { status: 'expired' } } as never], providersLoaded: true, settingsLoaded: true, settingsSection: undefined }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('what the stream says when the run ended in error', () => {
  const ipc = (): IpcClient => ({ available: true, invoke: (async () => ({ chatId: CHAT, runId: 'r1' })) as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  const run = async (): Promise<UIMessageChunk[]> => {
    const t = new IpcChatTransport({ ipc: ipc(), router: new ChunkRouter(), getSendContext: () => ({ posture: 'ask_first' }) })
    const stream = await t.sendMessages({ trigger: 'submit-message', chatId: CHAT, messageId: undefined, messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] } as UIMessage], abortSignal: undefined })
    return await (async () => { const out: UIMessageChunk[] = []; const r = stream.getReader(); for (;;) { const { done, value } = await r.read(); if (done) return out; out.push(value) } })()
  }

  it('carries the core’s reason from the failure notice, not the generic line', async () => {
    ingestEvents(startFailed(SENTENCE))
    const chunks = await run()
    expect(chunks.at(-1)).toMatchObject({ type: 'error', errorText: SENTENCE })
  })

  it('a run that gave no reason at all still ends with the generic line', async () => {
    ingestEvents(startFailed())
    const chunks = await run()
    expect(chunks.at(-1)).toMatchObject({ type: 'error', errorText: GENERIC })
  })
})

describe('the card for a sign-in that needs renewing', () => {
  it.each([
    ['the core’s model-build sentence', SENTENCE],
    ['the same with the core’s code in front', `provider_config: ${SENTENCE}`],
    ['the model service’s own refusal', 'Your ChatGPT (Codex) sign-in has expired or was revoked. Sign in again in Settings > Model.'],
  ])('%s: its own sentence, the sign-in action first', (_name, message) => {
    const v = describeError(message)
    expect(v.kind).toBe('signin')
    expect(v.text).toMatch(/^(Sign in to ChatGPT \(Codex\) again in Settings > Model\.|Your ChatGPT \(Codex\) sign-in has expired or was revoked\. Sign in again in Settings > Model\.)$/)
    expect(v.actions[0]).toMatchObject({ id: 'sign_in', primary: true })
    expect(v.canRetry).toBe(false)
  })

  it('a generic failure is still the generic card', () => {
    const v = describeError(GENERIC)
    expect(v.kind).toBe('other')
    expect(v.text).toBe(GENERIC)
    expect(v.actions.some(a => a.id === 'sign_in')).toBe(false)
  })

  it('in the chat: one card with the sentence; its button opens Settings > Model', () => {
    ingestEvents(startFailed(SENTENCE))
    mock.chat.error = new Error(SENTENCE); mock.chat.errorAt = 2500
    render(<ChatView chatId={CHAT} />)
    const cards = screen.getAllByTestId('error-card')
    expect(cards).toHaveLength(1)
    expect(cards[0]).toHaveAttribute('data-kind', 'signin')
    expect(cards[0]).toHaveTextContent(SENTENCE)
    expect(cards[0]).not.toHaveTextContent(GENERIC)
    act(() => { screen.getByRole('button', { name: tr('pn.chat.ChatError.signInAgain') }).click() })
    expect(appStore.get().settingsSection).toBe('model')
    expect(invoke).toHaveBeenCalledWith('shell.expand', expect.objectContaining({ openSettings: expect.any(String) }))
  })

  it('in the chat: the stream’s generic error does not hide the run’s sentence', () => {
    ingestEvents(startFailed(SENTENCE))
    mock.chat.error = new Error(GENERIC); mock.chat.errorAt = 2500
    render(<ChatView chatId={CHAT} />)
    const cards = screen.getAllByTestId('error-card')
    expect(cards).toHaveLength(1)
    expect(cards[0]).toHaveTextContent(SENTENCE)
    expect(cards[0]).toHaveAttribute('data-kind', 'signin')
  })

  it('in the chat: a failure with no reason shows the generic line, with no sign-in button', () => {
    ingestEvents(startFailed())
    mock.chat.error = new Error(GENERIC); mock.chat.errorAt = 2500
    render(<ChatView chatId={CHAT} />)
    const cards = screen.getAllByTestId('error-card')
    expect(cards).toHaveLength(1)
    expect(cards[0]).toHaveTextContent(GENERIC)
    expect(cards[0]).not.toHaveAttribute('data-kind', 'signin')
    expect(screen.queryByRole('button', { name: tr('pn.chat.ChatError.signInAgain') })).toBeNull()
  })
})
