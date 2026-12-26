// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL51, the real-AI tester on live61: the end of a task jumped): the sent words (and the answer) get their SAVED ids about 300 ms after the end of a task, and the turn's key was made of the first message's id, so the
// whole turn was thrown away and drawn again in the middle of the end (the work block, the answer, the tabs row; the rows the person had opened closed; the tabs list was asked again and the row came back a frame later).
// The run is the turn's lasting name: the same elements stay in the page.
import { cleanup, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as quarantine } from '../features/quarantine'
import { accountGateStore, resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot, type AccountSnapshot } from '../features/account/model'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { forgetPlacesForTests, Messages } from './Messages'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const CHAT = 'c1'
const b = (seq: number, runId = 'r1') => ({ runId, chatId: CHAT, seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string, runId = 'r1'): RunEvent => ({ ...b(seq, runId), type: 'run.state', state: s } as RunEvent)
const step = (seq: number, runId = 'r1'): RunEvent => ({ ...b(seq, runId), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed shop.example', delivery: 'done', origin: 'https://shop.example' } } as RunEvent)
const msg = (id: string, role: 'user' | 'assistant', text: string, runId?: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }], ...(runId ? { metadata: { runId } } : {}) }) as UIMessage
const signedIn = (): AccountSnapshot => { const base = initialSnapshot(); return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', plan: 'free', status: 'none' }, tasks: { limit: 20, used: 5, running: 0, remaining: 15, periodStart: Date.UTC(2027, 0, 1), periodEnd: Date.UTC(2027, 1, 1) }, fetchedAt: 1 } }
const info = { configured: true, authProviders: [], signInPending: false, captcha: false, legal: {}, offer: null, reporting: {} }

function prepare() {
  resetRunsForTests(); resetGateForTests()
  setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } }))
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', surface: 'side', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [] }))
}
beforeEach(() => {
  setIpcForTests({ invoke: (async (name: string) => (name === 'account.state' || name === 'account.refresh' ? signedIn() : name === 'account.info' ? info : { ok: true })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  finishOnboarding(); forgetPlacesForTests()
  mock.chat.status = 'ready'; mock.chat.messages = []; mock.chat.error = undefined; mock.chat.errorAt = 0
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const noop = () => undefined

describe('DSNB13c (REAL51): the turn is one element from its first sight to the end of its run', () => {
  it('the sent words and the answer get their saved ids while the run ends: the turn is NOT drawn again (the same elements stay in the page)', () => {
    prepare(); ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const first = [msg('tmp-u1', 'user', 'first task'), msg('tmp-a1', 'assistant', 'Answer one.', 'r1')]
    const saved = [msg('msg_u1', 'user', 'first task'), msg('msg_a1', 'assistant', 'Answer one.', 'r1')]
    const { container, rerender } = render(<Messages chatId={CHAT} messages={first} streaming={false} onRunAgain={noop} />)
    const turn = container.querySelector('.ap-turn'), run = container.querySelector('.ap-run'), bubble = container.querySelector('.ap-bubble--agent')
    expect(turn && run && bubble).toBeTruthy()
    rerender(<Messages chatId={CHAT} messages={saved} streaming={false} onRunAgain={noop} />)
    expect(container.querySelectorAll('.ap-turn')).toHaveLength(1)
    expect(container.querySelector('.ap-turn')).toBe(turn)
    expect(container.querySelector('.ap-run')).toBe(run)
    expect(container.querySelector('.ap-bubble--agent')).toBe(bubble)
  })
  it('the turn that had a run before the swap and the turn after it are never given one key twice', () => {
    prepare(); ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const first = [msg('tmp-u1', 'user', 'first task'), msg('tmp-a1', 'assistant', 'Answer one.', 'r1')]
    const second = [...first, msg('u2', 'user', 'second task')]
    const { container, rerender } = render(<Messages chatId={CHAT} messages={first} streaming={false} onRunAgain={noop} />)
    rerender(<Messages chatId={CHAT} messages={second} streaming={false} onRunAgain={noop} />)
    rerender(<Messages chatId={CHAT} messages={[msg('msg_u1', 'user', 'first task'), msg('msg_a1', 'assistant', 'Answer one.', 'r1'), msg('u2', 'user', 'second task')]} streaming={false} onRunAgain={noop} />)
    expect(container.querySelectorAll('.ap-turn')).toHaveLength(2)
    expect(warn.mock.calls.filter(c => String(c[0]).includes('same key'))).toHaveLength(0)
  })
})
