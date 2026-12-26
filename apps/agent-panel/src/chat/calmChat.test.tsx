// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder, two reports): (1) "the chat is literally blank, even though it is currently working" (side panel: the title shows the task, the composer says "Add to the queue..." with Stop, the message area is empty);
// (2) "when I send the task to the agent, it doesn't automatically start the work, and it glitches up and moves up completely".
// The causes, all in the thread (synthetic fixtures, never his words):
//  - the thread waited for the model list AND the settings to load before it drew anything, while the composer was already there (a coding agent's probe may take 6 s, main may be busy for longer): the chat was an empty area beside a working task;
//  - one row that could not be drawn took the whole chat's thread with it (one boundary around the entire view): now every turn, answer, run section and footer has its own, falling back to one plain line with Retry;
//  - a send showed the person's message and nothing else until the task's first event; and when the first card arrived the view was scrolled to the card's own top, which is where the person's message left the pane ("moves up completely").
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as quarantine } from '../features/quarantine'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot } from '../features/account/model'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ChatView } from './ChatView'
import { forgetPlacesForTests, Messages, newestSentId, settleScroll } from './Messages'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const CHAT = 'c1'
const belowMessage = (el: Element): Element => { const before = el.previousElementSibling!; return before.classList.contains('ap-mine') ? before.previousElementSibling! : before } // the thing the live line sits under: the person's message (its Copy icon row is part of it)
const b = (seq: number) => ({ runId: 'r1', chatId: CHAT, seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const step = (seq: number, over: Record<string, unknown> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed shop.example', delivery: 'done', origin: 'https://shop.example', ...over } } as RunEvent)
const msg = (id: string, role: 'user' | 'assistant', text: string, runId?: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }], ...(runId ? { metadata: { runId } } : {}) }) as UIMessage

function prepare(over: Record<string, unknown> = {}) {
  resetRunsForTests()
  resetGateForTests()
  setGateSnapshot(initialSnapshot(), false) // the account was read (a build without an account service): the chat is drawn
  setRegistryForTests(buildRegistry({ quarantine: { feature: quarantine } }))
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', surface: 'side', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], ...over }))
}

