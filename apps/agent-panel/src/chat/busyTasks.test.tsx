// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FLOW2 (real-app pass REAL1): a refused start is never silent. "Too many tasks are running" shows the tasks that hold the slots with "Open the waiting task" and "Stop it and start this
// one" (Stop, wait for the release, send the kept words ONCE; if the release does not come, say so and send nothing); the card shows even while a card of that chat waits; the words stay
// in the box; the Agent button that brings a waiting chat forward says why and offers "New chat"; the account screen's running number says how many wait for the person.
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { RunEvent } from '@contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { accountGateStore, resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot, type AccountSnapshot } from '../features/account/model'
import { TasksMeter } from '../features/account/TasksSection'
import { ChatView } from './ChatView'
import { markBroughtForward } from './WaitingNote'

vi.setConfig({ testTimeout: 60_000 })
const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))

const CHAT = 'chat-new'
const OLD = 'chat-old'
const SENTENCE = 'guard_too_many_running: Too many tasks are running at once. Wait for one to finish.'
const ev = (runId: string, chatId: string, s: string, seq = 1): RunEvent => ({ runId, chatId, seq, at: 1000 + seq, type: 'run.state', state: s } as RunEvent)
const signedIn = (running = 1): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', plan: 'free', status: 'none' }, tasks: { limit: 20, used: 5, running, remaining: 14, periodStart: Date.UTC(2027, 0, 1), periodEnd: Date.UTC(2027, 1, 1) }, fetchedAt: 1 }
}
const info = { configured: true, authProviders: [], signInPending: false, captcha: false, legal: {}, offer: null, reporting: {} }
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
let stops: Array<{ runId: string; chatId: string }> = []
let release = true

beforeEach(() => {
  stops = []
  release = true
  setIpcForTests({
    invoke: (async (name: string, payload: { runId: string; chatId: string }) => {
      if (name === 'account.state' || name === 'account.refresh') return signedIn()
      if (name === 'account.info') return info
      if (name === 'stop') { stops.push(payload); if (release) ingestEvents([ev(payload.runId, payload.chatId, 'stopped', 9)]); return { ok: true } }
      return { ok: true }
    }) as never,
    onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never,
  })
  finishOnboarding()
  resetRunsForTests()
  resetGateForTests()
  setGateSnapshot(signedIn(), true)
  mock.chat.submit.mockReset(); mock.chat.retry.mockReset(); mock.chat.clearError.mockReset()
  mock.chat.messages = []; mock.chat.status = 'error'
  mock.chat.error = Object.assign(new Error(SENTENCE), { code: 'guard_too_many_running' })
  mock.chat.errorAt = Date.now() + 10_000
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', surface: 'side', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], chats: [{ id: OLD, title: 'Order the report', updatedAt: 1, state: 'awaiting_rules' }], prefs: { [CHAT]: { ...defaultPrefs(), draft: 'find the cheapest flight' } } }))
})
afterEach(() => { setIpcForTests(undefined); void accountGateStore })

