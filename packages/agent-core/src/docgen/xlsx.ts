// SPDX-License-Identifier: AGPL-3.0-only
// D2: Excel workbooks. Built with exceljs (MIT): one sheet per table, typed cells (numbers as numbers, dates as dates, percentages as
// fractions with a percent format, currency with a currency format), real formulas for totals and calculated cells (a whitelist of
// common functions; nothing that reaches outside the workbook), frozen header, filter, widths sized to the content, optional in-cell
// data bars and a Sources sheet. Convention the model is told: row 1 is the header row, data starts on row 2.

// the bare entry: the workbook model + xlsx read / write on jszip, WITHOUT exceljs's streaming reader / writer (which pull unzipper, archiver, binary and ~50 more packages,
// among them one with no license declaration)
import ExcelJS from 'exceljs/lib/exceljs.bare'
import { type ImageMap, MEDIA_TYPES, type RenderResult, type SheetCell, type SheetSpec, type SpreadsheetSpec } from './spec'
import { cleanHex, paletteFor, readableOn } from './themes'
import { safeHttpUrl, stripInline } from './text'

export interface XlsxOptions {
  images?: ImageMap
  now?: number
}

// ---------------------------------------------------------------------------------------------
// formulas
// ---------------------------------------------------------------------------------------------

export const FORMULA_FUNCTIONS: ReadonlySet<string> = new Set(
  (
    'SUM AVERAGE MIN MAX COUNT COUNTA COUNTBLANK IF IFERROR ROUND ROUNDUP ROUNDDOWN ABS SUMIF SUMIFS COUNTIF COUNTIFS AVERAGEIF AVERAGEIFS INDEX MATCH VLOOKUP HLOOKUP ' +
    'AND OR NOT LEFT RIGHT MID LEN UPPER LOWER PROPER TRIM CONCATENATE TEXT DATE YEAR MONTH DAY SUMPRODUCT MEDIAN LARGE SMALL RANK PRODUCT POWER SQRT MOD INT CEILING FLOOR ' +
    'EXP LN LOG ISNUMBER ISBLANK ISERROR VALUE TODAY EDATE EOMONTH DATEDIF NETWORKDAYS PMT FV PV RATE NPV IRR TRUNC SIGN STDEV VAR'
  ).split(' '),
)

