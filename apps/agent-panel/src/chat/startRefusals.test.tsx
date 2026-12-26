// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FLOW1 (night tester, 12 Dec 2026): every refused task START shows its own card on the FIRST send, once, chosen by the typed reason the core names (`guard_<reason>`), which now crosses the Electron
// boundary in front of the sentence; the sentence is only the fallback. And while the send waits for Acira's safety server, the dock says so within a second.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createIpcClient, setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { resetRunsForTests } from '../state/runs'
import { accountGateStore, resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { signInAskedStore } from '../features/account/TaskGateCards'
import { initialSnapshot, type AccountSnapshot } from '../features/account/model'
import { describeError, guardReasonOf } from './ChatError'
import { ChatView } from './ChatView'

vi.setConfig({ testTimeout: 60_000 })
const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))

const CHAT = 'chat-flow1'
const tasks = (over: Partial<NonNullable<AccountSnapshot['tasks']>> = {}) => ({ limit: 20, used: 5, running: 0, remaining: 15, periodStart: Date.UTC(2027, 0, 1), periodEnd: Date.UTC(2027, 1, 1), ...over })
const signedIn = (over: Partial<AccountSnapshot> = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', plan: 'free', status: 'none' }, tasks: tasks(), fetchedAt: 1, ...over }
}
const info = { configured: true, authProviders: [], signInPending: false, captcha: false, legal: {}, offer: null, reporting: {} }
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

function prepare() {
  resetRunsForTests()
  resetGateForTests()
  signInAskedStore.set({ chats: {} })
  mock.chat.submit.mockReset()
  mock.chat.messages = []
  mock.chat.status = 'ready'
  mock.chat.error = undefined
  mock.chat.errorAt = 0
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', surface: 'side', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], prefs: { ...s.prefs, [CHAT]: { ...defaultPrefs(), draft: '' } } }))
}

beforeEach(() => {
  setIpcForTests({
    invoke: (async (name: string) => (name === 'account.state' || name === 'account.refresh' ? signedIn() : name === 'account.info' ? info : { ok: true })) as never,
    onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never,
  })
  finishOnboarding()
  prepare()
})
afterEach(() => { setIpcForTests(undefined); vi.useRealTimers() })

/** What each reason of GuardTaskRefused (core guard/task-lifecycle.ts) must show, with the sentence the core says today. */
const REASONS: Array<{ code: string; sentence: string; kind: string; title?: RegExp }> = [
  { code: 'guard_none_left', sentence: 'You have used all your tasks for this month.', kind: 'tasks_none_left' },
  { code: 'guard_signin_required', sentence: 'Sign in to use your AI.', kind: 'tasks_signin' },
  { code: 'guard_device_revoked', sentence: 'This computer is no longer linked to your account.', kind: 'other', title: /no longer linked/ },
  { code: 'guard_device_limit', sentence: 'Your plan allows fewer linked computers. Remove one from your account, or upgrade.', kind: 'other', title: /all the computers its plan allows/ },
  { code: 'guard_bad_permit', sentence: 'Acira could not verify the permit for this task, so it did not start.', kind: 'other', title: /couldn’t verify its safety server/ },
  { code: 'guard_away_limit', sentence: "Acira's safety server can't be reached, so this task did not start. Wait for the connection.", kind: 'unreachable' },
  { code: 'guard_unavailable', sentence: "Acira's safety server isn't ready, so the task did not start.", kind: 'unreachable' },
  { code: 'guard_too_many_running', sentence: 'Too many tasks are running at once. Wait for one to finish.', kind: 'busy' },
  { code: 'guard_no_server', sentence: 'This copy of Acira has no safety server to check tasks with, so the task did not start.', kind: 'other', title: /can’t check tasks/ },
]

describe('the typed reason of a refused start crosses the Electron boundary and chooses the card', () => {
  it('the invoke wrapper keeps `guard_<reason>` as the error code, in front of the sentence', async () => {
    const wrapped = (s: string) => new Error(`Error invoking remote method 'acira-agent:send': Error: ${s}`)
    for (const r of REASONS) {
      const bridge = { invoke: async () => { throw wrapped(`${r.code}: ${r.sentence}`) }, on: () => () => undefined }
      const err = await createIpcClient(bridge as never).invoke('send', {}).catch((e: Error & { code?: string }) => e)
      expect((err as { code?: string }).code, r.code).toBe(r.code)
      expect(guardReasonOf((err as Error).message), r.code).toBe(r.code.replace(/^guard_/, ''))
    }
  })

  it('every reason has its own card chosen by the CODE alone (a sentence in another words, or another language, changes nothing)', () => {
    const generic = describeError('some unknown failure').title
    for (const r of REASONS) {
      const v = describeError(`${r.code}: a sentence nobody matches, in any language`)
      expect(v.kind, r.code).toBe(r.kind)
      expect(v.title, r.code).not.toBe(generic)
      if (r.title) expect(v.title, r.code).toMatch(r.title)
    }
    // the card of a refused start never offers "Change model" (it is not the AI's problem)
    for (const r of REASONS) expect(describeError(`${r.code}: x`).actions.some(a => a.id === 'change_model'), r.code).toBe(false)
  })

  it('the sentence alone (a core that names no reason) still reads the same way', () => {
    for (const r of REASONS) expect(describeError(r.sentence).kind, r.sentence).toBe(r.kind)
  })

  it('the Electron wrapper in front of the code does not hide it', () => {
    expect(describeError("Error invoking remote method 'acira-agent:send': Error: guard_none_left: You have used all your tasks for this month.").kind).toBe('tasks_none_left')
    expect(guardReasonOf('not_found: That chat does not exist.')).toBeUndefined()
    expect(guardReasonOf('The page said guard_none_left: no')).toBeUndefined()
  })
})