describe('too many tasks running: the card has a way out', () => {
  it('ORPHAN1: the server\'s refusal names no number (a Free plan allows one, not three); the local cap of three keeps its own words', async () => {
    ingestEvents([ev('r-old', OLD, 'running')])
    render(<ChatView chatId={CHAT} />)
    await flush()
    const card = screen.getByTestId('error-card')
    expect(card).toHaveAttribute('data-kind', 'busy')
    expect(card).toHaveTextContent('Too many tasks are running at once')
    expect(card).not.toHaveTextContent(/\bthree\b/i)
    expect(card).not.toHaveTextContent(/\b3\b/)
  })

  it('ORPHAN1: the new title is in all 13 catalogues, none of them with a number in it', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const dir = resolve(__dirname, '../../../../src/i18n')
    for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'tr', 'zh-CN']) {
      const cat = JSON.parse(readFileSync(resolve(dir, lang + '.json'), 'utf8')) as Record<string, string>
      const title = cat['pn.busy.tooManyTitle']
      expect(title, lang).toBeTruthy()
      expect(/[0-9\u0660-\u0669\u0966-\u096F]/.test(title!), lang + ': no digit').toBe(false)
    }
  })

  it('names the waiting task, keeps the words in the box, and offers both actions', async () => {
    ingestEvents([ev('r-old', OLD, 'awaiting_rules')])
    render(<ChatView chatId={CHAT} />)
    await flush()
    expect(screen.getByTestId('error-card')).toHaveAttribute('data-kind', 'busy')
    expect(screen.getByTestId('busy-list')).toHaveTextContent('Order the report')
    expect(screen.getByTestId('busy-list')).toHaveTextContent('Waiting for you')
    expect(screen.getByRole('button', { name: 'Open the waiting task' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop it and start this one' })).toBeInTheDocument()
    expect((document.querySelector('.ap-composer__input') as HTMLTextAreaElement).value).toBe('find the cheapest flight')
    fireEvent.click(screen.getByRole('button', { name: 'Open the waiting task' }))
    expect(appStore.get().chatId).toBe(OLD)
  })

  it('Stop it and start this one: Stop runs, the release is waited for, the kept message goes out ONCE', async () => {
    ingestEvents([ev('r-old', OLD, 'awaiting_rules')])
    render(<ChatView chatId={CHAT} />)
    await flush()
    const go = screen.getByRole('button', { name: 'Stop it and start this one' })
    await act(async () => { fireEvent.click(go); fireEvent.click(go) })
    await act(async () => { await new Promise(r => setTimeout(r, 300)) })
    expect(stops).toEqual([{ runId: 'r-old', chatId: OLD }])
    expect(mock.chat.retry).toHaveBeenCalledTimes(1)
    expect(appStore.get().prefs[CHAT]?.draft).toBe('') // the words left the box once, with the send
  })

  it('failure path: the release does not come, the card says so, nothing is sent, the words stay', async () => {
    release = false
    ingestEvents([ev('r-old', OLD, 'running')])
    vi.useFakeTimers()
    render(<ChatView chatId={CHAT} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop it and start this one' })) })
    await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    vi.useRealTimers()
    expect(screen.getByTestId('error-card')).toHaveTextContent('did not stop in time')
    expect(mock.chat.retry).not.toHaveBeenCalled()
    expect(appStore.get().prefs[CHAT]?.draft).toBe('find the cheapest flight')
  })

  it('several tasks: each is listed with its own Stop', async () => {
    ingestEvents([ev('r1', OLD, 'awaiting_rules'), ev('r2', 'chat-b', 'running')])
    render(<ChatView chatId={CHAT} />)
    await flush()
    expect(screen.getByTestId('busy-list').querySelectorAll('li')).toHaveLength(2)
    const stopsBtns = screen.getAllByRole('button', { name: 'Stop' })
    expect(stopsBtns).toHaveLength(2)
    await act(async () => { fireEvent.click(stopsBtns[1]!) })
    expect(stops).toHaveLength(1)
    expect(mock.chat.retry).not.toHaveBeenCalled()
  })

  it('the refusal shows even while a card of THIS chat waits for the person', async () => {
    ingestEvents([ev('r-here', CHAT, 'awaiting_rules')])
    render(<ChatView chatId={CHAT} />)
    await flush()
    expect(screen.getByTestId('error-card')).toHaveAttribute('data-kind', 'busy')
  })
})

describe('the Agent button that brings a waiting chat forward says why', () => {
  it('shows "This task is waiting for your answer." with a visible New chat, and New chat opens another chat', async () => {
    mock.chat.error = undefined; mock.chat.status = 'ready'
    appStore.set(s => ({ ...s, chatId: OLD }))
    ingestEvents([ev('r-old', OLD, 'awaiting_rules')])
    markBroughtForward(OLD)
    render(<ChatView chatId={OLD} />)
    await flush()
    expect(screen.getByTestId('waiting-note')).toHaveTextContent('This task is waiting for your answer.')
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    expect(appStore.get().chatId).not.toBe(OLD)
  })
})

describe('the account screen number', () => {
  it('says how many running tasks wait for the person', () => {
    ingestEvents([ev('r-old', OLD, 'awaiting_rules')])
    render(<TasksMeter snapshot={signedIn(1)} />)
    expect(screen.getByTestId('tasks-running')).toHaveTextContent('1 task running · 1 waiting for you')
  })
  it('no waiting task: only the running count', () => {
    ingestEvents([ev('r-old', OLD, 'running')])
    render(<TasksMeter snapshot={signedIn(1)} />)
    expect(screen.getByTestId('tasks-running')).toHaveTextContent(/^1 task running$/)
  })
})
