// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P8 (audit): the third text strength was 4.39:1 on the dark panel and 4.20 on a plate (start labels, progress rows, result line, counts, sources). The ink tokens are checked from the sheet itself,
// (a page on the clear dark ground wears --sx-quiet instead, .9: tests/soft-ground.test.ts), against the panel surface and the plate (the ink at 6 % / 5 % over it), in both themes; and the letter on a profile's colour dot is the better of the panel's two inks.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { dotInk } from '../dotInk'

const here = path.dirname(fileURLToPath(import.meta.url))
const css = readFileSync(path.join(here, 'design.css'), 'utf8').replace(/\r\n/g, '\n')
const alpha = (block: string, name: string): number => Number(new RegExp(`--${name}:\\s*(?:var\\(--sx-quiet,\\s*)?rgb\\(var\\(--ink\\)\\s*/\\s*(\\.\\d+)\\)`).exec(block)?.[1])
type RGB = [number, number, number]
const lum = ([r, g, b]: RGB): number => { const f = (c: number): number => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
const ratio = (a: RGB, b: RGB): number => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map(i => a[i]! * t + b[i]! * (1 - t)) as RGB

const dark = { ink: [237, 237, 239] as RGB, surface: [30, 31, 34] as RGB, plate: 0.06 }
const light = { ink: [31, 31, 31] as RGB, surface: [255, 255, 255] as RGB, plate: 0.05 }
const base = /\.app :is\(\.ap-chat, \.ap-dock\) \{([^}]*)\}/.exec(css)![1]!
const lightRule = /\.app\[data-theme="light"\] :is\(\.ap-chat, \.ap-dock\) \{([^}]*)\}/.exec(css)![1]!

describe('the ink strengths read at 4.5:1 on the panel and on a plate', () => {
  for (const [name, theme, block] of [['dark', dark, base], ['light', light, `${base}\n${lightRule}`]] as const) {
    for (const token of ['text-2', 'text-3']) {
      it(`${name} ${token}`, () => {
        // the light rule overrides the base: the last declaration of the token wins
        const all = [...block.matchAll(new RegExp(`--${token}:\\s*(?:var\\(--sx-quiet,\\s*)?rgb\\(var\\(--ink\\)\\s*/\\s*(\\.\\d+)\\)`, 'g'))].map(m => Number(m[1]))
        const a = all[all.length - 1]!
        expect(a).toBeGreaterThan(0)
        const plate = mix(theme.ink, theme.surface, theme.plate)
        expect(ratio(mix(theme.ink, theme.surface, a), theme.surface), 'on the panel').toBeGreaterThanOrEqual(4.5)
        expect(ratio(mix(theme.ink, plate, a), plate), 'on a plate').toBeGreaterThanOrEqual(4.5)
      })
    }
  }
  it('the sheet defines them (the regexes found real values)', () => { expect(alpha(base, 'text-2')).toBeGreaterThan(0.6); expect(alpha(base, 'text-3')).toBeGreaterThanOrEqual(0.58) })
})

describe('the letter on a profile colour dot', () => {
  const rgbOf = (hex: string): RGB => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as RGB
  it('on the browser\'s own profile colours it is white at 4.5:1 or more (the dark theme\'s ink was 3.9:1 on the blue)', () => {
    const palette = [...readFileSync(path.resolve(here, '../../../../../src/runtime/profileColors.ts'), 'utf8').matchAll(/value:'(#[0-9a-f]{6})'/gi)].map(m => m[1]!)
    expect(palette.length).toBeGreaterThanOrEqual(8)
    for (const c of palette) { expect(dotInk(c), c).toBe('#ffffff'); expect(ratio(rgbOf('#ffffff'), rgbOf(c)), c).toBeGreaterThanOrEqual(4.5) }
  })
  it('on any other colour it is the better of the two inks', () => {
    for (const c of ['#3b6eea', '#b7791f', '#d93025', '#1e8e3e', '#e8710a', '#9dbdff', '#f9ab00', '#12a4af']) {
      const pick = ratio(rgbOf(dotInk(c)!), rgbOf(c)), other = ratio(rgbOf(dotInk(c) === '#ffffff' ? '#16181c' : '#ffffff'), rgbOf(c))
      expect(pick, c).toBeGreaterThanOrEqual(other)
    }
  })
  it('a colour that is not a plain hex (or none) keeps the theme ink', () => {
    expect(dotInk(undefined)).toBeUndefined()
    expect(dotInk('var(--ed-blue)')).toBeUndefined()
    expect(dotInk('rgb(10 20 30)')).toBeUndefined()
  })
  it('a short hex works', () => { expect(dotInk('#fff')).toBe('#16181c'); expect(dotInk('#000')).toBe('#ffffff') })
})
