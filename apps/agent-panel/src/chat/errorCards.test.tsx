// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// One error card, the newest: after a failure the status line's older "Something went wrong" card must not stay under a newer error card, and a recovery (a later run that has not failed)
// takes the older error card away.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))

import { ChatView } from './ChatView'
import { setGateSnapshot as seedGate } from '../features/account/gate'
import { initialSnapshot as seedInitial } from '../features/account/model'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const CHAT = 'c1'
const ev = (runId: string, seq: number, at: number) => ({ runId, chatId: CHAT, seq, at })
const started = (runId: string, at: number): RunEvent[] => [{ ...ev(runId, 1, at), type: 'run.state', state: 'running' }]
const failed = (runId: string, at: number, reason = 'model_error'): RunEvent => ({ ...ev(runId, 9, at), type: 'run.state', state: 'error', reason })

beforeEach(() => {
  seedGate(seedInitial(), false) // INS13: the account is read (a build with no account service): the agent is not held back by an unknown account
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never })
  resetRunsForTests()
  mock.chat.error = undefined
  mock.chat.errorAt = 0
  mock.chat.clearError = vi.fn(() => { mock.chat.error = undefined })
  finishOnboarding()
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], prefs: { [CHAT]: defaultPrefs() } }))
})
afterEach(() => {
  setIpcForTests(undefined)
  setRegistryForTests(undefined)
})

const statusError = () => screen.queryAllByRole('status').filter(n => /Something went wrong/.test(n.textContent ?? ''))
const chatError = () => screen.queryAllByRole('alert').filter(n => n.classList.contains('ap-error'))

describe('one error card, the newest', () => {
  it('a run that failed shows only the status line card', () => {
    ingestEvents([...started('r1', 1000), failed('r1', 2000)])
    render(<ChatView chatId={CHAT} />)
    expect(statusError()).toHaveLength(1)
    expect(chatError()).toHaveLength(0)
  })

  it('a newer chat error replaces the run’s older status card (never both)', () => {
    ingestEvents([...started('r1', 1000), failed('r1', 2000)])
    mock.chat.error = new Error('429 rate limit exceeded')
    mock.chat.errorAt = 3000
    render(<ChatView chatId={CHAT} />)
    expect(chatError()).toHaveLength(1)
    expect(chatError()[0]).toHaveTextContent('Too many requests for now')
    expect(statusError()).toHaveLength(0)
  })

  it('a newer run error replaces an older chat error', () => {
    mock.chat.error = new Error('429 rate limit exceeded')
    mock.chat.errorAt = 1500
    ingestEvents([...started('r1', 1000), failed('r1', 2500)])
    render(<ChatView chatId={CHAT} />)
    expect(statusError()).toHaveLength(1)
    expect(chatError()).toHaveLength(0)
  })

  it('a recovery (a later run that has not failed) clears the older chat error, and the status line shows the live run', () => {
    mock.chat.error = new Error('429 rate limit exceeded')
    mock.chat.errorAt = 2000
    ingestEvents([...started('r1', 1000), failed('r1', 1900)])
    const { rerender } = render(<ChatView chatId={CHAT} />)
    expect(chatError()).toHaveLength(1)
    act(() => ingestEvents(started('r2', 5000)))
    rerender(<ChatView chatId={CHAT} />)
    expect(mock.chat.clearError).toHaveBeenCalled()
    expect(chatError()).toHaveLength(0)
    expect(statusError()).toHaveLength(0)
    expect(screen.getByRole('status')).toHaveTextContent(/Working|Reading the page/)
  })

  it('a second failure shows only the latest error', () => {
    ingestEvents([...started('r1', 1000), failed('r1', 2000, 'first_problem'), ...started('r2', 3000).map(e => e), failed('r2', 4000, 'second_problem')])
    render(<ChatView chatId={CHAT} />)
    expect(statusError()).toHaveLength(1)
    expect(statusError()[0]).toHaveTextContent('second_problem')
    expect(screen.queryByText(/first_problem/)).toBeNull()
  })
})
