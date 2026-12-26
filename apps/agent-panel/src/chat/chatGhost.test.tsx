// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P5 (founder capture real37: the empty-chat greeting "What should ChatGPT do?" still faded in over a running task). The greeting leaves with the first message: it is kept for 900 ms only to fade
// under the rising conversation. The end of that motion has its own timer, keyed on the motion, so a change of state inside the 900 ms cannot clear it and leave the greeting there for good.
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setRegistryForTests } from '../app/registry'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot } from '../features/account/model'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { resetRunsForTests } from '../state/runs'
import { ChatView } from './ChatView'

const motion = vi.hoisted(() => ({ on: true }))
vi.mock('@browser/features/agent-ui/motion', async original => ({ ...(await original<typeof import('@browser/features/agent-ui/motion')>()), moves: () => motion.on }))

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))

const msg = { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Order my usual coffee' }] }
const ghost = (c: HTMLElement) => c.querySelector('.ap-chat--ghost')

beforeEach(() => {
  vi.useFakeTimers(); motion.on = true
  Element.prototype.animate ??= (() => ({ cancel() {} })) as never // jsdom has none
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  resetGateForTests(); setGateSnapshot(initialSnapshot(), false) // a build with no account service: the chat is ready at once
  finishOnboarding(); resetRunsForTests(); mock.chat.messages = []
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true }))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the empty-chat greeting leaves with the first message', () => {
  it('the ghost of the greeting is there for the motion, then gone', () => {
    const { container, rerender } = render(<ChatView chatId="c1" />)
    expect(ghost(container)).toBeNull()
    mock.chat.messages = [msg]
    rerender(<ChatView chatId="c1" />)
    expect(ghost(container)).not.toBeNull() // the motion: the greeting fades under the rising conversation
    act(() => { vi.advanceTimersByTime(1000) })
    expect(ghost(container)).toBeNull()
    expect(container.querySelector('.ap-chat')?.hasAttribute('data-rising')).toBe(false)
  })
  it('with reduced motion no copy of the greeting is left standing under the message (24 Dec: it stood there, whole, for 0.9 s)', () => {
    motion.on = false
    const { container, rerender } = render(<ChatView chatId="c1" />)
    mock.chat.messages = [msg]
    rerender(<ChatView chatId="c1" />)
    expect(ghost(container)).toBeNull(); expect(container.querySelector('.ap-chat')?.hasAttribute('data-rising')).toBe(false)
  })
  it('a change of the conversation inside the motion cannot leave the greeting on screen', () => {
    const { container, rerender } = render(<ChatView chatId="c1" />)
    mock.chat.messages = [msg]
    rerender(<ChatView chatId="c1" />)
    expect(ghost(container)).not.toBeNull()
    // the conversation's content goes away while the AI connection is lost (connect step in its place): the motion is over at once, whatever the timer did
    mock.chat.messages = []
    appStore.set(s => ({ ...s, providers: [] }))
    rerender(<ChatView chatId="c1" />)
    act(() => { vi.advanceTimersByTime(50) })
    expect(ghost(container)).toBeNull()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(ghost(container)).toBeNull()
  })
})
