// SPDX-License-Identifier: AGPL-3.0-only
// D2: reading Office files the user attaches. .docx and .pptx are zips of XML (read with jszip + our small XML reader), .xlsx goes
// through exceljs. The result is plain text the model can read: headings as "#", lists as "-", tables as pipe tables, slides and
// sheets under their own headings, hyperlinks as [text](url). Read-only: nothing in the file is executed (macros, embedded objects,
// external links and images are never opened) and sizes are capped (zip bombs).

// the bare entry: the workbook model + xlsx read / write on jszip, WITHOUT exceljs's streaming reader / writer (which pull unzipper, archiver, binary and ~50 more packages,
// among them one with no license declaration)
import ExcelJS from 'exceljs/lib/exceljs.bare'
import JSZip from 'jszip'
import { type XNode, descendants, elements, first, parseXml, textOf } from './xml'

export type OfficeKind = 'docx' | 'pptx' | 'xlsx'

export interface OfficeText {
  kind: OfficeKind
  text: string
  /** Slides (pptx), sheets (xlsx), paragraphs (docx). */
  units: number
  /** Short facts for the header line (sheet names, slide count ...). */
  summary: string
  title?: string
  truncated: boolean
  warnings: string[]
}

export const OFFICE_LIMITS = {
  maxFileBytes: 25 * 1024 * 1024,
  maxPartBytes: 30 * 1024 * 1024,
  maxTotalBytes: 120 * 1024 * 1024,
  maxEntries: 4000,
  maxChars: 600_000,
  maxSheetRows: 2000,
  maxSheetCols: 60,
} as const

const EXT_KIND: Record<string, OfficeKind> = { docx: 'docx', docm: 'docx', dotx: 'docx', pptx: 'pptx', pptm: 'pptx', potx: 'pptx', xlsx: 'xlsx', xlsm: 'xlsx', xltx: 'xlsx' }

export function officeKindOf(fileName: string): OfficeKind | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase()
  return ext ? EXT_KIND[ext] : undefined
}

/** True for bytes that start like a zip container (PK). */
export function looksLikeZip(b: Uint8Array): boolean {
  return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7) && (b[3] === 4 || b[3] === 6 || b[3] === 8)
}

/** Per-zip running total of what was REALLY inflated (the headers of a hostile zip can lie about sizes; the bytes cannot). */
interface ZipState {
  inflated: number
  limits: typeof OFFICE_LIMITS
}
const ZIP_STATE = new WeakMap<JSZip, ZipState>()

/**
 * The end-of-central-directory record of a zip, read from the last bytes WITHOUT parsing the archive: the entry count and the size of the
 * central directory that it declares. Undefined when there is none.
 */
function endRecord(b: Uint8Array): { entries: number; dirSize: number } | undefined {
  if (b.length < 22) return undefined
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65_535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) return { entries: dv.getUint16(i + 10, true), dirSize: dv.getUint32(i + 12, true) }
  }
  return undefined
}

/**
 * Inflates ONE zip entry as a stream and gives up as soon as the output passes `cap` (or the zip's running total passes its limit), whatever
 * the entry's own header claims: a zip that declares 100 bytes and inflates to gigabytes never gets to hold more than the cap plus one chunk
 * (JSZip feeds the inflater 16 KB of compressed input at a time). `keep: false` only counts (the xlsx pre-scan).
 */
export function inflateCapped(zip: JSZip, entry: JSZip.JSZipObject, keep = true): Promise<Uint8Array> {
  const state = ZIP_STATE.get(zip) ?? { inflated: 0, limits: OFFICE_LIMITS }
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let size = 0
    let done = false
    const stream = entry.internalStream('uint8array')
    const stop = (error: Error): void => {
      if (done) return
      done = true
      try {
        stream.pause()
      } catch {
        /* already finished */
      }
      reject(error)
    }
    stream
      .on('data', (chunk: Uint8Array) => {
        if (done) return
        size += chunk.length
        state.inflated += chunk.length
        if (size > state.limits.maxPartBytes) return stop(new Error('A part of the file is too large to read safely.'))
        if (state.inflated > state.limits.maxTotalBytes) return stop(new Error('The file expands to too much data to read safely.'))
        if (keep) chunks.push(chunk)
      })
      .on('error', (e: Error) => stop(e instanceof Error ? e : new Error(String(e))))
      .on('end', () => {
        if (done) return
        done = true
        if (!keep) return resolve(new Uint8Array(0))
        const out = new Uint8Array(size)
        let at = 0
        for (const c of chunks) {
          out.set(c, at)
          at += c.length
        }
        resolve(out)
      })
      .resume()
  })
}

