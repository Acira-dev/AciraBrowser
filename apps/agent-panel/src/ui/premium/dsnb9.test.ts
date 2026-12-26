// SPDX-License-Identifier: AGPL-3.0-only
// DSNB9: the running view as ONE block (dsnb9.css). jsdom has no layout, so the rules that make it one block are pinned in the sheet: the box sits on the chat column's own edges, there is ONE fading line in it,
// every motion is for a person who has not asked for less, no gradient / colour of its own, a helper's step keeps its words (the row's direction), and the "Keep a record" offer is one slim line in a narrow panel.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string): string => readFileSync(resolve(process.cwd(), 'src', f), 'utf8').replace(/\r\n/g, '\n')
const sheet = read('ui/premium/dsnb9.css')
const noComments = sheet.replace(/\/\*[\s\S]*?\*\//g, '')

/** The text of every `@media (...) { ... }` block whose query starts with `query` (one nesting level of braces inside). */
function blocks(css: string, query: string): string[] {
  const out: string[] = []
  const re = new RegExp(`@media \\(${query.replace(/[()]/g, '\\$&')}[^{]*\\{`, 'g')
  for (let m = re.exec(css); m; m = re.exec(css)) {
    let depth = 1; let i = m.index + m[0].length
    const start = i
    while (i < css.length && depth > 0) { const ch = css[i++]; if (ch === '{') depth++; else if (ch === '}') depth-- }
    out.push(css.slice(start, i - 1))
  }
  return out
}

describe('DSNB9: the sheet', () => {
  it('is loaded by the panel and by the dev gallery, after dsnb8b.css', () => {
    for (const f of ['main.tsx', 'dev/allCss.ts']) {
      const s = read(f)
      expect(s, f).toMatch(/dsnb9\.css/)
      expect(s.indexOf('dsnb8b.css'), f).toBeLessThan(s.indexOf('dsnb9.css'))
    }
  })
  it('has no gradient, no hex or rgb colour of its own (ink strengths `rgb(var(--ink) / n)` and the panel\'s tokens only)', () => {
    expect(noComments).not.toMatch(/gradient/i)
    expect(noComments).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(noComments).not.toMatch(/\brgba?\((?!var\(--ink\) \/ )/i)
  })
  it('every transition and animation sits inside prefers-reduced-motion: no-preference and names the browser\'s Reduce motion off switch', () => {
    const gated = blocks(noComments, 'prefers-reduced-motion: no-preference')
    expect(gated.length).toBeGreaterThan(0)
    let rest = noComments
    for (const b of gated) rest = rest.replace(b, '')
    expect(rest.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')).not.toMatch(/\banimation\b|\btransition\b\s*:(?!\s*none)/)
    for (const b of gated) for (const rule of b.split('}').map(r => r.trim()).filter(r => /\b(animation|transition)\s*:/.test(r) && !/(animation|transition)\s*:\s*none/.test(r))) expect(rule, rule).toContain(':not([data-reduced-motion="true"])')
  })
})

describe('DSNB9: one block on the chat column', () => {
  it('what it does now folds in one move (a grid row, 260 ms): while it waits for the person, when the answer is written and for the 300 ms after the end', () => {
    expect(noComments).toMatch(/\.ap-fold\[data-folded\] \{ grid-template-rows: 0fr; \}/)
    expect(noComments).toMatch(/\.ap-fold\[data-folded\] > \.ap-fold__in \{ overflow: hidden; visibility: hidden; opacity: 0;/)
    expect(noComments).toMatch(/grid-template-rows 260ms/)
  })
})

describe('DSNB9: a helper\'s task is a row of its own', () => {
  it('is one quiet row at the width of the list, in the list\'s own type and the quiet grey, a little further from the step before it than from its own steps; nothing is drawn beside a step any more', () => {
    expect(noComments).toMatch(/\.ap-log__list > \.ap-step__helperhead \{ font: var\(--ap-t-ui\); color: var\(--text-3\); overflow-wrap: anywhere; \}/)
    expect(noComments).toMatch(/\.ap-step__helperhead:not\(:first-child\) \{ margin-top: 4px; \}/)
    expect(noComments).not.toMatch(/ap-step__worker/)
  })
  it('the steps stepping back count steps only (a helper\'s row between them is not a step)', () => {
    expect(noComments).toMatch(/\.ap-recent > \.ap-step:nth-last-child\(n\+3 of \.ap-step\) \{ opacity: \.55; \}/)
    expect(noComments).toMatch(/\.ap-recent > \.ap-step:nth-last-child\(2 of \.ap-step\) \{ opacity: \.8; \}/)
  })
})

