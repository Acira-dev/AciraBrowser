// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: tips removed for now): the tips are off in the product (TIPS_ENABLED = false); these tests are about the tips themselves, so they switch them on with resetTipsForTests(true). tipsOff.test.tsx asserts that nothing shows by default.
// TIPS2: the REAL chat (ChatView: dock, composer, status line), not a harness wrapper: with a task running and no card open the Stop tip is in the document. In the real app (live30) no first-use tip was ever seen.
import { act, cleanup, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ChatView } from '../chat/ChatView'
import { feature as quarantine } from '../features/quarantine'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot } from '../features/account/model'
import { guideStore, finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { resetTipsForTests } from './tips'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('../chat/useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('../chat/useAgentChat')>()), useAgentChat: () => mock.chat }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const CHAT = 'c1'
const b = (seq: number, runId = 'r1', chatId = CHAT) => ({ runId, chatId, seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string, runId = 'r1', chatId = CHAT): RunEvent => ({ ...b(seq, runId, chatId), type: 'run.state', state: s } as RunEvent)
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed shop.example', delivery: 'done', origin: 'https://shop.example' } } as RunEvent)
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const tip = (id: string): Element | null => document.querySelector(`aside[data-tip="${id}"]`)

function prepare(surface: 'side' | 'page' = 'side') {
  resetRunsForTests(); resetGateForTests(); resetTipsForTests(true)
  guideStore.set(g => ({ ...g, seen: [] }))
  try { localStorage.clear() } catch { /* none */ }
  setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } }))
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', surface, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, chats: [{ id: CHAT, title: 'Shop' } as never] }))
}

beforeEach(() => {
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  finishOnboarding()
  mock.chat.status = 'streaming'
  mock.chat.messages = [msg('u1', 'user', 'Compare two shops for the same item')]
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('TIPS2: the first-use Stop tip in the real chat', () => {
  it('a task is running, no card is open: the Stop tip is in the document (side panel and New Tab chat)', () => {
    for (const surface of ['side', 'page'] as const) {
      prepare(surface)
      ingestEvents([state(1, 'running'), step(2)])
      const { unmount } = render(<ChatView chatId={CHAT} />)
      expect(tip('stop'), surface).not.toBeNull()
      unmount()
    }
  })
  it('Take over (its row shows on hover only) mounts in the same moment as Stop: Stop\'s tip is the one shown, alone, and Take over\'s waits for the next task', () => {
    prepare()
    ingestEvents([state(1, 'running'), step(2)])
    const { container, unmount } = render(<ChatView chatId={CHAT} />)
    expect(container.querySelectorAll('aside[data-tip]').length).toBe(1)
    expect(tip('stop')).not.toBeNull()
    act(() => { (tip('stop')!.querySelector('button') as HTMLButtonElement).click() })
    expect(container.querySelectorAll('aside[data-tip]').length).toBe(0) // one tip per task: not Take over's, in the same task
    unmount()
    resetRunsForTests()
    ingestEvents([state(1, 'running', 'r2'), step(2)].map(e => ({ ...e, runId: 'r2' }) as RunEvent))
    render(<ChatView chatId={CHAT} />)
    expect(tip('stop')).toBeNull() // seen for good
    expect(tip('takeover')).not.toBeNull() // the next task: its turn
  })
  it('a card waiting in ANOTHER chat does not hide this chat\'s tip; one waiting in this chat does, and it comes back after the answer', () => {
    prepare()
    ingestEvents([state(1, 'running'), step(2), state(1, 'awaiting_approval', 'r9', 'c9')])
    const { unmount } = render(<ChatView chatId={CHAT} />)
    expect(tip('stop')).not.toBeNull()
    unmount()
    prepare()
    ingestEvents([state(1, 'running'), state(2, 'awaiting_approval')])
    render(<ChatView chatId={CHAT} />)
    expect(tip('stop')).toBeNull()
    act(() => { ingestEvents([state(3, 'running')]) })
    expect(tip('stop')).not.toBeNull()
  })
})