export async function openOfficeZip(bytes: Uint8Array, limits: typeof OFFICE_LIMITS = OFFICE_LIMITS): Promise<JSZip> {
  if (bytes.byteLength > limits.maxFileBytes) throw new Error(`The file is larger than ${Math.round(limits.maxFileBytes / 1048576)} MB.`)
  if (!looksLikeZip(bytes)) throw new Error('This is not an Office file (it is not a zip container). Old .doc / .xls / .ppt files are not supported: save as .docx / .xlsx / .pptx.')
  // the entry cap is checked on the declared record BEFORE the archive is parsed (parsing builds one object per entry); zip64 (65535+ entries) never occurs in Office files
  const end = endRecord(bytes)
  if (end && (end.entries > limits.maxEntries || end.entries === 0xffff || end.dirSize > 2 * 1024 * 1024)) throw new Error('The file has too many parts.')
  const zip = await JSZip.loadAsync(bytes)
  const entries = Object.values(zip.files)
  if (entries.length > limits.maxEntries) throw new Error('The file has too many parts.')
  // the declared sizes are a cheap first look; they are NOT trusted (inflateCapped counts the real bytes)
  let declared = 0
  for (const e of entries) {
    const size = (e as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
    if (typeof size === 'number') {
      if (size > limits.maxPartBytes) throw new Error('A part of the file is too large to read safely.')
      declared += size
    }
  }
  if (declared > limits.maxTotalBytes) throw new Error('The file expands to too much data to read safely.')
  ZIP_STATE.set(zip, { inflated: 0, limits })
  return zip
}

const openZip = openOfficeZip

async function partText(zip: JSZip, name: string): Promise<string | undefined> {
  const f = zip.file(name)
  if (!f || f.dir) return undefined
  return new TextDecoder('utf-8').decode(await inflateCapped(zip, f))
}

/** Streams every entry through the counter (nothing kept): a workbook is handed to exceljs, which inflates whole parts, so a lying header must be caught first. */
async function scanZip(zip: JSZip): Promise<void> {
  for (const e of Object.values(zip.files)) if (!e.dir) await inflateCapped(zip, e, false)
}

async function partXml(zip: JSZip, name: string): Promise<XNode | undefined> {
  const t = await partText(zip, name)
  if (t === undefined) return undefined
  try {
    return parseXml(t)
  } catch {
    return undefined
  }
}

function relsOf(root: XNode | undefined): Map<string, { target: string; type: string; external: boolean }> {
  const m = new Map<string, { target: string; type: string; external: boolean }>()
  for (const r of elements(root, 'Relationship')) {
    m.set(r.attrs.Id ?? '', { target: r.attrs.Target ?? '', type: r.attrs.Type ?? '', external: r.attrs.TargetMode === 'External' })
  }
  return m
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = base.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.' && seg !== '') parts.push(seg)
  }
  return parts.join('/')
}

