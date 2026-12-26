// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D2 rows 14 and 20: a history row grows in place with its title travelling (FLIP) only where motion plays; the "needs you" banner's rows stagger 40 ms apart, at most 6 steps.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyBannerSprings, bannerDelay, springOf, useRowGrow } from '../ui/motion/d-row'

const realAnimate = (HTMLElement.prototype as { animate?: unknown }).animate
afterEach(() => { cleanup(); vi.restoreAllMocks(); if (realAnimate === undefined) delete (HTMLElement.prototype as { animate?: unknown }).animate; else (HTMLElement.prototype as { animate?: unknown }).animate = realAnimate })
const css = readFileSync(join(__dirname, '../ui/motion/d-row.css'), 'utf8')

function Row({ allowed }: { allowed: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useRowGrow(ref, String(open), () => allowed)
  return <div ref={ref} className="ap-chatrow"><span className="ap-chatrow__title">title</span>{open && <span>snippet</span>}<button onClick={() => setOpen(o => !o)}>toggle</button></div>
}

function rig(heights: number[], tops: number[]) {
  let h = 0, t = 0
  const calls: Array<{ el: string; frames: Keyframe[]; opts: KeyframeAnimationOptions }> = []
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const isRow = this.classList.contains('ap-chatrow')
    return { height: isRow ? heights[Math.min(h, heights.length - 1)]! : 0, top: isRow ? 0 : tops[Math.min(t, tops.length - 1)]!, left: 0, right: 0, bottom: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
  ;(HTMLElement.prototype as { animate?: unknown }).animate = function (this: HTMLElement, frames: Keyframe[], opts: KeyframeAnimationOptions) { calls.push({ el: this.className, frames, opts }); return { addEventListener: () => undefined, finished: Promise.resolve(), cancel: () => undefined } }
  return { calls, next: () => { h++; t++ } }
}

describe('MOTION-D2 row 14: the row grows in place, the title travels', () => {
  it('animates the row height and the title (FLIP) when its details open, with the browser\'s springs', () => {
    const r = rig([32, 56], [10, 14])
    const { getByText } = render(<Row allowed />)
    r.next()
    act(() => { fireEvent.click(getByText('toggle')) })
    expect(getByText('snippet')).toBeTruthy() // the end state is already there
    const row = r.calls.find(c => c.el === 'ap-chatrow')!
    expect(row.frames).toEqual([{ height: '32px' }, { height: '56px' }])
    expect(row.opts.duration).toBeGreaterThan(0)
    expect(String(row.opts.easing)).toMatch(/^linear\(/)
    const title = r.calls.find(c => c.el === 'ap-chatrow__title')!
    expect(title.frames).toEqual([{ transform: 'translateY(-4px)' }, { transform: 'translateY(0)' }])
  })
  it('plays nothing without motion, and nothing on the first render or when nothing changed', () => {
    const r = rig([32, 56], [10, 14])
    const { getByText } = render(<Row allowed={false} />)
    r.next()
    act(() => { fireEvent.click(getByText('toggle')) })
    expect(r.calls).toHaveLength(0)
    cleanup()
    const r2 = rig([32, 32], [10, 10])
    const v = render(<Row allowed />)
    expect(r2.calls).toHaveLength(0)
    act(() => { fireEvent.click(v.getByText('toggle')) })
    expect(r2.calls).toHaveLength(0) // content changed but the size did not
  })
  it('Off (scale 0) gives no motion', () => {
    expect(springOf('panel.expand', 0).ms).toBe(0)
    expect(springOf('panel.expand', 1.7).ms).toBeGreaterThan(springOf('panel.expand', .6).ms)
  })
})

describe('MOTION-D2 row 20: the banner opens row by row', () => {
  it('40 ms apart, capped at 6 steps', () => {
    expect([0, 1, 2, 3].map(bannerDelay)).toEqual([0, 40, 80, 120])
    expect(bannerDelay(5)).toBe(200)
    expect(bannerDelay(6)).toBe(200)
    expect(bannerDelay(40)).toBe(200)
    expect(bannerDelay(-1)).toBe(0)
  })
  it('writes the island.expand spring on the root; Off is zero', () => {
    const vars = new Map<string, string>()
    const el = { style: { setProperty: (k: string, v: string) => void vars.set(k, v) } } as unknown as HTMLElement
    applyBannerSprings(.6, el)
    expect(vars.get('--d-island-ms')).toMatch(/^\d+ms$/)
    expect(vars.get('--d-island-ease')).toMatch(/^linear\(/)
    applyBannerSprings(0, el)
    expect(vars.get('--d-island-ms')).toBe('0ms')
  })
  it('the stylesheet lifts the banner, staggers rows by --d-i x 40 ms, never bounces opacity, and is off for reduced motion', () => {
    expect(css).toMatch(/\.ap-needs\[data-enter\] \{ animation: d-needs-lift/)
    expect(css).toMatch(/animation-delay: calc\(var\(--d-i, 0\) \* 40ms\)/)
    expect(css).toMatch(/d-needs-fade[^;]*ease-out/)
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation: none/)
    expect(css).toMatch(/data-reduced-motion="true"[\s\S]*animation: none/)
    expect(css).not.toMatch(/gradient/)
  })
})
