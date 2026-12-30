// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The movement of the top line's menus (ui/topMenu.ts), pressed the way people press: twice, and again in the middle. jsdom has no paint and no animations, so this file brings the least of both: a clock, animations that
// lay their values over the element, and a menu that is as high as what stands in its flow (its content taken out of the flow leaves the 16 px of its padding, which is what the audit of 25 Dec saw).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@browser/features/agent-ui/motion', async orig => ({ ...(await orig<typeof import('@browser/features/agent-ui/motion')>()), moves: () => true, pace: () => 1 }))
const { AWAY_MS, LEAVE_MS, growFrom, placeTop, reshape, shrinkInto, snapshot } = await import('./topMenu')

const W = 318, H = 281, BAR = 16
let now = 0, live: Play[] = [], events: Array<() => void> = []
/** One animation: linear between its frames (the curve does not matter here), its fill as asked for, its finish and cancel told a turn later, as the real ones are. */
class Play {
  onfinish: (() => void) | null = null
  oncancel: (() => void) | null = null
  born = now
  over = false
  constructor(readonly el: Element, readonly frames: Keyframe[], readonly o: KeyframeAnimationOptions) { live.push(this) }
  get delay() { return Number(this.o.delay ?? 0) }
  get length() { return Number(this.o.duration) }
  get currentTime() { return now - this.born }
  set currentTime(t: number) { this.born = now - t }
  cancel() { if (!live.includes(this)) return; live = live.filter(a => a !== this); events.push(() => this.oncancel?.()) }
  value(key: string): number | undefined {
    const t = this.currentTime - this.delay, fill = this.o.fill ?? 'none'
    if (t < 0 && !/backwards|both/.test(fill)) return undefined
    if (t > this.length && !/forwards|both/.test(fill)) return undefined
    const p = Math.min(1, Math.max(0, t / this.length)), has = this.frames.map((f, i) => ({ at: Number(f.offset ?? i / (this.frames.length - 1)), v: f[key] })).filter(f => f.v !== undefined).map(f => ({ at: f.at, v: Number.parseFloat(String(f.v)) }))
    if (!has.length) return undefined
    const b = has.find(f => f.at >= p) ?? has.at(-1)!, a = [...has].reverse().find(f => f.at <= p) ?? b
    return b.at === a.at ? b.v : a.v + (b.v - a.v) * (p - a.at) / (b.at - a.at)
  }
}
const flush = () => { while (events.length) events.shift()!() }
const wait = (ms: number) => { for (const end = now + ms; now < end;) { now = Math.min(end, now + 5); for (const a of [...live]) if (!a.over && a.currentTime >= a.delay + a.length) { a.over = true; if (!/forwards|both/.test(a.o.fill ?? 'none')) live = live.filter(x => x !== a); events.push(() => a.onfinish?.()) } flush() } }
const shown = (el: Element, key: string): number | undefined => live.filter(a => a.el === el).map(a => a.value(key)).filter(v => v !== undefined).at(-1)
const inner = (menu: HTMLElement) => menu.querySelector<HTMLElement>('.au-top__in')!
const size = (el: HTMLElement) => {
  const px = (key: 'left' | 'top' | 'width' | 'height', natural: number) => shown(el, key) ?? (Number.parseFloat(el.style[key]) || natural)
  if (el.tagName === 'BUTTON') return { left: Number(el.dataset.x), top: 17, width: 32, height: 32 }
  if (el.classList.contains('ap-chatrow')) return { left: 0, top: 150 + 36 * [...el.parentElement!.children].indexOf(el), width: 300, height: 36 }
  if (!el.classList.contains('au-top')) return { left: 0, top: 0, width: 0, height: 0 }
  return { left: px('left', 0), top: px('top', 0), width: px('width', W), height: px('height', inner(el).style.position === 'absolute' ? BAR : H) }
}
const opacity = (menu: HTMLElement) => (menu.hasAttribute('data-gone') ? 0 : shown(menu, 'opacity') ?? 1)

