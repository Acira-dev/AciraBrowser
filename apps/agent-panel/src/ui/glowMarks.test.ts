// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// CLICKMARK (founder, 10 Dec: "you rarely see what exactly he's clicking on"): the browser's pointer overlay (desktop/agent/glow/glow.html + src/agentGlow/glowPage.ts) marks what the agent acts on.
// The page is loaded here as the overlay window loads it (its own markup, the same bridge messages main sends) and driven on fake time:
//   the target's ring shows at once; the press is drawn when the pointer ARRIVES (never before), the ring goes a moment after; a field keeps its mark while the text goes in (even when the
//   pointer would fade) and lets it go after "end"; a select (no press) leads the pointer there; Reduce Motion keeps the same marks still; leaving the working state clears everything.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

type Message = Record<string, unknown>
let send: (m: Message) => void = () => undefined
let osReduce = false
const $ = (id: string) => document.getElementById(id)!
const box = () => $('mark-box'), pressMark = () => $('mark-press'), cursor = () => $('cursor')
const on = (el: HTMLElement) => el.hasAttribute('data-on')
const state = (extra: Message = {}) => send({ type: 'state', mode: 'working', guard: false, pill: null, theme: 'dark', reduced: false, ...extra })

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] })
  const html = readFileSync(path.resolve(__dirname, '../../../../desktop/agent/glow/glow.html'), 'utf8')
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1].replace(/<script[\s\S]*?<\/script>/g, '')
  window.matchMedia = ((query: string) => ({ matches: osReduce && /reduce/.test(query), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} }
  ;(window as unknown as { aciraGlow: unknown }).aciraGlow = { on: (h: (m: Message) => void) => { send = h }, takeover() {}, ready() {}, action() {}, pillRect() {} }
  await import('@browser/agentGlow/glowPage')
  state()
})
afterEach(() => { send({ type: 'cursor-hide' }); osReduce = false; state(); vi.advanceTimersByTime(3000) })