describe('the FIRST send: each refused start draws ONE card, never two, never the generic one', () => {
  for (const r of REASONS) {
    it(`${r.code}`, async () => {
      setGateSnapshot(signedIn(), true) // the panel's own copy is stale: it says 15 left and signed in
      mock.chat.error = Object.assign(new Error(`${r.code}: ${r.sentence}`), { code: r.code })
      mock.chat.errorAt = Date.now() + 10_000
      render(<ChatView chatId={CHAT} />)
      await flush()
      await flush()
      expect(screen.queryByText(/Something went wrong/)).toBeNull()
      expect(screen.queryByText(/hit a problem/)).toBeNull()
      const cards = [...screen.queryAllByTestId('error-card'), ...screen.queryAllByTestId('no-tasks-left'), ...screen.queryAllByTestId('signin-gate')]
      expect(cards, r.code).toHaveLength(1)
    })
  }
})

// RULED 14 Dec 2026 (the team, from the founder's run: the line sat far down above the composer, a screen away from the message it belongs to): the words are the thread's live line UNDER the sent message, not a dock line. A send always has its message in the thread, so the fixture does too.
describe('while the send waits for the safety server the line under the message says so within a second', () => {
  it('"Checking with Acira’s safety server…" appears under a second, "Still waiting" after a few seconds, and is gone when a card replaces it', async () => {
    vi.useFakeTimers()
    setGateSnapshot(signedIn(), true)
    mock.chat.status = 'submitted'
    mock.chat.messages = [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'go to a shop' }] }]
    const view = render(<ChatView chatId={CHAT} />)
    expect(screen.queryByTestId('starting-line')).toBeNull() // nothing at the very first instant: a normal start is quick
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(screen.getByTestId('starting-line')).toHaveTextContent("Checking with Acira’s safety server…")
    await act(async () => { await vi.advanceTimersByTimeAsync(4500) })
    expect(screen.getByTestId('starting-line')).toHaveTextContent("Still waiting for Acira’s safety server…")
    // the refusal arrives: the card replaces the line in the same frame
    mock.chat.status = 'error'
    mock.chat.error = Object.assign(new Error("guard_away_limit: Acira's safety server can't be reached, so this task did not start. Wait for the connection."), { code: 'guard_away_limit' })
    mock.chat.errorAt = Date.now() + 10_000
    view.rerender(<ChatView chatId={CHAT} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.queryByTestId('starting-line')).toBeNull()
    expect(screen.getAllByTestId('error-card')).toHaveLength(1)
  })

  it('a build with no account service says nothing (it has no safety server to wait for)', async () => {
    vi.useFakeTimers()
    setIpcForTests({
      invoke: (async (name: string) => (name === 'account.state' || name === 'account.refresh' ? initialSnapshot() : name === 'account.info' ? { ...info, configured: false } : { ok: true })) as never,
      onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never,
    })
    accountGateStore.set({ snapshot: initialSnapshot(), configured: false, infoRead: true, readFailed: false }) // INS13: the account is read (no account service in this build)
    mock.chat.status = 'submitted'
    render(<ChatView chatId={CHAT} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(screen.queryByTestId('starting-line')).toBeNull()
  })
})

describe('the unreachable card: Try again is the primary action and works on the first press', () => {
  it('one primary button, one press calls the retry once', async () => {
    setGateSnapshot(signedIn(), true)
    mock.chat.error = Object.assign(new Error("guard_away_limit: Acira's safety server can't be reached, so this task did not start. Wait for the connection."), { code: 'guard_away_limit' })
    mock.chat.errorAt = Date.now() + 10_000
    render(<ChatView chatId={CHAT} />)
    await flush()
    const btn = screen.getByRole('button', { name: 'Try again' })
    expect(btn.closest('button')!.getAttribute('data-kind')).toBe('main')
    act(() => { btn.click() })
    expect(mock.chat.retry).toHaveBeenCalledTimes(1)
  })
  it('a new message after recovery replaces the card (no error while the new send is in flight)', async () => {
    setGateSnapshot(signedIn(), true)
    mock.chat.error = undefined
    mock.chat.status = 'submitted'
    render(<ChatView chatId={CHAT} />)
    await flush()
    expect(screen.queryByTestId('error-card')).toBeNull()
  })
})

describe('the generic card logs one content-free line', () => {
  it('generic-card path code name; no text', async () => {
    const { logGenericCard } = await import('./ChatError')
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    logGenericCard('start', Object.assign(new Error('secret token abc'), { name: 'IpcError', code: 'weird_code' }))
    logGenericCard('stream', new Error('x'))
    expect(spy.mock.calls.map(c => c[0])).toEqual(['generic-card path=start code=weird_code name=IpcError', 'generic-card path=stream code=none name=Error'])
    spy.mockRestore()
    expect(describeError('some unknown failure').generic).toBe(true)
  })
})
