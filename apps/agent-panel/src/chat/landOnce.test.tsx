// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// B1410 (founder, 15 Dec 2026, live 14.9 Insider: "when I scroll, it never ends in the agent ... it's like a infinite scroll"): OUT-2 puts a long answer at its first line ONCE.
// It used to do it again every time the person brought the thread back to its bottom (their scroll, or "Jump to latest"): reaching the end turned following back on, and the next
// render threw the view back to the answer's first line ("I searched Amazon for 'headphones'..."), with "Jump to latest" showing again. The end of a long answer could never be read.
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { forgetPlacesForTests, Messages } from './Messages'

const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const ASKED = msg('u1', 'user', 'find me headphones on amazon')
const LONG = msg('a1', 'assistant', 'I searched Amazon for "headphones" and read the first page.\n\n| Rating | Price |\n|---|---|\n| 4.6 (27.6K) | $49 |\n\nIf you tell me your budget, I can narrow it down.')

/** jsdom has no layout: the founder's case, a pane cut short by the decision card in the dock (400 px), a thread of 2000 px, the answer 300 px down and `answer.h` tall (all three can change). */
const PANE = 400, THREAD = 2000, ANSWER_TOP = 300
const END = THREAD - PANE // the end of the thread
const FIRST_LINE = ANSWER_TOP - 12 // where OUT-2 puts a long answer
const answer = { h: 1500, top: ANSWER_TOP, thread: THREAD }
const own = ['scrollHeight', 'clientHeight', 'offsetHeight', 'offsetTop'] as const
beforeEach(() => {
  forgetPlacesForTests(); setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never })
  answer.h = 1500; answer.top = ANSWER_TOP; answer.thread = THREAD
  const isThread = (e: HTMLElement) => e.classList.contains('ap-messages'), isAnswer = (e: HTMLElement) => e.classList.contains('ap-bubble--agent')
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get() { return isThread(this as HTMLElement) ? answer.thread : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return isThread(this as HTMLElement) ? PANE : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return isAnswer(this as HTMLElement) ? answer.h : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return isAnswer(this as HTMLElement) ? answer.top : 0 } })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); setRegistryForTests(undefined); setIpcForTests(undefined)
  for (const k of own) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]
})

let now = 10_000
/** The person scrolls with the wheel (or a trackpad: the same wheel events, smaller deltas) to `top`. */
const wheelTo = (el: HTMLElement, top: number, deltaY = 100) => { now += 16; fireEvent.wheel(el, { deltaY }); el.scrollTop = top; fireEvent.scroll(el) }
/** Anything that re-renders the thread (a chunk, the clock of a waiting card, the dock): the same messages, new array. */
const mount = (messages: UIMessage[], streaming = false) => render(<Messages chatId="c-land" messages={messages} streaming={streaming} onRunAgain={() => undefined} />)

