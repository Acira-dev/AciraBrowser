// SPDX-License-Identifier: AGPL-3.0-only
// D2: text helpers shared by every generator: the inline Markdown subset, Markdown -> typed blocks, safe URLs, number / date
// formatting, file names, image sizes and the deep string scrub that runs before anything is rendered.

import type { Block, Cell, ResolvedImage, TableSpec } from './spec'

// ---------------------------------------------------------------------------------------------
// urls and names
// ---------------------------------------------------------------------------------------------

/** Only plain web links survive into a file: no javascript:, file:, data:, no credentials in the address. */
export function safeHttpUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    if (u.username || u.password) return undefined
    return u.href.length <= 2048 ? u.href : undefined
  } catch {
    return undefined
  }
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** A file name without a folder, without characters Windows refuses, and with the right extension. */
export function safeFileName(name: string | undefined, fallback: string, ext: string): string {
  let base = String(name ?? '')
    .normalize('NFC')
    .replace(/[\\/]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, ' ')
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  base = base.replace(new RegExp(`\\.${ext}$`, 'i'), '')
  base = base.replace(/^[\s.]+|[\s.]+$/g, '')
  if (!base) base = fallback
  if (base.length > 90) base = base.slice(0, 90).trim()
  if (RESERVED.test(base)) base = `_${base}`
  return `${base}.${ext}`
}

export function todayLabel(now: number = Date.now()): string {
  return new Date(now).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
}

// ---------------------------------------------------------------------------------------------
// inline Markdown: **bold**, *italic*, `code`, ~~strike~~, [label](url), bare https:// links
// ---------------------------------------------------------------------------------------------

export interface Run {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  strike?: boolean
  link?: string
}

type Style = Omit<Run, 'text'>

function closing(s: string, from: number, marker: string): number {
  let i = from
  while (i < s.length) {
    const at = s.indexOf(marker, i)
    if (at < 0) return -1
    if (at > from && s[at - 1] !== '\\' && s[at - 1] !== ' ') return at
    i = at + marker.length
  }
  return -1
}

export function parseInline(src: string): Run[] {
  const out: Run[] = []
  const walk = (s: string, st: Style): void => {
    let i = 0
    let buf = ''
    const flush = (): void => {
      if (buf) {
        out.push({ text: buf, ...st })
        buf = ''
      }
    }
    while (i < s.length) {
      const c = s[i]!
      if (c === '\\' && i + 1 < s.length && /[\\`*_{}[\]()#+\-.!|~>]/.test(s[i + 1]!)) {
        buf += s[i + 1]
        i += 2
        continue
      }
      if (c === '`') {
        const end = s.indexOf('`', i + 1)
        if (end > i + 1) {
          flush()
          out.push({ text: s.slice(i + 1, end), ...st, code: true })
          i = end + 1
          continue
        }
      }
      if ((s.startsWith('**', i) || s.startsWith('__', i)) && s[i + 2] !== ' ') {
        const m = s.slice(i, i + 2)
        const end = closing(s, i + 2, m)
        if (end > i + 2) {
          flush()
          walk(s.slice(i + 2, end), { ...st, bold: true })
          i = end + 2
          continue
        }
      }
      if (s.startsWith('~~', i) && s[i + 2] !== ' ') {
        const end = closing(s, i + 2, '~~')
        if (end > i + 2) {
          flush()
          walk(s.slice(i + 2, end), { ...st, strike: true })
          i = end + 2
          continue
        }
      }
      if ((c === '*' || (c === '_' && (i === 0 || /[\s([{>]/.test(s[i - 1]!)))) && s[i + 1] !== ' ' && s[i + 1] !== c) {
        const end = closing(s, i + 1, c)
        if (end > i + 1 && (c === '*' || end + 1 >= s.length || /[\s.,;:!?)\]}]/.test(s[end + 1]!))) {
          flush()
          walk(s.slice(i + 1, end), { ...st, italic: true })
          i = end + 1
          continue
        }
      }
      if (c === '[') {
        const m = /^\[([^\]]{1,500})\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(s.slice(i, i + 2400))
        if (m) {
          flush()
          const url = safeHttpUrl(m[2])
          walk(m[1]!, url ? { ...st, link: url } : st)
          i += m[0].length
          continue
        }
      }
      if (c === 'h' && (s.startsWith('http://', i) || s.startsWith('https://', i)) && (i === 0 || /[\s([<]/.test(s[i - 1]!))) {
        const m = /^https?:\/\/[^\s<>"']+/.exec(s.slice(i, i + 2100))
        if (m) {
          const raw = m[0].replace(/[.,;:!?)\]}]+$/, '')
          const url = safeHttpUrl(raw)
          if (url) {
            flush()
            out.push({ text: raw, ...st, link: url })
            i += raw.length
            continue
          }
        }
      }
      buf += c
      i++
    }
    flush()
  }
  walk(String(src ?? ''), {})
  return out
}

/** The text without Markdown marks (labels for contents lists, slide text, cell text, notes). */
export function stripInline(src: string): string {
  return parseInline(src)
    .map((r) => r.text)
    .join('')
}

// ---------------------------------------------------------------------------------------------
// Markdown -> blocks (headings, paragraphs, lists, pipe tables, quotes, code, page breaks)
// ---------------------------------------------------------------------------------------------

const SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const BULLET = /^(\s*)([-*+])\s+(.*)$/
const ORDERED = /^(\s*)(\d{1,4})[.)]\s+(.*)$/

