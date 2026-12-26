// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D3 row 19: the glide tip. Accessible name kept, description only when it adds words, Escape / press / scroll / blur hide it, never on Stop or an approval card, never over the
// button, inside a 300 px panel, glide only where motion plays.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installTips, placeTip, tipTarget, tipWords, TIP_DELAY_MS, TIP_GLIDE_WINDOW_MS, type TipDeps } from './d-tip'

const css = readFileSync(join(__dirname, 'd-tip.css'), 'utf8')
let clock = 0
let timers: Array<{ id: number; at: number; fn: () => void }> = []
let seq = 0
let motion = true
const deps: TipDeps = {
  now: () => clock,
  setTimer: (fn, ms) => { const id = ++seq; timers.push({ id, at: clock + ms, fn }); return id },
  clearTimer: id => { timers = timers.filter(t => t.id !== id) },
  motion: () => motion,
}
const advance = (ms: number) => { clock += ms; for (const t of timers.filter(x => x.at <= clock).sort((a, b) => a.at - b.at)) { timers = timers.filter(x => x !== t); t.fn() } }

let stop: () => void
let tip: HTMLElement
beforeEach(() => {
  clock = 1000; timers = []; motion = true
  tip = document.createElement('div'); tip.id = 'ap-tip'; tip.setAttribute('role', 'tooltip'); document.body.appendChild(tip)
  Object.defineProperty(tip, 'offsetWidth', { configurable: true, value: 80 }); Object.defineProperty(tip, 'offsetHeight', { configurable: true, value: 24 })
  stop = installTips(document, tip, deps)
})
afterEach(() => { stop(); tip.remove(); cleanup(); vi.restoreAllMocks() })

const rect = (el: Element, r: { left: number; top: number; width: number; height: number }) => { el.getBoundingClientRect = () => ({ ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON: () => ({}) }) as DOMRect }
const over = (el: Element) => el.dispatchEvent(new Event('pointerover', { bubbles: true }))
const out = (el: Element) => el.dispatchEvent(new Event('pointerout', { bubbles: true }))
function icons() {
  const { container } = render(<div className="ap-app"><button id="a" className="ap-icon-btn" aria-label="Chats" title="Chats"><svg /></button><button id="b" className="ap-icon-btn" aria-label="More" title="More options for this chat"><svg /></button><button id="t" type="button">Send</button></div>)
  const a = container.querySelector<HTMLElement>('#a')!, b = container.querySelector<HTMLElement>('#b')!
  rect(a, { left: 10, top: 10, width: 28, height: 28 }); rect(b, { left: 44, top: 10, width: 28, height: 28 })
  return { container, a, b }
}

