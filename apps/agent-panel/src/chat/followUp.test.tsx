// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB2 item 1 (RULED 14 Dec 2026, the team, from the founder's run, frame shots-real4/f20-sent1.png): after a follow-up in a chat with history the view showed ONLY the new message at the top, a large empty
// area, and the live line "Checking with Acira’s safety server…" far down above the composer: "the whole conversation looks wiped". (a) the earlier messages are still in the thread, reachable by scrolling up;
// (b) the message does not sit flush at the top: the end of the previous turn peeks above it (a quarter of the pane or the last two lines of the previous answer, whichever is smaller); (c) the live line and the growing
// answer sit directly under the sent message, never in the dock; (d) no jump when the first event or the first tall card arrives. Scrolling here is always instant (no smooth scroll anywhere), so reduced motion changes nothing.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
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
import { ChatView } from './ChatView'
import { PEEK_FRACTION, peekAbove } from './follow'
import { forgetPlacesForTests, Messages } from './Messages'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const CHAT = 'c1'
const belowMessage = (el: Element): Element => { const before = el.previousElementSibling!; return before.classList.contains('ap-mine') ? before.previousElementSibling! : before } // the thing the live line sits under: the person's message (its Copy icon row is part of it)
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

/** A pane of `client` px over a 3000 px thread (jsdom has no layout). */
const sized = (el: HTMLElement, client = 600) => {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 3000 })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => client })
}
/** The pane's own box, the new message 2000 px down the thread, and the previous answer ending `gap` px above it. */
const layout = (el: HTMLElement, o: { bubbleAt?: number; gap?: number; answerHeight?: number } = {}) => {
  const { bubbleAt = 2000, gap = 60, answerHeight = 200 } = o
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === el) return { top: 0, bottom: 600, height: 600 } as DOMRect
    if (this.classList.contains('ap-bubble--user') && this.textContent?.includes('second task')) return { top: bubbleAt - el.scrollTop, bottom: bubbleAt + 30 - el.scrollTop, height: 30 } as DOMRect
    if (this.classList.contains('ap-bubble--agent') && this.textContent?.includes('Answer one')) return { top: bubbleAt - gap - answerHeight - el.scrollTop, bottom: bubbleAt - gap - el.scrollTop, height: answerHeight } as DOMRect
    return { top: 0, bottom: 0, height: 0 } as DOMRect
  })
}
const atBottom = (el: HTMLElement) => { el.scrollTop = 2400; fireEvent.scroll(el) }
const earlier = [msg('u1', 'user', 'first task'), msg('a1', 'assistant', 'Answer one.', 'r1')]
const send = [...earlier, msg('u2', 'user', 'second task')]
const noop = () => undefined

describe('DSNB2 (a): the earlier messages are still there, one scroll up', () => {
  it('after a follow-up every earlier turn is in the thread above the new message, and the view can be scrolled up to them', () => {
    prepare(); ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const { getByRole, rerender } = render(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={noop} />)
    const el = getByRole('log'); sized(el); layout(el); atBottom(el)
    rerender(<Messages chatId={CHAT} messages={send} streaming pending onRunAgain={noop} />)
    expect(screen.getByText('first task')).toBeInTheDocument()
    expect(screen.getByText('Answer one.')).toBeInTheDocument()
    const first = screen.getByText('first task'), second = screen.getByText('second task')
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy() // the old message is above the new one, in order
    expect(el.scrollTop).toBeGreaterThan(0) // there is content above the view…
    fireEvent.wheel(el, { deltaY: -120 }); el.scrollTop = 0; fireEvent.scroll(el) // …and the person can scroll up to it
    expect(el.scrollTop).toBe(0)
    expect(screen.getByText('first task')).toBeInTheDocument()
  })
})

