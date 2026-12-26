// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D row 7: the springs are the browser's menu tokens at the browser's speed; Off is no motion; the stylesheet wins over ap-pop-in and is off for reduced motion.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { motionTokens, springFor } from '@browser/ui/motionTokens'
import { applyMenuSprings, menuSprings, speedOf } from './d-menu'
import { originCss, originX, placePopover } from '../Popover'

const css = readFileSync(join(__dirname, 'd-menu.css'), 'utf8')

describe('MOTION-D row 7: menus open out of the button', () => {
  it('uses the browser\'s own menu.grow / menu.shrink at the browser\'s speed (Premium slower than Fast, Off none)', () => {
    const fast = menuSprings(.6), premium = menuSprings(1.7), off = menuSprings(0)
    expect(motionTokens['menu.grow'][1]).toBe(.17)
    expect(fast.grow.ms).toBeGreaterThan(0)
    expect(premium.grow.ms).toBeGreaterThan(fast.grow.ms)
    expect(fast.shrink.ms).toBeLessThan(fast.grow.ms)
    expect(off.grow.ms).toBe(0)
    expect(off.shrink.ms).toBe(0)
    expect(springFor('menu.grow', speedOf(0))).toBeNull()
    expect(fast.grow.ease).toMatch(/^linear\(/)
  })
  it('writes the variables on the root', () => {
    const vars = new Map<string, string>()
    const el = { style: { setProperty: (k: string, v: string) => void vars.set(k, v), getPropertyValue: (k: string) => vars.get(k) ?? '' } } as unknown as HTMLElement
    applyMenuSprings(.6, el)
    expect(el.style.getPropertyValue('--d-grow-ms')).toMatch(/^\d+ms$/)
    expect(el.style.getPropertyValue('--d-shrink-ease')).toMatch(/^linear\(/)
    applyMenuSprings(0, el)
    expect(el.style.getPropertyValue('--d-grow-ms')).toBe('0ms')
  })
  it('the origin is the trigger centre inside the menu, the corner when it cannot be measured', () => {
    const pl = placePopover({ left: 100, top: 10, right: 140, bottom: 30 }, { w: 200, h: 100 }, { w: 800, h: 600 }, 'bottom', 'start')
    const trig = { getBoundingClientRect: () => ({ left: 100, width: 40 }) } as unknown as HTMLElement
    expect(originX(pl, trig)).toBe(`${120 - pl.left}px`)
    expect(originX({ ...pl, align: 'end' }, undefined)).toBe('100%')
    expect(originX({ ...pl, align: 'start' }, null)).toBe('0')
  })
  it('a shifted or flipped menu never starts beyond its own edge, and a flipped one grows from the side it really opened on', () => {
    expect(originCss('300px')).toBe('min(300px, 100%)')
    expect(originCss('100%')).toBe('100%')
    expect(originCss('0')).toBe('0')
    // a trigger low in the pane: the menu flips upward, the placement says so, the origin is its bottom edge
    const flipped = placePopover({ left: 10, top: 560, right: 50, bottom: 580 }, { w: 200, h: 300 }, { w: 400, h: 600 }, 'bottom', 'start')
    expect(flipped.side).toBe('top')
    // a trigger at the right edge: the menu shifts left, and the origin (trigger centre in the menu's box) lies inside the menu width
    const shifted = placePopover({ left: 380, top: 10, right: 396, bottom: 30 }, { w: 200, h: 100 }, { w: 400, h: 600 }, 'bottom', 'start')
    const trig = { getBoundingClientRect: () => ({ left: 380, width: 16 }) } as unknown as HTMLElement
    const x = Number.parseInt(originX(shifted, trig), 10)
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x).toBeLessThanOrEqual(200)
  })
  it('the stylesheet overrides ap-pop-in with the spring, shrinks on close and is off for reduced motion', () => {
    expect(css).toMatch(/#root \.ap-pop[\s\S]*animation: d-menu-in var\(--d-grow-ms/)
    // review A8 (24 Dec): the right-click menu shares the close; L6: its rows leave with the plate (no separate rows-out)
    expect(css).toMatch(/:is\(\.ap-pop, \.ap-ctxmenu\)\[data-closing\] \{ animation: d-menu-out var\(--d-shrink-ms/)
    // SMOOTH 1: the surface is opaque from the first frame: the keyframes move it, they never fade it
    expect(/@keyframes d-menu-in \{[^}]*\}[^}]*\}/.exec(css)?.[0]).not.toMatch(/opacity/)
    // RULED 14 Dec 2026 (D7, SMOOTH 2): the exit stays opaque for its first part and ENDS at opacity 0 (it was removed fully opaque and popped off)
    expect(/@keyframes d-menu-out \{[^}]*\}[^}]*\}/.exec(css)?.[0]).toMatch(/100% \{ opacity: 0;/)
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation: none/)
    expect(css).toMatch(/data-reduced-motion="true"[\s\S]*animation: none/)
    expect(css).toMatch(/scale\(\.96\)/)
    expect(css).not.toMatch(/gradient/)
  })
})
