// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 review (nav-heavy run, founder: "it was glitching so much"): when the words the task said before a step move up into the live line, the thread's line for them is gone until the next sentence
// arrives; everything under it used to jump up a line and down again at every step. The line's place (its height) now stays until the next words come, and goes when the task ends.
import { act, cleanup, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Messages } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary: 'Opened the lamp page', delivery: 'done' } as StepEvent })
const text = (id: string, t: string): UIMessage => ({ id, role: 'assistant', metadata: { runId: 'r1' }, parts: [{ type: 'text', text: t }] } as UIMessage)
const user = { id: 'u1', role: 'user', metadata: { runId: 'r1' }, parts: [{ type: 'text', text: 'find a lamp' }] } as UIMessage
const height = 24
beforeEach(() => {
  setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never })
  // a bubble is one line tall per piece of words in it
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const bubble = this.classList.contains('ap-bubble--agent')
    const inBubble = !!this.parentElement?.classList.contains('ap-bubble--agent')
    const top = inBubble ? [...this.parentElement!.children].indexOf(this) * height : 0
    const h = bubble ? Math.max(this.children.length, 1) * height : height
    return { x: 0, y: top, top, left: 0, right: 100, bottom: top + h, width: 100, height: h } as DOMRect
  })
})
const two = (a: string, b?: string): UIMessage => ({ id: 'a1', role: 'assistant', metadata: { runId: 'r1' }, parts: [{ type: 'text', text: a }, ...(b ? [{ type: 'text', text: b }] : [])] } as UIMessage)
afterEach(() => { cleanup(); vi.restoreAllMocks(); setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('the line of the words said before a step', () => {
  it('keeps its place (nothing drawn, same height) while the next sentence is on its way, and the task\'s end takes it away', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }])
    const view = render(<Messages chatId="c1" messages={[user, text('a1', 'Opening the docs.')]} streaming onRunAgain={() => undefined} />)
    const turn = () => view.container.querySelector('.ap-turn')!
    const bubbles = () => turn().querySelectorAll('.ap-bubble--agent').length
    expect(bubbles()).toBe(1)
    view.rerender(<Messages chatId="c1" messages={[user, text('a1', 'Opening the docs.'), text('a2', 'Another page of the docs.')]} streaming onRunAgain={() => undefined} />)
    expect(bubbles()).toBe(2)
    // a step lands and the next turn of the task has not written yet
    act(() => { ingestEvents([step(2)]) })
    view.rerender(<Messages chatId="c1" messages={[user, text('a1', 'Opening the docs.'), text('a2', 'Another page of the docs.')]} streaming onRunAgain={() => undefined} />)
    const room = turn().querySelector<HTMLElement>('[data-testid="bubble-room"]')
    expect(bubbles()).toBe(1)
    expect(room).toBeTruthy()
    expect(room!.style.height).toBe('24px')
    expect(room!.getAttribute('aria-hidden')).toBe('true')
    // the next sentence comes: the words take the place
    view.rerender(<Messages chatId="c1" messages={[user, text('a1', 'Opening the docs.'), text('a2', 'Another page of the docs.'), text('a3', 'The shop.')]} streaming onRunAgain={() => undefined} />)
    expect(turn().querySelector('[data-testid="bubble-room"]')).toBeNull()
    expect(bubbles()).toBe(2)
    // the task ends: nothing is kept
    act(() => { ingestEvents([{ ...b(3), type: 'run.state', state: 'done' }]) })
    view.rerender(<Messages chatId="c1" messages={[user, text('a1', 'Opening the docs.'), text('a2', 'Another page of the docs.'), text('a3', 'The shop.')]} streaming={false} onRunAgain={() => undefined} />)
    expect(turn().querySelector('[data-testid="bubble-room"]')).toBeNull()
  })
})

describe('the bubble the line sits in', () => {
  it('keeps its height when one of its pieces of words goes up into the live line, until the next words come; the task\'s end lets it go', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }])
    const view = render(<Messages chatId="c1" messages={[user, two('Opening the docs.')]} streaming onRunAgain={() => undefined} />)
    const bubble = () => view.container.querySelector<HTMLElement>('.ap-bubble--agent')!
    view.rerender(<Messages chatId="c1" messages={[user, two('Opening the docs.', 'A slow page.')]} streaming onRunAgain={() => undefined} />)
    expect(bubble().children.length).toBe(2)
    expect(bubble().style.minHeight).toBe('')
    act(() => { ingestEvents([step(2)]) })
    view.rerender(<Messages chatId="c1" messages={[user, two('Opening the docs.', 'A slow page.')]} streaming onRunAgain={() => undefined} />)
    expect(bubble().children.length).toBe(1) // the second line is in the live line now
    expect(bubble().style.minHeight).toBe('48px') // and its place stays
    // the next sentence takes the place
    view.rerender(<Messages chatId="c1" messages={[user, { ...two('Opening the docs.', 'A slow page.'), parts: [{ type: 'text', text: 'Opening the docs.' }, { type: 'text', text: 'A slow page.' }, { type: 'text', text: 'The shop.' }] } as UIMessage]} streaming onRunAgain={() => undefined} />)
    expect(bubble().style.minHeight).toBe('')
  })
})
