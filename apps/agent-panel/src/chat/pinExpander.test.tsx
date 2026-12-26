// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB12 (founder, 16 Dec 2026: "when I am expanding the menu for the controls card shit flies upward in a very weird way"): the card the person works in must not move under their hand.
// The cause was in the thread, not in the card: the first re-render of a thread that FOLLOWS the newest words (a check finishing, a toast, the pane resized) after the person opened the card's Options settled the thread again, and a card that
// had arrived short was "shown for the first time, tall": the view was thrown to the card's top, or to the bottom, by the card's growth. Now: a card is placed once whatever its height, and pressing an expander pins the view.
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

describe('DSNB12: what the person opens in the thread does not move the thread', () => {
  const sized = (el: HTMLElement, height: number) => {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height })
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 600 })
  }
  const grow = (el: HTMLElement, height: number) => Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height })
  const earlier = [msg('u1', 'user', 'first task'), msg('a1', 'assistant', 'Answer one.', 'r1')]
  const withOptions = () => {
    prepare()
    ingestEvents([state(1, 'running'), step(2), state(3, 'done')])
    const view = render(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={() => undefined} />)
    const el = view.getByRole('log')
    sized(el, 3000)
    el.scrollTop = 2400 // the person is at the bottom: the thread follows the newest words
    fireEvent.scroll(el)
    const details = document.createElement('details')
    details.innerHTML = '<summary>Options</summary><p>the rules</p>'
    el.appendChild(details)
    return { ...view, el, summary: details.querySelector('summary')! }
  }

  it('pressing an expander pins the view: the card grows below the pressed row and a re-render does not drag the thread to its bottom', () => {
    const { el, summary, rerender } = withOptions()
    fireEvent.pointerDown(summary)
    grow(el, 3600) // the Options opened: the thread is 600 px taller
    rerender(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={() => undefined} />) // any re-render while the thread "follows"
    expect(el.scrollTop).toBe(2400)
  })

  it('the same with the keyboard (Enter on the summary)', () => {
    const { el, summary, rerender } = withOptions()
    fireEvent.keyDown(summary, { key: 'Enter' })
    grow(el, 3600)
    rerender(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(2400)
  })

  it('without a press, a thread that follows still follows the newest words to the bottom (nothing else changed)', () => {
    const { el, rerender } = withOptions()
    grow(el, 3600)
    rerender(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(3600)
  })

  it('a click with no pointer press (assistive technology, a script) pins the same, and so does the fold\'s own clamp when it closes', () => {
    const { el, summary, rerender } = withOptions()
    fireEvent.click(summary) // no pointerdown, no keydown: the tester's element.click()
    grow(el, 3600)
    rerender(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(2400)
    // the fold closes: the thread is shorter, the browser clamps the view to the new bottom (a scroll event with nothing of the person's before it, within the bottom threshold)
    grow(el, 3000)
    el.scrollTop = 2400
    fireEvent.scroll(el)
    // opening it again: the thread must not have started following again (it would be thrown to the bottom by the growth)
    fireEvent.click(summary)
    grow(el, 3600)
    rerender(<Messages chatId={CHAT} messages={earlier} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(2400)
  })
})