describe('OUT-2: a long answer lands at its first line once', () => {
  beforeEach(() => { now = 10_000; vi.spyOn(performance, 'now').mockImplementation(() => now) })

  it('opens at the first line of a long answer; the person scrolls to the end and the end stays in view, through re-renders, with no "Jump to latest"', () => {
    const view = mount([ASKED, LONG])
    const el = view.getByRole('log')
    expect(el.scrollTop).toBe(FIRST_LINE) // the landing (unchanged)
    expect(view.queryByTestId('jump-latest')).not.toBeNull()
    // the founder's scroll: down the tables, wheel notch by notch, to the end ("If you tell me your budget...")
    for (let top = FIRST_LINE + 100; top < END; top += 100) wheelTo(el, top)
    wheelTo(el, END)
    expect(el.scrollTop).toBeGreaterThanOrEqual(END) // was: thrown back to FIRST_LINE
    expect(view.queryByTestId('jump-latest')).toBeNull()
    // the thread re-renders (the card's clock, the dock): it stays at the end
    for (let i = 0; i < 3; i++) { now += 1000; view.rerender(<Messages chatId="c-land" messages={[ASKED, LONG]} streaming={false} onRunAgain={() => undefined} />) }
    expect(el.scrollTop).toBeGreaterThanOrEqual(END)
    // trackpad-style: small deltas up a little, then back down to the end
    for (const top of [END - 30, END - 80, END - 140]) wheelTo(el, top, -12)
    for (const top of [END - 100, END - 50, END]) wheelTo(el, top, 12)
    expect(el.scrollTop).toBeGreaterThanOrEqual(END)
    expect(view.queryByTestId('jump-latest')).toBeNull()
  })

  it('"Jump to latest" from the first line goes to the end and stays there', () => {
    const view = mount([ASKED, LONG])
    const el = view.getByRole('log')
    expect(el.scrollTop).toBe(FIRST_LINE)
    act(() => { fireEvent.click(view.getByTestId('jump-latest')) })
    expect(el.scrollTop).toBeGreaterThanOrEqual(END) // was: back at FIRST_LINE
    expect(view.queryByTestId('jump-latest')).toBeNull()
  })

  it('a message the person sent (anchored near the top), its long answer, then their scroll to the end: the end stays', () => {
    const view = mount([ASKED, LONG])
    const el = view.getByRole('log')
    const second = msg('u2', 'user', 'only noise cancelling ones')
    view.rerender(<Messages chatId="c-land" messages={[ASKED, LONG, second]} streaming onRunAgain={() => undefined} />)
    const reply = msg('a2', 'assistant', 'Here are the noise-cancelling ones.\n\n| Rating | Price |\n|---|---|\n| 4.6 (62.6K) | $278 |')
    view.rerender(<Messages chatId="c-land" messages={[ASKED, LONG, second, reply]} streaming={false} onRunAgain={() => undefined} />)
    const anchored = el.scrollTop
    expect(anchored).toBeLessThan(END) // the follow is off after a send: the answer grew below the message without moving the view
    for (let top = anchored + 150; top < END; top += 150) wheelTo(el, top)
    wheelTo(el, END)
    view.rerender(<Messages chatId="c-land" messages={[ASKED, LONG, second, reply]} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBeGreaterThanOrEqual(END) // was: thrown to the reply's first line
  })

  it('a streaming answer that grows past the pane while followed lands at its first line, then stays where the person scrolls it; at the end it follows the newest words', () => {
    answer.h = 200 // short: the thread follows the newest words
    const words = (n: number) => msg('a1', 'assistant', 'word '.repeat(n))
    const view = mount([ASKED, words(10)], true)
    const el = view.getByRole('log')
    expect(el.scrollTop).toBeGreaterThanOrEqual(END) // following
    answer.h = 1500 // the answer is now longer than the pane: it lands at its first line (unchanged)
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(400)]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(FIRST_LINE)
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(420)]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(FIRST_LINE) // the next words do not move it
    // the person reads down (wheel down, not yet at the end) while words keep coming: the view stays where they put it
    wheelTo(el, FIRST_LINE + 400)
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(440)]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(FIRST_LINE + 400) // was: thrown back to FIRST_LINE
    // at the end, the thread follows the newest words again (and never lands a second time)
    wheelTo(el, END)
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(460)]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBeGreaterThanOrEqual(END)
  })

  it('until the person moves it, the view keeps the landed first line: when the run\'s work log is drawn above the answer, and while the first line is still on its way to the top (as before)', () => {
    answer.h = 200
    const words = (n: number) => msg('a1', 'assistant', 'word '.repeat(n))
    const view = mount([ASKED, words(10)], true)
    const el = view.getByRole('log')
    // the answer passes the pane while the thread is short: its first line is not up at the top yet, so the view follows down to it
    answer.h = 1500; answer.thread = 600
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(300)]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(200) // the thread's end (600 - 400), the first line (288) still below the top
    answer.thread = 900
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(320)]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(FIRST_LINE) // ...and stops there
    answer.thread = THREAD
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(340)]} streaming onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(FIRST_LINE)
    // the run ends: its work log is drawn above the answer, which moves down 54 px; the view keeps its first line at the top
    answer.top = ANSWER_TOP + 54
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(340)]} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(FIRST_LINE + 54)
    // the person scrolls: from then on the view is theirs (nothing puts it back), and at the end it stays at the end
    wheelTo(el, FIRST_LINE + 300)
    answer.top = ANSWER_TOP
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(340)]} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBe(FIRST_LINE + 300)
    wheelTo(el, END)
    view.rerender(<Messages chatId="c-land" messages={[ASKED, words(340)]} streaming={false} onRunAgain={() => undefined} />)
    expect(el.scrollTop).toBeGreaterThanOrEqual(END)
  })
})
