// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13: at the end of a task the answer changes sides of the work block; each marked part glides there (transform, 180 ms) instead of stepping in one frame.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flipMs, playFlip, snapshotFlip } from './flip'

afterEach(() => { document.body.innerHTML = '' })
const part = (root: HTMLElement, key: string, top: number) => {
  const el = document.createElement('div'); el.dataset.flip = key; root.appendChild(el)
  el.getBoundingClientRect = () => ({ top, bottom: top + 10, left: 0, right: 0, width: 0, height: 10, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
  return el
}
describe('flip', () => {
  it('a part that moved starts from where it stood and glides over 180 ms; one that did not move, or is new, is left alone', () => {
    const root = document.createElement('article'); document.body.appendChild(root)
    const a = part(root, 'run', 672), b = part(root, 'a0', 310)
    const before = snapshotFlip(root)
    expect([...before.entries()]).toEqual([['run', 672], ['a0', 310]])
    a.getBoundingClientRect = () => ({ top: 214 }) as DOMRect // the work block went up 458 px
    const calls: unknown[][] = []
    ;(a as unknown as { animate: unknown }).animate = (...args: unknown[]) => { calls.push(args) }
    ;(b as unknown as { animate: unknown }).animate = (...args: unknown[]) => { calls.push(args) }
    part(root, 'new', 900) // a part with no before: not moved
    expect(playFlip(root, before)).toBe(1)
    expect(calls).toHaveLength(1)
    expect((calls[0]![0] as { transform: string }[])[0]!.transform).toBe('translateY(458px)')
    expect((calls[0]![1] as { duration: number }).duration).toBe(flipMs(458)) // a long way takes longer (326 ms), a short one 180 ms
    expect(flipMs(458)).toBe(326)
    expect(flipMs(40)).toBe(180)
    expect(flipMs(2000)).toBe(360)
  })
  it('reduced motion: nothing glides', () => {
    const app = document.createElement('div'); app.className = 'app'; app.setAttribute('data-reduced-motion', 'true'); document.body.appendChild(app)
    const root = document.createElement('article'); app.appendChild(root)
    const a = part(root, 'run', 672)
    const before = snapshotFlip(root)
    a.getBoundingClientRect = () => ({ top: 214 }) as DOMRect
    const animate = vi.fn(); (a as unknown as { animate: unknown }).animate = animate
    expect(playFlip(root, before)).toBe(0)
    expect(animate).not.toHaveBeenCalled()
  })
  it('a browser without Web Animations: at once, no error', () => {
    const root = document.createElement('article'); document.body.appendChild(root)
    const a = part(root, 'run', 672)
    const before = snapshotFlip(root)
    a.getBoundingClientRect = () => ({ top: 214 }) as DOMRect
    ;(a as unknown as { animate: unknown }).animate = undefined
    expect(playFlip(root, before)).toBe(0)
  })
})
