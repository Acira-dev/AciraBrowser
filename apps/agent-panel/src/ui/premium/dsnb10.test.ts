// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10: the five rough edges of the running slab (dsnb10.css). jsdom has no layout: what the sheet must keep is pinned here, the pictures (GUARD/dsnb10) show the rest.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string): string => readFileSync(resolve(process.cwd(), 'src', f), 'utf8').replace(/\r\n/g, '\n')
const sheet = read('ui/premium/dsnb10.css')
const noComments = sheet.replace(/\/\*[\s\S]*?\*\//g, '')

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

describe('DSNB10: the sheet', () => {
  it('is loaded by the panel and by the dev gallery, after dsnb9.css', () => {
    for (const f of ['main.tsx', 'dev/allCss.ts']) {
      const s = read(f)
      expect(s, f).toMatch(/dsnb10\.css/)
      expect(s.indexOf('dsnb9.css'), f).toBeLessThan(s.indexOf('dsnb10.css'))
    }
  })
  it('has no gradient, no hex or rgb colour of its own', () => {
    expect(noComments).not.toMatch(/gradient/i)
    expect(noComments).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(noComments).not.toMatch(/\brgba?\((?!var\(--ink\) \/ )/i)
  })
})




describe('DSNB10 2: one helper list', () => {
  it('a helper\'s row is a row of the step list: one line, its words may wrap (nothing is cut that fits), its node on the icon edge; the steps do not step back in the helpers\' list', () => {
    expect(noComments).toMatch(/\.ap-recent\[data-helpers\] > \.ap-step:nth-last-child\(n\+1 of \.ap-step\) \{ opacity: 1; \}/)
    expect(noComments).toMatch(/\.ap-helper \.ap-sub__open \{ min-height: 24px; margin: 0 -6px; padding: 0 6px; \}/)
    expect(noComments).toMatch(/\.ap-log__list \.ap-helper > \.ap-step__icon:not\(:empty\) \{ top: 5px; \}/) // the node on the middle of the 24px row
    expect(noComments).toMatch(/\.ap-helper \.ap-sub__label \{ white-space: normal; overflow-wrap: anywhere; \}/)
  })
})