function splitRow(line: string): string[] {
  let t = line.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!
    if (c === '\\' && t[i + 1] === '|') {
      cur += '|'
      i++
    } else if (c === '|') {
      cells.push(cur.trim())
      cur = ''
    } else cur += c
  }
  cells.push(cur.trim())
  return cells
}

const isBlank = (l: string): boolean => l.trim() === ''
const startsBlock = (l: string): boolean =>
  /^#{1,6}\s/.test(l) || /^```/.test(l) || BULLET.test(l) || ORDERED.test(l) || /^>\s?/.test(l) || /^\s*(\\pagebreak|<!--\s*pagebreak\s*-->)\s*$/i.test(l)

export function markdownToBlocks(md: string): Block[] {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (isBlank(line)) {
      i++
      continue
    }
    const fence = /^```/.exec(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !/^```/.test(lines[i]!)) body.push(lines[i++]!)
      i++
      blocks.push({ type: 'code', text: body.join('\n') })
      continue
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) {
      blocks.push({ type: 'heading', level: Math.min(3, h[1]!.length) as 1 | 2 | 3, text: h[2]! })
      i++
      continue
    }
    if (/^\s*(\\pagebreak|<!--\s*pagebreak\s*-->)\s*$/i.test(line)) {
      blocks.push({ type: 'page_break' })
      i++
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      i++ // a thematic break draws nothing; headings already separate sections
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && SEPARATOR.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      const header = splitRow(line)
      const seps = splitRow(lines[i + 1]!)
      const align = seps.map((s) => (s.startsWith(':') && s.endsWith(':') ? 'center' : s.endsWith(':') ? 'right' : 'left')) as Array<'left' | 'center' | 'right'>
      i += 2
      const rows: string[][] = []
      while (i < lines.length && !isBlank(lines[i]!) && lines[i]!.includes('|')) {
        const cells = splitRow(lines[i]!)
        while (cells.length < header.length) cells.push('')
        rows.push(cells.slice(0, header.length))
        i++
      }
      const table: TableSpec = { columns: header, rows, ...(align.some((a) => a !== 'left') ? { align } : {}) }
      blocks.push({ type: 'table', table })
      continue
    }
    if (/^>\s?/.test(line)) {
      const q: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i]!)) q.push(lines[i++]!.replace(/^>\s?/, ''))
      blocks.push({ type: 'quote', text: q.join(' ').trim() })
      continue
    }
    const b = BULLET.exec(line) ?? ORDERED.exec(line)
    if (b) {
      const ordered = ORDERED.test(line) && !BULLET.test(line)
      const items: string[] = []
      const levels: number[] = []
      while (i < lines.length) {
        const cur = lines[i]!
        const m = BULLET.exec(cur) ?? ORDERED.exec(cur)
        if (m) {
          const indent = m[1]!.replace(/\t/g, '    ').length
          levels.push(Math.min(2, Math.floor(indent / 2)))
          items.push(m[3]!.trim())
          i++
        } else if (!isBlank(cur) && /^\s{2,}\S/.test(cur) && items.length > 0) {
          items[items.length - 1] += ` ${cur.trim()}` // a wrapped continuation line
          i++
        } else break
      }
      blocks.push({ type: 'list', items, ordered, ...(levels.some((l) => l > 0) ? { levels } : {}) })
      continue
    }
    const para: string[] = [line.trim()]
    i++
    while (i < lines.length && !isBlank(lines[i]!) && !startsBlock(lines[i]!)) {
      if (lines[i]!.includes('|') && i + 1 < lines.length && SEPARATOR.test(lines[i + 1]!)) break
      para.push(lines[i++]!.trim())
    }
    blocks.push({ type: 'paragraph', text: para.join(' ') })
  }
  return blocks
}

