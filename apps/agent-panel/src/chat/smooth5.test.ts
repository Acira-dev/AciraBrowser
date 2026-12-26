// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D5: the CSS rows of the design lead's SMOOTH-LIST owned by D.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
const css = readFileSync(join(__dirname, '../ui/motion/d-smooth.css'), 'utf8')
describe('SMOOTH-LIST (D rows, CSS)', () => {
  it('11: step rows rise 40 ms apart', () => { expect(css).toMatch(/\.ap-step:nth-child\(2\) \{ animation-delay: calc\(40ms/); expect(css).toMatch(/nth-child\(3\) \{ animation-delay: calc\(80ms/) })
  it('12: one fade for streamed words: bubble and paragraphs do not fade', () => { expect(css).toMatch(/\.ap-bubble--agent \{ animation: none; \}/); expect(css).toMatch(/data-streaming\] \.ap-md li \{ animation: none; \}/) })
  it('13/14: fades never pass 150 ms; the result comes with the answer', () => { expect(css).toMatch(/--d-fade-ms: min\(calc\(90ms \* var\(--motion-scale, 1\)\), 150ms\)/); expect(css).toMatch(/\.ap-result \{ animation: ap-d-fade var\(--d-fade-ms\)[^;]*calc\(40ms/) })
  it('15: reduced motion drops the chevron roll and the fades', () => { expect(css).toMatch(/prefers-reduced-motion: reduce\) \{[^}]*\.ap-step[^}]*\{ animation: none; \}/); expect(readFileSync(join(__dirname, '../ui/look.css'), 'utf8')).toMatch(/prefers-reduced-motion: reduce\)[^\n]*\.ap-log__chev/) })
})

describe('SMOOTH-LIST D8 (source rules)', () => {
  const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8')
  it('13/14: the source rules carry the short lengths; 41, 39, 23 are in their sheets', () => {
    const d = read('ui', 'premium', 'design.css')
    expect(d).toMatch(/\.ap-step \{ animation: ap-d-rise calc\(min\(150ms \* var\(--motion-scale, 1\), 180ms\)\)/)
    expect(d).toMatch(/\.ap-result \{ animation: ap-d-fade calc\(min\(120ms \* var\(--motion-scale, 1\), 120ms\)\) cubic-bezier\(\.2, 0, 0, 1\) both/)
    expect(d).toMatch(/\.ap-approval \.op-review-head > svg \{ display: none; \}/)
    // RULED 14 Dec 2026 (D9): the one-off selector never matched; the button uses the browser's red variant classes (pinned in schedules.test)
    expect(read('features', 'schedules', 'schedules.css')).not.toMatch(/acira-btn\./)
    expect(read('features', 'account', 'account.css')).toMatch(/\.ap-acc-code \.ap-acc-back \{ display: inline-flex; align-items: center; gap: 4px; flex-wrap: nowrap/)
  })
})
