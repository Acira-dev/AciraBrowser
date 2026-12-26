// SPDX-License-Identifier: AGPL-3.0-only
// The head (the design of 21 Dec 2026): the sign stands on the text edge, and the last glyph, in its 34 px button, ends the same distance from the other side.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const look = readFileSync(path.resolve(__dirname, 'look.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

describe('the head: both ends stand on the same edge', () => {
  it('20 before the sign; 12 after a 34 px button whose 18 to 20 px glyph keeps 7 or 8 inside it', () => {
    expect(look).toMatch(/\.ap-header \{ height: 58px;[^}]*padding: 0 12px 0 20px;/)
    expect(look).toMatch(/\.ap-header :is\(\.ap-icon-btn, \.au-ib\) \{ width: 28px; height: 28px;/) // 22 Dec 2026, ONE SCALE (the founder: the agent must read as one with the browser): the toolbar's 28 px button with its 16 px glyph
    expect(look).toMatch(/\.ap-header__nav \{ gap: 0; margin: 0; \}/)
  })
  it('right to left it is the mirror image', () => {
    expect(look).toMatch(/\[dir='rtl'\][^{]*\.ap-header \{ padding: 0 20px 0 12px; \}/)
  })
})
