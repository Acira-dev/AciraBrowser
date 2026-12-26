// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 (founder, 17 Dec): the enlarged screenshot's highlight. The wrapper of the large picture must be exactly the size of the drawn picture: the box is placed in percent of the wrapper,
// and a wrapper narrower than the picture put it too far left and too narrow. And the whole picture fits (no scroll bars), centred.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setFoldForTests } from '../ui/motion/b-fold'
import { setIpcForTests } from '../ipc/client'
import { Frame, boxStyle } from './Frame'
import { fitInside } from './lightboxFit'

beforeEach(() => { vi.useFakeTimers(); resetRunsForTests(); setFoldForTests(false) })
afterEach(() => { vi.useRealTimers(); setFoldForTests(undefined); setIpcForTests(undefined) })

const natural = { w: 2000, h: 1000 }
const box = { x: 500, y: 250, width: 400, height: 100 }
const loaded = (view: ReturnType<typeof render>) => {
  const img = view.container.querySelector('img')!
  Object.defineProperty(img, 'naturalWidth', { value: natural.w, configurable: true })
  Object.defineProperty(img, 'naturalHeight', { value: natural.h, configurable: true })
  fireEvent.load(img)
}

describe('fitInside', () => {
  it('scales a picture down to fit whole inside the room, keeps its proportions, never enlarges it', () => {
    expect(fitInside({ w: 2000, h: 1000 }, { w: 1000, h: 800 })).toEqual({ w: 1000, h: 500 })
    expect(fitInside({ w: 1000, h: 2000 }, { w: 1000, h: 800 })).toEqual({ w: 400, h: 800 })
    expect(fitInside({ w: 300, h: 200 }, { w: 1000, h: 800 })).toEqual({ w: 300, h: 200 })
  })
  it('refuses nonsense: no size, no room', () => {
    expect(fitInside({ w: 0, h: 10 }, { w: 100, h: 100 })).toBeUndefined()
    expect(fitInside({ w: 10, h: 10 }, { w: 0, h: 100 })).toBeUndefined()
    expect(fitInside({ w: NaN, h: 10 }, { w: 100, h: 100 })).toBeUndefined()
  })
})

describe('the large picture in the panel (where the browser cannot take it)', () => {
  it('its wrapper is exactly the drawn picture, so the box is on the same element as in the small picture', () => {
    const view = render(<Frame runId="r1" seq={3} box={box} alt="Checkout" />)
    loaded(view)
    fireEvent.click(view.container.querySelector('.ap-frame')!)
    const inner = document.querySelector<HTMLElement>('.ap-lightbox__body .ap-frame__inner')!
    const fit = fitInside(natural, { w: window.innerWidth - 80, h: window.innerHeight - 80 })!
    expect(inner.style.width).toBe(`${fit.w}px`)
    expect(inner.style.height).toBe(`${fit.h}px`)
    expect(fit.w / fit.h).toBeCloseTo(2, 5)
    const lbBox = inner.querySelector<HTMLElement>('.ap-frame__box')!
    const want = boxStyle(box, natural)!
    expect([lbBox.style.left, lbBox.style.top, lbBox.style.width, lbBox.style.height]).toEqual([want.left, want.top, want.width, want.height])
  })
  it('the body has no scroll bars of its own: it takes the picture\'s size and the picture fits the panel', () => {
    const view = render(<Frame runId="r1" seq={3} box={box} alt="Checkout" />)
    loaded(view)
    fireEvent.click(view.container.querySelector('.ap-frame')!)
    const inner = document.querySelector<HTMLElement>('.ap-lightbox__body .ap-frame__inner')!
    expect(parseFloat(inner.style.width)).toBeLessThanOrEqual(window.innerWidth - 80)
    expect(parseFloat(inner.style.height)).toBeLessThanOrEqual(window.innerHeight - 80)
  })
})

describe('the large picture in the middle of the browser (main draws it)', () => {
  const bridge = (ok: boolean) => {
    const invoke = vi.fn(async (_c: string, _p?: unknown) => ({ ok }))
    setIpcForTests({ invoke: invoke as never })
    return invoke
  }
  it('asks main to open it over the window, with the picture\'s address and the box, and draws nothing of its own', async () => {
    const invoke = bridge(true)
    const view = render(<Frame runId="r1" seq={3} box={box} alt="Checkout" />)
    loaded(view)
    fireEvent.click(view.container.querySelector('.ap-frame')!)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const call = invoke.mock.calls.find(c => c[0] === 'shell.expand' && (c[1] as { lightbox?: unknown })?.lightbox)!
    const req = (call[1] as { lightbox: Record<string, unknown> }).lightbox
    expect(req.url).toBe('acira-agent://frames/r1/3.jpg')
    expect(req.box).toEqual(box)
    expect(req.alt).toBe('Checkout')
    expect(document.querySelector('.ap-lightbox')).toBeNull()
  })
  it('main says it cannot (no window to cover): the large picture is drawn in the panel instead', async () => {
    bridge(false)
    const view = render(<Frame runId="r1" seq={3} box={box} alt="Checkout" />)
    loaded(view)
    fireEvent.click(view.container.querySelector('.ap-frame')!)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(document.querySelector('.ap-lightbox')).not.toBeNull()
  })
  it('when main reports it closed, the panel is back to rest and focus returns to the picture', async () => {
    bridge(true)
    const view = render(<Frame runId="r1" seq={3} box={box} alt="Checkout" />)
    loaded(view)
    const well = view.container.querySelector<HTMLButtonElement>('.ap-frame')!
    fireEvent.click(well)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    window.dispatchEvent(new CustomEvent('acira-lightbox-closed'))
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(document.querySelector('.ap-lightbox')).toBeNull()
    expect(document.activeElement).toBe(well)
  })
})

describe('14.11: a new question closes main\'s large view at once', () => {
  it('a NEW approval arriving while it is open tells main to close it with no leaving motion, and the card is live again', async () => {
    const invoke = vi.fn(async (_c: string, _p?: unknown) => ({ ok: true }))
    setIpcForTests({ invoke: invoke as never })
    const { PendingApproval } = await import('./PendingApproval')
    const approval = (id: string) => ({ id, runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, actionClass: 'purchase', tpl: 'approval.purchase', values: { label: 'Place order', amount: '$18.40', destination: 'Home' }, origin: 'https://bluebottle.com', frameSeq: 2, ruleIds: ['floor.purchase'], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, agentSays: 'Ready.' })
    const ev = (seq: number, e: Record<string, unknown>) => ({ runId: 'r1', chatId: 'c1', seq, at: seq, ...e })
    ingestEvents([ev(1, { type: 'run.state', state: 'awaiting_approval' }), ev(2, { type: 'approval.requested', approval: approval('a1') })] as never)
    render(<PendingApproval chatId="c1" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })
    act(() => { fireEvent.click(screen.getByTestId('approval-details-toggle')) }) // a paying question keeps the picture under "Why am I asked?"
    fireEvent.click(document.querySelector('.ap-frame')!)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(invoke.mock.calls.some(c => c[0] === 'shell.expand' && (c[1] as { lightbox?: unknown })?.lightbox)).toBe(true)
    await act(async () => { ingestEvents([ev(3, { type: 'approval.requested', approval: approval('a2') })] as never) })
    expect(invoke).toHaveBeenCalledWith('shell.expand', { lightbox: null, instant: true })
    expect(document.querySelector('.ap-lightbox')).toBeNull()
  })
})