describe('MOTION-D3 row 19: the tip', () => {
  it('shows after a short hover, with the name; the OS title waits while it is up and comes back; the button keeps its accessible name', () => {
    const { a } = icons()
    over(a)
    expect(tip.hasAttribute('data-open')).toBe(false)
    advance(TIP_DELAY_MS + 1)
    expect(tip.hasAttribute('data-open')).toBe(true)
    expect(tip.textContent).toBe('Chats')
    expect(a.getAttribute('aria-label')).toBe('Chats')
    expect(a.hasAttribute('title')).toBe(false) // no second, OS tooltip
    expect(a.hasAttribute('aria-describedby')).toBe(false) // adds no words beyond the name
    out(a)
    expect(tip.hasAttribute('data-open')).toBe(false)
    expect(a.getAttribute('title')).toBe('Chats')
    expect(a.hasAttribute('data-tip-title')).toBe(false)
  })
  it('links the tip as a description only when it adds words beyond the name', () => {
    const { b } = icons()
    over(b); advance(TIP_DELAY_MS + 1)
    expect(tip.textContent).toBe('More options for this chat')
    expect(b.getAttribute('aria-describedby')).toBe('ap-tip')
    expect(b.getAttribute('aria-label')).toBe('More')
    out(b)
    expect(b.hasAttribute('aria-describedby')).toBe(false)
  })
  it('glides to the neighbour (no second wait) and re-pops after a pause; instant where motion does not play', () => {
    const { a, b } = icons()
    over(a); advance(TIP_DELAY_MS + 1)
    expect(tip.hasAttribute('data-glide')).toBe(false) // the first one fades in, it does not glide
    out(a); over(b) // moved to the neighbour inside the window: shown at once, gliding
    expect(tip.hasAttribute('data-open')).toBe(true)
    expect(tip.hasAttribute('data-glide')).toBe(true)
    out(b); advance(TIP_GLIDE_WINDOW_MS + 10); over(a)
    expect(tip.hasAttribute('data-open')).toBe(false) // the window passed: a new wait
    advance(TIP_DELAY_MS + 1)
    expect(tip.hasAttribute('data-glide')).toBe(false)
    out(a); motion = false; over(b)
    expect(tip.hasAttribute('data-glide')).toBe(false) // reduced motion: it simply appears
  })
  it('a press takes it away at once and it stays away while the pointer is on that button or its menu is open; the next button has its own again', () => {
    const { a, b } = icons()
    over(a); advance(TIP_DELAY_MS + 1)
    a.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(tip.hasAttribute('data-open')).toBe(false)
    expect(tip.hasAttribute('data-cut')).toBe(true) // no fade over the words under it
    over(a); advance(TIP_DELAY_MS * 3) // the menu's own redraw brings the pointer over the button again
    expect(tip.hasAttribute('data-open')).toBe(false)
    a.setAttribute('aria-expanded', 'true'); over(b); out(b); over(a); advance(TIP_DELAY_MS * 3)
    expect(tip.hasAttribute('data-open')).toBe(false)
    a.removeAttribute('aria-expanded'); out(a); over(b); advance(TIP_DELAY_MS + 1)
    expect(tip.hasAttribute('data-open')).toBe(true)
  })
  it('keyboard focus shows it at once; Escape hides it and is NOT stopped (Escape is also Stop in the panel)', () => {
    const { a } = icons()
    a.dispatchEvent(new Event('focusin', { bubbles: true }))
    expect(tip.hasAttribute('data-open')).toBe(true)
    let reached = false
    window.addEventListener('keydown', () => { reached = true }, { once: true })
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.body.dispatchEvent(ev)
    expect(tip.hasAttribute('data-open')).toBe(false)
    expect(reached).toBe(true)
    expect(ev.defaultPrevented).toBe(false)
  })
  it('hides at once on press, scroll, blur and resize', () => {
    const { a } = icons()
    for (const fire of [() => a.dispatchEvent(new Event('pointerdown', { bubbles: true })), () => document.dispatchEvent(new Event('scroll')), () => a.dispatchEvent(new Event('focusout', { bubbles: true })), () => window.dispatchEvent(new Event('resize')), () => window.dispatchEvent(new Event('blur'))]) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })) // keyboard modality
      a.dispatchEvent(new Event('focusin', { bubbles: true }))
      expect(tip.hasAttribute('data-open')).toBe(true)
      fire()
      expect(tip.hasAttribute('data-open')).toBe(false)
    }
  })
  it('is not offered on a button with words, a disabled one, Stop, or anything inside an approval card or dialog', () => {
    const { container } = render(<div><button id="w">Send</button><button id="d" disabled aria-label="x"><svg /></button><button id="s" aria-label="Stop"><span className="ap-stop-glyph" /></button><div className="ap-approval"><button id="ok" aria-label="Allow"><svg /></button></div><div role="alertdialog"><button id="dl" aria-label="Close"><svg /></button></div><button id="nameless"><svg /></button></div>)
    for (const id of ['w', 'd', 's', 'ok', 'dl', 'nameless']) expect(tipTarget(container.querySelector('#' + id)), id).toBeNull()
  })
  it('the compact answer actions (icons at 340 px) are offered with their words as the tip', () => {
    const { container } = render(<div className="ap-result__actions"><button id="c" className="at-msg-action"><svg /> Copy</button></div>)
    const c = container.querySelector<HTMLElement>('#c')!
    expect(tipTarget(c, () => false)).toBeNull() // wide: the words are visible, no tip
    expect(tipTarget(c, () => true)).toBe(c)
    expect(tipWords(c)).toEqual({ text: 'Copy', describes: false })
  })
  it('never sits on the Stop control or an approval card button: the other side, else no tip', () => {
    const { container, a } = icons()
    const stopBtn = document.createElement('button'); stopBtn.innerHTML = '<span class="ap-stop-glyph"></span>'; container.appendChild(stopBtn)
    rect(stopBtn, { left: 0, top: 44, width: 400, height: 28 }) // right under the button: the tip's "below" place
    over(a); advance(TIP_DELAY_MS + 1)
    expect(tip.getAttribute('data-side')).not.toBe('below') // moved away from it
    if (tip.hasAttribute('data-open')) expect(tip.getAttribute('data-side')).toBe('above')
  })
  it('the placement: centred under the button, never on it, inside a 300 px pane, above when there is no room below', () => {
    const view = { w: 300, h: 600 }
    const p = placeTip({ left: 10, top: 10, right: 38, bottom: 38 }, { w: 80, h: 24 }, view)
    expect(p.below).toBe(true)
    expect(p.y).toBeGreaterThanOrEqual(38) // under the button's bottom edge
    expect(p.x).toBeGreaterThanOrEqual(8)
    const edge = placeTip({ left: 270, top: 10, right: 296, bottom: 38 }, { w: 120, h: 24 }, view)
    expect(edge.x + 120).toBeLessThanOrEqual(300 - 8)
    const low = placeTip({ left: 100, top: 580, right: 128, bottom: 598 }, { w: 80, h: 24 }, view)
    expect(low.below).toBe(false)
    expect(low.y + 24).toBeLessThanOrEqual(580) // above, off the button
    const wide = placeTip({ left: 100, top: 10, right: 128, bottom: 38 }, { w: 500, h: 24 }, view)
    expect(wide.x).toBeGreaterThanOrEqual(8)
  })
  it('the stylesheet: no pointer, opacity-only fade, glide only on the spring, off for reduced motion', () => {
    expect(css).toMatch(/\.ap-tip \{[^}]*pointer-events: none/)
    expect(css).toMatch(/\[data-open\]\[data-glide\] \{ transition: transform var\(--d-tip-glide-ms/)
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*transition: none/)
    expect(css).toMatch(/data-reduced-motion="true"[\s\S]*transition: none/)
    expect(css).not.toMatch(/gradient\(/)
  })
  it('the host element is a role="tooltip" that never takes focus', async () => {
    const { TipHost } = await import('./d-tip-host')
    render(<div id="root"><TipHost /></div>)
    const el = document.getElementById('ap-tip')!
    expect(el.getAttribute('role')).toBe('tooltip')
    expect(el.hasAttribute('tabindex')).toBe(false)
  })
})