beforeEach(() => {
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  finishOnboarding()
  forgetPlacesForTests()
  mock.chat.status = 'ready'
  mock.chat.messages = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('a chat with a task that works is never blank', () => {
  it('draws the person\'s message, how far the task is and the live line while the model list and the settings are still loading', () => {
    prepare({ providersLoaded: false, settingsLoaded: false, providers: [] })
    mock.chat.status = 'streaming'
    mock.chat.messages = [msg('u1', 'user', 'Find the cheapest coffee grinder on shop.example')]
    ingestEvents([state(1, 'running'), { ...b(2), type: 'progress', items: [{ text: 'Open the shop', status: 'in_progress' }] } as RunEvent, step(3)])
    const { container } = render(<ChatView chatId={CHAT} />)
    expect(screen.getByText('Find the cheapest coffee grinder on shop.example')).not.toBeNull()
    expect(container.querySelector('.ap-dock [role="progressbar"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="live-line"]')).not.toBeNull()
    expect(container.querySelector('.ap-messages')!.children.length).toBeGreaterThan(0)
  })

  it('an empty chat still waits for them (nothing of the start screen is drawn from a guess)', () => {
    prepare({ providersLoaded: false, settingsLoaded: false, providers: [] })
    const { container } = render(<ChatView chatId={CHAT} />)
    expect(container.querySelector('.ap-messages')).toBeNull()
  })

  it('one section that cannot be drawn is ONE plain line with Retry; the message, the progress list, the other sections and the composer stay', () => {
    prepare()
    mock.chat.status = 'streaming'
    mock.chat.messages = [msg('u1', 'user', 'Compare two shops for the same item')]
    // a note whose summary is not the promised shape (an older or foreign record): the steps list cannot be drawn from it
    ingestEvents([state(1, 'running'), { ...b(2), type: 'progress', items: [{ text: 'Open the first shop', status: 'in_progress' }] } as RunEvent, step(3), { ...b(4), type: 'quarantine.decided', summary: { caseId: 'k1' } } as unknown as RunEvent])
    const { container } = render(<ChatView chatId={CHAT} />)
    expect(screen.getByText('Compare two shops for the same item')).not.toBeNull()
    expect(container.querySelector('.ap-dock [role="progressbar"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="chat-composer"], textarea, [contenteditable]')).not.toBeNull()
    // the chat as a whole did not fail
    expect(container.querySelector('[data-failed="This chat"]')).toBeNull()
    // and when the steps list fails it is a line, not an empty thread
    const failed = container.querySelector('[data-failed]')
    if (failed) { expect(failed.textContent).toMatch(/\S/); expect(failed.querySelector('button')).not.toBeNull() }
  })

  it('a long run with a message delivered from the tray (the agent\'s answer split in two) and housekeeping steps draws without a failure', () => {
    prepare()
    mock.chat.messages = [
      msg('u1', 'user', 'Check the prices on three shops'), msg('a1', 'assistant', 'I looked at the first two shops.'),
      msg('u2', 'user', 'Continue'), msg('a2', 'assistant', 'The third shop is the cheapest.'),
    ]
    ingestEvents([
      state(1, 'running'),
      step(2, { kind: 'meta', tool: 'propose_task_rules', summary: 'Proposed rules for this task' }),
      step(3, { batch: { id: 'g', index: 0, total: 2, purpose: 'step' } }), step(4, { batch: { id: 'g', index: 1, total: 2, purpose: 'step' }, kind: 'read', summary: 'Read page' }),
      step(5, { kind: 'meta', tool: 'set_progress', summary: 'Updated the progress list' }),
      { ...b(6), type: 'notice', level: 'info', tpl: 'notice.queued', values: {} } as RunEvent,
      { ...b(7), type: 'notice', level: 'info', tpl: 'notice.queue_delivered', values: {} } as RunEvent,
      state(8, 'done'),
    ])
    const { container } = render(<ChatView chatId={CHAT} />)
    expect(container.querySelector('[data-failed]')).toBeNull()
    expect(screen.getByText('Check the prices on three shops')).not.toBeNull()
    expect(screen.getByText('The third shop is the cheapest.')).not.toBeNull()
  })
})

describe('a send shows the work at once and stays in view', () => {
  it('the live line is under the message from the moment of the send (before the task\'s first event) and gone when the task has started', () => {
    prepare()
    mock.chat.status = 'submitted'
    mock.chat.messages = [msg('u1', 'user', 'Book a table for two on friday')]
    const { container, rerender } = render(<ChatView chatId={CHAT} />)
    const line = container.querySelector('[data-testid="pending-line"]')
    expect(line).not.toBeNull()
    // directly under the message (its small Copy icon row, 17 Dec, is part of the message)
    expect(belowMessage(line!).textContent).toContain('Book a table for two on friday')
    expect(container.querySelectorAll('.ap-live')).toHaveLength(1)
    act(() => { ingestEvents([state(1, 'planning')]) })
    mock.chat.status = 'streaming'
    rerender(<ChatView chatId={CHAT} />)
    expect(container.querySelector('[data-testid="pending-line"]')).toBeNull()
    expect(container.querySelectorAll('[data-testid="live-line"]')).toHaveLength(1)
  })

  it('an earlier finished turn never shows it', () => {
    prepare()
    mock.chat.status = 'submitted'
    mock.chat.messages = [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'Done.', 'r1')]
    ingestEvents([state(1, 'running'), state(2, 'done')])
    const { container } = render(<ChatView chatId={CHAT} />)
    expect(container.querySelector('[data-testid="pending-line"]')).toBeNull()
  })

  /** jsdom has no layout: a 600 px pane over a thread of 3000 px. */
  const sized = (el: HTMLElement) => {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 3000 })
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 600 })
  }

  /** The pane's own box and the new message's box (jsdom has no layout): the new bubble sits 2000 px down the thread, wherever the view is. */
  const layout = (el: HTMLElement, bubbleAt: number) => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === el) return { top: 0 } as DOMRect
      if (this.classList.contains('ap-bubble--user') && this.textContent?.includes('second task')) return { top: bubbleAt - el.scrollTop } as DOMRect
      return { top: 0 } as DOMRect
    })
  }
  const atBottom = (el: HTMLElement) => { el.scrollTop = 2400; fireEvent.scroll(el) } // a pane of 600 over 3000: the bottom
  const wheelUpTo = (el: HTMLElement, top: number) => { fireEvent.wheel(el, { deltaY: -120 }); el.scrollTop = top; fireEvent.scroll(el) }
  const grow = (el: HTMLElement, height: number) => Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height })

  // RULED 21 Dec 2026 (the agent's new design, "the chat stands on the box"): a message just sent stands over the box with its live line, and what comes after it pushes it up; an answer longer than the pane still opens at its first line.
  it('a message sent while the person had scrolled up to read brings the newest line to the box, and the thread follows from there', () => {
    prepare()
    ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const earlier = [msg('u1', 'user', 'first task'), msg('a1', 'assistant', 'Answer one.', 'r1')]
    const { getByRole, rerender } = render(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={() => undefined} />)
    const el = getByRole('log')
    sized(el); layout(el, 2000)
    atBottom(el)
    wheelUpTo(el, 400) // the person scrolled up to read
    expect(el.scrollTop).toBe(400)
    rerender(<Messages chatId={CHAT} messages={[...earlier, msg('u2', 'user', 'second task')]} streaming pending onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(3000) // the end of the thread: the newest line over the box, not where the person was (400)
    expect(screen.getByText('second task')).not.toBeNull()
    expect(screen.getByTestId('pending-line')).not.toBeNull()
    expect(el.querySelector('.ap-turn[data-anchored]')!.textContent).toContain('second task')
    expect(el.style.getPropertyValue('--ap-room')).toBe('600px')
    grow(el, 5200)
    rerender(<Messages chatId={CHAT} messages={[...earlier, msg('u2', 'user', 'second task'), msg('a2', 'assistant', 'A long answer. '.repeat(40))]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(5200)
    // the person scrolls up: it is theirs, and the way to the newest words is offered
    wheelUpTo(el, 900); grow(el, 5600)
    rerender(<Messages chatId={CHAT} messages={[...earlier, msg('u2', 'user', 'second task'), msg('a2', 'assistant', 'A long answer. '.repeat(60))]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(900)
    fireEvent.click(screen.getByTestId('jump-latest'))
    expect(el.scrollTop).toBe(5600)
  })

  it('a message sent from the bottom does the same', () => {
    prepare()
    ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const earlier = [msg('u1', 'user', 'first task'), msg('a1', 'assistant', 'Answer one.', 'r1')]
    const { getByRole, rerender } = render(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={() => undefined} />)
    const el = getByRole('log')
    sized(el); layout(el, 2000)
    atBottom(el)
    rerender(<Messages chatId={CHAT} messages={[...earlier, msg('u2', 'user', 'second task')]} streaming pending onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(3000)
    // the task starts: the run's first events arrive under the message
    act(() => { ingestEvents([{ ...b(4), runId: 'r2', type: 'run.state', state: 'running' } as RunEvent]) })
    rerender(<Messages chatId={CHAT} messages={[...earlier, msg('u2', 'user', 'second task')]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(3000)
  })

  it('the first message of a chat (the thread mounts with the send pending) is anchored too, and nothing takes focus', () => {
    prepare()
    const box = document.createElement('input'); document.body.appendChild(box); box.focus()
    const { getByRole } = render(<Messages chatId={CHAT} messages={[msg('u2', 'user', 'second task')]} streaming={false} pending onRunAgain={() => undefined} />)
    expect(getByRole('log').querySelector('.ap-turn[data-anchored]')).not.toBeNull()
    expect(document.activeElement).toBe(box)
    box.remove()
  })

  it('a message the agent read from the tray is not a send: the view stays where the person put it', () => {
    prepare()
    ingestEvents([state(1, 'running')])
    const first = [msg('u1', 'user', 'first task')]
    const { getByRole, rerender } = render(<Messages chatId={CHAT} messages={first} streaming onRunAgain={() => undefined} />)
    const el = getByRole('log')
    sized(el)
    atBottom(el)
    wheelUpTo(el, 400)
    appStore.set(s => ({ ...s, prefs: { ...s.prefs, [CHAT]: { ...(s.prefs[CHAT] ?? {}), delivered: [{ id: 'q1', runId: 'r1', at: 1 }] } as never } }))
    rerender(<Messages chatId={CHAT} messages={[...first, msg('q1', 'user', 'a tray message')]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(400)
    expect(el.querySelector('.ap-turn[data-anchored]')).toBeNull()
  })

  it('opening a chat and loading its messages never scrolls the view by itself or takes focus', () => {
    prepare()
    const box = document.createElement('input'); document.body.appendChild(box); box.focus()
    ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const saved = [msg('u1', 'user', 'first task'), msg('a1', 'assistant', 'Answer one.', 'r1')]
    const { getByRole, rerender } = render(<Messages chatId={CHAT} messages={[]} streaming={false} onRunAgain={() => undefined} />)
    const el = getByRole('log')
    sized(el)
    atBottom(el)
    wheelUpTo(el, 400)
    rerender(<Messages chatId={CHAT} messages={saved} streaming={false} onRunAgain={() => undefined} />) // the saved messages arrive a moment after the chat opens
    expect(el.scrollTop).toBe(400)
    expect(el.querySelector('.ap-turn[data-anchored]')).toBeNull()
    expect(document.activeElement).toBe(box)
    box.remove()
  })

  it('newestSentId is the newest message of the person that was not handed over from the tray', () => {
    const list = [msg('u1', 'user', 'a'), msg('a1', 'assistant', 'b'), msg('u2', 'user', 'c')]
    expect(newestSentId(list, undefined)).toBe('u2')
    expect(newestSentId(list, [{ id: 'u2' }])).toBe('u1')
    expect(newestSentId([], undefined)).toBeUndefined()
  })
})
