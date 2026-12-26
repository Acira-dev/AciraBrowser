// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 part B: the four surfaces' sheet (dsnb8b.css). jsdom has no layout or animation, so the rules are pinned in the sheet: every motion in it is gated by prefers-reduced-motion AND the browser's
// own "Reduce motion" setting, it uses no gradient and no new colour, and the sheet is loaded by the panel (and by the dev gallery).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string): string => readFileSync(resolve(process.cwd(), 'src', f), 'utf8').replace(/\r\n/g, '\n')
const sheet = read('ui/premium/dsnb8b.css')
const noComments = sheet.replace(/\/\*[\s\S]*?\*\//g, '')

/** The text of every `@media (prefers-reduced-motion: no-preference) { ... }` block (one nesting level of braces inside). */
function motionBlocks(css: string): string[] {
  const out: string[] = []
  const re = /@media \(prefers-reduced-motion: no-preference\) \{/g
  for (let m = re.exec(css); m; m = re.exec(css)) {
    let depth = 1; let i = m.index + m[0].length
    const start = i
    while (i < css.length && depth > 0) { const ch = css[i++]; if (ch === '{') depth++; else if (ch === '}') depth-- }
    out.push(css.slice(start, i - 1))
  }
  return out
}

describe('DSNB8 B: the sheet', () => {
  it('is loaded by the panel and by the dev gallery, after dsnb8.css', () => {
    for (const f of ['main.tsx', 'dev/allCss.ts']) {
      const s = read(f)
      expect(s, f).toMatch(/dsnb8b\.css/)
      expect(s.indexOf('dsnb8.css'), f).toBeLessThan(s.indexOf('dsnb8b.css'))
    }
  })
  it('every animation sits inside prefers-reduced-motion: no-preference and names the browser\'s Reduce motion off switch', () => {
    const blocks = motionBlocks(noComments)
    expect(blocks.length).toBeGreaterThan(0)
    let rest = noComments
    for (const b of blocks) rest = rest.replace(b, '')
    // outside the gated blocks: keyframes only (their bodies hold `from` / `to` / percentages, never an `animation`)
    expect(rest.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')).not.toMatch(/animation/)
    for (const b of blocks) {
      for (const rule of b.split('}').map(r => r.trim()).filter(r => /animation/.test(r))) expect(rule, rule).toContain(':not([data-reduced-motion="true"])')
    }
  })
  it('has no gradient, no hex or rgb colour of its own (ink strengths `rgb(var(--ink) / n)` and the panel\'s tokens only)', () => {
    expect(noComments).not.toMatch(/gradient/i)
    expect(noComments).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(noComments).not.toMatch(/\brgba?\((?!var\(--ink\) \/ )/i)
  })
})


describe('DSNB8 B2: the approval card (Bencho permission-ask)', () => {
  it('the facts sit in one quiet slab (the amount/button list and the form list join, an empty list leaves no band)', () => {
    expect(sheet).toMatch(/\.ap-approval__order, \.ap-approval__rows\)\.op-review-facts \{ margin: 12px 16px 0; padding: 8px 12px; background: rgb\(var\(--ink\) \/ \.045\); border-radius: 8px; \}/)
    expect(sheet).toMatch(/\.ap-approval__order\.op-review-facts:not\(:has\(> \.ap-fact:not\(\[data-emphasis\]\):not\(\[data-same\]\)\)\) \{ margin: 0; padding: 0; background: none; \}/)
    expect(sheet).toMatch(/\.ap-approval__rows\.op-review-facts:not\(:has\(> \.ap-fact\)\) \{ margin: 0; padding: 0; background: none; \}/)
  })
  it('the parts of the question arrive one after another and the buttons last; the buttons themselves are not restyled here', () => {
    expect(sheet).toMatch(/\.ap-ask > \.ap-approval > \.op-review-actions \{ animation-delay: calc\(260ms/)
    // RULED 16 Dec 2026 (DSNB12, founder: "shit flies upward"): the parts arrive by opacity and blur only (no rise), so a row pressed while they come in stays under the pointer
    expect(sheet).toMatch(/@keyframes ap-ap-in \{ from \{ opacity: 0; filter: blur\(2px\); \} \}/)
    expect(sheet).not.toMatch(/@keyframes ap-ap-in[^}]*translate/)
    expect(sheet).not.toMatch(/\.acira-btn|\.is-dark|\.ap-btn--primary/)
  })
})

describe('DSNB8 B4: the final answer (Bencho price-flow / load-cards)', () => {
  it('a figure column is right-aligned, a touch heavier and narrower; its header follows', () => {
    expect(sheet).toMatch(/\.ap-table :is\(th, td\)\[data-num\] \{ text-align: end; min-width: 6em; \}/)
    expect(sheet).toMatch(/\.ap-table th\[data-num\] \.ap-table__sort \{ justify-content: flex-end; \}/)
    expect(sheet).toMatch(/\.ap-table td\[data-num\] \{ font-weight: 500; \}/)
  })
  it('the rows develop one after another with opacity only (an answer\'s words never blur while they stream)', () => {
    expect(sheet).toMatch(/@keyframes ap-ans-row \{ from \{ opacity: 0; \} \}/)
    expect(sheet).not.toMatch(/ap-ans-row[^}]*(blur|translate)/)
  })
})
