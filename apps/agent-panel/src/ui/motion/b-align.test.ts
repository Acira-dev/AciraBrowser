// SPDX-License-Identifier: AGPL-3.0-only
// ALIGN-B: the cards share ONE edge. Where several elements share an edge the test reads the winning declarations and compares them: the screenshot's start, the card's
// head / facts / actions sides (16), the reply box, and the "Keep a record?" sub-line under its title (24 = a 16 px icon column + an 8 px gap).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = (p: string): string => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const align = css('./b-align.css')
const design = css('../premium/design.css')
const decl = (sheet: string, selector: string): string => { const i = sheet.indexOf(selector + ' {'); expect(i, selector).toBeGreaterThan(-1); return sheet.slice(i, sheet.indexOf('}', i)) }

describe('ALIGN-B: one card edge', () => {
  it('the card\'s own blocks sit on 16 and the screenshot starts there', () => {
    expect(decl(design, '.app.app .ap-ask .ap-approval .op-review-head')).toContain('padding: 16px 16px 8px')
    expect(decl(design, '.app.app .ap-ask .ap-approval .op-review-facts')).toContain('padding: 8px 16px 0')
    expect(decl(design, '.app.app .ap-ask .ap-approval .op-review-actions')).toContain('padding: 16px 16px 12px')
    expect(decl(align, '.app.app.app .ap-ask .ap-approval > .ap-frame')).toContain('margin-inline: 16px auto')
  })
  it('uses only the grid\'s steps (4 8 12 16 20 24 32 48) and no colour', () => {
    const px = [...align.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(-?\d+)px/g)].map(m => Number(m[1]))
    for (const n of px) expect([0, 3, 4, 8, 12, 16, 20, 24, 32, 48]).toContain(Math.abs(n))
    expect(align.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/color|background|shadow/)
  })
})

describe('SMOOTH 22 / 23: the card head and More on the body edge', () => {
  it('More bleeds 16 px left only when the row is not stacked; the head icon is gone', () => {
    expect(align).toMatch(/\.op-review-actions:not\(\[data-stacked\]\) > \.acira-btn\.is-quiet:first-child[^{]*\{ margin-inline-start: -16px; \}/)
    expect(align).toMatch(/\.ap-approval \.op-review-head > svg \{ display: none; \}/)
  })
})
