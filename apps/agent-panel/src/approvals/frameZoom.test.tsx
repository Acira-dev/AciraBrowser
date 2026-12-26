// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-B2 row 13: the approval screenshot grows into a large view and back. The state (open / closed) changes at once; the motion is a FLIP on the browser's springs and is
// off with reduced motion. The large view is inert (nothing to answer in it), closes on Escape, a click outside, its button or a NEW question, returns focus to the screenshot,
// and shows exactly the picture the small one shows (same source: a masked picture stays masked).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setFoldForTests } from '../ui/motion/b-fold'
import { Frame } from './Frame'

const rect = (x: number, y: number, w: number, h: number) => ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON: () => ({}) }) as DOMRect
const ev = (seq: number, e: Record<string, unknown>) => ({ runId: 'r1', chatId: 'c1', seq, at: seq, ...e })
let animated: Array<{ el: Element; frames: Keyframe[] }>

beforeEach(() => {
  vi.useFakeTimers()
  resetRunsForTests()
  animated = []
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, frames: Keyframe[]) { animated.push({ el: this, frames }); return { finished: Promise.resolve(), cancel: () => undefined } }
  ;(Element.prototype as unknown as { getAnimations: unknown }).getAnimations = () => []
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains('ap-frame')) return rect(10, 600, 300, 140)
    if (this.classList.contains('ap-lightbox__body')) return rect(60, 100, 260, 500)
    return rect(0, 0, 0, 0)
  }
})
afterEach(() => { vi.useRealTimers(); setFoldForTests(undefined); delete (Element.prototype as unknown as { animate?: unknown }).animate; delete (Element.prototype as unknown as { getAnimations?: unknown }).getAnimations; document.body.innerHTML = '' })

const open = (note?: 'masked') => {
  const view = render(<Frame runId="r1" seq={3} alt="Checkout page" note={note} />)
  const small = view.container.querySelector<HTMLButtonElement>('.ap-frame')!
  small.focus()
  fireEvent.click(small)
  return { view, small }
}
const dialog = () => document.querySelector<HTMLElement>('.ap-lightbox')

