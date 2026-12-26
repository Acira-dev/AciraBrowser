// SPDX-License-Identifier: AGPL-3.0-only
// Design audit of 25 Dec, A3-17. A connected AI on Settings > Your AI > Model had its name on one left line and everything under its row (limits, notes, the forms) on another, 10 px further
// left: the row's inner edge 12 + the logo 36 + the gap 12 = 60, and the things under it began at 50. And the foot of an AI ("Refresh usage") stood closer to the NEXT AI's name than to its
// own bars (14 px inside, as little as 6 to the next), so it read as part of the next one. One left line, and more room after an AI's last piece than anywhere inside it; an AI that is only
// a row, and the last AI of the list, are as they were. The sheets are read as text.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (name: string): string => readFileSync(join(__dirname, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const page = read('modelpage.css')
const P = '.app .ap-settings__page '
function decl(text: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    if (!m[1]!.split(',').some(s => s.trim().replace(/\s+/g, ' ') === selector)) continue
    for (const d of m[2]!.split(';')) { const i = d.indexOf(':'); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim() }
  }
  return out
}
const px = (v: string | undefined): number => { const m = /^(-?\d+(?:\.\d+)?)px$/.exec((v ?? '').trim()); if (!m) throw new Error(`not a px length: ${v}`); return Number(m[1]) }
const wideOnly = page.replace(/@container[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '')
const narrowOnly = [...page.matchAll(/@container \(max-width: 560px\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => m[1]!).join('\n')

describe('Settings > Your AI > Model: one left line per AI, and an AI\'s foot belongs to it (A3-17)', () => {
  const row = decl(wideOnly, P + '.ap-conn .ap-provider__row')
  const nameAt = (cols: string): number => px(row.padding!.split(' ')[1]) + px(cols.split(' ')[0]) + px(row['column-gap'])
  const under = decl(wideOnly, P + '.ap-provider.ap-conn > :not(.ap-provider__row)')

  it('what stands under a row begins where the name begins', () => {
    expect(nameAt(row['grid-template-columns']!)).toBe(60)
    expect(px(under.margin!.split(' ')[3])).toBe(60)
    // the narrow form keeps the same line: its logo column is the logo's width too
    expect(nameAt(decl(narrowOnly, P + '.ap-conn .ap-provider__row')['grid-template-columns']!)).toBe(60)
  })

  it('after an AI\'s last piece there is more room than anywhere inside it, and at least 20 px to the next name', () => {
    const bars = decl(read('usagebars.css'), '.ap-usage')
    const inside = px(bars.gap) // the widest gap inside an AI: between its bars and its foot
    const foot = px(bars.padding!.split(' ')[2]) // under the foot, still the AI's own
    const between = px(decl(wideOnly, P + '.ap-conns').gap)
    const after = px(decl(wideOnly, P + '.ap-provider.ap-conn:not(:last-child) > :not(.ap-provider__row):last-child')['margin-bottom'])
    // the next row begins with at least 4 px above its name (a name with a two-line second line in the 60 px row)
    expect(foot + after + between + 4).toBeGreaterThanOrEqual(20)
    expect(foot + after + between).toBeGreaterThan(inside)
  })

  it('the room is asked for only after a piece that stands under a row, never under the list\'s last AI', () => {
    const sel = P + '.ap-provider.ap-conn:not(:last-child) > :not(.ap-provider__row):last-child'
    expect(Object.keys(decl(wideOnly, sel))).toEqual(['margin-bottom'])
    expect(px(decl(wideOnly, P + '.ap-conns').gap)).toBe(2) // rows that are only rows keep the list's own rhythm
    // and it stands after the rule whose `margin` would set it back to 0
    expect(wideOnly.indexOf(sel)).toBeGreaterThan(wideOnly.indexOf(P + '.ap-provider.ap-conn > :not(.ap-provider__row) {'))
  })
})
