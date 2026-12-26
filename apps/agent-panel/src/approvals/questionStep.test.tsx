// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Beta 15: a step to another waiting question moves the inside of the card, and nothing can be answered until the new one stands.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ARM_MS } from './arming'
import { resetDraftsForTests } from './drafts'
import { PendingApproval } from './PendingApproval'
import { seen } from './questionStep'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let seq = 0
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: 1000 + seq * 10, ...e }) as RunEvent
const worker = (no: number): RunEvent => ev({ type: 'worker.state', workerId: `w${no}`, label: `Helper ${no}`, profile: HOME, state: 'running', goal: 'g', site: `site${no}.test` })
const ask = (no: number, text = `text ${no}`, over: Partial<ApprovalRequest> = {}): RunEvent => ev({
  type: 'approval.requested',
  approval: {
    id: `a${no}`, runId: 'r1', workerId: `w${no}`, principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'input_text', tpl: 'approval.input_text',
    values: { kind: 'type', role: 'textbox', name: 'Search', label: 'Search', field: 'Search', text, site: `https://site${no}.test` },
    origin: `https://site${no}.test`, ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny', 'edit', 'deny_note'], notInRequest: false, ...over,
  },
})
const shown = (): string | null => document.querySelector('.ap-approval-card:not([data-leaving])')!.getAttribute('data-approval-id')
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
const back = () => fireEvent.click(screen.getByRole('button', { name: 'Previous question' }))
const arm = () => act(() => { vi.advanceTimersByTime(ARM_MS + 10) })

let invoke: ReturnType<typeof vi.fn>
const answers = () => invoke.mock.calls.filter(c => c[0] === 'approval.answer').map(c => c[1])
beforeEach(() => {
  vi.useFakeTimers(); seq = 0
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never }); setRegistryForTests(buildRegistry({})); resetRunsForTests(); resetDraftsForTests()
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', settings: {} }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined); resetDraftsForTests(); vi.useRealTimers() })
const start = (...no: number[]) => { ingestEvents([ev({ type: 'run.state', state: 'awaiting_approval' }), ...no.map(worker), ...no.map(n => ask(n))]); return render(<PendingApproval chatId="c1" />) }