const cap = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}...` : s)

function pipeTable(rows: string[][]): string {
  if (rows.length === 0) return ''
  const width = Math.max(...rows.map((r) => r.length))
  const norm = rows.map((r) => Array.from({ length: width }, (_x, i) => (r[i] ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim()))
  const lines = [`| ${norm[0]!.join(' | ')} |`, `| ${norm[0]!.map(() => '---').join(' | ')} |`, ...norm.slice(1).map((r) => `| ${r.join(' | ')} |`)]
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------
// docx
// ---------------------------------------------------------------------------------------------

interface DocxCtx {
  rels: Map<string, { target: string; type: string; external: boolean }>
  paragraphs: number
}

function docxRuns(node: XNode, ctx: DocxCtx): string {
  let out = ''
  for (const c of node.children) {
    if (typeof c === 'string') continue
    switch (c.name) {
      case 'w:r':
        out += docxRuns(c, ctx)
        break
      case 'w:t':
        out += textOf(c)
        break
      case 'w:tab':
        out += '\t'
        break
      case 'w:br':
      case 'w:cr':
        out += c.attrs['w:type'] === 'page' ? '\n\n' : '\n'
        break
      case 'w:noBreakHyphen':
        out += '-'
        break
      case 'w:drawing':
      case 'w:pict': {
        const alt = descendants(c, 'wp:docPr')[0]?.attrs.descr
        out += alt ? `[Image: ${cap(alt, 160)}]` : '[Image]'
        break
      }
      case 'w:hyperlink': {
        const text = docxRuns(c, ctx)
        const rel = c.attrs['r:id'] ? ctx.rels.get(c.attrs['r:id']) : undefined
        out += rel?.external && text ? `[${text}](${rel.target})` : text
        break
      }
      case 'w:del':
      case 'w:moveFrom':
      case 'w:delText':
      case 'w:instrText':
      case 'w:pPr':
      case 'w:rPr':
      case 'w:proofErr':
      case 'w:bookmarkStart':
      case 'w:bookmarkEnd':
        break
      default:
        // w:ins, w:smartTag, w:sdt, w:sdtContent, w:fldSimple, mc:AlternateContent (Choice first) ...
        if (c.name === 'mc:AlternateContent') {
          const choice = first(c, 'mc:Choice') ?? first(c, 'mc:Fallback')
          if (choice) out += docxRuns(choice, ctx)
        } else out += docxRuns(c, ctx)
    }
  }
  return out
}

function docxParagraph(p: XNode, ctx: DocxCtx): string {
  const ppr = first(p, 'w:pPr')
  const style = first(ppr, 'w:pStyle')?.attrs['w:val'] ?? ''
  const text = docxRuns(p, ctx).replace(/[ \t]+$/g, '')
  if (!text.trim()) return ''
  ctx.paragraphs++
  const h = /^heading\s*(\d)$/i.exec(style) ?? /^Heading(\d)$/.exec(style)
  if (h) return `${'#'.repeat(Math.min(6, Number(h[1])))} ${text.trim()}`
  if (/^title$/i.test(style)) return `# ${text.trim()}`
  if (/^subtitle$/i.test(style)) return `_${text.trim()}_`
  const num = first(ppr, 'w:numPr')
  if (num) {
    const level = Number(first(num, 'w:ilvl')?.attrs['w:val'] ?? 0) || 0
    return `${'  '.repeat(Math.min(level, 4))}- ${text.trim()}`
  }
  return text.trim()
}