// ---------------------------------------------------------------------------------------------
// cells and numbers
// ---------------------------------------------------------------------------------------------

/**
 * An Excel number format for chart labels / axes: whole numbers show without decimals ("18", never "18."), fractions show up to two ("18.25"),
 * and the unit rides along ($ before, % and others after).
 */
export function numberFormatCode(values: number[], unit?: string): string {
  const whole = values.every((v) => Number.isInteger(v))
  const body = whole ? '#,##0' : '#,##0.0#'
  const u = (unit ?? '').replace(/"/g, '').trim()
  if (!u) return body
  if (/^[$€£¥]$/.test(u)) return `"${u}"${body}`
  if (u === '%') return `${body}"%"`
  return `${body}" ${u}"`
}

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return ''
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 })
}

/** What a table cell prints in a document / slide / PDF. */
export function cellText(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return ''
  if (typeof cell === 'number') return formatNumber(cell)
  if (typeof cell === 'boolean') return cell ? 'Yes' : 'No'
  return stripInline(cell)
}

/** Default alignment per column: numbers right, everything else left; an explicit `align` wins. */
export function columnAlign(table: TableSpec, col: number): 'left' | 'center' | 'right' {
  const explicit = table.align?.[col]
  if (explicit) return explicit
  const sample = table.rows.map((r) => r[col]).filter((v) => v !== null && v !== undefined && v !== '')
  if (sample.length > 0 && sample.every((v) => typeof v === 'number' || (typeof v === 'string' && /^[\s$€£¥]?-?[\d.,]+\s?(%|[kKmMbB])?$/.test(v.trim())))) return 'right'
  return 'left'
}

/** Relative widths per column (given, or derived from the longest cell text, clamped). */
export function columnWeights(table: TableSpec): number[] {
  if (table.widths && table.widths.length === table.columns.length) return table.widths
  return table.columns.map((h, c) => {
    const longest = Math.max(stripInline(h).length, ...table.rows.slice(0, 60).map((r) => cellText(r[c]).length), 3)
    return Math.min(Math.max(longest, 6), 48)
  })
}

// ---------------------------------------------------------------------------------------------
// images
// ---------------------------------------------------------------------------------------------

/** Width / height and type of PNG and JPEG bytes (the only types a document takes). */
export function imageInfo(data: Uint8Array): Omit<ResolvedImage, 'data'> | undefined {
  if (data.length > 24 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const width = dv.getUint32(16)
    const height = dv.getUint32(20)
    return width > 0 && height > 0 && width < 20_000 && height < 20_000 ? { mediaType: 'image/png', width, height } : undefined
  }
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let i = 2
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) {
        i++
        continue
      }
      const marker = data[i + 1]!
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2
        continue
      }
      const len = (data[i + 2]! << 8) | data[i + 3]!
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = (data[i + 5]! << 8) | data[i + 6]!
        const width = (data[i + 7]! << 8) | data[i + 8]!
        return width > 0 && height > 0 ? { mediaType: 'image/jpeg', width, height } : undefined
      }
      i += 2 + len
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------------------------
// the scrub pass
// ---------------------------------------------------------------------------------------------

export interface ScrubOutcome<T> {
  value: T
  /** How many strings the scrubber changed. */
  redacted: number
}

/** Deep copy of `input` with every string passed through `scrub` (object keys are structure, not content). */
export function scrubStrings<T>(input: T, scrub: (text: string) => string): ScrubOutcome<T> {
  let redacted = 0
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const next = scrub(v)
      if (next !== v) redacted++
      return next
    }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {}
      for (const [k, val] of Object.entries(v)) o[k] = walk(val)
      return o
    }
    return v
  }
  return { value: walk(input) as T, redacted }
}

/** Every string in `input` joined, bounded: what the policy engine sees as "the text this action writes". */
export function collectText(input: unknown, max = 30_000): string {
  const parts: string[] = []
  let size = 0
  const walk = (v: unknown): void => {
    if (size >= max) return
    if (typeof v === 'string') {
      if (v.length === 0) return
      const piece = v.slice(0, max - size)
      parts.push(piece)
      size += piece.length + 1
    } else if (Array.isArray(v)) for (const x of v) walk(x)
    else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x)
  }
  walk(input)
  return parts.join('\n')
}
