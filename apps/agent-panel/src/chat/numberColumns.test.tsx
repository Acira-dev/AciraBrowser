// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 B4 (Bencho price-flow): a column of figures (prices, sizes, counts) is found by what its cells hold, shown right-aligned and a touch heavier so the digits line up for comparing; the model's own
// alignment is respected; exports (CSV / Markdown) keep the model's table untouched.
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Markdown } from './markdown'
import { numberColumns, parseTable, toMarkdown } from './table'

const PRICES = ['| Order | Size | Price | Note |', '| --- | --- | --- | --- |', '| Your usual | 12 oz | $5.40 | the one you know |', '| Cold brew | 16 oz | $4.80 | - |', '| Pour-over | 12 oz | **$6.25** | single origin |']

describe('which columns hold figures', () => {
  const t = parseTable(PRICES, 0).table
  it('money, a number with a short unit and a percent are figures; words are not; a dash is no cell', () => {
    expect(numberColumns(t.header, t.rows, t.align)).toEqual([false, true, true, false])
    expect(numberColumns(['a'], [['4.5 %'], ['12%']], [undefined])).toEqual([true])
    expect(numberColumns(['a'], [['1,200 km'], ['—'], ['n/a']], [undefined])).toEqual([true])
  })
  it('one word in the column and the column is text (a date, a name, an id with letters)', () => {
    expect(numberColumns(['a'], [['$5'], ['free']], [undefined])).toEqual([false])
    expect(numberColumns(['a'], [['2026-12-15'], ['2026-12-16']], [undefined])).toEqual([false])
    expect(numberColumns(['a'], [['AB-12'], ['AB-13']], [undefined])).toEqual([false])
  })
  it('an empty column is not a figure column, the model\'s own alignment wins', () => {
    expect(numberColumns(['a'], [[''], ['-']], [undefined])).toEqual([false])
    expect(numberColumns(['a'], [['x']], ['right'])).toEqual([true])
    expect(numberColumns(['a'], [['$5']], ['left'])).toEqual([false])
  })
})

describe('the answer\'s table', () => {
  it('marks the figure columns (header and cells) and nothing else; the exported Markdown is the model\'s own table', () => {
    const { container: c } = render(<Markdown text={PRICES.join('\n')} />)
    const heads = [...c.querySelectorAll('thead th')]
    expect(heads.map(h => h.hasAttribute('data-num'))).toEqual([false, true, true, false])
    const first = [...c.querySelectorAll('tbody tr')[0]!.querySelectorAll('td')]
    expect(first.map(d => d.hasAttribute('data-num'))).toEqual([false, true, true, false])
    const t = parseTable(PRICES, 0).table
    expect(toMarkdown(t.header, t.align, t.rows)).toContain('| Your usual | 12 oz | $5.40 | the one you know |')
  })
})
