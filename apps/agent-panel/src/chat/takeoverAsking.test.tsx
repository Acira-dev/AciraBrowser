// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity, PHASE 3 C6: while the person holds the agent's tab (the run in user_control), the panel tells main what the chat "asks", the same report a question card makes, so the
// browser's notice reads "You have the tab · Give back" instead of "Needs your OK". When the tab is handed back the report is withdrawn.
import { act, render } from '@testing-library/react'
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

const CHAT = 'c1'
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const ev = (seq: number, at: number) => ({ runId: 'r1', chatId: CHAT, seq, at })
const calls: Array<[string, unknown]> = []

beforeEach(() => {
  calls.length = 0
  seedGate(seedInitial(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async (name: string, payload?: unknown) => { calls.push([name, payload]); return { ok: true } }) as never })
  resetRunsForTests()
  finishOnboarding()
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], prefs: { [CHAT]: defaultPrefs() } }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const asked = () => calls.filter(([n, p]) => n === 'shell.expand' && (p as { asking?: unknown }).asking).map(([, p]) => (p as { asking: { chatId: string; text: string | null } }).asking)

describe('C6: you have the tab', () => {
  it('the person takes the tab: the notice is told "You have the tab · Give back"; handed back: it is withdrawn', async () => {
    ingestEvents([{ ...ev(1, 1000), type: 'run.state', state: 'running' }])
    render(<ChatView chatId={CHAT} />)
    expect(asked()).toEqual([])
    await act(async () => { ingestEvents([{ ...ev(2, 2000), type: 'takeover', tabId: 't1', profile: HOME, state: 'user_control', reason: 'user_input_detected' } as RunEvent, { ...ev(3, 2100), type: 'run.state', state: 'user_control' }]) })
    expect(asked().at(-1)).toEqual({ chatId: CHAT, text: 'You have the tab · Give back' })
    await act(async () => { ingestEvents([{ ...ev(4, 3000), type: 'takeover', tabId: 't1', profile: HOME, state: 'handed_back', reason: 'user_input_detected' } as RunEvent, { ...ev(5, 3100), type: 'run.state', state: 'running' }]) })
    expect(asked().at(-1)).toEqual({ chatId: CHAT, text: null })
  })
})
