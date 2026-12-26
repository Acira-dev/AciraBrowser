// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 25 Dec: "Plan and usage" from the Settings search was left at the window's foot when the search changed the page: the found section was scrolled to once, as soon as it was there,
// and the blocks above it, still loading their rows, pushed it down afterwards. Now, while the page settles, every growth above it is answered in the SAME frame, before it is painted
// (a ResizeObserver on the page's content): the found section stands still on the screen, and a person never sees a second scroll. The person's first wheel, touch, key or press ends it,
// and so does the page settling. jsdom draws nothing: the test plays the layout (the section's top = its place in the content minus the scroller's position) and the browser's observer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { followAnchor } from './revealAnchor'

let offset = 0 // where the found section starts inside the scroller's content
let scroller!: HTMLElement
let scrollCalls = 0
const observers: Array<{ cb: ResizeObserverCallback; on: Set<Element> }> = []
const grow = (by: number) => { offset += by; for (const o of observers) if (o.on.size) o.cb([] as unknown as ResizeObserverEntry[], o as unknown as ResizeObserver) } // the browser calls its observers after layout, before paint
const screenTop = () => document.getElementById('settings-section-plan')!.getBoundingClientRect().top

beforeEach(() => {
  vi.useFakeTimers()
  observers.length = 0; scrollCalls = 0; offset = 1200
  document.body.innerHTML = '<div class="bs-main" style="overflow-y: auto"><div class="bs-page"><section id="settings-section-model"><h4>Add an AI</h4></section><section id="settings-section-plan"><h4>Plan &amp; usage</h4></section></div></div>'
  scroller = document.querySelector('.bs-main')!
  let top = 0
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v } })
  scroller.scrollTo = ((o: ScrollToOptions) => { scrollCalls++; top = o.top ?? top }) as typeof scroller.scrollTo
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 800, left: 0, right: 800, width: 800, height: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  const plan = document.getElementById('settings-section-plan')!
  plan.getBoundingClientRect = () => { const t = offset - top; return { top: t, bottom: t + 400, left: 0, right: 800, width: 800, height: 400, x: 0, y: t, toJSON: () => ({}) } as DOMRect }
  Element.prototype.scrollIntoView = function (this: Element) { scrollCalls++; if (this.id === 'settings-section-plan') top = offset } // the landing: the section's start at the top
  globalThis.ResizeObserver = class { on = new Set<Element>(); constructor(public cb: ResizeObserverCallback) { observers.push(this) } observe(e: Element) { this.on.add(e) } unobserve(e: Element) { this.on.delete(e) } disconnect() { this.on.clear() } } as unknown as typeof ResizeObserver
})
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

