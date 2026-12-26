// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: an offer that waits (Remember this? / Save this scheduled task?) never wears the look of a finished task: the needs-you sign, and no "Run again" before the answer.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { answerCard, ingestEvents, resetRunsForTests } from '../state/runs'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))
import { ChatView } from './ChatView'
import { setGateSnapshot as seedGate } from '../features/account/gate'
import { initialSnapshot as seedInitial } from '../features/account/model'

const CHAT = 'c1'
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const ev = (seq: number, at: number) => ({ runId: 'r1', chatId: CHAT, seq, at })

beforeEach(() => {
  seedGate(seedInitial(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never })
  resetRunsForTests()
  finishOnboarding()
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], prefs: { [CHAT]: defaultPrefs() } }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const start: RunEvent[] = [{ ...ev(1, 1000), type: 'run.state', state: 'running' }, { ...ev(2, 2000), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' }]

describe('an offer that waits is not a finished task', () => {
  const offered: RunEvent[] = [...start,
    { ...ev(3, 3000), type: 'step', step: { workerId: 'w0', tool: 'read', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } } as RunEvent,
    { ...ev(4, 4000), type: 'memory.proposed', id: 'm1', text: 'Prefers morning flights', tainted: false } as RunEvent,
    { ...ev(5, 5000), type: 'receipt', receipt: { durationMs: 4000, steps: 1, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, untrusted: 0 } } as unknown as RunEvent,
    { ...ev(6, 6000), type: 'run.state', state: 'done' }]
  it('the needs-you sign on its line and no "Run again" until it is answered; then the tick and "Run again"', async () => {
    mock.chat.messages = [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'I always fly in the morning' }] }, { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'I will look for morning flights.' }] }]
    ingestEvents(offered)
    const { container } = render(<ChatView chatId={CHAT} />)
    const line = () => container.querySelector('.ap-log__toggle')!
    expect(line().querySelector('[data-state="ask"]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull()
    await act(async () => { answerCard('memory', ['m1'], CHAT) })
    expect(line().querySelector('[data-state="ask"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run again' })).toBeInTheDocument()
    mock.chat.messages = []
  })
})
