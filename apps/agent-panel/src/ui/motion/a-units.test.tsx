// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ROUND 3 F-A1 (13 Dec 2026): springEasing() already returns MILLISECONDS; a second `* 1000` once made a 258 ms spring run 258 s. Every motion of rows 1-4, 16, 21 (and A3's) must hand `element.animate`
// / the CSS variables a duration inside a sane window. Real springs (the browser's tables), not mocks.
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { animateSize, springNow } from './a-motion'
import { RollText } from './a-RollText'

const allowed = vi.hoisted(() => ({ on: true, scale: 1 }))
vi.mock('../usePresence', async (orig) => ({ ...(await orig<typeof import('../usePresence')>()), motionAllowed: () => allowed.on, motionScale: () => allowed.scale }))

const seen: Array<{ what: string; ms: number }> = []
beforeEach(() => {
  seen.length = 0
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, kf: unknown, opts: { duration: number }) { seen.push({ what: JSON.stringify(kf).slice(0, 40), ms: opts.duration }); return { cancel() { /* none */ }, finish() { /* none */ }, addEventListener() { /* none */ }, onfinish: null, oncancel: null, playState: 'running', finished: Promise.resolve() } as unknown as Animation }
})
afterEach(() => { allowed.on = true; allowed.scale = 1; delete (Element.prototype as unknown as { animate?: unknown }).animate })

const speeds: Array<[string, number]> = [['fast', .6], ['premium', 1.7]]
describe('every motion hands a sane duration (ms) to the browser', () => {
  for (const [name, scale] of speeds) {
    it(`${name}: press spring-back 150-350, composer growth 120-500 (premium is the browser slowest speed), roll under 400, springNow tokens 100-700`, () => {
      allowed.scale = scale
      const up = springNow('press.up')!.ms
      expect(up).toBeGreaterThanOrEqual(150); expect(up).toBeLessThanOrEqual(350)
      const el = document.createElement('div')
      animateSize(el, 'height', 40, 90)
      expect(seen).toHaveLength(1)
      for (const s of seen) { expect(s.ms, s.what).toBeGreaterThanOrEqual(120); expect(s.ms, s.what).toBeLessThanOrEqual(500) }
      for (const id of ['press.up', 'panel.expand', 'reorder.move', 'seamless.reveal'] as const) { const sp = springNow(id)!; expect(sp.ms, id).toBeGreaterThanOrEqual(100); expect(sp.ms, id).toBeLessThanOrEqual(700) }
    })
    it(`${name}: the live line's roll runs under 400 ms`, () => {
      allowed.scale = scale
      const { rerender } = render(<RollText text="Reading the page" />)
      seen.length = 0
      rerender(<RollText text="Clicking Next" />)
      expect(seen.length).toBeGreaterThan(0)
      for (const s of seen) { expect(s.ms).toBeGreaterThan(0); expect(s.ms).toBeLessThan(400) }
    })
  }
  it('the CSS durations of rows 4, 16 and 21 are in ms and small (stagger, tick, toggle spring, empty-note fade)', () => {
    const css = readFileSync(path.resolve(__dirname, 'a-motion.css'), 'utf8')
    const ms = [...css.matchAll(/(\d+(?:\.\d+)?)(m?s)\b(?=[ ,;)*])/g)].map(m => (m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]))).filter(n => n > 0)
    expect(ms.length).toBeGreaterThan(5)
    for (const n of ms) { expect(n).toBeLessThanOrEqual(600) }
  })
})

describe('SMOOTH-LIST row 6: the composer grows without a scrollbar flash, on the shorter spring', () => {
  it('marks the box growing for the duration and hands the animation about 313 ms at premium (was 438) (reorder.move)', () => {
    allowed.on = true; allowed.scale = 1.7
    const el = document.createElement('textarea')
    const a = animateSize(el, 'height', 40, 90, 'reorder.move')
    expect(a).not.toBeNull()
    expect(el.hasAttribute('data-growing')).toBe(true)
    expect(seen.at(-1)!.ms).toBeLessThanOrEqual(320)
  })
})
