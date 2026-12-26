// SPDX-License-Identifier: AGPL-3.0-only
// D2: plain table exports: CSV (UTF-8 with BOM so Excel reads accents, CRLF line ends, spreadsheet-formula neutralised), TSV and a
// Markdown pipe table. Pure text, no library.

import { MEDIA_TYPES, type RenderResult, type TableExportSpec } from './spec'
import { cellText, columnAlign } from './text'

const enc = new TextEncoder()

/** A text cell that a spreadsheet would run as a formula (=, +, -, @, tab, CR) gets a leading apostrophe; plain numbers stay as they are. */
export function neutraliseFormula(s: string): string {
  if (!/^[=+\-@\t\r]/.test(s)) return s
  if (/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s) || /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return s
  return `'${s}`
}

function csvField(v: unknown, sep: string): string {
  let s: string
  if (v === null || v === undefined) s = ''
  else if (typeof v === 'number') s = Number.isFinite(v) ? String(v) : ''
  else if (typeof v === 'boolean') s = v ? 'TRUE' : 'FALSE'
  else s = neutraliseFormula(String(v))
  if (s.includes(sep) || s.includes('"') || s.includes('\n') || s.includes('\r')) return `"${s.replace(/"/g, '""')}"`
  return s
}

export function toDelimited(spec: TableExportSpec, sep: ',' | '\t'): string {
  const lines = [spec.columns.map((c) => csvField(c, sep)).join(sep)]
  for (const r of spec.rows) lines.push(spec.columns.map((_c, i) => csvField(r[i], sep)).join(sep))
  return `${lines.join('\r\n')}\r\n`
}

function mdCell(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

export function toMarkdownTable(spec: TableExportSpec): string {
  const table = { columns: spec.columns, rows: spec.rows }
  const head = `| ${spec.columns.map((c) => mdCell(c)).join(' | ')} |`
  const sep = `| ${spec.columns.map((_c, i) => (columnAlign(table, i) === 'right' ? '---:' : '---')).join(' | ')} |`
  const body = spec.rows.map((r) => `| ${spec.columns.map((_c, i) => mdCell(typeof r[i] === 'string' ? (r[i] as string) : cellText(r[i]))).join(' | ')} |`)
  return `${spec.title ? `# ${spec.title}\n\n` : ''}${[head, sep, ...body].join('\n')}\n`
}

export function renderTableExport(spec: TableExportSpec): RenderResult {
  if (spec.format === 'md') {
    return { bytes: enc.encode(toMarkdownTable(spec)), format: 'md', mediaType: MEDIA_TYPES.md, stats: { rows: spec.rows.length, columns: spec.columns.length }, warnings: [] }
  }
  const sep = spec.format === 'tsv' ? '\t' : ','
  const text = toDelimited(spec, sep)
  // BOM only for CSV: Excel needs it to read UTF-8; TSV is for pasting
  const body = enc.encode(text)
  const bytes = spec.format === 'csv' ? Uint8Array.from([0xef, 0xbb, 0xbf, ...body]) : body
  return { bytes, format: spec.format, mediaType: MEDIA_TYPES[spec.format], stats: { rows: spec.rows.length, columns: spec.columns.length }, warnings: [] }
}
