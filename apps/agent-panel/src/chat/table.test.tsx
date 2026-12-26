// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { Markdown, parseBlocks } from './markdown'
import { isTableStart, parseTable, plainCell, sortRows, splitRow, toCsv, toMarkdown } from './table'

const TABLE = ['| Hotel | Price | Rating |', '|:---|---:|:---:|', '| Casa | $1,200 | 4.5 |', '| Bay | $212 | 4.1 |', '| Dune | $98 | 4.8 |'].join('\n')

afterEach(() => {
  setIpcForTests(undefined)
  appStore.set(s => ({ ...s, toast: undefined }))
})

describe('table parsing', () => {
  it('splits rows on unescaped pipes and trims cells', () => {
    expect(splitRow('| a | b \\| c |  |')).toEqual(['a', 'b | c', ''])
  })

  it('needs a separator row of the same width', () => {
    expect(isTableStart(['| a | b |', '|---|---|'], 0)).toBe(true)
    expect(isTableStart(['| a | b |', '|---|'], 0)).toBe(false)
    expect(isTableStart(['a | b', 'not a separator'], 0)).toBe(false)
    expect(isTableStart(['just text'], 0)).toBe(false)
  })

  it('parses alignment, pads short rows, ends at the first non-table line', () => {
    const lines = [...TABLE.split('\n'), '| Short |', '', 'after']
    const { table, next } = parseTable(lines, 0)
    expect(table.header).toEqual(['Hotel', 'Price', 'Rating'])
    expect(table.align).toEqual(['left', 'right', 'center'])
    expect(table.rows).toHaveLength(4)
    expect(table.rows[3]).toEqual(['Short', '', ''])
    expect(lines[next]).toBe('')
  })

  it('a table sits between paragraphs; a lone pipe line stays a paragraph', () => {
    const blocks = parseBlocks(`Here you go:\n${TABLE}\n\nAnything else?`)
    expect(blocks.map(b => b.type)).toEqual(['p', 'table', 'p'])
    expect(parseBlocks('a | b | c').map(b => b.type)).toEqual(['p'])
  })

  it('caps rows', () => {
    const many = ['| n |', '|---|', ...Array.from({ length: 1500 }, (_, i) => `| ${i} |`)]
    expect(parseTable(many, 0).table.rows).toHaveLength(1000)
  })
})

describe('sorting', () => {
  const rows = parseTable(TABLE.split('\n'), 0).table.rows
  it('sorts numbers by value, not text ($98 < $212 < $1,200)', () => {
    expect(sortRows(rows, 1, 'asc').map(r => r[0])).toEqual(['Dune', 'Bay', 'Casa'])
    expect(sortRows(rows, 1, 'desc').map(r => r[0])).toEqual(['Casa', 'Bay', 'Dune'])
  })
  it('sorts text by locale and does not mutate the input', () => {
    const copy = JSON.parse(JSON.stringify(rows))
    expect(sortRows(rows, 0, 'asc').map(r => r[0])).toEqual(['Bay', 'Casa', 'Dune'])
    expect(rows).toEqual(copy)
  })
  it('empty cells go last in both directions', () => {
    const r = [['a', ''], ['b', '2'], ['c', '1']]
    expect(sortRows(r, 1, 'asc').map(x => x[0])).toEqual(['c', 'b', 'a'])
    expect(sortRows(r, 1, 'desc').map(x => x[0])).toEqual(['b', 'c', 'a'])
  })
})

describe('export', () => {
  it('CSV quotes commas, quotes and newlines and strips markdown', () => {
    const csv = toCsv(['Name', 'Note'], [['**Casa, Rio**', 'said "hi"'], ['[Site](https://a.example/x)', 'ok']])
    expect(csv).toBe('Name,Note\r\n"Casa, Rio","said ""hi"""\r\nSite (https://a.example/x),ok\r\n')
  })
  it('CSV neutralizes spreadsheet formulas but leaves numbers alone', () => {
    const csv = toCsv(['x'], [['=HYPERLINK("http://evil.example")'], ['@SUM(A1)'], ['+cmd|x'], ['-5'], ['+3.5'], ['-$20']])
    const lines = csv.trim().split('\r\n').slice(1)
    expect(lines[0]!.startsWith('"\'=HYPERLINK')).toBe(true)
    expect(lines[1]).toBe("'@SUM(A1)")
    expect(lines[2]).toBe("'+cmd|x")
    expect(lines.slice(3)).toEqual(['-5', '+3.5', '-$20'])
  })
  it('Markdown keeps alignment and escapes pipes', () => {
    const t = parseTable(TABLE.split('\n'), 0).table
    expect(toMarkdown(t.header, t.align, [['a|b', '1', '2']])).toBe('| Hotel | Price | Rating |\n| :--- | ---: | :---: |\n| a\\|b | 1 | 2 |\n')
  })
  it('plain cell text drops bidi/invisible characters', () => {
    expect(plainCell('a\u202Eb\u200B')).toBe('ab')
  })
})

