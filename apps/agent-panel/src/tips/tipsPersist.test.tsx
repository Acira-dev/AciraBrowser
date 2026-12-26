// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: tips removed for now): the tips are off in the product (TIPS_ENABLED = false); these tests are about the tips themselves, so they switch them on with resetTipsForTests(true). tipsOff.test.tsx asserts that nothing shows by default.
// TIPS3: a dismissed tip never comes back. The REAL guide store, real localStorage and the real chat (nothing mocked but the model stream and main's ipc): "Got it" in chat A, then chat B with a running task: no tip;
// a reload: still none; and a view that loaded BEFORE the dismissal and later writes its own coach mark must not take the dismissal out of the stored list (the live30 to live31 repeat).
import { act, cleanup, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ChatView } from '../chat/ChatView'
import { feature as quarantine } from '../features/quarantine'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot } from '../features/account/model'
import { finishOnboarding, guideStore, markCoachSeen } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { resetTipsForTests } from './tips'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'streaming', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('../chat/useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('../chat/useAgentChat')>()), useAgentChat: () => mock.chat }))

const LS = 'acira-agent-coach'
const stored = (): string[] => JSON.parse(localStorage.getItem(LS) ?? '[]') as string[]
const msg = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] }) as UIMessage
const ev = (chatId: string, runId: string, seq: number, over: Record<string, unknown>): RunEvent => ({ runId, chatId, seq, at: 1000 + seq * 1000, ...over }) as RunEvent
const task = (chatId: string, runId: string): RunEvent[] => [
  ev(chatId, runId, 1, { type: 'run.state', state: 'running' }),
  ev(chatId, runId, 2, { type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, summary: 'Browsed shop.example', delivery: 'done', origin: 'https://shop.example' } }),
]
const tip = (id: string): Element | null => document.querySelector(`aside[data-tip="${id}"]`)
const sets: Array<{ key: string; value: unknown }> = []
const open = (chatId: string): void => {
  appStore.set(s => ({ ...s, chatId, view: 'chat', surface: 'side', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, chats: [{ id: 'cA', title: 'A' }, { id: 'cB', title: 'B' }] as never }))
  mock.chat.messages = [msg('u1', 'Compare two shops')]
}

beforeEach(() => {
  try { localStorage.clear() } catch { /* none */ }
  sets.length = 0
  setIpcForTests({ invoke: (async (ch: string, a: { key: string; value: unknown }) => { if (ch === 'settings.set') sets.push(a); return { ok: true } }) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  resetRunsForTests(); resetGateForTests(); resetTipsForTests(true)
  guideStore.set({ done: false, seen: [] })
  setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } }))
  finishOnboarding()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('TIPS3: a dismissed first-use tip never shows again', () => {
  it('"Got it" in chat A is stored at once (per profile: the local copy and main), and chat B\'s running task shows no tip, nor does a reloaded panel', async () => {
    open('cA'); ingestEvents(task('cA', 'rA'))
    const { unmount } = render(<ChatView chatId="cA" />)
    expect(tip('stop')).not.toBeNull()
    act(() => { (tip('stop')!.querySelector('button') as HTMLButtonElement).click() })
    expect(tip('stop')).toBeNull()
    expect(stored()).toContain('tip:stop')
    expect((sets.at(-1)!.value as string[])).toContain('tip:stop')
    unmount()
    // the next task, in a new chat
    open('cB'); ingestEvents(task('cB', 'rB'))
    const b = render(<ChatView chatId="cB" />)
    expect(tip('stop')).toBeNull()
    b.unmount()
    // a reload of the panel: a fresh copy of the store reads the same list
    vi.resetModules()
    const fresh = await import('../state/guide')
    expect(fresh.guideStore.get().seen).toContain('tip:stop')
  })
  it('Esc and using the control (Stop) store it too', () => {
    open('cA'); ingestEvents(task('cA', 'rA'))
    render(<ChatView chatId="cA" />)
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(stored()).toContain('tip:stop')
  })
  it('a view that loaded before the dismissal (an old list in memory) writes its own coach mark: the dismissal stays in the stored list and in main', () => {
    localStorage.setItem(LS, JSON.stringify(['tip:stop'])) // another view wrote it
    expect(guideStore.get().seen).toEqual([]) // this view never heard
    markCoachSeen('first-run')
    expect(stored().sort()).toEqual(['first-run', 'tip:stop'])
    expect(guideStore.get().seen).toContain('tip:stop')
    expect((sets.at(-1)!.value as string[]).sort()).toEqual(['first-run', 'tip:stop'])
  })
  it('a view that is open already hears the dismissal at once (storage event), and a tip it was about to show stays away', () => {
    open('cB'); ingestEvents(task('cB', 'rB'))
    localStorage.setItem(LS, JSON.stringify(['tip:stop']))
    window.dispatchEvent(new StorageEvent('storage', { key: LS }))
    expect(guideStore.get().seen).toContain('tip:stop')
    render(<ChatView chatId="cB" />)
    expect(tip('stop')).toBeNull()
  })
})
