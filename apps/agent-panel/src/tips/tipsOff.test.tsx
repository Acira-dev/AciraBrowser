// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: tips removed for now): with the constant as shipped, a running task and no card open show NO tip, anywhere, and nothing is written to the guide's store.
import { cleanup, render } from '@testing-library/react'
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
import { finishOnboarding, guideStore } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { dismissTip, resetTipsForTests, TIPS_ENABLED } from './tips'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'streaming', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('../chat/useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('../chat/useAgentChat')>()), useAgentChat: () => mock.chat }))

const sets: Array<{ key: string }> = []
beforeEach(() => {
  try { localStorage.clear() } catch { /* none */ }
  sets.length = 0
  setIpcForTests({ invoke: (async (ch: string, a: { key: string }) => { if (ch === 'settings.set') sets.push(a); return { ok: true } }) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  resetRunsForTests(); resetGateForTests(); resetTipsForTests()
  guideStore.set({ done: false, seen: [] })
  setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } }))
  finishOnboarding()
  sets.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('first-use tips are off', () => {
  it('the shipped constant is false', () => { expect(TIPS_ENABLED).toBe(false) })
  it('a running task, no card open: no tip element is in the document (side panel and New Tab chat), and nothing is written to the guide store', () => {
    for (const surface of ['side', 'page'] as const) {
      resetRunsForTests(); resetTipsForTests()
      appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, chats: [{ id: 'c1', title: 'Shop' } as never] }))
      mock.chat.messages = [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Compare two shops' }] } as UIMessage]
      ingestEvents([
        { runId: 'r1', chatId: 'c1', seq: 1, at: 2000, type: 'run.state', state: 'running' },
        { runId: 'r1', chatId: 'c1', seq: 2, at: 3000, type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, summary: 'Browsed shop.example', delivery: 'done', origin: 'https://shop.example' } },
      ] as RunEvent[])
      const { container, unmount } = render(<ChatView chatId="c1" />)
      expect(container.querySelector('aside[data-tip]'), surface).toBeNull()
      expect(document.querySelector('.ap-tipcard'), surface).toBeNull()
      unmount()
    }
    dismissTip('stop') // using a control that a tip explains writes nothing either
    expect(guideStore.get().seen).toEqual([])
    expect(sets.filter(x => x.key === 'coachSeen')).toEqual([])
    expect(localStorage.getItem('acira-agent-coach')).toBeNull()
  })
})