function docxTable(tbl: XNode, ctx: DocxCtx): string {
  const rows: string[][] = []
  for (const tr of elements(tbl, 'w:tr')) {
    const row: string[] = []
    for (const tc of elements(tr, 'w:tc')) {
      const parts = elements(tc, 'w:p').map((p) => docxParagraph(p, ctx).replace(/^#+\s*/, ''))
      row.push(parts.filter(Boolean).join(' / '))
    }
    rows.push(row)
  }
  return pipeTable(rows)
}

export async function readDocx(bytes: Uint8Array): Promise<OfficeText> {
  const zip = await openZip(bytes)
  const rels = relsOf(await partXml(zip, 'word/_rels/document.xml.rels'))
  const doc = await partXml(zip, 'word/document.xml')
  if (!doc) throw new Error('This .docx has no document part (it may be damaged or password protected).')
  const body = first(doc, 'w:body')
  const ctx: DocxCtx = { rels, paragraphs: 0 }
  const out: string[] = []
  const walk = (node: XNode | undefined): void => {
    for (const c of elements(node)) {
      if (c.name === 'w:p') {
        const t = docxParagraph(c, ctx)
        if (t) out.push(t)
      } else if (c.name === 'w:tbl') {
        const t = docxTable(c, ctx)
        if (t) out.push(t)
      } else if (c.name === 'w:sdt') walk(first(c, 'w:sdtContent'))
    }
  }
  walk(body)
  const warnings: string[] = []
  const notes = await partXml(zip, 'word/footnotes.xml')
  const foot: string[] = []
  for (const fn of elements(notes, 'w:footnote')) {
    if (fn.attrs['w:type']) continue
    const t = elements(fn, 'w:p').map((p) => docxParagraph(p, ctx)).filter(Boolean).join(' ')
    if (t) foot.push(`[${fn.attrs['w:id']}] ${t}`)
  }
  let text = out.join('\n\n')
  if (foot.length) text += `\n\n## Footnotes\n${foot.join('\n')}`
  const core = await partXml(zip, 'docProps/core.xml')
  const title = textOf(first(core, 'dc:title')).trim() || undefined
  const truncated = text.length > OFFICE_LIMITS.maxChars
  if (truncated) {
    text = text.slice(0, OFFICE_LIMITS.maxChars)
    warnings.push('The document is longer than what is shown here.')
  }
  return { kind: 'docx', text, units: ctx.paragraphs, summary: `${ctx.paragraphs} paragraphs`, ...(title ? { title } : {}), truncated, warnings }
}

// ---------------------------------------------------------------------------------------------
// pptx
// ---------------------------------------------------------------------------------------------

function pptxParagraphs(txBody: XNode | undefined): string[] {
  const out: string[] = []
  for (const p of elements(txBody, 'a:p')) {
    let s = ''
    for (const c of p.children) {
      if (typeof c === 'string') continue
      if (c.name === 'a:r' || c.name === 'a:fld') s += textOf(first(c, 'a:t'))
      else if (c.name === 'a:br') s += '\n'
    }
    const lvl = Number(first(p, 'a:pPr')?.attrs.lvl ?? 0) || 0
    const t = s.trim()
    if (t) out.push(`${first(first(p, 'a:pPr'), 'a:buNone') ? '' : '  '.repeat(Math.min(lvl, 4)) + '- '}${t}`.replace(/^- /, '- '))
  }
  return out
}

function chartSummary(chart: XNode | undefined): string {
  if (!chart) return '[Chart]'
  const title = descendants(first(first(chart, 'c:chart'), 'c:title'), 'a:t').map(textOf).join('')
  const lines: string[] = [`[Chart${title ? `: ${title}` : ''}]`]
  for (const ser of descendants(chart, 'c:ser')) {
    const name = textOf(first(first(first(ser, 'c:tx'), 'c:strRef'), 'c:strCache')) || textOf(first(first(ser, 'c:tx'), 'c:v'))
    const cats = descendants(first(ser, 'c:cat'), 'c:v').map(textOf)
    const vals = descendants(first(ser, 'c:val'), 'c:v').map(textOf)
    if (vals.length) lines.push(`  ${name || 'Series'}: ${vals.map((v, i) => `${cats[i] ?? i + 1}=${v}`).slice(0, 60).join(', ')}`)
  }
  return lines.join('\n')
}

export async function readPptx(bytes: Uint8Array): Promise<OfficeText> {
  const zip = await openZip(bytes)
  const pres = await partXml(zip, 'ppt/presentation.xml')
  if (!pres) throw new Error('This .pptx has no presentation part (it may be damaged or password protected).')
  const presRels = relsOf(await partXml(zip, 'ppt/_rels/presentation.xml.rels'))
  const order = descendants(first(pres, 'p:sldIdLst'), 'p:sldId').map((s) => presRels.get(s.attrs['r:id'] ?? '')?.target).filter((t): t is string => !!t)
  const out: string[] = []
  let n = 0
  for (const target of order) {
    const path = resolvePath('ppt/presentation.xml', target)
    const slide = await partXml(zip, path)
    if (!slide) continue
    n++
    const rels = relsOf(await partXml(zip, path.replace(/([^/]+)$/, '_rels/$1.rels')))
    const lines: string[] = []
    let title = ''
    const tree = first(first(slide, 'p:cSld'), 'p:spTree')
    const walkTree = async (node: XNode | undefined): Promise<void> => {
      for (const c of elements(node)) {
        if (c.name === 'p:sp') {
          const ph = first(first(first(c, 'p:nvSpPr'), 'p:nvPr'), 'p:ph')
          if (ph && /^(sldNum|dt|ftr|hdr)$/.test(ph.attrs.type ?? '')) continue // slide number / date / footer placeholders are layout furniture, not content
          const paras = pptxParagraphs(first(c, 'p:txBody'))
          if (paras.length === 0) continue
          if (ph && /title/i.test(ph.attrs.type ?? '') && !title) title = paras.map((l) => l.replace(/^\s*- /, '')).join(' ')
          else lines.push(...paras)
        } else if (c.name === 'p:grpSp') await walkTree(c)
        else if (c.name === 'p:graphicFrame') {
          const tbl = descendants(c, 'a:tbl')[0]
          if (tbl) {
            const rows = elements(tbl, 'a:tr').map((tr) => elements(tr, 'a:tc').map((tc) => pptxParagraphs(first(tc, 'a:txBody')).map((l) => l.replace(/^\s*- /, '')).join(' / ')))
            lines.push(pipeTable(rows))
          } else {
            const chartRef = descendants(c, 'c:chart')[0]
            const rid = chartRef?.attrs['r:id']
            const rel = rid ? rels.get(rid) : undefined
            if (rel) lines.push(chartSummary(await partXml(zip, resolvePath(path, rel.target))))
          }
        } else if (c.name === 'p:pic') {
          const d = descendants(c, 'p:cNvPr')[0]?.attrs.descr
          lines.push(d ? `[Image: ${cap(d, 160)}]` : '[Image]')
        }
      }
    }
    await walkTree(tree)
    let notesText = ''
    for (const rel of rels.values()) {
      if (/notesSlide$/.test(rel.type)) {
        const notes = await partXml(zip, resolvePath(path, rel.target))
        const texts: string[] = []
        for (const sp of descendants(notes, 'p:sp')) {
          const ph = first(first(first(sp, 'p:nvSpPr'), 'p:nvPr'), 'p:ph')
          if (ph && /sldNum|hdr|dt|ftr/.test(ph.attrs.type ?? '')) continue
          texts.push(...pptxParagraphs(first(sp, 'p:txBody')).map((l) => l.replace(/^\s*- /, '')))
        }
        notesText = texts.join(' ').trim()
      }
    }
    out.push([`## Slide ${n}${title ? `: ${title}` : ''}`, ...lines, ...(notesText ? [`Notes: ${notesText}`] : [])].join('\n'))
  }
  const core = await partXml(zip, 'docProps/core.xml')
  const title = textOf(first(core, 'dc:title')).trim() || undefined
  let text = out.join('\n\n')
  const warnings: string[] = []
  const truncated = text.length > OFFICE_LIMITS.maxChars
  if (truncated) {
    text = text.slice(0, OFFICE_LIMITS.maxChars)
    warnings.push('The deck is longer than what is shown here.')
  }
  return { kind: 'pptx', text, units: n, summary: `${n} slides`, ...(title ? { title } : {}), truncated, warnings }
}

// ---------------------------------------------------------------------------------------------
// xlsx
// ---------------------------------------------------------------------------------------------

function cellValueText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().replace(/T00:00:00\.000Z$/, '').replace(/\.000Z$/, 'Z')
  const o = v as unknown as Record<string, unknown>
  if ('formula' in o || 'sharedFormula' in o) {
    const f = typeof o.formula === 'string' ? `=${o.formula}` : ''
    const r = o.result
    const rt = r === undefined || r === null ? '' : typeof r === 'object' && r !== null && 'error' in (r as object) ? String((r as { error: string }).error) : cellValueText(r as ExcelJS.CellValue)
    return rt && f ? `${f} -> ${rt}` : f || rt
  }
  if ('richText' in o && Array.isArray(o.richText)) return (o.richText as Array<{ text: string }>).map((t) => t.text).join('')
  if ('text' in o && typeof o.text === 'string') return 'hyperlink' in o && typeof o.hyperlink === 'string' ? `[${o.text}](${o.hyperlink})` : o.text
  if ('error' in o) return String(o.error)
  return ''
}

export async function readXlsx(bytes: Uint8Array): Promise<OfficeText> {
  if (bytes.byteLength > OFFICE_LIMITS.maxFileBytes) throw new Error(`The file is larger than ${Math.round(OFFICE_LIMITS.maxFileBytes / 1048576)} MB.`)
  // the zip guard (entry count, declared sizes) and a streamed count of the REAL inflated bytes run before exceljs sees the file
  await scanZip(await openZip(bytes))
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(Buffer.from(bytes) as never)
  } catch (e) {
    throw new Error(`The spreadsheet could not be read (${e instanceof Error ? e.message : 'damaged or password protected'}).`)
  }
  const out: string[] = []
  const warnings: string[] = []
  let truncated = false
  const names: string[] = []
  for (const ws of wb.worksheets) {
    if (ws.state === 'veryHidden') continue
    names.push(ws.name)
    const rows: string[][] = []
    let total = 0
    const cols = Math.min(ws.actualColumnCount || ws.columnCount || 0, OFFICE_LIMITS.maxSheetCols)
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      total++
      if (rows.length >= OFFICE_LIMITS.maxSheetRows) return
      const cells: string[] = []
      for (let c = 1; c <= Math.max(cols, 1); c++) cells.push(cellValueText(row.getCell(c).value))
      while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop()
      void rowNumber
      rows.push(cells)
    })
    if (total > rows.length) {
      truncated = true
      warnings.push(`Sheet "${ws.name}" has ${total} rows; the first ${rows.length} are shown.`)
    }
    const width = Math.max(1, ...rows.map((r) => r.length))
    out.push(`## Sheet: ${ws.name} (${total} rows x ${ws.actualColumnCount || cols} columns${ws.state === 'hidden' ? ', hidden' : ''})\n${pipeTable(rows.map((r) => Array.from({ length: width }, (_x, i) => r[i] ?? '')))}`)
  }
  let text = out.join('\n\n')
  if (text.length > OFFICE_LIMITS.maxChars) {
    text = text.slice(0, OFFICE_LIMITS.maxChars)
    truncated = true
    warnings.push('The workbook is larger than what is shown here.')
  }
  const title = wb.title?.trim() || undefined
  return { kind: 'xlsx', text, units: names.length, summary: `${names.length} sheets: ${names.slice(0, 8).join(', ')}`, ...(title ? { title } : {}), truncated, warnings }
}

// ---------------------------------------------------------------------------------------------
// entry point
// ---------------------------------------------------------------------------------------------

export async function readOffice(bytes: Uint8Array, fileName: string): Promise<OfficeText> {
  const kind = officeKindOf(fileName)
  if (!kind) throw new Error('Only .docx, .xlsx and .pptx files can be read this way.')
  if (kind === 'docx') return readDocx(bytes)
  if (kind === 'pptx') return readPptx(bytes)
  return readXlsx(bytes)
}

/** Slice `text` by character offset the way the PDF reader pages: returns the page and where to continue. */
export function pageText(text: string, offset: number, limit: number): { text: string; offset: number; next?: number; total: number } {
  const total = text.length
  const start = Math.max(0, Math.min(offset, total))
  let end = Math.min(total, start + Math.max(500, limit))
  if (end < total) {
    // break at a line boundary when one is near
    const nl = text.lastIndexOf('\n', end)
    if (nl > start + Math.floor((end - start) * 0.6)) end = nl + 1
  }
  return { text: text.slice(start, end), offset: start, ...(end < total ? { next: end } : {}), total }
}