describe('rendered table', () => {
  it('renders a real table with column headers and aria-sort', () => {
    render(<Markdown text={TABLE} onOpenLink={() => undefined} />)
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('columnheader')).toHaveLength(3)
    expect(within(table).getAllByRole('row')).toHaveLength(4)
    expect(within(table).getAllByRole('columnheader')[1]).toHaveAttribute('aria-sort', 'none')
  })

  it('clicking a header sorts asc, desc, then back to the original order', () => {
    render(<Markdown text={TABLE} onOpenLink={() => undefined} />)
    const firstCol = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[0]!.textContent)
    expect(firstCol()).toEqual(['Casa', 'Bay', 'Dune'])
    const price = screen.getByRole('button', { name: /Price/ })
    fireEvent.click(price)
    expect(firstCol()).toEqual(['Dune', 'Bay', 'Casa'])
    expect(screen.getAllByRole('columnheader')[1]).toHaveAttribute('aria-sort', 'ascending')
    fireEvent.click(price)
    expect(firstCol()).toEqual(['Casa', 'Bay', 'Dune'])
    expect(screen.getAllByRole('columnheader')[1]).toHaveAttribute('aria-sort', 'descending')
    fireEvent.click(price)
    expect(firstCol()).toEqual(['Casa', 'Bay', 'Dune'])
    expect(screen.getAllByRole('columnheader')[1]).toHaveAttribute('aria-sort', 'none')
  })

  it('copy CSV uses the order on screen', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    render(<Markdown text={TABLE} onOpenLink={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: /Price/ }))
    fireEvent.click(screen.getByRole('button', { name: /Copy \/ Save as/ })) // OUT-5: one quiet menu
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy CSV/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(writeText.mock.calls[0]![0]).toBe('Hotel,Price,Rating\r\nDune,$98,4.8\r\nBay,$212,4.1\r\nCasa,"$1,200",4.5\r\n')
    expect(appStore.get().toast?.text).toMatch(/Copied the table as CSV/)
  })

  it('copy Markdown writes a pipe table', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    render(<Markdown text={TABLE} onOpenLink={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: /Copy \/ Save as/ })) // OUT-5: one quiet menu
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy Markdown/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(writeText.mock.calls[0]![0]).toContain('| Casa | $1,200 | 4.5 |')
  })

  it('Save CSV goes through the shell save dialog (files.saveAs) with the CSV content', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, path: 'C:\\x\\table.csv' })
    setIpcForTests({ invoke })
    render(<Markdown text={TABLE} onOpenLink={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: /Copy \/ Save as/ })) // OUT-5: one quiet menu
    fireEvent.click(screen.getByRole('menuitem', { name: /Save CSV/ }))
    await waitFor(() => expect(invoke).toHaveBeenCalled())
    expect(invoke).toHaveBeenCalledWith('files.saveAs', expect.objectContaining({ suggestedName: 'table.csv', mediaType: 'text/csv', content: expect.stringContaining('Casa,"$1,200",4.5') }))
    await waitFor(() => expect(appStore.get().toast?.text).toBe('Saved table.csv.'))
  })

  it('a cancelled dialog shows no toast; an old shell without files.saveAs says it could not save (no fake download: the panel blocks downloads)', async () => {
    const cancel = vi.fn().mockResolvedValue({ canceled: true })
    setIpcForTests({ invoke: cancel })
    const { unmount } = render(<Markdown text={TABLE} onOpenLink={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: /Copy \/ Save as/ })) // OUT-5: one quiet menu
    fireEvent.click(screen.getByRole('menuitem', { name: /Save CSV/ }))
    await waitFor(() => expect(cancel).toHaveBeenCalled())
    await act(async () => { await Promise.resolve() })
    expect(appStore.get().toast).toBeUndefined()
    unmount()

    const missing = vi.fn().mockRejectedValue(new Error('channel not allowed'))
    setIpcForTests({ invoke: missing })
    const create = vi.fn(() => 'blob:x')
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() })
    render(<Markdown text={TABLE} onOpenLink={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: /Copy \/ Save as/ })) // OUT-5: one quiet menu
    fireEvent.click(screen.getByRole('menuitem', { name: /Save CSV/ }))
    await waitFor(() => expect(appStore.get().toast?.text).toMatch(/^Couldn’t save table\.csv\./))
    expect(create).not.toHaveBeenCalled()
    expect(appStore.get().toast?.text).not.toMatch(/^Saved/)
  })

  it('links in cells are inert buttons; a header cell is a plain label (no button inside the sort button)', () => {
    const open = vi.fn()
    const text = '| [Hotel](https://a.example) | Site |\n|---|---|\n| Casa | [casa.example](https://evil.example/login) |'
    const { container } = render(<Markdown text={text} onOpenLink={open} />)
    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('th button button')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'casa.example' }))
    expect(open).toHaveBeenCalledWith('https://evil.example/login')
    expect(container.textContent).toContain('(evil.example)')
  })

  it('never renders cell HTML or remote images', () => {
    const { container } = render(<Markdown text={'| a |\n|---|\n| <img src=x onerror=alert(1)> ![p](https://evil.example/p.png) |'} onOpenLink={() => undefined} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('td')!.textContent).toContain('<img src=x onerror=alert(1)>')
  })
})
