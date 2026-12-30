// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: "it glitches up and moves up completely"): the transcript's follow rule, ported from use-stick-to-bottom (MIT, StackBlitz; see follow.ts and THIRD_PARTY_NOTICES.md).
// The cases of the rule: follows only while at the bottom; stops at once on a wheel up, a key up, a finger moving down, a scroll that goes up, a drag of the scrollbar and a text selection; resumes at the
// bottom or on "Jump to latest"; ignores its own scrolling and the layout moving; a just-sent message is anchored near the top.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANCHOR_PAD_PX, Follow, NEAR_BOTTOM_PX } from './follow'

/** A thread of `height` px in a pane of `pane` px, at `top`. */
function thread(height = 3000, pane = 600, top = 0): HTMLElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  let scrollTop = top
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => pane })
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } })
  return el
}
const bottom = (el: HTMLElement) => el.scrollHeight - el.clientHeight
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })

describe('follow: only while the person is at the bottom', () => {
  it('starts following; a thread within the small threshold of its bottom counts as at the bottom', () => {
    const f = new Follow()
    expect(f.following).toBe(true)
    const el = thread()
    el.scrollTop = bottom(el) - NEAR_BOTTOM_PX
    expect(f.isNear(el)).toBe(true)
    el.scrollTop = bottom(el) - NEAR_BOTTOM_PX - 1
    expect(f.isNear(el)).toBe(false)
  })

  it('moves the view only while it follows, and its own scrolling is not read as the person\'s', () => {
    const f = new Follow()
    const el = thread()
    let moved = 0
    expect(f.run(el, () => { el.scrollTop = bottom(el); moved++ }, 1000)).toBe(true)
    f.scroll(el, 1010) // the event our own move caused: ignored
    expect(f.following).toBe(true)
    f.wheel(el, -100, 1500)
    expect(f.run(el, () => { moved++ }, 1600)).toBe(false)
    expect(moved).toBe(1)
  })
})

describe('follow: leaving the bottom', () => {
  it('a wheel notch UP leaves at once, even within the threshold; a wheel notch down does not', () => {
    const el = thread(); el.scrollTop = bottom(el)
    const down = new Follow(); down.wheel(el, 100); expect(down.following).toBe(true)
    const up = new Follow(); up.wheel(el, -1); expect(up.following).toBe(false)
  })

  it('a wheel up over a thread that does not overflow leaves nothing to follow away from', () => {
    const f = new Follow(); const el = thread(500, 600); f.wheel(el, -100); expect(f.following).toBe(true)
  })

  it('the keys that scroll up leave at once; the other keys do not', () => {
    for (const key of ['ArrowUp', 'PageUp', 'Home']) { const f = new Follow(); f.key(key); expect(f.following, key).toBe(false) }
    for (const key of ['ArrowDown', 'PageDown', 'End', 'a', ' ']) { const f = new Follow(); f.key(key); expect(f.following, key).toBe(true) }
  })

  it('a finger moving DOWN (the content scrolls up) leaves; a finger moving up does not', () => {
    const down = new Follow(); down.touchStart(300); down.touchMove(360); expect(down.following).toBe(false)
    const up = new Follow(); up.touchStart(300); up.touchMove(220); expect(up.following).toBe(true)
  })

  it('a scroll event that goes up, with the person\'s input just before it, leaves; and so does a drag of the scrollbar thumb (a held button, only scroll events)', () => {
    const el = thread(); el.scrollTop = bottom(el)
    const f = new Follow(); f.scroll(el, 100)
    f.input(5000); el.scrollTop = 1500; f.scroll(el, 5100)
    expect(f.following).toBe(false)
    const g = new Follow(); el.scrollTop = bottom(el); g.scroll(el, 100)
    g.pointer(true, 6000)
    for (const [top, at] of [[2200, 7000], [1800, 8000], [1000, 9000]] as const) { el.scrollTop = top; g.scroll(el, at) }
    expect(g.following).toBe(false)
  })

  it('a scroll event with no input of the person that follows a change of the thread\'s size is the layout moving: it does not leave', () => {
    const el = thread(3000, 600); el.scrollTop = bottom(el)
    const f = new Follow(); f.scroll(el, 100)
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 2900 }) // content shrank: the browser clamps the position
    el.scrollTop = 2300
    f.note(el, 10_000)
    f.scroll(el, 10_020)
    expect(f.following).toBe(true)
  })

  it('a text selection inside the thread (button down) leaves, and the follow never moves the view under it', () => {
    const el = thread(); el.appendChild(document.createTextNode('some words'))
    document.dispatchEvent(new MouseEvent('mousedown'))
    const range = document.createRange(); range.selectNodeContents(el)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
    const f = new Follow()
    expect(f.selecting(el)).toBe(true)
    let moved = false
    expect(f.run(el, () => { moved = true })).toBe(false)
    expect(moved).toBe(false)
    expect(f.following).toBe(false)
    document.dispatchEvent(new MouseEvent('mouseup'))
    expect(new Follow().selecting(el)).toBe(false) // a finished selection does not hold the thread back
  })
})

