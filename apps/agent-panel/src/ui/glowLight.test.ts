// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The soft light round a page the agent works on (desktop/agent/glow/light.html + src/agentGlow/lightPage.ts), loaded as its two strip windows load it and driven by the messages main sends.
// Founder, 28 Dec 2026: "i thought we had the glowing effect when controlled": the strips were made, placed and told the state, and drew nothing; every test looked at the markup or at main,
// none at whether the light is LIT (one even held it off). These ask that: seen and painted while the agent works, gone on Take over, Stop and the end, and no frame when nothing should move.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Message = Record<string, unknown>
const file = (...p: string[]) => readFileSync(path.resolve(__dirname, '../../../..', ...p), 'utf8')
const html = file('desktop/agent/glow/light.html')
const style = (page: string) => /<style>([\s\S]*?)<\/style>/.exec(page)![1]
let send: (m: Message) => void = () => undefined
let paints = 0, brightest = 0
const light = () => document.getElementById('g')!
/** What the person sees of the strip: its own opacity from the page's stylesheet (0 = nothing at all). */
const seen = () => Number(getComputedStyle(light()).opacity)
const state = (extra: Message = {}) => send({ type: 'state', mode: 'working', intensity: 'full', site: '#ff4500', accent: '#3b6eea', theme: 'light', light: true, reduced: false, still: false, hole: null, ...extra })
/** Frames painted in the next `ms`. */
const frames = (ms: number) => { const from = paints; vi.advanceTimersByTime(ms); return paints - from }

/** jsdom has no canvas: one that keeps what was painted (how many frames, how opaque the strongest pixel of the band is). */
const fakeCanvas = () => ({
  fillStyle: '', clearRect() {}, fillRect() {}, getImageData: () => ({ data: [255, 69, 0, 255] }),
  createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData(img: { height: number; data: Uint8ClampedArray }) { if (img.height < 2) return; paints++; brightest = 0; for (let i = 3; i < img.data.length; i += 4) brightest = Math.max(brightest, img.data[i]) },
})

async function open(side: 'top' | 'bottom') {
  vi.resetModules()
  document.head.innerHTML = `<style>${style(html)}</style>`
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1].replace(/<script[\s\S]*?<\/script>/g, '')
  location.hash = side
  await import('@browser/agentGlow/lightPage')
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] })
  paints = 0; brightest = 0
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never
  HTMLCanvasElement.prototype.getContext = fakeCanvas as never
  ;(globalThis as { CSS?: unknown }).CSS = { ...(globalThis.CSS ?? {}), supports: () => true } // jsdom has none
  ;(window as unknown as { aciraGlow: unknown }).aciraGlow = { on: (h: (m: Message) => void) => { send = h }, ready() {} }
})
afterEach(() => { vi.useRealTimers() })