describe('the overlay marks what the agent clicks', () => {
  it('the target\'s ring shows at once, 3 px outside the element; the press is drawn only when the gliding pointer arrives; the ring goes a moment after the press', () => {
    send({ type: 'cursor', x: 100, y: 500 }) // the pointer shows where it is (no glide the first time)
    send({ type: 'target', kind: 'click', box: [300, 200, 120, 32] })
    expect(on(box())).toBe(true)
    expect(box().dataset.kind).toBe('click')
    expect(box().style.transform).toBe('translate(297px, 197px)')
    expect([box().style.width, box().style.height]).toEqual(['126px', '38px'])
    send({ type: 'cursor', x: 360, y: 216 }); send({ type: 'press', x: 360, y: 216 })
    expect(on(pressMark())).toBe(false) // the real press is done, but the pointer has not reached it yet
    vi.advanceTimersByTime(200)
    expect(on(pressMark())).toBe(false)
    vi.advanceTimersByTime(300) // the glide (300-500 ms, POINTER-PATH) is over
    expect(on(pressMark())).toBe(true)
    expect(pressMark().style.translate).toBe('360px 216px') // the position is its own property: the growing ring opens at the tip (a transform would be scaled with it)
    expect(pressMark().style.transform).toBe('')
    expect(on(box())).toBe(true)
    vi.advanceTimersByTime(700)
    expect(on(box())).toBe(false)
    expect(on(pressMark())).toBe(false)
  })

  it('POINTER-PATH: the pointer stays upright the whole way and travels near-straight (no lean, no wide arc: it used to go down almost tail-first on a bowed path)', () => {
    send({ type: 'cursor', x: 100, y: 100 })
    send({ type: 'cursor', x: 100, y: 500 }) // straight down
    let widest = 0
    for (let i = 0; i < 30; i++) {
      vi.advanceTimersByTime(16)
      expect($('cursor-rot').style.transform).toBe('rotate(0.0deg)')
      const [x] = (cursor().style.transform.match(/-?[\d.]+/g) ?? ['100']).map(Number)
      widest = Math.max(widest, Math.abs(x - 100))
    }
    expect(widest).toBeLessThanOrEqual(12) // at most 3 % of the 400 px travel off the straight line
    expect(cursor().style.transform).toBe('translate(100px, 500px)')
  })

  it('a fast agent (the next action before the pointer arrived): the pointer hurries along the agent\'s own path and every press is drawn under its tip, in order', () => {
    send({ type: 'cursor', x: 100, y: 100 })
    send({ type: 'target', kind: 'click', box: [480, 90, 40, 20] })
    send({ type: 'cursor', x: 500, y: 100 }); send({ type: 'press', x: 500, y: 100 }); send({ type: 'cursor', x: 500, y: 100 })
    vi.advanceTimersByTime(100) // 100 ms later the agent already clicks the next thing
    send({ type: 'target', kind: 'click', box: [480, 390, 40, 20] })
    send({ type: 'cursor', x: 500, y: 400 }); send({ type: 'press', x: 500, y: 400 })
    expect(on(pressMark())).toBe(false)
    vi.advanceTimersByTime(220) // the first leg was hurried: it lands within ~180 ms and its press is drawn THERE
    expect(on(pressMark())).toBe(true)
    expect(pressMark().style.translate).toBe('500px 100px')
    expect(cursor().style.transform).toBe('translate(500px, 100px)')
    vi.advanceTimersByTime(1000) // the last leg glides as usual, and its press is drawn where it lands
    expect(pressMark().style.translate).toBe('500px 400px')
    expect(cursor().style.transform).toBe('translate(500px, 400px)')
  })

  it('a click no mouse event of the agent reaches (inside a frame of another site): the pointer goes to the target itself and presses where it lands', () => {
    send({ type: 'cursor', x: 100, y: 100 })
    send({ type: 'target', kind: 'click', box: [600, 300, 80, 30] })
    vi.advanceTimersByTime(100)
    expect(on(pressMark())).toBe(false)
    vi.advanceTimersByTime(600)
    expect(cursor().style.transform).toBe('translate(640px, 315px)')
    expect(on(pressMark())).toBe(true)
    expect(pressMark().style.translate).toBe('640px 315px')
  })

  it('ring, pointer and press show the SAME target when the agent is ahead: the next target\'s ring waits until the pointer heads for it (the real run showed the checkbox pressed inside the select\'s ring)', () => {
    send({ type: 'cursor', x: 100, y: 100 })
    send({ type: 'target', kind: 'click', box: [480, 90, 40, 20] })
    send({ type: 'cursor', x: 500, y: 100 }); send({ type: 'press', x: 500, y: 100 })
    vi.advanceTimersByTime(60)
    send({ type: 'target', kind: 'type', box: [440, 380, 120, 40] }) // the agent is already at the next field
    send({ type: 'cursor', x: 500, y: 400 }); send({ type: 'press', x: 500, y: 400 }); send({ type: 'target', kind: 'end' })
    expect(box().style.transform).toBe('translate(477px, 87px)') // still the first target's ring
    vi.advanceTimersByTime(200) // the first leg lands (hurried): its press, inside its own ring
    expect(on(pressMark())).toBe(true)
    expect(pressMark().style.translate).toBe('500px 100px')
    expect(box().style.transform).toBe('translate(477px, 87px)')
    vi.advanceTimersByTime(150) // after the rest on the press, the pointer heads on, and the field's ring with it
    expect(box().style.transform).toBe('translate(437px, 377px)')
    expect(box().dataset.kind).toBe('type')
    vi.advanceTimersByTime(600) // it lands: the field's press, in the field's ring
    expect(pressMark().style.translate).toBe('500px 400px')
    expect(box().style.transform).toBe('translate(437px, 377px)')
    vi.advanceTimersByTime(1200) // the text was in long ago ("end" waited with its field): the ring goes a moment after the pointer got there
    expect(on(box())).toBe(false)
  })

  it('a press where the pointer already is: drawn at once, with the pointer\'s short dip', () => {
    send({ type: 'cursor', x: 50, y: 60 })
    send({ type: 'target', kind: 'click', box: [30, 50, 40, 20] })
    send({ type: 'cursor', x: 50, y: 60 }); send({ type: 'press', x: 50, y: 60 })
    expect(on(pressMark())).toBe(true)
    expect(cursor().hasAttribute('data-press')).toBe(true)
    vi.advanceTimersByTime(150)
    expect(cursor().hasAttribute('data-press')).toBe(false)
  })

  it('typing: the field stays marked while the text goes in (the pointer stays too), and goes after "end"', () => {
    send({ type: 'cursor', x: 210, y: 315 })
    send({ type: 'target', kind: 'type', box: [100, 300, 220, 30] })
    send({ type: 'cursor', x: 210, y: 315 }); send({ type: 'press', x: 210, y: 315 })
    expect(box().dataset.kind).toBe('type')
    vi.advanceTimersByTime(6000) // a long text: no mouse event for seconds
    expect(on(box())).toBe(true)
    expect(on(cursor())).toBe(true)
    send({ type: 'target', kind: 'end' })
    vi.advanceTimersByTime(800)
    expect(on(box())).toBe(true) // a moment after the text is in
    vi.advanceTimersByTime(300)
    expect(on(box())).toBe(false)
    vi.advanceTimersByTime(2100)
    expect(on(cursor())).toBe(false) // and then the pointer fades as before
  })

  it('a select (set by script, nothing pressed): the pointer is led to it and the ring stays until a moment after it got there', () => {
    send({ type: 'cursor', x: 40, y: 40 })
    send({ type: 'target', kind: 'select', box: [400, 300, 160, 28] })
    expect(on(box())).toBe(true)
    vi.advanceTimersByTime(200)
    vi.advanceTimersByTime(1000)
    expect(cursor().style.transform).toBe('translate(480px, 314px)')
    expect(on(box())).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(on(box())).toBe(false)
  })

  it('a box off the visible page is not drawn; a new target replaces the old ring at once', () => {
    send({ type: 'cursor', x: 40, y: 40 })
    send({ type: 'target', kind: 'click', box: [-500, -500, 40, 40] })
    expect(on(box())).toBe(false)
    send({ type: 'target', kind: 'click', box: [10, 10, 40, 40] })
    send({ type: 'target', kind: 'type', box: [100, 100, 200, 30] })
    expect(box().dataset.kind).toBe('type')
    expect(box().style.transform).toBe('translate(97px, 97px)')
  })

  it('Reduce Motion (Acira\'s own setting or the system\'s): the same marks, still (no fade, growth or dip)', () => {
    state({ reduced: true })
    send({ type: 'cursor', x: 50, y: 60 })
    send({ type: 'target', kind: 'click', box: [30, 50, 40, 20] })
    send({ type: 'cursor', x: 300, y: 300 }); send({ type: 'press', x: 300, y: 300 })
    expect($('marks').hasAttribute('data-still')).toBe(true)
    expect(on(pressMark())).toBe(true) // the pointer jumps under Reduce Motion: the press is drawn at once
    expect(cursor().hasAttribute('data-press')).toBe(false)
    state({ reduced: false })
    osReduce = true
    send({ type: 'target', kind: 'click', box: [30, 50, 40, 20] })
    expect($('marks').hasAttribute('data-still')).toBe(true)
  })

  it('leaving the working state (the person took over, the run ended) clears every mark at once', () => {
    send({ type: 'cursor', x: 50, y: 60 })
    send({ type: 'target', kind: 'type', box: [30, 50, 40, 20] })
    send({ type: 'press', x: 50, y: 60 })
    state({ mode: 'control' })
    expect(on(box())).toBe(false)
    expect(on(pressMark())).toBe(false)
    send({ type: 'target', kind: 'click', box: [30, 50, 40, 20] })
    expect(on(box())).toBe(false) // nothing is marked while the person has the tab
  })
})
