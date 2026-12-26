// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The lists of the agent's Settings (24 Dec, "any type of input"): a list grows from the edge that touches its box and leaves the way it came, at the speed of the browser's Settings, still when motion is off.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { installPickSide, pickSide } from './pickSide'

afterEach(() => { document.body.replaceChildren() })
const css = readFileSync('src/settings/settings.css', 'utf8')

describe('which way a list opens', () => {
  it('below, unless it does not fit there and there is more room above', () => {
    expect(pickSide({ top: 40, bottom: 72 }, 800, 8)).toBe('down')
    expect(pickSide({ top: 700, bottom: 732 }, 800, 8)).toBe('up')
    expect(pickSide({ top: 700, bottom: 732 }, 800, 1)).toBe('down') // one row fits
    expect(pickSide({ top: 100, bottom: 132 }, 300, 40)).toBe('down') // fits nowhere: the side with more room
    expect(pickSide({ top: 600, bottom: 632 }, 900, 100)).toBe('up') // a long list counts as its 288, not as a hundred rows
  })
  it('is said on the box in the moment before it opens, by a press and by a key', () => {
    const stop = installPickSide()
    document.body.innerHTML = '<select><option>a</option><option>b</option></select>'
    const s = document.querySelector('select')!
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 600, configurable: true })
    s.getBoundingClientRect = () => ({ top: 560, bottom: 592 }) as DOMRect
    s.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(s.dataset.pick).toBe('up')
    s.getBoundingClientRect = () => ({ top: 20, bottom: 52 }) as DOMRect
    s.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    expect(s.dataset.pick).toBe('down')
    stop()
  })
})

describe('the stylesheet', () => {
  it('starts the list at its box, keeps it on screen while it leaves, on the menus\' springs, and stands still when motion is off', () => {
    expect(css).toMatch(/@starting-style \{[^@]*select:open::picker\(select\) \{ transform: translateY\(-4px\) scale\(\.96\); \}[^@]*\[data-pick='up'\]:open::picker\(select\) \{ transform: translateY\(4px\) scale\(\.96\); \}/)
    expect(css).toMatch(/--pick-out: var\(--d-shrink-ms/)
    expect(css).toMatch(/--pick-in: var\(--d-grow-ms/)
    expect(css.match(/display var\(--pick-(in|out)\) allow-discrete, overlay var\(--pick-(in|out)\) allow-discrete/g)).toHaveLength(2)
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{[^}]*::picker\(select\)[^}]*transition: none/)
    expect(css).toMatch(/data-reduced-motion='true'\][^{}]*::picker\(select\) \{ transition: none; \}/)
  })
})
