// SPDX-License-Identifier: AGPL-3.0-only
// C31 (agent UI pass, found on the C28 sheet): the Before -> After card of a rules change had two layout faults. (1) A long host in an allow-list ("Only wikipedia.org and a-very-long-store-name...") took
// the whole width of its auto column and squeezed the first column to one letter per line, in every language. (2) In French the scope chips ("Cette conversation" / "Toujours") are wider than the card at
// the panel's narrow widths and ran off its right edge. The first column keeps 6.5 em and the Before / After wrap inside their own columns; the head wraps so the chips drop under the title.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/features/rules/changeCard.css'), 'utf8').replace(/\r\n/g, '\n')
const rule = (sel: string) => css.split('\n').filter((l) => l.startsWith(sel + ' {')).join(' ')

describe('C31: the rules-change card keeps its first column and its chips on the card', () => {
  it('the rule\'s name spans its own row (premium: a label over Before and After), so a long host takes the After column alone and wraps there', () => {
    expect(rule('.app .rc-table')).toMatch(/grid-template-columns:\s*auto 12px minmax\(0,\s*1fr\)/)
    expect(rule('.app .rc-what')).toMatch(/grid-column:\s*1 \/ -1/)
    expect(rule('.app .rc-before, .app .rc-after')).toMatch(/min-width:\s*0/)
    expect(rule('.app .rc-before, .app .rc-after')).toMatch(/overflow-wrap:\s*anywhere/)
  })
  it('the head of the card wraps, so the scope chips drop under the title instead of running off the edge', () => {
    expect(rule('.app .rl-change .ap-card__head')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule('.app .rc-scope')).toMatch(/max-width:\s*100%/)
  })
})