describe('followAnchor: the found section stands still while the page settles', () => {
  it('lands once, then each growth above it is corrected in the same callback, with no timer in between', () => {
    const stop = followAnchor(window, 'settings-section-plan')
    vi.advanceTimersByTime(60)
    expect(screenTop()).toBe(0)
    grow(640) // the Model block above loaded its rows
    expect(screenTop()).toBe(0) // corrected before paint: nothing else ran in between
    grow(-120)
    expect(screenTop()).toBe(0)
    stop()
  })

  it('the correction is an instant scroll, never a smooth one (the same with reduced motion)', () => {
    const calls: Array<ScrollIntoViewOptions | undefined> = []
    const real = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, o?: boolean | ScrollIntoViewOptions) { calls.push(typeof o === 'object' ? o : undefined); real.call(this, o) }
    followAnchor(window, 'settings-section-plan')
    vi.advanceTimersByTime(60)
    grow(300)
    expect(calls.at(-1)).toMatchObject({ block: 'start', behavior: 'instant' })
  })

  it('a row in a fold that was just opened is put in the middle once the fold has its height (its first scroll moved nothing)', () => {
    document.querySelector('.bs-page')!.insertAdjacentHTML('beforeend', '<details class="ap-adv"><summary>Advanced</summary><div id="settings-section-model-spending" class="ap-limits"><h4>Spending limits</h4><input type="radio" /></div></details>')
    const row = document.getElementById('settings-section-model-spending')!
    let rowAt = 1049, ready = false // where the row stands on the screen; the fold's body has no height yet
    row.getBoundingClientRect = () => ({ top: rowAt, bottom: rowAt + 80, left: 0, right: 800, width: 800, height: 80, x: 0, y: rowAt, toJSON: () => ({}) }) as DOMRect
    const real = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, o?: boolean | ScrollIntoViewOptions) { if (this === row) { if (ready) rowAt = 360 } else real.call(this, o) } // centre of 800, less half its 80
    followAnchor(window, 'settings-section-model-spending')
    vi.advanceTimersByTime(60)
    expect(row.closest('details')!.open).toBe(true)
    expect(rowAt).toBe(1049) // the landing could not move it yet
    ready = true; grow(0) // the fold's body is laid out: the browser calls the observer before paint
    expect(rowAt).toBe(360)
  })

  it('the first wheel, touch, key or press ends it: the page is the person\'s', () => {
    for (const kind of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
      offset = 1200; scroller.scrollTop = 0
      followAnchor(window, 'settings-section-plan')
      vi.advanceTimersByTime(60)
      window.dispatchEvent(new Event(kind))
      grow(500)
      expect(screenTop(), kind).toBe(500)
    }
  })

  it('once the page has settled, a later change is the page\'s own', () => {
    followAnchor(window, 'settings-section-plan')
    vi.advanceTimersByTime(60)
    grow(200)
    expect(screenTop()).toBe(0)
    vi.advanceTimersByTime(5000)
    grow(640)
    expect(screenTop()).toBe(640)
    expect(observers.every(o => o.on.size === 0)).toBe(true) // nothing is left watching
  })

  it('a section that is not drawn yet is looked for again; nothing scrolls before it is there', () => {
    const plan = document.getElementById('settings-section-plan')!
    const page = plan.parentElement!
    plan.remove()
    followAnchor(window, 'settings-section-plan')
    vi.advanceTimersByTime(300)
    expect(scrollCalls).toBe(0)
    page.appendChild(plan)
    vi.advanceTimersByTime(60)
    expect(screenTop()).toBe(0)
    grow(900)
    expect(screenTop()).toBe(0)
  })

  it('a block that is already there is placed at once, before any timer (the sheet calls it before paint)', () => {
    followAnchor(window, 'settings-section-plan', scroller)
    expect(screenTop()).toBe(0)
  })

  it('a block that appears or moves before the landing is placed in that same frame (the list above loads first)', () => {
    const plan = document.getElementById('settings-section-plan')!
    const page = plan.parentElement!
    plan.remove()
    followAnchor(window, 'settings-section-plan', scroller)
    expect(scrollCalls).toBe(0)
    page.appendChild(plan); grow(0) // the page draws the block: the browser calls the observer before paint
    expect(screenTop()).toBe(0)
    grow(1800) // the Ready-made list above loads
    expect(screenTop()).toBe(0)
  })

  it('the stop the sheet calls ends the watch at once', () => {
    const stop = followAnchor(window, 'settings-section-plan')
    vi.advanceTimersByTime(60)
    stop()
    grow(400)
    expect(screenTop()).toBe(400)
  })

  it('the Settings sheet lands its search results through it, and nothing scrolls on a timer after the landing', () => {
    const read = (rel: string) => readFileSync(new FileURL(rel, import.meta.url), 'utf8')
    const sheet = read('./SettingsSheet.tsx')
    expect(sheet).toMatch(/useLayoutEffect\(\(\) => \(anchor \? followAnchor\(window, anchor, scroller\.current\) : undefined\), \[anchor, nav\]\)/) // before paint
    expect(sheet).toMatch(/useLayoutEffect\(\(\) => \{ if \(scroller\.current\) scroller\.current\.scrollTop = 0 \}, \[nav\]\)/) // the page's own reset, before the landing and before paint
    expect(sheet.indexOf('scroller.current.scrollTop = 0')).toBeLessThan(sheet.indexOf('followAnchor(window, anchor'))
    const lib = read('./revealAnchor.ts')
    expect(lib).toMatch(/ResizeObserver/)
    expect(lib).not.toMatch(/setInterval\([\s\S]{0,400}scrollIntoView/) // the only timer looks for the anchor; it never scrolls after the landing
    expect(lib).not.toMatch(/setInterval\(/) // 25 Dec: no 60 ms look; once per frame
  })
})
