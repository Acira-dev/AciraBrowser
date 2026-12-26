// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// A question card has TWO left edges (audit A2-14, A2-17 the edges, A2-33): its words begin on the title's edge (the title's own inline padding on top of the card's), its plates (the plan, a quote,
// the keys) on the box's edge; both ends alike. The numbers are read from the sheet, so a change of the title's padding moves every row with it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(path.resolve(__dirname, 'askCard.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (sel: string): string => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = css.match(new RegExp('(?:^|\\n)' + esc + ' \\{([^}]*)\\}'))
  expect(m, 'rule ' + sel).toBeTruthy()
  return m![1]!
}
const decl = (body: string, prop: string): string => { const m = body.match(new RegExp('(?:^|[;\\s])' + prop + ': ([^;]+);')); expect(m, prop).toBeTruthy(); return m![1]!.trim() }
const WORDS = parseInt(decl(rule('#root.app .ac .au-ask'), 'padding').split(/\s+/)[1]!, 10) // 14px 11px 0 -> 11

describe('question cards: words on one edge, plates on one edge', () => {
  it('the words\' edge is the title\'s padding, 11', () => { expect(WORDS).toBe(11) })
  it('a plate\'s words (the plan, a table) and a quote begin on the words\' edge', () => {
    expect(decl(rule('#root.app .ac .ac-well'), 'padding')).toBe(`12px ${WORDS}px`)
    expect(decl(rule('#root.app .ac-quote'), 'padding')).toBe(`11px 14px 11px ${WORDS}px`)
    expect(decl(rule('#root.app .ac .ac-fact[data-block] .ap-approval__quote'), 'padding-inline')).toBe(`${WORDS}px`)
  })
  it('a warning, the amount and the known facts begin on it too', () => {
    expect(decl(rule('#root.app .ac .ac-warn'), 'padding')).toBe(`2px 4px 2px ${WORDS}px`)
    expect(decl(rule('#root.app .ac .ac-amount'), 'padding-inline')).toBe(`${WORDS}px`)
    expect(decl(rule('#root.app .ac .ac-known'), 'padding')).toBe(`4px ${WORDS}px`)
  })
  it('the facts of "Will type" / "In field" (typed block) and the label over a quote plate are inset to it, like the rows', () => {
    const sel = '#root.app .ac .ac-detail > :is(.ap-approval__rows, .ap-approval__order, .ap-approval__typed) > .ac-fact:not([data-block]), #root.app .ac .ac-detail > .ac-note, #root.app .ac .ac-fact[data-block] > dt'
    expect(decl(rule(sel), 'padding-inline')).toBe(`${WORDS}px`)
  })
  it('a quote plate spans the card (a grid column of 1fr, not as wide as its words), so both ends are the keys\' ends', () => {
    expect(decl(rule('#root.app .ac .ac-fact[data-block]'), 'grid-template-columns')).toBe('minmax(0, 1fr)')
  })
  it('the keys stand on the plates\' edge (no extra 1 px at the sides) and the foot\'s first key\'s icon on the words\' edge', () => {
    expect(decl(rule('#root.app .ac .au-keys'), 'padding')).toBe('14px 0 5px')
    const foot = decl(rule('#root.app .ac .ac-foot'), 'padding') // 0 3px 0 5px: 5 + the key's own 6 = 11
    expect(foot.split(/\s+/)[3]).toBe('5px')
  })
  it('A2-33: in the box the plan block is not a plate (only the quote is), its words keep the words\' edge', () => {
    expect(decl(rule('#root.app .au-box .ac .ac-well.ap-plan'), 'background')).toBe('none')
    expect(decl(rule('#root.app .au-box .ac .ac-well, #root.app .au-box .ac .ac-quote'), 'background')).toBe('var(--au-soft)')
  })
})
