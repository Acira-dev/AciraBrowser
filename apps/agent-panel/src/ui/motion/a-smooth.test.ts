// SPDX-License-Identifier: AGPL-3.0-only
// SMOOTH-LIST rows 19, 29, 30 (13 Dec 2026), CSS level.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
const read = (f: string) => readFileSync(path.resolve(__dirname, '../..', f), 'utf8')
describe('SMOOTH-LIST owner A rows', () => {
  it('19: the starter hover plate is only for a real hover; focus-visible keeps its own ring', () => {
    const css = read('ui/look.css')
    expect(css).toMatch(/@media \(hover: hover\) \{ \.ap-starters:not\(\[data-plate\]\) \.ap-starter:hover \{ background/)
    expect(css).toMatch(/\.ap-starter:focus-visible \{ outline: 2px/)
  })
  it('29: an empty composer box ends a long placeholder in an ellipsis (typed text is untouched)', () => {
    expect(read('../../../src/features/agent-ui/parts.css')).toMatch(/\.au-field:placeholder-shown \{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/)
  })
  it('30: the fold chevron ends on the switches\' right edge (done in MOTION-A3, still in place)', () => {
    const css = read('settings/settings.css')
    expect(css).toMatch(/\.ap-fold-sum \{ padding-inline-end: 0; \}/)
    // RULED 14 Dec 2026 (D7, SMOOTH 30 re-measured on the real build: -6 overhung the switches by 12): the glyph's margin is now +6
    expect(css).toMatch(/\.st-fold-chevron \{ margin-inline-end: 6px;/)
  })
})
