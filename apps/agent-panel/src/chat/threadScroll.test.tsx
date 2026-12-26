// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// SCROLL-1: the thread follows new content only while the person is at the bottom. Once they scroll up (wheel, keys, or a DRAG OF THE SCROLLBAR, which sends the page no pointermove, only a held button)
// it stays where they put it, however long the drag lasts and whatever re-renders while a card waits (the working clock, a live line, the card itself).
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { forgetPlacesForTests, Messages } from './Messages'

const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const MSGS = [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'Answer one.'), msg('u2', 'user', 'second')]

beforeEach(() => { forgetPlacesForTests(); setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); setRegistryForTests(undefined); setIpcForTests(undefined) })

/** jsdom has no layout: give the thread a height (2000) and a pane (700). */
function sized(el: HTMLElement) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 2000 })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 700 })
}

describe('SCROLL-1: the thread stays where the person scrolled it', () => {
  it('a scrollbar drag longer than 400 ms (button held, no pointermove) is the person scrolling, not layout: no snap back to the bottom, and re-renders with a card waiting do not move it', () => {
    let now = 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1000, type: 'run.state', state: 'running' }])
    const { getByRole, rerender } = render(<Messages chatId="c1" messages={MSGS} streaming onRunAgain={() => undefined} />)
    const el = getByRole('log')
    sized(el)
    el.scrollTop = 1300 // the bottom
    fireEvent.scroll(el)
    // the person presses the scrollbar thumb and drags up, slowly: only scroll events reach the page
    fireEvent.pointerDown(el)
    for (const top of [1100, 900, 700, 600]) {
      now += 600
      el.scrollTop = top
      fireEvent.scroll(el)
    }
    expect(el.scrollTop).toBe(600)
    fireEvent.pointerUp(el)
    // the run now waits for the person (a card is up) and the thread re-renders: it must stay where it was put
    act(() => { ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 2, at: 2000, type: 'run.state', state: 'awaiting_rules' }]) })
    now += 2000
    rerender(<Messages chatId="c1" messages={[...MSGS]} streaming onRunAgain={() => undefined} />)
    rerender(<Messages chatId="c1" messages={[...MSGS, msg('a2', 'assistant', 'Still waiting.')]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(600)
  })

  it('a thread at its bottom still follows new content (the rule is unchanged for a person who never scrolled)', () => {
    const { getByRole, rerender } = render(<Messages chatId="c1" messages={MSGS} streaming={false} onRunAgain={() => undefined} />)
    const el = getByRole('log')
    sized(el)
    rerender(<Messages chatId="c1" messages={[...MSGS, msg('a2', 'assistant', 'More.')]} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(2000)
  })
})