describe('the light round a page the agent works on', () => {
  for (const side of ['top', 'bottom'] as const) for (const theme of ['light', 'dark']) for (const page of ['white', 'dark']) {
    it(`${side} strip, Acira in ${theme}, a ${page} website: seen and painted while the agent works`, async () => {
      await open(side)
      expect(seen()).toBe(0)
      state({ theme, light: page === 'white' })
      expect(seen()).toBeGreaterThan(.9)
      expect(frames(1000)).toBeGreaterThan(10)
      expect(brightest).toBeGreaterThan(60)
    })
  }

  it('a question to the person ("Waiting for you") keeps the light', async () => {
    await open('bottom'); state(); state({ mode: 'needs' })
    expect(seen()).toBeGreaterThan(.9)
    expect(frames(1000)).toBeGreaterThan(10)
  })

  it('Take over, Stop and the end of the task all clear it, and nothing is painted after; the agent back at work lights it again', async () => {
    await open('bottom')
    for (const mode of ['control', 'stopped', 'done', 'off']) {
      state(); vi.advanceTimersByTime(1500)
      expect(seen(), 'lit before ' + mode).toBeGreaterThan(.9)
      state({ mode })
      expect(seen(), mode).toBe(0)
      vi.advanceTimersByTime(100) // a frame already asked for may still come
      expect(frames(3000), 'frames after ' + mode).toBe(0)
    }
  })

  it('Behaviour > Glow: off draws none, subtle is the same light, fainter', async () => {
    await open('bottom'); state({ intensity: 'off' })
    expect(seen()).toBe(0); expect(frames(1000)).toBe(0)
    state({ intensity: 'subtle' }); vi.advanceTimersByTime(100)
    expect(seen()).toBeGreaterThan(.9)
    const band = Number(document.getElementById('band')!.style.opacity)
    expect(band).toBeGreaterThan(0); expect(band).toBeLessThan(.5)
  })

  for (const hz of [60, 120]) it(`never more than 20 pictures a second, on a ${hz} Hz display`, async () => {
    const frame = 1000 / hz, late = 5, raf = window.requestAnimationFrame // a real display hands a frame over a few ms after the time it is stamped with
    window.requestAnimationFrame = (cb => { const now = performance.now(), stamp = (Math.floor((now - late) / frame + 1e-6) + 1) * frame; return window.setTimeout(() => cb(stamp), stamp + late - now) }) as typeof raf
    try {
      await open('bottom'); state(); vi.advanceTimersByTime(1000)
      const n = frames(10_000)
      expect(n).toBeLessThanOrEqual(202); expect(n).toBeGreaterThan(180)
    } finally { window.requestAnimationFrame = raf }
  })

  for (const [name, still] of [['a window that is not active', { still: true }], ['Reduce motion', { reduced: true }]] as const) {
    it(`${name}: the light is there and holds still`, async () => {
      await open('bottom'); state(still)
      expect(seen()).toBeGreaterThan(.9)
      expect(frames(1000)).toBe(1); expect(brightest).toBeGreaterThan(60)
      expect(frames(5000)).toBe(0)
    })
  }

  it('the window becomes active again: the light goes on from where it held; a hidden strip rests, and is painted again when it is back', async () => {
    await open('bottom'); state(); vi.advanceTimersByTime(1000)
    state({ still: true }); vi.advanceTimersByTime(200); expect(frames(2000)).toBe(0)
    state(); expect(frames(1000)).toBeGreaterThan(10)
    send({ type: 'pause' }); vi.advanceTimersByTime(200); expect(frames(2000)).toBe(0)
    send({ type: 'reveal' }); expect(frames(1000)).toBeGreaterThan(10)
  })
})

describe('the light and the thin line round the page are one thing', () => {
  const rule = (css: string, sel: string) => new RegExp(sel.replace(/[.[\]#]/g, '\\$&') + '\\{([^}]*)\\}').exec(css)?.[1] ?? ''
  const glow = style(file('desktop/agent/glow/glow.html')), strip = style(html)
  const motion = (body: string) => ({ ms: Number(/(\d+)ms/.exec(body)?.[1]), curve: /cubic-bezier\(([^)]*)\)/.exec(body)?.[1].split(',').map(Number) })

  it('they arrive together, and leaving is the arrival played back', () => {
    for (const [css, sel] of [[strip, '.g'], [glow, '#line']] as const) {
      const out = motion(rule(css, sel)), into = motion(rule(css, sel + '[data-on]'))
      expect(out.ms).toBe(600)
      const [x1, y1, x2, y2] = into.curve!
      expect(out.curve!.map(v => +v.toFixed(3))).toEqual([1 - x2, 1 - y2, 1 - x1, 1 - y1].map(v => +v.toFixed(3)))
    }
    expect(rule(strip, '.g[data-on]').match(/cubic-bezier\([^)]*\)/)![0]).toBe(rule(glow, '#line[data-on]').match(/cubic-bezier\([^)]*\)/)![0])
  })

  it('main keeps the windows until the light has left, on Stop as at the end', () => {
    const [, done, stopped] = /FADE_MS=\{done:(\d+),stopped:(\d+)\}/.exec(file('desktop/agent/glow-window.cjs'))!
    expect(Number(done)).toBeGreaterThanOrEqual(660); expect(Number(stopped)).toBeGreaterThanOrEqual(660)
  })
})
