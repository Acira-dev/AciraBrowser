// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// Round 101 (UI-11): the scroller rule cannot come back undone. A stylesheet that declares a scroll container without being listed in ui/scrollers.ts, or that styles a scrollbar by itself, fails here.
// (Founder, 21 Nov: "the scroll bar seems out of place. It's too thick. It's nothing like our design... fix every other similar issue everywhere.")
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EDGE_FADE, EDGE_SELECTOR, EDGE_SURFACE, FADE_SELECTOR, OWN, PAGE, PAGE_FADE, REGISTERED_CLASSES, installScrollers, syncFade, thumbBox } from './scrollers'

const root = path.resolve(__dirname, '..', '..')
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) { if (name !== 'node_modules') walk(full, out) } else if (full.endsWith('.css')) out.push(full)
  }
  return out
}
const rel = (f: string) => path.relative(root, f).split(path.sep).join('/')
const EDGES_CSS = 'src/ui/r101-edges.css'
type Rule = { file: string; selector: string; body: string }
const rules: Rule[] = walk(path.join(root, 'src')).flatMap(f => {
  const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  return [...text.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(m => ({ file: rel(f), selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }))
})
const classesOf = (names: readonly string[]) => new Set(names.map(s => s.replace(/^\./, '')))
/** The classes in a selector's last compound (`.app .ap-ask > .ap-approval` -> ap-approval); each comma-separated selector counts. */
function lastClasses(selector: string): string[][] {
  return selector.split(',').map(part => {
    const last = part.trim().split(/[\s>+~]+/).filter(Boolean).at(-1) ?? ''
    return [...last.matchAll(/\.([\w-]+)/g)].map(m => m[1])
  })
}

describe('scrollers: one rule for the whole agent view (r101-edges.css + ui/scrollers.ts)', () => {
  it('every stylesheet rule that declares overflow auto|scroll is on a scroller listed in the registry', () => {
    const out: string[] = []
    for (const r of rules) {
      if (!/overflow(?:-x|-y)?\s*:\s*(?:auto|scroll)\b/.test(r.body)) continue
      for (const classes of lastClasses(r.selector)) if (!classes.some(c => REGISTERED_CLASSES.has(c))) out.push(`${r.file}: "${r.selector}" scrolls but is not in ui/scrollers.ts (EDGE_FADE / EDGE_SURFACE for menus and lists, PAGE for pages, sheets and cards, OWN for a scroller with its own edge)`)
    }
    expect(out).toEqual([])
  })

  it('no stylesheet but r101-edges.css styles a scrollbar (scrollbar-width, scrollbar-color, ::-webkit-scrollbar)', () => {
    const out: string[] = []
    for (const r of rules) {
      if (r.file === EDGES_CSS) continue
      if (/::-webkit-scrollbar/.test(r.selector)) out.push(`${r.file}: "${r.selector}"`)
      for (const m of r.body.matchAll(/scrollbar-(width|color)\s*:/g)) out.push(`${r.file}: "${r.selector}" sets scrollbar-${m[1]}`)
    }
    expect(out).toEqual([])
  })

  it('the stylesheet\'s lists are the registry\'s: edge scrollers hide the native bar, edge-fade and sheet bodies fade', () => {
    const edges = rules.filter(r => r.file === EDGES_CSS)
    const listIn = (selectorPart: RegExp) => {
      const r = edges.find(x => selectorPart.test(x.selector))
      expect(r, String(selectorPart)).toBeTruthy()
      return new Set([...r!.selector.matchAll(/\.([\w-]+)/g)].map(m => m[1]).filter(c => c !== 'app'))
    }
    const hidden = listIn(/ap-mention\)$/)
    expect(hidden).toEqual(classesOf([...EDGE_FADE, ...EDGE_SURFACE]))
    expect(edges.find(r => /ap-mention\)$/.test(r.selector))!.body).toMatch(/scrollbar-width:\s*none/)
    const fade = edges.find(r => /ap-approval__group-list\)$/.test(r.selector) && /mask-image/.test(r.body))
    expect(fade).toBeTruthy()
    expect(new Set([...fade!.selector.matchAll(/\.([\w-]+)/g)].map(m => m[1]).filter(c => c !== 'app'))).toEqual(classesOf(EDGE_FADE))
    expect(edges.some(r => r.selector === '.app .ap-sheet__body' && /mask/.test(r.body))).toBe(true)
    expect([...PAGE_FADE]).toEqual(['.ap-sheet__body'])
    // the surfaces that scroll as a whole are never masked: the mask would clip their own edge and shadow
    const fading = new Set([...fade!.selector.matchAll(/\.([\w-]+)/g)].map(m => m[1]))
    for (const c of ['ap-pop', 'ap-mention', ...PAGE.map(s => s.replace(/^\./, ''))]) expect(fading.has(c), c).toBe(false)
    expect(OWN.length).toBeGreaterThan(0)
  })

  it('the Settings bar: native, 10px, a 4px thumb in a 3px transparent rim, round, shown only while the pointer is over the scroller', () => {
    const css = readFileSync(path.join(root, EDGES_CSS), 'utf8')
    expect(css).toMatch(/::-webkit-scrollbar\s*\{\s*width:\s*10px;\s*height:\s*10px/)
    expect(css).toMatch(/::-webkit-scrollbar-thumb\s*\{[^}]*border:\s*3px solid transparent;[^}]*border-radius:\s*6px;[^}]*background:\s*transparent/)
    expect(css).toMatch(/\*:hover::-webkit-scrollbar-thumb\s*\{[^}]*\.22/)
    expect(css).toMatch(/--edge-thumb:\s*rgb\(var\(--ink\)\s*\/\s*\.3\)/)
  })
})