const part = (x: number) => {
  const button = document.createElement('button'), menu = document.createElement('div')
  button.dataset.x = String(x); menu.className = 'au-top'; menu.innerHTML = '<div class="au-top__in"><button class="au-item">One</button><button class="au-item">Two</button></div>'
  document.body.append(button, menu)
  return { button, menu, open: () => { placeTop(menu, button); growFrom(menu, button) }, close: () => shrinkInto(menu, button) }
}
const rows = (p: ReturnType<typeof part>) => [...p.menu.querySelectorAll('.au-item')].map(r => shown(r, 'opacity') ?? 1)
const whole = (p: ReturnType<typeof part>) => {
  const r = size(p.menu)
  expect([r.width, r.height]).toEqual([W, H])
  expect(inner(p.menu).getAttribute('style')).toBeNull()
  expect(p.menu.style.position + p.menu.style.width + p.menu.style.height).toBe('')
  expect(opacity(p.menu)).toBe(1)
}

beforeEach(() => {
  now = 0; live = []; events = []
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  Object.assign(Element.prototype, { animate(this: Element, frames: Keyframe[], o: KeyframeAnimationOptions) { return new Play(this, frames, o) }, getAnimations(this: Element) { return live.filter(a => a.el === this) } })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { const r = size(this as HTMLElement); return { ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON: () => r } as DOMRect })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return size(this).width })
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => { const s = real(el, pseudo), o = shown(el, 'opacity'); return new Proxy(s, { get: (t, k) => (k === 'opacity' ? String(o ?? 1) : Reflect.get(t, k)) }) as CSSStyleDeclaration })
  document.head.innerHTML = '<style>.au-top { padding: 8px }</style>'
  Object.defineProperty(document.documentElement, 'clientWidth', { value: 480, configurable: true })
})
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; delete (Element.prototype as Partial<Element>).animate; delete (Element.prototype as Partial<Element>).getAnimations })

describe('A2-01: a menu of the top line is whole again after any quick press', () => {
  for (const ms of [0, 60, 120, 200, 300, 400]) it(`closed ${ms} ms into its opening, and opened again`, () => {
    const p = part(420)
    p.open(); wait(1000); whole(p); p.close(); wait(1000)
    p.open(); wait(ms); p.close(); wait(1000)
    p.open(); wait(1000)
    whole(p)
  })
  for (const ms of [0, 60, 200, 300, 380]) it(`opened again ${ms} ms into its leaving`, () => {
    const p = part(420)
    p.open(); wait(1000); p.close(); wait(ms)
    p.open(); wait(1000)
    whole(p)
    p.close(); wait(1000); p.open(); wait(1000)
    whole(p)
  })
  it('five presses in half a second', () => {
    const p = part(420)
    for (let i = 0; i < 5; i++) { if (i % 2) p.close(); else p.open(); wait(100) }
    wait(1000)
    whole(p)
  })
  it('a movement cut short goes on from where the menu is, in both ways', () => {
    const p = part(420)
    p.open(); wait(200)
    const half = size(p.menu); expect(half.width).toBeLessThan(W); expect(half.width).toBeGreaterThan(32)
    p.close()
    expect(size(p.menu)).toEqual(half)
    expect(inner(p.menu).style.width).toBe(`${W - BAR}px`) // its content keeps its full size, never the size the glass had then
    wait(200)
    const back = size(p.menu), faint = opacity(p.menu)
    p.open()
    expect(size(p.menu)).toEqual(back)
    expect(opacity(p.menu)).toBeCloseTo(faint)
  })
  it('the Chats list that turns into its form in the middle of its opening is whole as well', () => {
    const p = part(420)
    p.open(); wait(120)
    const was = snapshot(p.menu); reshape(p.menu, was); wait(1000)
    whole(p)
  })
  it('after its leave it is marked gone, and only a new opening shows it', () => {
    const p = part(420)
    p.open(); wait(1000); p.close(); wait(LEAVE_MS + 20)
    expect(opacity(p.menu)).toBe(0)
    p.open(); wait(1000); expect(opacity(p.menu)).toBe(1)
  })
})