describe('row 13: the screenshot\'s large view', () => {
  it('opens at once; it holds only the picture and its close button (nothing to answer), the same source as the small picture', () => {
    setFoldForTests(false)
    const { view } = open('masked')
    const d = dialog()!
    expect(d).not.toBeNull()
    expect(d.querySelectorAll('button')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /allow|deny/i })).toBeNull()
    const srcs = [...view.container.querySelectorAll('img')].map(i => i.getAttribute('src'))
    expect(new Set(srcs).size).toBe(1)
    expect(d.querySelector('img')!.getAttribute('src')).toBe(srcs[0])
  })

  it('Escape, a click outside and the close button each close it, and focus returns to the screenshot', () => {
    setFoldForTests(false)
    for (const how of ['escape', 'outside', 'button'] as const) {
      const { view, small } = open()
      expect(dialog()).not.toBeNull()
      if (how === 'escape') fireEvent.keyDown(window, { key: 'Escape' })
      else if (how === 'outside') fireEvent.click(dialog()!)
      else fireEvent.click(screen.getByRole('button', { name: 'Close screenshot' }))
      expect(dialog()).toBeNull()
      expect(document.activeElement).toBe(small)
      view.unmount()
    }
  })

  it('with motion: grows from the small picture (a transform from its place to the centred view) on a spring, and goes back into it', () => {
    setFoldForTests(true)
    const { small } = open()
    const move = animated.find(a => a.el.classList.contains('ap-lightbox__body') && a.frames.some(f => f.transform !== undefined))!
    expect(String(move.frames[0]!.transform)).toContain('translate(-50px, 500px)')
    expect(String(move.frames[0]!.transform)).toContain('scale(')
    expect(move.frames[1]!.transform).toBe('none')
    animated = []
    fireEvent.keyDown(window, { key: 'Escape' })
    // closing: the node stays for the exit only, inert, and the state is already closed (focus is back on the screenshot)
    const d = dialog()!
    expect(d).not.toBeNull()
    // RULED 13 Dec 2026 (the team, review round 3 F-B1): the exit layer is NOT inert (an inert layer lets a click fall through to Allow / Deny underneath); it is hidden from assistive tech
    // and its close button leaves the tab order instead
    expect(d.hasAttribute('inert')).toBe(false)
    expect(d.getAttribute('aria-hidden')).toBe('true')
    expect(document.activeElement).toBe(small)
    const back = animated.find(a => a.el.classList.contains('ap-lightbox__body') && a.frames.some(f => f.transform !== undefined))!
    expect(back.frames[0]!.transform).toBe('none')
    expect(String(back.frames[1]!.transform)).toContain('translate(-50px, 500px)')
    act(() => { vi.advanceTimersByTime(450) })
    expect(dialog()).toBeNull()
  })

  it('reduced motion / Off: opens and closes with no travel at all', () => {
    setFoldForTests(false)
    open()
    expect(animated).toHaveLength(0)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(dialog()).toBeNull()
    expect(animated).toHaveLength(0)
  })

  it('a new question arriving closes it at once, with no exit', async () => {
    setFoldForTests(true)
    ingestEvents([ev(1, { type: 'run.state', state: 'awaiting_approval' }), ev(2, { type: 'approval.requested', approval: { id: 'a1', runId: 'r1', workerId: 'w0' } })] as never)
    open()
    expect(dialog()).not.toBeNull()
    await act(async () => { ingestEvents([ev(3, { type: 'approval.requested', approval: { id: 'a2', runId: 'r1', workerId: 'w0' } })] as never) })
    expect(dialog()).toBeNull()
  })

  it('the run ending (Stop) closes it at once too', async () => {
    setFoldForTests(true)
    ingestEvents([ev(1, { type: 'run.state', state: 'awaiting_approval' })] as never)
    open()
    await act(async () => { ingestEvents([ev(2, { type: 'run.state', state: 'stopped' })] as never) })
    expect(dialog()).toBeNull()
  })
})