describe('follow: coming back', () => {
  it('scrolling down to the bottom follows again; scrolling down elsewhere does not', () => {
    const el = thread(); el.scrollTop = bottom(el)
    const f = new Follow(); f.scroll(el, 100)
    f.wheel(el, -100, 1000); el.scrollTop = 1000; f.scroll(el, 1010)
    expect(f.following).toBe(false)
    f.input(2000); el.scrollTop = 1500; f.scroll(el, 2010)
    expect(f.following).toBe(false)
    f.input(3000); el.scrollTop = bottom(el); f.scroll(el, 3010)
    expect(f.following).toBe(true)
  })

  it('"Jump to latest" resumes', () => {
    const f = new Follow(); f.escape(); expect(f.following).toBe(false)
    f.resume(); expect(f.following).toBe(true)
  })
})

describe('follow: a message the person just sent', () => {
  it('is placed near the top of the view; the follow is off, so the answer grows below it without moving it', () => {
    const el = thread(3000, 600, 400)
    const bubble = document.createElement('p'); el.appendChild(bubble)
    el.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
    bubble.getBoundingClientRect = () => ({ top: 2000 - el.scrollTop }) as DOMRect
    const f = new Follow()
    f.anchor(el, bubble)
    expect(el.scrollTop).toBe(2000 - ANCHOR_PAD_PX)
    expect(f.following).toBe(false)
    expect(f.run(el, () => { el.scrollTop = bottom(el) })).toBe(false) // content growing under it moves nothing
    expect(el.scrollTop).toBe(2000 - ANCHOR_PAD_PX)
  })
})

describe('follow: a pinned view (an expander was pressed)', () => {
  it('stays off the bottom when the fold\'s clamp comes back near it; only the person\'s own scrolling releases it', () => {
    const el = thread(3000, 600, 2400)
    const f = new Follow()
    f.note(el, 0)
    f.pin()
    el.scrollTop = 2395 // the closing fold clamped the view by a few px: a scroll event, near the bottom, nothing of the person's before it (the pointer press is long past)
    f.scroll(el, 1000)
    expect(f.following).toBe(false)
    f.wheel(el, 40, 2000) // the person scrolls down themselves
    f.scroll(el, 2100)
    expect(f.following).toBe(true)
  })
  it('an unpinned view that escaped by an upward scroll comes back at the bottom as before', () => {
    const el = thread(3000, 600, 2400)
    const f = new Follow()
    f.note(el, 0)
    f.escape()
    f.scroll(el, 1000)
    expect(f.following).toBe(true)
  })
})

// 26 Dec 2026 (hidden app, filmed): a strip above the box closed in the moment a message went out. The pane grew, the browser pulled the view to its new end, and because Return had just been pressed that was read as the person scrolling up:
// the chat stood 35 px short of its end and followed nothing for the whole answer
describe('follow: the view pulled to its end is not the person going up', () => {
  const live = (height: number, pane: number, top: number) => {
    const el = thread(height, pane, top), size = (h: number, p: number) => { Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => h }); Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => p }) }
    return { el, size }
  }
  it('Return, and the pane grows within moments: it still follows', () => {
    const f = new Follow(), { el, size } = live(677, 642, 35)
    f.markOwn(el, 1000); f.key('Enter', 1010)
    size(693, 693); el.scrollTop = 0 // clamped by the browser
    f.scroll(el, 1040)
    expect(f.following).toBe(true)
  })
  it('a view the person holds higher up is not brought back by the same pull', () => {
    const f = new Follow(true), { el, size } = live(677, 642, 20)
    f.markOwn(el, 1000); f.key('Enter', 1010)
    size(693, 693); el.scrollTop = 0
    f.scroll(el, 1040)
    expect(f.following).toBe(false)
  })
  it('the person really going up, by a pixel, still leaves', () => {
    const f = new Follow(), { el } = live(3000, 600, 2400)
    f.markOwn(el, 1000); f.input(1500); el.scrollTop = 2399; f.scroll(el, 1510)
    expect(f.following).toBe(false)
  })
})