describe('scrollers: the fade attributes and the overlay thumb', () => {
  const sized = (el: HTMLElement, scrollHeight: number, clientHeight: number, scrollTop = 0) => {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
    el.scrollTop = scrollTop
    Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: scrollTop })
  }
  afterEach(() => { document.body.innerHTML = '' })

  it('marks a side only when it has more content (the browser\'s ScrollRegion attributes)', () => {
    const el = document.createElement('div')
    sized(el, 600, 200, 0)
    expect(syncFade(el)).toBe(true)
    expect([el.getAttribute('data-overflow-top'), el.getAttribute('data-overflow-bottom')]).toEqual(['false', 'true'])
    sized(el, 600, 200, 150)
    syncFade(el)
    expect([el.getAttribute('data-overflow-top'), el.getAttribute('data-overflow-bottom')]).toEqual(['true', 'true'])
    sized(el, 600, 200, 400)
    syncFade(el)
    expect([el.getAttribute('data-overflow-top'), el.getAttribute('data-overflow-bottom')]).toEqual(['true', 'false'])
    sized(el, 200, 200, 0)
    expect(syncFade(el)).toBe(false)
    expect([el.getAttribute('data-overflow-top'), el.getAttribute('data-overflow-bottom')]).toEqual(['false', 'false'])
  })

  it('places a 3px thumb 2px inside the right edge, 6px clear of both ends, sized by the visible share and moved by the scroll position', () => {
    const el = document.createElement('div')
    const rect = { left: 0, right: 320, top: 100, height: 400 }
    sized(el, 800, 400, 0)
    const top = thumbBox(el, rect)!
    expect(top.left).toBe(315)
    expect(top.top).toBe(106)
    expect(top.height).toBeCloseTo(194, 0)
    sized(el, 800, 400, 400)
    const end = thumbBox(el, rect)!
    expect(end.top + end.height).toBeCloseTo(100 + 400 - 6, 0)
    sized(el, 300, 400, 0)
    expect(thumbBox(el, rect)).toBeNull()
  })

  it('shows the thumb while an edge scroller scrolls and keeps the fade attributes of every fading scroller', () => {
    const host = document.createElement('div')
    host.id = 'root'
    document.body.appendChild(host)
    const list = document.createElement('div')
    list.className = 'ap-chatcol__list'
    host.appendChild(list)
    sized(list, 900, 300, 0)
    list.getBoundingClientRect = () => ({ left: 0, right: 260, top: 80, bottom: 380, width: 260, height: 300, x: 0, y: 80, toJSON: () => ({}) }) as DOMRect
    expect(list.matches(EDGE_SELECTOR)).toBe(true)
    expect(list.matches(FADE_SELECTOR)).toBe(true)
    const off = installScrollers(host)
    expect(host.querySelector('.ap-edge-thumb')).toBeNull() // joined when first needed: the app's first React commit empties #root
    sized(list, 900, 300, 200)
    list.dispatchEvent(new Event('scroll'))
    const thumb = host.querySelector<HTMLElement>('.ap-edge-thumb')!
    expect(thumb).toBeTruthy()
    expect(thumb.hasAttribute('data-show')).toBe(true)
    expect(thumb.style.display).toBe('')
    expect(parseFloat(thumb.style.left)).toBe(255)
    expect([list.getAttribute('data-overflow-top'), list.getAttribute('data-overflow-bottom')]).toEqual(['true', 'true'])
    off()
    expect(host.querySelector('.ap-edge-thumb')).toBeNull()
  })

  // RULED 25 Dec 2026 (F8): the chats list was scrolled, then turned into the schedule's form: its bar stayed behind and hung below the form
  it('the thumb leaves with the list it belongs to, and follows one that gets shorter', async () => {
    const host = document.createElement('div')
    host.id = 'root'
    document.body.appendChild(host)
    const list = document.createElement('div')
    list.className = 'ap-chats-list'
    host.appendChild(list)
    sized(list, 900, 300, 200)
    list.getBoundingClientRect = () => ({ left: 0, right: 260, top: 80, bottom: 380, width: 260, height: 300, x: 0, y: 80, toJSON: () => ({}) }) as DOMRect
    const frame = () => new Promise((r) => setTimeout(r, 60))
    const off = installScrollers(host)
    list.dispatchEvent(new Event('scroll'))
    // the pointer is on the bar's strip, so the bar stays shown by itself
    list.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 256, clientY: 200 }))
    const thumb = host.querySelector<HTMLElement>('.ap-edge-thumb')!
    expect([thumb.hasAttribute('data-show'), thumb.style.display]).toEqual([true, ''])
    sized(list, 1800, 300, 0)
    list.appendChild(document.createElement('p'))
    const before = thumb.style.height
    await frame()
    expect(thumb.style.height).not.toBe(before) // the list grew: the bar is the new list's
    const form = document.createElement('div')
    form.className = 'ap-chats-list ap-schedform-wrap'
    sized(form, 260, 260)
    list.replaceWith(form)
    await frame()
    expect([thumb.hasAttribute('data-show'), thumb.style.display]).toEqual([false, 'none'])
    off()
  })
})