describe('F-B1 (review round 3): the large view never lets a click fall through to Allow / Deny', () => {
  const covers = (d: HTMLElement) => { expect(d.hasAttribute('inert')).toBe(false); expect(d.style.pointerEvents).not.toBe('none'); expect(d.closest('[inert]')).toBeNull() }

  it('reopened during its exit: a live view (not inert, not closing), covering the card', () => {
    setFoldForTests(true)
    const { small } = open()
    fireEvent.keyDown(window, { key: 'Escape' }) // exit starts
    covers(dialog()!)
    act(() => { vi.advanceTimersByTime(100) })
    fireEvent.click(small) // the person aims at the screenshot again
    const d = dialog()!
    expect(d.hasAttribute('data-closing')).toBe(false)
    expect(d.hasAttribute('aria-hidden')).toBe(false)
    covers(d)
    expect(screen.getByRole('button', { name: 'Close screenshot' }).tabIndex).not.toBe(-1)
  })

  it('at every moment (opening, open, closing) the layer takes the pointer itself', () => {
    setFoldForTests(true)
    open()
    covers(dialog()!)
    act(() => { vi.advanceTimersByTime(50) })
    covers(dialog()!)
    fireEvent.click(dialog()!) // the backdrop closes it
    covers(dialog()!)
    act(() => { vi.advanceTimersByTime(450) })
    expect(dialog()).toBeNull()
  })

  it('a double click and Escape during the opening end in a consistent state (the second click lands on the layer, never beneath it)', () => {
    setFoldForTests(true)
    const { small } = open()
    fireEvent.click(dialog()!) // the second click of the double click: the layer is there, it takes it (and closes)
    expect(dialog()!.getAttribute('data-closing')).not.toBeNull()
    covers(dialog()!)
    act(() => { vi.advanceTimersByTime(450) })
    expect(dialog()).toBeNull()
    fireEvent.click(small)
    fireEvent.keyDown(window, { key: 'Escape' }) // Escape while it grows in
    covers(dialog()!)
    act(() => { vi.advanceTimersByTime(450) })
    expect(dialog()).toBeNull()
  })

  it('a NEW approval arriving while it is open closes it at once, and the card\'s Allow / Deny are live', async () => {
    setFoldForTests(true)
    const { PendingApproval } = await import('./PendingApproval')
    const approval = (id: string) => ({ id, runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, actionClass: 'purchase', tpl: 'approval.purchase', values: { label: 'Place order', amount: '$18.40', destination: 'Home' }, origin: 'https://bluebottle.com', frameSeq: 2, ruleIds: ['floor.purchase'], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, agentSays: 'Ready.' })
    ingestEvents([ev(1, { type: 'run.state', state: 'awaiting_approval' }), ev(2, { type: 'approval.requested', approval: approval('a1') })] as never)
    render(<PendingApproval chatId="c1" />)
    act(() => { vi.advanceTimersByTime(350) })
    act(() => { fireEvent.click(screen.getByTestId('approval-details-toggle')) }) // a paying question keeps the picture under "Why am I asked?"
    fireEvent.click(document.querySelector('.ap-frame')!)
    expect(dialog()).not.toBeNull()
    covers(dialog()!)
    await act(async () => { ingestEvents([ev(3, { type: 'approval.requested', approval: approval('a2') })] as never) })
    expect(dialog()).toBeNull()
    act(() => { fireEvent.click(document.querySelector('[data-back]')!) }) // back out of "Why am I asked?"
    const allow = screen.getByRole('button', { name: /^Pay/ }) as HTMLButtonElement
    expect(allow.disabled).toBe(false)
    expect(allow.closest('[inert], [aria-hidden="true"]')).toBeNull()
  })

  it('reduced motion: open and close are plain state, no exit layer remains', () => {
    setFoldForTests(false)
    const { small } = open()
    covers(dialog()!)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(dialog()).toBeNull()
    fireEvent.click(small)
    expect(dialog()).not.toBeNull()
    covers(dialog()!)
  })
})

describe('SMOOTH 4 / 5: the large view', () => {
  it('a NEW question arriving while the view is still leaving removes the exit layer at once (it can not swallow a click meant for the new card)', async () => {
    setFoldForTests(true)
    const ev2 = (seq: number, e: Record<string, unknown>) => ({ runId: 'r1', chatId: 'c1', seq, at: seq, ...e })
    ingestEvents([ev2(1, { type: 'run.state', state: 'awaiting_approval' }), ev2(2, { type: 'approval.requested', approval: { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p', label: 'A', name: 'P', home: true }, actionClass: 'purchase', tpl: 'approval.purchase', values: {}, origin: 'https://x.test', ruleIds: [], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } })] as never)
    open()
    fireEvent.keyDown(window, { key: 'Escape' }) // exit starts: the layer is still in the page for ~230 ms
    expect(dialog()).not.toBeNull()
    await act(async () => { ingestEvents([ev2(3, { type: 'approval.requested', approval: { id: 'a2', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p', label: 'A', name: 'P', home: true }, actionClass: 'purchase', tpl: 'approval.purchase', values: {}, origin: 'https://x.test', ruleIds: [], whyTpl: 'why', digest: 'd2', choices: ['allow_once', 'deny'], notInRequest: false } })] as never) })
    expect(dialog()).toBeNull()
  })
  it('the spring is capped at 310 ms in and 217 ms out (the real panel measured 633 / 354)', async () => {
    const { ZOOM_IN_CAP_MS, ZOOM_OUT_CAP_MS } = await import('../ui/motion/b-zoom')
    expect(ZOOM_IN_CAP_MS).toBe(310)
    expect(ZOOM_OUT_CAP_MS).toBe(217)
    setFoldForTests(true)
    open()
    const dur = animated.filter(a => (a.frames[0] as { transform?: string })?.transform !== undefined)
    expect(dur.length).toBeGreaterThan(0)
  })
})
