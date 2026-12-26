// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// "Your AI" closes: its logo flies back to the message box's button. The button's row comes back through a hole that shrinks onto that button and closes later than the flight ends, so the flying logo has to
// rest on its place until then: it used to go when it landed, and for about 130 ms (24 Dec 2026, filmed) there was no logo, or half of one.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { before, closed, DUR, opened } from '@browser/features/agent-ui/motion'

type Played = { el: Element; frames: Keyframe[]; ms: number; cancel: () => void; onfinish?: () => void; oncancel?: () => void }
let played: Played[] = []
const animate = Element.prototype.animate, rects = Element.prototype.getClientRects, box = Element.prototype.getBoundingClientRect
beforeEach(() => {
  played = []
  Object.defineProperty(navigator, 'userAgent', { value: 'a browser with paint', configurable: true }) // the movements stand still in a DOM without paint (moves())
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  Element.prototype.animate = function (this: Element, frames: Keyframe[], o: KeyframeAnimationOptions) { const a: Played = { el: this, frames, ms: Number(o.duration), cancel: () => { played = played.filter(p => p !== a); a.oncancel?.() } }; played.push(a); return a } as never
  Element.prototype.getAnimations = function (this: Element) { return played.filter(p => p.el === this) } as never
  Element.prototype.getClientRects = (() => [{}]) as never
  Element.prototype.getBoundingClientRect = function (this: Element) { const small = this.matches('.ap-brand, .ap-aibtn'), r = small ? { left: 60, top: 700, width: 16, height: 16 } : { left: 0, top: 400, width: 440, height: 330 }; return { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON: () => r } } as never
})
afterEach(() => { Element.prototype.animate = animate; Element.prototype.getClientRects = rects; Element.prototype.getBoundingClientRect = box; document.body.innerHTML = ''; delete (navigator as unknown as Record<string, unknown>).userAgent })

const page = () => {
  document.body.innerHTML = '<div class="ap-app"><div class="box"><div class="sheet"><button class="au-ring__ai" aria-checked="true"><svg class="au-ring__mark"></svg></button></div><div class="row"><button class="ap-aibtn"><svg class="ap-brand"></svg></button></div></div></div>'
  const $ = <T extends Element>(s: string) => document.querySelector<T>(s)!
  return { box: $<HTMLElement>('.box'), sheet: $<HTMLElement>('.sheet'), row: $<HTMLElement>('.row'), button: $<HTMLElement>('.ap-aibtn'), logo: $<SVGElement>('.ap-aibtn > .ap-brand'), flying: () => [...document.querySelectorAll('.ap-app > .ap-brand')] }
}

describe('the logo lands and stays', () => {
  it('the flying logo is there until the hole over its button has closed, and it still lands after one movement', () => {
    const p = page(), was = before(p.box, [p.sheet]); p.sheet.remove()
    closed(p.box, was, p.button, [p.row])
    const fly = played.find(a => a.el === p.flying()[0])!, hole = played.find(a => a.el === p.row)!
    expect(hole.ms).toBeGreaterThan(DUR)
    expect(fly.ms).toBeGreaterThanOrEqual(hole.ms - .01) // red before: it went at DUR
    const lands = fly.frames.find(f => f.transform === 'none')!
    expect(Number(lands.offset ?? 1) * fly.ms).toBeCloseTo(DUR, 0) // the movement itself is as long as ever
    expect(p.logo.style.visibility).toBe('hidden')
    fly.onfinish!()
    expect(p.flying()).toHaveLength(0)
    expect(p.logo.style.visibility).toBe('')
  })

  it('pressed again while it rests there: the resting logo goes at once, so there is never a second one', () => {
    const p = page(), was = before(p.box, [p.sheet]); p.sheet.remove()
    closed(p.box, was, p.button, [p.row])
    expect(p.flying()).toHaveLength(1)
    const again = before(p.box, [p.row]), sheet = document.createElement('div'); sheet.innerHTML = '<button class="au-ring__ai" aria-checked="true"><svg class="au-ring__mark"></svg></button>'; p.box.prepend(sheet)
    opened(p.box, again, p.button, [sheet])
    expect(p.flying()).toHaveLength(0)
    expect(document.querySelectorAll('.ap-app > .au-ring__mark')).toHaveLength(1)
  })
})
