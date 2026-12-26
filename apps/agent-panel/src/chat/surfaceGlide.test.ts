// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Side panel to full screen: the box and the chat start from where they stood, once, only after a press and only when the view has really changed its width.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@browser/features/agent-ui/motion', () => ({ DUR: 460, EZ: 'linear', moves: () => true, pace: () => 1 }))
import { startArrives } from './startMotion'
import { surfaceArrives, surfaceIsMoving, surfaceLeaves } from './surfaceGlide'

let box = { left: 0, width: 0, bottom: 0 }
const animate = vi.fn()
const width = (w: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, value: w })
beforeEach(() => {
  animate.mockClear(); vi.useFakeTimers()
  document.body.innerHTML = '<div class="ap-chat__window"></div><footer class="ap-dock"><div class="au-box"></div></footer>'
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  Element.prototype.animate = animate as never
  document.querySelector('.au-box')!.getBoundingClientRect = () => ({ ...box, right: box.left + box.width, top: 0, height: 0 }) as DOMRect
})
afterEach(() => { vi.runAllTimers(); vi.useRealTimers() })
const starts = () => animate.mock.calls.map(c => (c[0] as Array<{ translate: string }>)[0]!.translate)

describe('from one surface to the other', () => {
  it('to full screen: from the panel\'s place at the far edge, when the view has its new width, once', () => {
    width(480); box = { left: 12, width: 456, bottom: 788 }; surfaceLeaves()
    expect(surfaceIsMoving()).toBe(true)
    surfaceArrives(); expect(animate).not.toHaveBeenCalled()
    width(1440); box = { left: 360, width: 720, bottom: 778 }; window.dispatchEvent(new Event('resize')); window.dispatchEvent(new Event('resize'))
    expect(starts().sort()).toEqual(['348px 0px', '348px 10px']) // 360 px from the edge now, 12 px then; the foot's 10 px are the dock's
    expect(surfaceIsMoving()).toBe(false)
  })
  it('back into the panel: from a little outside, never from so far that the panel stands empty', () => {
    width(1440); box = { left: 360, width: 720, bottom: 778 }; surfaceLeaves()
    width(480); box = { left: 12, width: 456, bottom: 788 }; surfaceArrives()
    expect(starts().every(s => s.startsWith('-72px'))).toBe(true)
  })
  // 25 Dec 2026 (design audit A2-06): the greeting went and came again, blurred, in the middle of that movement
  it('the start of a chat goes along with the page: it does not arrive for itself until the movement is over', () => {
    const start = document.createElement('div'); start.innerHTML = '<h2>Q</h2>'; const came = () => { animate.mockClear(); startArrives(start); return animate.mock.calls.length }
    vi.advanceTimersByTime(3000); expect(came()).toBe(1) // on its own: as ever
    width(480); box = { left: 12, width: 456, bottom: 788 }; surfaceLeaves(); expect(came()).toBe(0) // drawn again on the other surface
    surfaceArrives(); expect(came()).toBe(0); width(1440); box = { left: 360, width: 720, bottom: 778 }; window.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(300); expect(came()).toBe(0)
    vi.advanceTimersByTime(100); expect(came()).toBe(1)
  })
  it('without a press, or when the view keeps its width, nothing moves and no listener stays', () => {
    width(480); box = { left: 12, width: 456, bottom: 788 }
    surfaceArrives(); width(1440); window.dispatchEvent(new Event('resize')); expect(animate).not.toHaveBeenCalled()
    width(480); surfaceLeaves(); surfaceArrives(); vi.advanceTimersByTime(1600); width(1440); window.dispatchEvent(new Event('resize')); expect(animate).not.toHaveBeenCalled()
  })
})