describe('A2-09: one menu pressed while another one is open', () => {
  /** From the press on: what of the two plates is seen, every 5 ms. */
  const watch = (old: ReturnType<typeof part>, next: ReturnType<typeof part>) => { let both = 0, oldOut = -1, nextIn = -1; for (let t = 0; t < 700; t += 5) { const a = opacity(old.menu) > .02, b = opacity(next.menu) > .02; if (a && b) both += 5; if (!a && oldOut < 0) oldOut = t; if (b && nextIn < 0) nextIn = t; wait(5) } return { both, oldOut, nextIn } }
  const ways: Array<[string, (old: ReturnType<typeof part>, next: ReturnType<typeof part>) => void]> = [
    ['the new one opens first (it opens on the press, the press closes the old one)', (old, next) => { next.open(); wait(5); old.close() }],
    ['the old one closes first', (old, next) => { old.close(); next.open() }],
    ['the new one opens on the click, a moment after the press has closed the old one', (old, next) => { old.close(); wait(90); next.open() }],
  ]
  for (const [name, press] of ways) it(`${name}: the old plate is out before the new one is seen`, () => {
    const old = part(420), next = part(380)
    old.open(); wait(1000); press(old, next)
    const seen = watch(old, next)
    expect(seen.both).toBe(0)
    expect(seen.oldOut).toBeLessThanOrEqual(AWAY_MS + 5)
    expect(seen.nextIn).toBeLessThanOrEqual(AWAY_MS + 10)
    wait(1000); whole(next); expect(opacity(old.menu)).toBe(0); expect(rows(next)).toEqual([1, 1])
    old.open(); next.close(); wait(1000); whole(old) // and back again
  })
  it('the old one pressed again while it goes: it comes back whole, and the other one goes', () => {
    const old = part(420), next = part(380)
    old.open(); wait(1000); old.close(); next.open(); wait(60); next.close(); old.open(); wait(1000)
    whole(old); expect(opacity(next.menu)).toBe(0)
  })
  it('one menu alone leaves as before: into its button, on the way it came', () => {
    const p = part(420)
    p.open(); wait(1000); p.close(); wait(LEAVE_MS * .5)
    expect(opacity(p.menu)).toBe(1); expect(size(p.menu).width).toBeCloseTo(W + (32 - W) * .5)
  })
})

describe('A2-07: a long list of chats', () => {
  it('only the rows in sight come down one after the other, and the rows at its foot with them', () => {
    const p = part(420)
    inner(p.menu).innerHTML = `<div class="ap-chatlist">${'<div class="ap-chatrow"></div>'.repeat(45)}</div><button class="acira-menu-row">All chats</button>`
    p.open()
    const moved = [...p.menu.querySelectorAll('.ap-chatrow')].map(r => live.some(a => a.el === r))
    expect(moved.filter(Boolean)).toHaveLength(Math.ceil((55 + H - 150) / 36)) // the list ends at 336
    expect(moved.lastIndexOf(true)).toBe(moved.filter(Boolean).length - 1)
    expect(live.some(a => a.el === p.menu.querySelector('.acira-menu-row'))).toBe(true)
  })
})

// the founder, 26 Dec 2026, deleting a schedule: the list under the row's menu wore the menu's cut-out (ui/holeUnder.ts) in the moment it turned into the delete question. The turning took that for the list's own style and gave
// it back at its end, long after the helper had taken the cut away: an empty plate in the shape of the menu stood in the list until it was closed, and what was under it could not be pressed.
describe('a cut under another menu is the helper\'s, never the turning list\'s own style', () => {
  const HOLE = 'path(evenodd, "M0 0H9V9H0Z M1 1H2V2H1Z")'
  const list = () => { const p = part(200); p.open(); wait(1000); return p }
  it('the cut taken away while the list turns stays away', () => {
    const p = list(), was = snapshot(p.menu)
    p.menu.style.setProperty('clip-path', HOLE); (was as { r: { h: number } }).r.h = 520
    reshape(p.menu, was)
    p.menu.style.removeProperty('clip-path') // the row's menu is gone: the helper clears the list
    wait(1000)
    expect(p.menu.style.getPropertyValue('clip-path')).toBe('')
    whole(p)
  })
  it('the cut made while the list turns stays until the helper takes it away', () => {
    const p = list(), was = snapshot(p.menu); (was as { r: { h: number } }).r.h = 520
    reshape(p.menu, was)
    p.menu.style.setProperty('clip-path', HOLE) // a row's "…" pressed before the list has come to rest
    wait(1000)
    expect(p.menu.style.getPropertyValue('clip-path')).toBe(HOLE)
  })
})