/** Returns the formula text without "=" when it is acceptable, or the reason it is not. */
export function checkFormula(raw: string, sheetNames: ReadonlySet<string>): { ok: true; formula: string } | { ok: false; reason: string } {
  let f = raw.trim()
  if (f.startsWith('=')) f = f.slice(1).trim()
  if (!f) return { ok: false, reason: 'it is empty' }
  if (f.length > 500) return { ok: false, reason: 'it is too long' }
  // literals out of the way: "text" and 'Sheet name'
  let stripped = ''
  const refs: string[] = []
  let i = 0
  while (i < f.length) {
    const c = f[i]!
    if (c === '"') {
      let j = i + 1
      while (j < f.length) {
        if (f[j] === '"' && f[j + 1] === '"') j += 2
        else if (f[j] === '"') break
        else j++
      }
      if (j >= f.length) return { ok: false, reason: 'a text value is not closed' }
      stripped += '""'
      i = j + 1
      continue
    }
    if (c === "'") {
      const j = f.indexOf("'", i + 1)
      if (j < 0) return { ok: false, reason: 'a sheet name is not closed' }
      refs.push(f.slice(i + 1, j).replace(/''/g, "'"))
      stripped += '\u0001'
      i = j + 1
      continue
    }
    stripped += c
    i++
  }
  if (/[[\]{}@\\|`;]/.test(stripped)) return { ok: false, reason: 'it uses a character that is not allowed (links to other files and array syntax are not supported)' }
  let depth = 0
  for (const ch of stripped) {
    if (ch === '(') depth++
    else if (ch === ')' && --depth < 0) return { ok: false, reason: 'the parentheses do not match' }
  }
  if (depth !== 0) return { ok: false, reason: 'the parentheses do not match' }
  for (const m of stripped.matchAll(/([A-Za-z_][A-Za-z0-9_.]*)\s*\(/g)) {
    const name = m[1]!.toUpperCase().replace(/^_XLFN\./, '')
    if (!FORMULA_FUNCTIONS.has(name)) return { ok: false, reason: `the function ${name} is not supported here` }
  }
  for (const m of stripped.matchAll(/([A-Za-z_][A-Za-z0-9_.]*)!/g)) refs.push(m[1]!)
  for (const r of refs) {
    if (!sheetNames.has(r.toLowerCase())) return { ok: false, reason: `it refers to a sheet called "${r}" that does not exist` }
  }
  if (/\b(https?|file|ftp):/i.test(f) || /\.(xls|xlsx|xlsm|csv)\b/i.test(stripped)) return { ok: false, reason: 'links to other files are not supported' }
  return { ok: true, formula: f }
}

// ---------------------------------------------------------------------------------------------
// value coercion
// ---------------------------------------------------------------------------------------------

type ColType = 'text' | 'number' | 'integer' | 'currency' | 'percent' | 'date' | 'datetime' | 'url'

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/

export function parseNumberText(raw: string): number | undefined {
  let s = raw.trim()
  if (!s) return undefined
  let neg = false
  if (/^\(.*\)$/.test(s)) {
    neg = true
    s = s.slice(1, -1)
  }
  s = s.replace(/^[-−]\s*/, () => {
    neg = !neg
    return ''
  })
  s = s.replace(/^[\p{Sc}\s]+|[\p{Sc}\s]+$/gu, '').replace(/\s?(USD|EUR|GBP|JPY|CHF|CAD|AUD)$/i, '')
  const pct = s.endsWith('%')
  if (pct) s = s.slice(0, -1).trim()
  if (!/^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$|^\.\d+$/.test(s)) return undefined
  const n = Number(s.replace(/,/g, ''))
  if (!Number.isFinite(n)) return undefined
  const v = pct ? n / 100 : n
  return neg ? -v : v
}

export function parseDateText(raw: string): Date | undefined {
  const m = ISO_DATE.exec(raw.trim())
  if (!m) return undefined
  const [, y, mo, d, h, mi, s, tz] = m
  const year = Number(y)
  const month = Number(mo)
  const day = Number(d)
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2200) return undefined
  const base = Date.UTC(year, month - 1, day, Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0))
  let offset = 0
  if (tz && tz !== 'Z') {
    const sign = tz[0] === '-' ? -1 : 1
    const digits = tz.slice(1).replace(':', '')
    offset = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)))
  }
  const date = new Date(base - offset * 60_000)
  return Number.isNaN(date.getTime()) ? undefined : date
}

const CURRENCY_SYMBOL: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', INR: '₹', CNY: '¥' }

// A label (column header, or the row label when the items run across the columns) that names an identifier: its digits are a code, not a
// quantity, so "02139", "4155550123" or "90210" under it stay text exactly as written. Bare "order" / "account" are quantities' labels too
// ("Order total", "Account balance"), so they only count with a no. / number / # / id suffix.
const ID_LABEL =
  /(?<![\p{L}\p{N}])(?:ids?|zip|zips|zip ?codes?|postal|post ?codes?|postcodes?|phones?|telephones?|tel|fax|mobile|sku|upc|ean|gtin|isbn|issn|iban|bic|swift|routing|ssn|passport|codes?|serial|barcode|pin|(?:account|acct|order|invoice|tracking|reference|ref|part|model|item|product|customer|employee|member|student|patient|ticket|case|policy|licen[cs]e|registration|vat|tax|transaction|confirmation|booking)\s*(?:no\.?|nr\.?|number|num|#|id))(?![\p{L}\p{N}])/iu
export const isIdLabel = (label: unknown): boolean => typeof label === 'string' && ID_LABEL.test(label)

const NUM_BODY = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+`
const CUR_PREFIX = new RegExp(String.raw`^([-−]?)\s?([$€£¥₹])\s?(${NUM_BODY})$`)
const CUR_CODE = new RegExp(String.raw`^([-−]?)\s?(${NUM_BODY})\s?(USD|EUR|GBP|JPY|CHF|CAD|AUD|INR|CNY)$|^(USD|EUR|GBP|JPY|CHF|CAD|AUD|INR|CNY)\s?([-−]?)(${NUM_BODY})$`, 'i')
const PERCENT = new RegExp(String.raw`^([-−]?)(${NUM_BODY})\s?%$`)
const PLAIN = new RegExp(String.raw`^([-−]?)(${NUM_BODY})$`)
const SYMBOL_CODE: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₹': 'INR' }

/**
 * A number written as text in a cell the model typed as text (or left untyped): "$1,299.00", "12%", "1,024", "16", "13.3", "€5.00",
 * "1,299 USD". Returns the number and a format that shows it the way it was written (currency symbol, grouping, decimals), so the cell is a real
 * number Excel can sort, sum and chart. Returns undefined for anything that is not exactly a number: units ("1.24 kg"), ranges, versions
 * ("1.0.3"), phone formats ("555-0123", "+1 415"), and identifiers: a leading zero ("007", "02139"), a run of 10+ digits (a phone or account
 * number), or plain digits under an identifier label (ZIP, phone, SKU, order no.). Currency and percentages are never identifiers.
 */
export function numberFromText(raw: string, label?: { header?: unknown; rowLabel?: unknown }): { n: number; fmt: string } | undefined {
  const s = raw.trim()
  if (!s || s.length > 40) return undefined
  const decimalsOf = (body: string) => Math.min(6, /\.(\d+)$/.exec(body)?.[1]?.length ?? 0)
  const dec = (d: number) => (d > 0 ? `.${'0'.repeat(d)}` : '')
  const toNum = (sign: string, body: string) => {
    const n = Number(body.replace(/,/g, ''))
    return Number.isFinite(n) ? (sign ? -n : n) : undefined
  }
  let m = CUR_PREFIX.exec(s)
  if (m) {
    const n = toNum(m[1]!, m[3]!)
    if (n === undefined) return undefined
    const sym = m[2]!
    const body = `#,##0${dec(decimalsOf(m[3]!))}`
    return { n, fmt: `"${sym}"${body};[Red]-"${sym}"${body}` }
  }
  m = CUR_CODE.exec(s)
  if (m) {
    const body = m[2] ?? m[6]!
    const n = toNum(m[1] ?? m[5] ?? '', body)
    if (n === undefined) return undefined
    const code = (m[3] ?? m[4]!).toUpperCase()
    const sym = CURRENCY_SYMBOL[code]
    const f = `#,##0${dec(decimalsOf(body))}`
    return { n, fmt: sym && SYMBOL_CODE[sym] === code ? `"${sym}"${f};[Red]-"${sym}"${f}` : `${f} "${code}"` }
  }
  m = PERCENT.exec(s)
  if (m) {
    const n = toNum(m[1]!, m[2]!)
    return n === undefined ? undefined : { n: n / 100, fmt: `0${dec(decimalsOf(m[2]!))}%` }
  }
  m = PLAIN.exec(s)
  if (!m) return undefined
  const body = m[2]!
  const intPart = body.split('.')[0]!
  const grouped = intPart.includes(',')
  if (!grouped) {
    if (/^0\d/.test(intPart)) return undefined // 007, 02139: a code that keeps its zeros
    if (intPart.length >= 10) return undefined // a phone, account or card number, not a quantity
    if (isIdLabel(label?.header) || isIdLabel(label?.rowLabel)) return undefined
  }
  const n = toNum(m[1]!, body)
  if (n === undefined) return undefined
  const d = decimalsOf(body)
  // "16" and "2024" show exactly as written (General: no "2,024"); "13.30" keeps its two decimals; "1,024" keeps its grouping.
  return { n, fmt: grouped ? `#,##0${dec(d)}` : d > 0 ? `0${dec(d)}` : 'General' }
}

function numFmt(type: ColType, col: { decimals?: number; currency?: string }, hasFraction: boolean): string | undefined {
  const dec = (n: number) => (n > 0 ? `.${'0'.repeat(n)}` : '')
  switch (type) {
    case 'integer':
      return '#,##0'
    case 'number':
      return `#,##0${dec(col.decimals ?? (hasFraction ? 2 : 0))}`
    case 'currency': {
      const code = (col.currency ?? 'USD').toUpperCase()
      const d = col.decimals ?? (code === 'JPY' ? 0 : 2)
      const sym = CURRENCY_SYMBOL[code]
      const body = `#,##0${dec(d)}`
      return sym ? `"${sym}"${body};[Red]-"${sym}"${body}` : `${body} "${code}"`
    }
    case 'percent':
      return `0${dec(col.decimals ?? 1)}%`
    case 'date':
      return 'yyyy-mm-dd'
    case 'datetime':
      return 'yyyy-mm-dd hh:mm'
    default:
      return undefined
  }
}

function inferType(values: SheetCell[]): ColType {
  const present = values.filter((v) => v !== null && v !== undefined && v !== '')
  if (present.length === 0) return 'text'
  if (present.every((v) => typeof v === 'number')) return present.every((v) => Number.isInteger(v as number)) ? 'integer' : 'number'
  if (present.every((v) => typeof v === 'string' && ISO_DATE.test(v.trim()))) return present.every((v) => /^\d{4}-\d{2}-\d{2}$/.test((v as string).trim())) ? 'date' : 'datetime'
  // Prices and percentages pasted as the page showed them ("$1,299.00", "12%") are numbers, not text (campaign FIL-1: a whole price column of strings).
  // Only formatted number text counts: a plain "2024" or "007" (a year, an id) stays text, and a column of other currencies keeps its symbols.
  const texts = present.filter((v): v is string => typeof v === 'string')
  if (texts.length === present.length && texts.every((v) => parseNumberText(v) !== undefined) && texts.some((v) => /[\p{Sc}%]|\d,\d{3}|\b(?:USD|EUR|GBP|JPY|CHF|CAD|AUD)\b/iu.test(v))) {
    if (texts.every((v) => v.trim().endsWith('%'))) return 'percent'
    if (texts.every((v) => /\$|\bUSD\b/i.test(v))) return 'currency'
    if (!texts.some((v) => /[\p{Sc}]|\b(?:USD|EUR|GBP|JPY|CHF|CAD|AUD)\b/iu.test(v))) return texts.every((v) => Number.isInteger(parseNumberText(v))) ? 'integer' : 'number'
  }
  if (present.every((v) => typeof v === 'object' && v !== null && 'url' in v)) return 'url'
  if (present.every((v) => typeof v === 'string' && /^https?:\/\//i.test(v.trim()))) return 'url'
  return 'text'
}

// ---------------------------------------------------------------------------------------------
// the workbook
// ---------------------------------------------------------------------------------------------

function colLetter(n: number): string {
  let s = ''
  let x = n
  while (x > 0) {
    const m = (x - 1) % 26
    s = String.fromCharCode(65 + m) + s
    x = Math.floor((x - 1) / 26)
  }
  return s
}

function cleanSheetName(raw: string, taken: Set<string>): string {
  let name = raw.replace(/[:\\/?*[\]]/g, '-').replace(/^'+|'+$/g, '').trim() || 'Sheet'
  if (name.length > 31) name = name.slice(0, 31).trim()
  let candidate = name
  let n = 2
  while (taken.has(candidate.toLowerCase()) || candidate.toLowerCase() === 'history') {
    const suffix = ` (${n++})`
    candidate = name.slice(0, 31 - suffix.length) + suffix
  }
  taken.add(candidate.toLowerCase())
  return candidate
}

const argb = (hex: string): string => `FF${hex}`

function aggregate(kind: string, nums: number[]): number | undefined {
  if (kind === 'count') return nums.length
  if (nums.length === 0) return undefined
  if (kind === 'sum') return nums.reduce((a, b) => a + b, 0)
  if (kind === 'average') return nums.reduce((a, b) => a + b, 0) / nums.length
  if (kind === 'min') return Math.min(...nums)
  if (kind === 'max') return Math.max(...nums)
  return undefined
}

const AGG_FN: Record<string, string> = { sum: 'SUM', average: 'AVERAGE', min: 'MIN', max: 'MAX', count: 'COUNT' }

export async function renderXlsx(spec: SpreadsheetSpec, opts: XlsxOptions = {}): Promise<RenderResult> {
  const p = paletteFor(spec.theme, spec.accent)
  const warnings: string[] = []
  const wb = new ExcelJS.Workbook()
  wb.creator = spec.author || 'Acira'
  wb.title = spec.title ?? ''
  wb.created = new Date(opts.now ?? Date.now())
  wb.modified = wb.created
  wb.calcProperties.fullCalcOnLoad = true

  const taken = new Set<string>()
  const finalNames = spec.sheets.map((s) => {
    const n = cleanSheetName(s.name, taken)
    if (n !== s.name) warnings.push(`Sheet "${s.name}" was renamed "${n}" (Excel sheet names cannot contain : \\ / ? * [ ] or repeat).`)
    return n
  })
  const sheetNameSet = new Set(finalNames.map((n) => n.toLowerCase()))
  const wantsSources = !!spec.sources && spec.sources.length > 0
  if (wantsSources) sheetNameSet.add('sources')

  let formulaCount = 0
  let rowCount = 0
  const headFill = p.primary
  const headFont = readableOn(headFill)
  const FONT = 'Calibri'

  spec.sheets.forEach((sheet: SheetSpec, si: number) => {
    const name = finalNames[si]!
    const ws = wb.addWorksheet(name, {
      properties: { tabColor: { argb: argb(si === 0 ? p.accent : p.primary) } },
      views: [{ state: sheet.freeze === false ? 'normal' : 'frozen', ySplit: sheet.freeze === false ? 0 : 1, showGridLines: false } as ExcelJS.WorksheetView],
    })
    const ncol = sheet.columns.length
    // ---- decide each column's type and number format
    const types: ColType[] = sheet.columns.map((c, ci) => (c.type as ColType | undefined) ?? inferType(sheet.rows.map((r) => r[ci] ?? null)))
    const formats: Array<string | undefined> = sheet.columns.map((c, ci) => {
      const nums = sheet.rows.map((r) => r[ci]).filter((v): v is number => typeof v === 'number')
      return numFmt(types[ci]!, c, nums.some((n) => !Number.isInteger(n)))
    })
    // percent columns given as 0-100 instead of fractions
    const scale100: boolean[] = types.map((t, ci) => {
      if (t !== 'percent') return false
      const nums = sheet.rows.map((r) => r[ci]).filter((v): v is number => typeof v === 'number')
      return nums.length > 0 && nums.every((n) => Math.abs(n) <= 100) && nums.some((n) => Math.abs(n) > 1)
    })
    scale100.forEach((flag, ci) => {
      if (flag) warnings.push(`Column "${sheet.columns[ci]!.header}" on "${name}" is a percent column with values 0-100; they were converted to fractions (15 became 15%).`)
    })

    // ---- header
    const header = ws.addRow(sheet.columns.map((c) => stripInline(c.header)))
    header.height = 24
    header.eachCell((cell, n) => {
      const t = types[n - 1]!
      cell.font = { name: FONT, size: 10, bold: true, color: { argb: argb(headFont) } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(headFill) } }
      cell.alignment = { vertical: 'middle', horizontal: ['number', 'integer', 'currency', 'percent'].includes(t) ? 'right' : 'left', wrapText: true }
      cell.border = { left: { style: 'thin', color: { argb: 'FFFFFFFF' } }, right: { style: 'thin', color: { argb: 'FFFFFFFF' } } }
    })

    // ---- body
    const cellFormats = new Map<string, string>() // "row:col" -> number format of a price / share found in a text column
    const numericByCol: number[][] = sheet.columns.map(() => [])
    const lengths: number[] = sheet.columns.map((c) => stripInline(c.header).length + 2)
    sheet.rows.forEach((raw, r) => {
      const excelRow = r + 2
      const values: ExcelJS.CellValue[] = []
      for (let ci = 0; ci < ncol; ci++) {
        const v = raw[ci] ?? null
        const t = types[ci]!
        let out: ExcelJS.CellValue = null
        let shown = ''
        if (v === null || v === undefined || v === '') out = null
        else if (typeof v === 'object' && 'formula' in v) {
          const chk = checkFormula(v.formula.replace(/\{row\}/gi, String(excelRow)), sheetNameSet)
          if (chk.ok) {
            out = { formula: chk.formula } as ExcelJS.CellValue
            formulaCount++
            shown = '#,##0.00'
          } else {
            warnings.push(`${name}!${colLetter(ci + 1)}${excelRow}: formula not used (${chk.reason}); the text was kept instead.`)
            out = v.formula
            shown = v.formula
          }
        } else if (typeof v === 'object' && 'url' in v) {
          const url = safeHttpUrl(v.url)
          out = url ? ({ text: v.text, hyperlink: url } as ExcelJS.CellValue) : v.text
          shown = v.text
        } else if (typeof v === 'boolean') {
          out = v
          shown = 'TRUE'
        } else if (typeof v === 'number') {
          out = t === 'percent' && scale100[ci] ? v / 100 : v
          if (typeof out === 'number') numericByCol[ci]!.push(out)
          shown = '1,234,567.00'
        } else if (typeof v === 'string') {
          if (t === 'number' || t === 'integer' || t === 'currency' || t === 'percent') {
            const n = parseNumberText(v)
            if (n !== undefined) {
              out = t === 'percent' && scale100[ci] && !v.includes('%') ? n / 100 : n
              numericByCol[ci]!.push(out as number)
              shown = '1,234,567.00'
            } else {
              out = v
              shown = v
              warnings.push(`${name}!${colLetter(ci + 1)}${excelRow}: "${v.slice(0, 30)}" is not a number, so it stays text in a ${t} column.`)
            }
          } else if (t === 'date' || t === 'datetime') {
            const d = parseDateText(v)
            if (d) {
              out = d
              shown = '2026-11-16 12:00'
            } else {
              out = v
              shown = v
              warnings.push(`${name}!${colLetter(ci + 1)}${excelRow}: "${v.slice(0, 30)}" is not a date (use 2026-11-16), so it stays text.`)
            }
          } else if (t === 'url' || /^https?:\/\//i.test(v.trim())) {
            const url = safeHttpUrl(v)
            out = url ? ({ text: v.trim(), hyperlink: url } as ExcelJS.CellValue) : v
            shown = v
          } else {
            // A number written the way the page showed it ("$1,299.00", "12%", "16", "13.3", "€5.00") is a number even in a text column: a comparison laid out
            // with the items across the columns, or a "RAM (GB)" column of "16" / "32" (campaign FIL-1), would otherwise hold its figures as text that Excel
            // cannot sort, sum or chart. Units ("1.24 kg") stay text, and so do identifiers (leading zeros, 10+ digit runs, digits under a ZIP / phone /
            // SKU / order no. header or row label): numberFromText.
            const num = numberFromText(v, { header: sheet.columns[ci]!.header, rowLabel: ci > 0 ? raw[0] : undefined })
            if (num) {
              out = num.n
              shown = v.trim()
              numericByCol[ci]!.push(num.n)
              cellFormats.set(`${excelRow}:${ci + 1}`, num.fmt)
            } else {
              out = stripInline(v)
              shown = out
            }
          }
        }
        values.push(out)
        lengths[ci] = Math.max(lengths[ci]!, Math.min(shown.length, 80) + 2)
      }
      ws.addRow(values)
      rowCount++
    })

    // ---- totals
    const hasTotals = sheet.columns.some((c) => c.total)
    const lastData = sheet.rows.length + 1
    let totalsRow: ExcelJS.Row | undefined
    if (hasTotals && sheet.rows.length > 0) {
      const values: ExcelJS.CellValue[] = sheet.columns.map((c, ci) => {
        if (ci === 0 && !c.total) return 'Total'
        if (!c.total) return null
        const L = colLetter(ci + 1)
        const result = aggregate(c.total, numericByCol[ci]!)
        formulaCount++
        return { formula: `${AGG_FN[c.total]}(${L}2:${L}${lastData})`, ...(result !== undefined ? { result } : {}) } as ExcelJS.CellValue
      })
      if (values[0] === null) values[0] = 'Total'
      totalsRow = ws.addRow(values)
    }

    // ---- body styling
    const first = 2
    const last = lastData + (totalsRow ? 1 : 0)
    for (let r = first; r <= last; r++) {
      const row = ws.getRow(r)
      const isTotals = totalsRow && r === last
      for (let ci = 1; ci <= ncol; ci++) {
        const cell = row.getCell(ci)
        const t = types[ci - 1]!
        const numeric = ['number', 'integer', 'currency', 'percent'].includes(t)
        const col = sheet.columns[ci - 1]!
        cell.font = { name: FONT, size: 10, bold: !!isTotals, ...(typeof cell.value === 'object' && cell.value && 'hyperlink' in cell.value ? { color: { argb: 'FF0563C1' }, underline: true } : { color: { argb: argb(p.text) } }) }
        const fmt = formats[ci - 1]
        const own = cellFormats.get(`${r}:${ci}`)
        if (own) cell.numFmt = own
        if (fmt && (typeof cell.value === 'number' || (cell.value && typeof cell.value === 'object' && 'formula' in cell.value) || cell.value instanceof Date)) cell.numFmt = fmt
        cell.alignment = {
          vertical: col.wrap || lengths[ci - 1]! > 60 ? 'top' : 'middle',
          horizontal: numeric || own ? 'right' : t === 'date' || t === 'datetime' ? 'center' : 'left',
          wrapText: !!col.wrap || lengths[ci - 1]! > 60,
        }
        cell.fill = isTotals
          ? { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(p.tint) } }
          : (r - first) % 2 === 1
            ? { type: 'pattern', pattern: 'solid', fgColor: { argb: argb('F7F8FA') } }
            : { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } }
        cell.border = isTotals
          ? { top: { style: 'medium', color: { argb: argb(p.primary) } }, bottom: { style: 'thin', color: { argb: argb(p.border) } } }
          : { bottom: { style: 'thin', color: { argb: argb(p.border) } } }
      }
    }

    // ---- widths, filter, bars, notes
    sheet.columns.forEach((c, ci) => {
      ws.getColumn(ci + 1).width = c.width ?? Math.max(8, Math.min(lengths[ci]! + 1, c.wrap || lengths[ci]! > 60 ? 60 : 52))
    })
    if (sheet.filter !== false && sheet.rows.length > 0) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: lastData, column: ncol } }
    for (const barHeader of sheet.bars ?? []) {
      const ci = sheet.columns.findIndex((c) => c.header === barHeader)
      if (ci < 0 || sheet.rows.length === 0) continue
      const L = colLetter(ci + 1)
      ws.addConditionalFormatting({
        ref: `${L}2:${L}${lastData}`,
        rules: [
          {
            type: 'dataBar',
            priority: 1,
            minLength: 0,
            maxLength: 100,
            gradient: false,
            showValue: true,
            cfvo: [{ type: 'min' }, { type: 'max' }],
            color: { argb: argb(p.accent) },
          } as never,
        ],
      })
    }
    if (sheet.notes && sheet.notes.length > 0) {
      let r = last + 2
      for (const note of sheet.notes) {
        const cell = ws.getCell(r, 1)
        cell.value = stripInline(note)
        cell.font = { name: FONT, size: 9, italic: true, color: { argb: argb(p.muted) } }
        cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: false }
        r++
      }
    }
    ws.pageSetup = { orientation: ncol > 6 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    ws.headerFooter = { oddFooter: '&C&8&A  ·  Page &P of &N' }
    ws.pageSetup.printTitlesRow = '1:1'
  })

  if (wantsSources) {
    const n = cleanSheetName('Sources', taken)
    const ws = wb.addWorksheet(n, { views: [{ state: 'frozen', ySplit: 1, showGridLines: false } as ExcelJS.WorksheetView], properties: { tabColor: { argb: argb(p.muted) } } })
    const head = ws.addRow(['#', 'Source', 'Link', 'Accessed'])
    head.eachCell((cell) => {
      cell.font = { name: FONT, size: 10, bold: true, color: { argb: argb(headFont) } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(headFill) } }
      cell.alignment = { vertical: 'middle' }
    })
    head.height = 22
    spec.sources!.forEach((s, i) => {
      const url = safeHttpUrl(s.url)
      const row = ws.addRow([i + 1, stripInline(s.title), url ? ({ text: url, hyperlink: url } as ExcelJS.CellValue) : '', s.accessed ?? ''])
      row.eachCell((cell, c) => {
        cell.font = { name: FONT, size: 10, ...(c === 3 && url ? { color: { argb: 'FF0563C1' }, underline: true } : { color: { argb: argb(p.text) } }) }
        cell.alignment = { vertical: 'top', wrapText: c === 2 }
        cell.border = { bottom: { style: 'thin', color: { argb: argb(p.border) } } }
      })
    })
    ws.getColumn(1).width = 5
    ws.getColumn(2).width = 60
    ws.getColumn(3).width = 60
    ws.getColumn(4).width = 14
  }
  void cleanHex

  const buf = await wb.xlsx.writeBuffer()
  return {
    bytes: new Uint8Array(buf as ArrayBuffer),
    format: 'xlsx',
    mediaType: MEDIA_TYPES.xlsx,
    stats: { sheets: wb.worksheets.length, rows: rowCount, formulas: formulaCount },
    warnings,
  }
}
