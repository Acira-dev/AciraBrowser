// SPDX-License-Identifier: AGPL-3.0-only
// Design audit of 25 Dec, A3-07 + A1-14. With the window 900 px wide the list of connected AIs on Settings > Your AI > Model is 328 px wide and its rows take their narrow form. That form
// had four columns for three things (the "..." menu landed in the third and the fourth stayed empty, so the menu floated 40 px inside the row's edge), a 28 px column for the 36 px logo, and a
// second line that ended at the third column while its content could not shrink: the model's box kept 160 px, "Make default" 104, so 276 px stood in 212 and "Make default" ended outside
// the list, on top of the model's name. Two AIs had 2 px between the second line of one and the name of the next.
// The sheet is read as text and the row is worked out from its own numbers: no layout engine is needed to see 276 > 212.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, 'modelpage.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const P = '.app .ap-settings__page .ap-conn '
/** every `selector { declarations }` of a piece of the sheet, later ones over earlier ones (they all have the same weight here) */
function rules(text: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>()
  for (const m of text.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const decl: Record<string, string> = {}
    for (const d of m[2]!.split(';')) { const i = d.indexOf(':'); if (i > 0) decl[d.slice(0, i).trim()] = d.slice(i + 1).trim() }
    for (const s of m[1]!.split(',')) { const key = s.trim().replace(/\s+/g, ' '); out.set(key, { ...(out.get(key) ?? {}), ...decl }) }
  }
  return out
}
const narrowText = [...css.matchAll(/@container \(max-width: 560px\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => m[1]!).join('\n')
const wide = rules(css.replace(/@container[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, ''))
const narrow = rules(narrowText)
const px = (v: string | undefined): number => { const m = /^(-?\d+(?:\.\d+)?)px$/.exec((v ?? '').trim()); if (!m) throw new Error(`not a px length: ${v}`); return Number(m[1]) }
/** the columns of a `grid-template-columns` value, `minmax(0, 1fr)` kept whole */
const columns = (v: string): string[] => v.match(/minmax\([^)]*\)|\S+/g) ?? []
const of = (map: Map<string, Record<string, string>>, sel: string): Record<string, string> => map.get(P + sel) ?? {}
/** narrow value where the narrow form sets one, else the page's own */
const now = (sel: string, prop: string): string | undefined => of(narrow, sel)[prop] ?? of(wide, sel)[prop]

describe('Settings > Your AI > Model at 900 px: a connected AI in its narrow form (A3-07, A1-14)', () => {
  const cols = columns(of(narrow, '.ap-provider__row')['grid-template-columns'] ?? '')
  const gap = px(now('.ap-provider__row', 'column-gap'))

  it('the logo has a column of its own width, in both forms', () => {
    const logo = px(rules(css).get('.app .ap-conn__logo')!.width)
    expect(logo).toBe(36)
    expect(px(columns(of(wide, '.ap-provider__row')['grid-template-columns']!)[0])).toBe(logo)
    expect(px(cols[0])).toBe(logo)
  })

  it('three columns for three things: the "..." menu stands in the last one, at the row\'s inner edge', () => {
    // logo, name, controls (placed on the second line), menu: the menu takes the next free cell of the first line, the third. A fourth column would stay empty to its right
    expect(cols).toEqual(['36px', 'minmax(0, 1fr)', '28px'])
    expect(px(cols[2])).toBe(px(of(wide, '.ap-conn__menu').width))
  })

  it('the second line runs from the name to the row\'s inner edge: the model at its left, the default choice at its right', () => {
    const ctl = of(narrow, '.ap-conn__ctl')
    expect(ctl['grid-row']).toBe('2')
    expect(ctl['grid-column']?.replace(/\s+/g, ' ')).toBe('2 / -1')
    expect(ctl['justify-content']).toBe('space-between')
    expect(now('.ap-conn__ctl', 'min-width')).toBe('0')
    expect(of(narrow, '.ap-provider__model')['justify-content']).toBe('flex-start')
  })

  it('what the second line must hold fits in it at 900 px (list 328 wide): nothing ends outside the row', () => {
    const list = 328, listPad = px((rules(css).get('.app .ap-settings__page .ap-conns:not(:empty)')!.padding ?? '').split(' ')[0])
    const rowPad = px(of(narrow, '.ap-provider__row')['padding-inline'] ?? of(wide, '.ap-provider__row').padding!.split(' ')[1])
    const inner = list - 2 * listPad - 2 * rowPad
    // a column that takes its content's width (`auto`) holds the "..." menu, the only thing of the first line that lands there
    const own = (c: string): number | undefined => (c === 'auto' ? px(of(wide, '.ap-conn__menu').width) : c.endsWith('px') ? px(c) : undefined)
    const name = inner - cols.reduce((n, c) => n + (own(c) ?? 0), 0) - gap * (cols.length - 1) // the one flexible column
    const width = (c: string): number => own(c) ?? name
    const [from, to] = (of(narrow, '.ap-conn__ctl')['grid-column'] ?? '').split('/').map(s => Number(s.trim()))
    const last = to! < 0 ? cols.length + 1 + to! + 1 : to!
    const spanned = cols.slice(from! - 1, last - 1)
    const room = spanned.reduce((n, c) => n + width(c), 0) + gap * (spanned.length - 1)
    const makeDefault = px(of(wide, '.ap-conn__default > span')['min-width']) + 2 * px(of(wide, '.ap-conn__default').padding!.split(' ')[1])
    const least = px(now('.ap-provider__model', 'min-width') === '0' ? '0px' : now('.ap-provider__model', 'min-width')) + px(now('.ap-conn__ctl', 'gap')) + makeDefault
    expect(makeDefault).toBe(104)
    expect(least, `the least the second line needs (${least}) against the room it has (${room})`).toBeLessThanOrEqual(room)
    // and the model keeps a readable piece of its name beside "Make default" with 8 px between them
    expect(room - makeDefault - 8).toBeGreaterThanOrEqual(120)
  })

  it('the model\'s name is cut with three dots instead of running under "Make default"', () => {
    expect(of(narrow, '.ap-provider__model')['min-width']).toBe('0')
    expect(of(narrow, '.ap-conn__pick .ap-menusel__btn')['min-width']).toBe('0') // the button may be narrower than its words
    const value = rules(css).get('.app .ap-conn__pick .ap-menusel__value')!
    expect([value.overflow, value['text-overflow'], value['white-space']]).toEqual(['hidden', 'ellipsis', 'nowrap'])
    expect(of(narrow, '.ap-conn__default').flex).toBe('none') // "Make default" is never the one that gives way
  })

  it('two AIs do not touch: the row keeps the 12 px above and below that the wide form has', () => {
    // wide: 60 px high with the 36 px logo in the middle = 12 above and below. Narrow: two lines, taller than 60, so that space has to be the row's own
    expect((px(of(wide, '.ap-provider__row')['min-height']) - 36) / 2).toBe(12)
    expect(px(of(narrow, '.ap-provider__row')['padding-block'])).toBe(12)
  })

  it('the narrow form comes after every rule of the same weight it has to beat', () => {
    const at = css.lastIndexOf('@container (max-width: 560px)')
    expect(at).toBeGreaterThan(css.lastIndexOf(P + '.ap-provider__model { min-width: 160px'))
    expect(at).toBeGreaterThan(css.indexOf(P + '.ap-conn__ctl { display: flex'))
  })

  it('an expired AI\'s one key stays at the right end of the second line', () => {
    expect(of(narrow, '.ap-conn__signin')['margin-inline-start']).toBe('auto')
  })
})