describe('DSNB2 (b): the end of the previous turn peeks above the message', () => {
  it('peekAbove: the gap to the message plus the last two lines, never more than a quarter of the pane, nothing above the first message', () => {
    const el = document.createElement('div'); Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 800 })
    el.innerHTML = '<article class="ap-turn"><div class="ap-bubble--agent"><p style="line-height: 20px">Answer one.</p></div></article><div class="ap-notice"></div><article class="ap-turn"><div class="ap-bubble--user">second</div></article>'
    document.body.appendChild(el)
    const answer = el.querySelector<HTMLElement>('.ap-bubble--agent')!, bubble = el.querySelector<HTMLElement>('.ap-bubble--user')!
    const box = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect
    answer.getBoundingClientRect = () => box(700, 200); bubble.getBoundingClientRect = () => box(960, 30)
    expect(peekAbove(el, bubble)).toBe(60 + 40) // 60 px between the last line and the message + two lines of 20 px
    answer.getBoundingClientRect = () => box(880, 20); expect(peekAbove(el, bubble)).toBe(60 + 20) // a one-line answer: just that line
    answer.getBoundingClientRect = () => box(100, 800); bubble.getBoundingClientRect = () => box(960, 30)
    expect(peekAbove(el, bubble)).toBe(Math.min(60 + 40, Math.floor(800 * PEEK_FRACTION))) // 100 ≤ 200
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 240 }); expect(peekAbove(el, bubble)).toBe(60) // a small pane: a quarter of it
    el.querySelector('.ap-turn')!.remove(); expect(peekAbove(el, bubble)).toBe(0) // the first message of a chat has nothing above it
    el.remove()
  })

  it('a follow-up is anchored with the peek above it, and its turn is that much shorter so the pane still ends on it', () => {
    prepare(); ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const { getByRole, rerender } = render(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={noop} />)
    const el = getByRole('log'); sized(el); layout(el, { gap: 60 }); atBottom(el)
    rerender(<Messages chatId={CHAT} messages={send} streaming pending onRunAgain={noop} />)
    const peek = 60 + 44 // the gap and two lines at the fallback line height (jsdom has no line height of its own)
    expect(el.scrollTop).toBe(3000) // the newest line stands over the box; the turn's room leaves the end of the previous one in view above it
    expect(el.style.getPropertyValue('--ap-peek')).toBe(`${peek}px`)
    expect(el.style.getPropertyValue('--ap-room')).toBe('600px')
    const css = readFileSync(path.join(process.cwd(), 'src/ui/thread.css'), 'utf8')
    expect(css).toMatch(/\.ap-turn\[data-anchored\] \{ justify-content: flex-end; min-height: calc\(var\(--ap-room, 0px\) - 56px - var\(--ap-peek, 0px\)\); \}/)
  })

  it('a small pane shows a quarter of itself, not more; the first message of a chat sits where it always did', () => {
    prepare(); ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const { getByRole, rerender } = render(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={noop} />)
    const el = getByRole('log'); sized(el, 200); layout(el, { gap: 120, answerHeight: 400 }); atBottom(el)
    rerender(<Messages chatId={CHAT} messages={send} streaming pending onRunAgain={noop} />)
    expect(el.style.getPropertyValue('--ap-peek')).toBe('50px') // 200 / 4
    cleanup(); vi.restoreAllMocks(); forgetPlacesForTests(); prepare()
    const first = render(<Messages chatId={CHAT} messages={[msg('u2', 'user', 'second task')]} streaming={false} pending onRunAgain={noop} />)
    const pane = first.getByRole('log'); expect(pane.style.getPropertyValue('--ap-peek')).toBe('0px')
  })
})

describe('DSNB2 (c): the live line sits directly under the sent message, never in the dock', () => {
  it('"Checking with Acira’s safety server…" is the thread\'s own one live line under the message (and then "Still waiting"); the dock holds none', async () => {
    prepare(); vi.useFakeTimers()
    setGateSnapshot(signedIn(), true); accountGateStore.set({ ...accountGateStore.get(), configured: true })
    ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    mock.chat.status = 'submitted'
    mock.chat.messages = [...earlier, msg('u2', 'user', 'second task')]
    const { container } = render(<ChatView chatId={CHAT} />)
    expect(container.querySelector('[data-testid="starting-line"]')).toBeNull() // a normal start is quick: nothing extra in the first moment
    expect(container.querySelector('.ap-turn:last-of-type [data-testid="pending-line"]')).not.toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    const line = container.querySelector('[data-testid="starting-line"]')!
    expect(line).toHaveTextContent("Checking with Acira’s safety server…")
    const live = line.closest('.ap-live')!
    expect(belowMessage(live).textContent).toContain('second task') // directly under the message (its small Copy icon row, 17 Dec, is part of the message)
    expect(live.closest('.ap-messages')).not.toBeNull()
    expect(container.querySelector('.ap-dock')!.querySelector('[data-testid="starting-line"]')).toBeNull()
    expect(container.querySelectorAll('.ap-live')).toHaveLength(1) // ONE live line, the same row all the way
    await act(async () => { await vi.advanceTimersByTimeAsync(4500) })
    expect(container.querySelector('[data-testid="starting-line"]')).toHaveTextContent("Still waiting for Acira’s safety server…")
    expect(container.querySelectorAll('.ap-live')).toHaveLength(1)
  })
})

// RULED 21 Dec 2026 (the agent's new design, "the chat stands on the box"): what comes after the message pushes it up; the view is only ever at the thread's end, so the newest line never leaves its place over the box
describe('DSNB2 (d): the newest line keeps its place over the box', () => {
  it('through the task\'s first event and an answer growing under the message the view is always the end of the thread, nothing else', () => {
    prepare(); ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const { getByRole, rerender } = render(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={noop} />)
    const el = getByRole('log'); sized(el); layout(el); atBottom(el)
    rerender(<Messages chatId={CHAT} messages={send} streaming pending onRunAgain={noop} />)
    const writes: Array<[number, number]> = []
    let top = el.scrollTop, height = 3000
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height })
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { writes.push([v, height]); top = v } })
    act(() => { ingestEvents([state(4, 'running', 'r2'), step(5, 'r2')]) })
    rerender(<Messages chatId={CHAT} messages={send} streaming onRunAgain={noop} />)
    height = 4600
    rerender(<Messages chatId={CHAT} messages={[...send, msg('a2', 'assistant', 'A long answer. '.repeat(60))]} streaming onRunAgain={noop} />)
    expect(top).toBe(4600)
    for (const [to, end] of writes) expect(to).toBe(end)
  })
})
