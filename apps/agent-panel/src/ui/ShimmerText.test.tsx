// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ShimmerText (R101 UI-7): the product's one text shimmer. Words stay real text; every shimmer shares one phase; a shimmer is paused
// off screen and in a hidden page; new words ease in (never a cut); the sweep and the stylesheet agree on one cycle.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { SHIMMER_CYCLE_MS, ShimmerText } from './ShimmerText'

type Callback = (entries: Array<{ target: Element; isIntersecting: boolean }>) => void
let seen: Callback | undefined
const watched = new Set<Element>()

beforeAll(() => {
  // The module makes its observer on the first mount: install a recording one before that.
  ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    constructor(cb: Callback) { seen = cb }
    observe(el: Element) { watched.add(el) }
    unobserve(el: Element) { watched.delete(el) }
    disconnect() {}
    takeRecords() { return [] }
  }
})
afterEach(() => { vi.restoreAllMocks(); document.querySelector('.app')?.remove(); document.documentElement.removeAttribute('data-shimmer-paused') })

describe('ShimmerText', () => {
  it('is real text with the shimmer class, on the element asked for, merging the host class and passing attributes through', () => {
    render(<ShimmerText text="Reading the page" className="ap-live__text" title="why" data-x="1" />)
    const el = screen.getByText('Reading the page')
    expect(el.tagName).toBe('SPAN')
    expect(el).toHaveClass('ap-shimmer', 'ap-live__text')
    expect(el).toHaveAttribute('title', 'why')
    expect(el).toHaveAttribute('data-x', '1')
    render(<ShimmerText text="Block words" as="div" />)
    expect(screen.getByText('Block words').tagName).toBe('DIV')
  })

  it('starts every shimmer at the page clock\'s position in the cycle (one shared phase, a negative delay inside one cycle)', () => {
    vi.spyOn(performance, 'now').mockReturnValue(SHIMMER_CYCLE_MS * 7 + 1000)
    render(<><ShimmerText text="One" /><ShimmerText text="Two" /></>)
    for (const w of ['One', 'Two']) expect(parseFloat(screen.getByText(w).style.animationDelay)).toBe(-1000)
  })

  it('pauses while off screen and takes the shared phase up again when it comes back', () => {
    render(<ShimmerText text="Thinking" />)
    const el = screen.getByText('Thinking')
    expect(watched.has(el)).toBe(true)
    act(() => seen!([{ target: el, isIntersecting: false }]))
    expect(el).toHaveAttribute('data-paused')
    vi.spyOn(performance, 'now').mockReturnValue(SHIMMER_CYCLE_MS * 3 + 250)
    act(() => seen!([{ target: el, isIntersecting: true }]))
    expect(el).not.toHaveAttribute('data-paused')
    expect(parseFloat(el.style.animationDelay)).toBe(-250)
  })

  it('stops being watched when it unmounts', () => {
    const { unmount } = render(<ShimmerText text="Thinking" />)
    const el = screen.getByText('Thinking')
    unmount()
    expect(watched.has(el)).toBe(false)
  })

  it('pauses the whole page while it is hidden and re-syncs on the way back', () => {
    render(<ShimmerText text="Thinking" />)
    const el = screen.getByText('Thinking')
    const hidden = vi.spyOn(document, 'hidden', 'get')
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(document.documentElement).toHaveAttribute('data-shimmer-paused')
    hidden.mockReturnValue(false)
    vi.spyOn(performance, 'now').mockReturnValue(SHIMMER_CYCLE_MS * 2 + 600)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(document.documentElement).not.toHaveAttribute('data-shimmer-paused')
    expect(parseFloat(el.style.animationDelay)).toBe(-600)
  })

  it('brings the first words in by opacity and later words in from 40% (never a cut, never a blink), without restarting the sweep', () => {
    const animate = vi.spyOn(Element.prototype, 'animate')
    const { rerender } = render(<ShimmerText text="Thinking" />)
    const el = screen.getByText('Thinking')
    const delay = el.style.animationDelay
    expect(animate).toHaveBeenLastCalledWith({ opacity: [0, 1] }, expect.objectContaining({ duration: 280 }))
    rerender(<ShimmerText text="Reading example.com" />)
    expect(screen.getByText('Reading example.com')).toBe(el)
    expect(animate).toHaveBeenLastCalledWith({ opacity: [0.4, 1] }, expect.objectContaining({ duration: 200 }))
    expect(el.style.animationDelay).toBe(delay)
  })

  it('shortens the arrival to 120 ms when the browser\'s own reduced-motion setting is on', () => {
    const app = document.createElement('div')
    app.className = 'app'
    app.setAttribute('data-reduced-motion', 'true')
    document.body.append(app)
    const animate = vi.spyOn(Element.prototype, 'animate')
    render(<ShimmerText text="Thinking" />)
    expect(animate).toHaveBeenLastCalledWith({ opacity: [0, 1] }, expect.objectContaining({ duration: 120 }))
  })

  it('keeps the stylesheet and the component on one cycle, one still fallback per reduced-motion setting, and token inks only', () => {
    const css = readFileSync(path.resolve(__dirname, '../../../../src/ui/shimmer.css'), 'utf8')
    expect(css).toContain(`--ap-shimmer-cycle: ${SHIMMER_CYCLE_MS}ms;`)
    expect(css).toContain('--ap-shimmer-lo: var(--text-2);')
    expect(css).toContain('--ap-shimmer-hi: var(--text-1);')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.ap-shimmer \{ animation: none;/)
    expect(css).toMatch(/\.app\[data-reduced-motion="true"\] \.ap-shimmer \{ animation: none;/)
    expect(css).toMatch(/forced-colors: active/)
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
  })
})
