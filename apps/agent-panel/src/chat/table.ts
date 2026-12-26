// SPDX-License-Identifier: AGPL-3.0-only
// GFM tables in answers: parsing, sorting and export. Pure functions (tested without a DOM). A table is data from the model
// (which may have copied page text): cells are rendered as text, exports neutralize spreadsheet formulas.
import { stripInvisible } from '../ui/safeText'

export type Align = 'left' | 'right' | 'center' | undefined
export interface TableData { header: string[]; align: Align[]; rows: string[][] }

export const MAX_TABLE_ROWS = 1000
export const MAX_TABLE_COLS = 30

const SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/

/** Cells of one row: outer pipes dropped, `\|` kept as a literal pipe. */
export function splitRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!
    if (ch === '\\' && body[i + 1] === '|') { cur += '|'; i++ } else if (ch === '|') { cells.push(cur.trim()); cur = '' } else cur += ch
  }
  cells.push(cur.trim())
  return cells
}

/** Is lines[i] a table header followed by a separator row of the same width? */
export function isTableStart(lines: string[], i: number): boolean {
  const head = lines[i]
  const sep = lines[i + 1]
  if (head === undefined || sep === undefined || !head.includes('|') || !sep.includes('-') || !SEPARATOR.test(sep)) return false
  return splitRow(head).length === splitRow(sep).length
}

/** Parse the table starting at lines[i] (see isTableStart). Returns the data and the index after its last row. */
export function parseTable(lines: string[], i: number): { table: TableData; next: number } {
  const header = splitRow(lines[i]!).slice(0, MAX_TABLE_COLS)
  const align: Align[] = splitRow(lines[i + 1]!).slice(0, MAX_TABLE_COLS).map(c => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : undefined))
  const rows: string[][] = []
  let j = i + 2
  while (j < lines.length && lines[j]!.trim() && lines[j]!.includes('|')) {
    if (rows.length < MAX_TABLE_ROWS) {
      const cells = splitRow(lines[j]!).slice(0, header.length)
      while (cells.length < header.length) cells.push('')
      rows.push(cells)
    }
    j++
  }
  return { table: { header, align, rows }, next: j }
}

/** The text of a cell without markdown markers: what a person would copy. Links keep their address in brackets. */
export function plainCell(src: string): string {
  return stripInvisible(src)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '$1 ($2)')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, '$1$2')
    .replace(/(\*|_)([^*_]+)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

const NUMBER = /^[-+]?[$€£¥]?\s*\d[\d,. ]*%?$/
const toNumber = (s: string): number | undefined => {
  const t = plainCell(s)
  if (!NUMBER.test(t)) return undefined
  const n = Number(t.replace(/[^\d.+-]/g, '').replace(/(?!^)[+-]/g, ''))
  return Number.isFinite(n) ? n : undefined
}

// DSNB8 B4: a number with a currency sign, a percent or a short unit ("$5.40", "12 oz", "4.5 %", "1,200 km") reads as a figure
const FIGURE = /^[-+]?[$€£¥]?\s*\d[\d,. ]*\s?(?:%|[A-Za-z]{1,3})?$/
/** Which columns hold figures (prices, sizes, counts): every filled cell reads as one (a dash or "n/a" is no cell), at least one is filled. The model's own alignment (`---:`) counts as figures too. They are shown right-aligned so the digits line up for comparing. */
export function numberColumns(header: string[], rows: string[][], align: Align[]): boolean[] {
  return header.map((_, c) => {
    if (align[c] === 'right') return true
    if (align[c] === 'left' || align[c] === 'center') return false
    let filled = 0
    for (const r of rows) {
      const t = plainCell(r[c] ?? '')
      if (t === '' || /^(?:[-–—]|n\/a)$/i.test(t)) continue
      if (!FIGURE.test(t)) return false
      filled++
    }
    return filled > 0
  })
}

/** Sorted copy of the rows by column: numbers numerically (so $212 < $1,200), everything else by locale; empty cells last. */
export function sortRows(rows: string[][], col: number, dir: 'asc' | 'desc'): string[][] {
  const sign = dir === 'asc' ? 1 : -1
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const x = plainCell(a.r[col] ?? '')
      const y = plainCell(b.r[col] ?? '')
      if (!x && !y) return a.i - b.i
      if (!x) return 1
      if (!y) return -1
      const nx = toNumber(x)
      const ny = toNumber(y)
      const c = nx !== undefined && ny !== undefined ? nx - ny : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' })
      return c === 0 ? a.i - b.i : c * sign
    })
    .map(x => x.r)
}

/** CSV (RFC 4180 quoting). Cells that a spreadsheet would run as a formula (=, @, +/- followed by text) get a leading apostrophe. */
export function toCsv(header: string[], rows: string[][]): string {
  const cell = (src: string): string => {
    let v = plainCell(src)
    if (/^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && !NUMBER.test(v))) v = `'${v}`
    return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
  }
  return [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'
}

export function toMarkdown(header: string[], align: Align[], rows: string[][]): string {
  const esc = (src: string) => plainCell(src).replace(/\|/g, '\\|')
  const sep = header.map((_, i) => (align[i] === 'center' ? ':---:' : align[i] === 'right' ? '---:' : align[i] === 'left' ? ':---' : '---'))
  const line = (cells: string[]) => `| ${cells.map(esc).join(' | ')} |`
  return [line(header), `| ${sep.join(' | ')} |`, ...rows.map(line)].join('\n') + '\n'
}
