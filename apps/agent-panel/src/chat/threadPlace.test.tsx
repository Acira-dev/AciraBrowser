// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat, round 3, built app with a 100-turn chat): switching to another chat and back keeps the place the person was reading at.
// It used to come back at the bottom, 14,000 px from where the person had stopped.
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { Messages } from './Messages'

const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const MSGS = [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'Answer one.'), msg('u2', 'user', 'second'), msg('a2', 'assistant', 'Answer two.')]
const heights = { h: 0, c: 0 }
beforeEach(() => {
  setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get() { return (this as HTMLElement).classList.contains('ap-messages') ? 5000 : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return (this as HTMLElement).classList.contains('ap-messages') ? 700 : 0 } })
  void heights
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); setRegistryForTests(undefined); setIpcForTests(undefined) })

const mount = (chatId: string) => render(<Messages chatId={chatId} messages={MSGS} streaming={false} onRunAgain={() => undefined} />)
/** the person scrolls with the wheel: real input, so the thread takes it as theirs */
const personScrolls = (el: HTMLElement, top: number) => { fireEvent.wheel(el); el.scrollTop = top; fireEvent.scroll(el) }

describe('switching chats keeps the place', () => {
  it('a chat left in the middle comes back in the middle', () => {
    const first = mount('chat-place-a')
    personScrolls(first.getByRole('log'), 1800)
    first.unmount()
    mount('chat-place-other').unmount()
    const again = mount('chat-place-a')
    expect(again.getByRole('log').scrollTop).toBe(1800)
  })
  it('a chat left at its bottom comes back at its bottom, and a chat never seen starts at the bottom', () => {
    const first = mount('chat-place-b')
    const el = first.getByRole('log')
    fireEvent.wheel(el); el.scrollTop = 4300; fireEvent.scroll(el)
    first.unmount()
    expect(mount('chat-place-b').getByRole('log').scrollTop).toBe(5000)
    cleanup()
    expect(mount('chat-place-never-seen').getByRole('log').scrollTop).toBe(5000)
  })
})