describe('the step', () => {
  it('cuts both questions at the card\'s sides: what one uncovers the other still fills', () => {
    // a card 400 wide, the new one 100 px short of its place, the old one 300 px gone
    expect(seen(0, 400, 400, 100)).toBe('inset(-8px 100.0px -8px -100.0px)')
    expect(seen(0, 400, 400, -300)).toBe('inset(-8px -300.0px -8px 300.0px)')
    expect(seen(10, 120, 400, 0)).toBe('inset(-8px -270.0px -8px -10.0px)') // the helper's line above it, at rest: nothing cut
  })

  const animate = Element.prototype.animate, rect = Element.prototype.getBoundingClientRect
  type Played = { el: Element; frames: Keyframe[]; finish: () => void; cancelled: boolean }
  let played: Played[] = []
  beforeEach(() => {
    played = []
    Object.defineProperty(navigator, 'userAgent', { value: 'a browser with paint', configurable: true }) // movements stand still in a DOM without paint
    window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
    Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
      let done!: () => void, fail!: () => void
      const finished = new Promise<void>((a, b) => { done = a; fail = b }), p: Played = { el: this, frames, finish: done, cancelled: false }
      finished.catch(() => undefined); played.push(p)
      return { finished, cancel: () => { p.cancelled = true; fail() } }
    } as never
    Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200, x: 0, y: 0, toJSON() {} }) as DOMRect
  })
  afterEach(() => { Element.prototype.animate = animate; Element.prototype.getBoundingClientRect = rect; delete (navigator as unknown as { userAgent?: string }).userAgent })
  const moves = () => played.filter(p => String(p.frames[0]!.transform ?? '').startsWith('translateX'))
  const ends = (p: Played) => p.frames.map(f => f.transform)
  const settle = async () => { await act(async () => { for (const p of [...played]) p.finish(); await Promise.resolve() }) }

  it('forward comes from the right, back is the same way the other way round, and the leaving one is only a picture', async () => {
    start(1, 2); next()
    const card = moves().find(p => p.el.matches('.ap-approval-card:not([data-leaving])'))!, old = moves().find(p => p.el.matches('.ap-approval-card[data-leaving]'))!
    expect(ends(card)).toEqual(['translateX(400.0px)', 'translateX(0.0px)']); expect(ends(old)).toEqual(['translateX(0.0px)', 'translateX(-400.0px)'])
    expect(old.el.hasAttribute('inert')).toBe(true); expect(old.el.getAttribute('data-approval-id')).toBeNull(); expect(old.el.querySelector('[data-choice]')).toBeNull()
    await settle()
    expect(document.querySelector('[data-leaving]')).toBeNull()
    played = []; back()
    expect(ends(moves().find(p => p.el.matches('.ap-approval-card:not([data-leaving])'))!)).toEqual(['translateX(-400.0px)', 'translateX(0.0px)'])
    expect(ends(moves().find(p => p.el.matches('.ap-approval-card[data-leaving]'))!)).toEqual(['translateX(0.0px)', 'translateX(400.0px)'])
  })
  it('Allow answers nothing while the question moves, nor in the 300 ms after it stands', async () => {
    start(1, 2); arm(); next()
    const allow = () => screen.getByRole('button', { name: /^Allow/ })
    act(() => { vi.advanceTimersByTime(800) }); fireEvent.click(allow()); expect(answers()).toHaveLength(0) // longer than the 300 ms, and it still moves
    await settle(); fireEvent.click(allow()); expect(answers()).toHaveLength(0)
    arm(); fireEvent.click(allow()); expect(answers()).toEqual([expect.objectContaining({ id: 'a2', choice: 'allow_once' })])
  })
  it('a movement that never says it is over does not leave a dead question: it stands a little after its time, then the 300 ms', () => {
    start(1, 2); arm(); next()
    act(() => { vi.advanceTimersByTime(900) }); expect(document.querySelector('[data-leaving]')).toBeNull()
    const allow = screen.getByRole('button', { name: /^Allow/ }); fireEvent.click(allow); expect(answers()).toHaveLength(0)
    arm(); fireEvent.click(allow); expect(answers()).toEqual([expect.objectContaining({ id: 'a2' })])
  })
  it('a press in the middle of a step takes the picture where that step was going, not on the way', () => {
    start(1, 2, 3); next()
    const card = document.querySelector<HTMLElement>('.ap-approval-card:not([data-leaving])')!, order: string[] = []
    card.getAnimations = () => [{ finish: () => order.push('finished') }] as never
    card.getBoundingClientRect = () => { order.push('measured'); return { left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 } as DOMRect }
    next(); expect(order.slice(0, 2)).toEqual(['finished', 'measured'])
  })
  it('a movement on the card that never ends does not swallow the press', () => {
    start(1, 2); arm()
    document.querySelector<HTMLElement>('.ap-approval-card')!.getAnimations = () => [{ finish: () => { throw new Error('InvalidStateError') } }] as never
    next(); expect(shown()).toBe('a2')
  })
  it('a second step in the middle ends the first; a movement something else cancels still lets the card be answered', async () => {
    start(1, 2, 3); next(); next()
    expect(shown()).toBe('a3'); expect(document.querySelectorAll('.ap-approval-card[data-leaving]')).toHaveLength(1)
    await act(async () => { for (const p of moves()) (p as unknown as { cancelled: boolean }).cancelled = true; await Promise.resolve() })
    await settle(); arm()
    fireEvent.click(screen.getByRole('button', { name: /^Allow/ })); expect(answers()).toEqual([expect.objectContaining({ id: 'a3' })])
  })
})
