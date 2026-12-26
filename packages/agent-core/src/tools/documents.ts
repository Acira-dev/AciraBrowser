// SPDX-License-Identifier: AGPL-3.0-only
// D2: create_file (one tool: docx / pptx / xlsx / pdf / csv / tsv / md) and file_spec_help(format). The model fills a typed spec; a deterministic
// generator makes the file (src/docgen); the file is saved through the shell's DocumentHost (Downloads\Acira, never replacing an existing
// file). The schema is deliberately tiny (it rides on every step the tool is offered): the exact spec shape per format is validated here with
// the full zod schemas and explained on demand (file_spec_help, or the error text of a spec that fails), and the tools are offered only on
// file intent (docgen/intent.ts). The save is an effect: kind 'file_write', classified as a file download by the policy engine (Allow by
// default; a saved Block / read-only still win) with the document's own words checked for text read under ANOTHER account. Every string is
// passed through the run's secret scrubber BEFORE rendering, so a vault value or a key the agent saw never lands in a file.

import path from 'node:path'
import { z } from 'zod'
import { CdpToolError } from '../cdp/errors'
import type { ActionFacts, AciraTool, DocumentHost, StepFile, ToolContext, ToolResult } from '../contracts'
import { FILE_FORMATS, type FileFormat, specHelp } from '../docgen/help'
import { pptxExample } from '../agent/prompt-documents'
import { mendFileInput } from '../docgen/forgive'
import { fileIntent, requestedSlideCount } from '../docgen/intent'
import {
  type DocFormat,
  type DocumentSpec,
  type ImageMap,
  type ImageRefSpec,
  type PresentationSpec,
  type RenderResult,
  type SpreadsheetSpec,
  type TableExportSpec,
  documentSchema,
  presentationSchema,
  spreadsheetSchema,
  tableExportSchema,
} from '../docgen/spec'
import { collectText, imageInfo, safeFileName, scrubStrings, stripInline } from '../docgen/text'
import { err, ok, requireTab, toToolErr } from './common'
import { scrubFor } from './secrets'

const MAX_OUTPUT_BYTES = 20 * 1024 * 1024
const MAX_IMAGES = 8
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

// ---------------------------------------------------------------------------------------------
// the (small) schema the model sees
// ---------------------------------------------------------------------------------------------

// EVERY object below is closed (additionalProperties: false, named properties, typed array items, no open `{}` anywhere), so providers that
// validate or constrain function schemas (OpenAI strict-style, Gemini, Mistral, the OpenAI-compatible servers) accept it. The shapes list the
// fields a model uses; rarely-used options stay in file_spec_help and are still accepted by the full validation (parseFileSpec) when given at the
// documented spots. test/docgen/schema-providers.test.ts runs this schema through the real provider conversions.
const str = z.string()
const cell = z.union([str, z.number()])
const tableShape = z.object({ columns: z.array(str), rows: z.array(z.array(cell)) }).strict()
const chartShape = z
  .object({
    type: z.enum(['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'stacked_column']),
    title: str.optional(),
    categories: z.array(str),
    series: z.array(z.object({ name: str, values: z.array(z.number()) }).strict()),
    unit: str.optional(),
  })
  .strict()
const imageShape = z.object({ tab: str.optional(), file: str.optional() }).strict()
const bulletsShape = z.object({ heading: str.optional(), bullets: z.array(str) }).strict()
const blockShape = z
  .object({
    type: z.enum(['heading', 'paragraph', 'list', 'table', 'chart', 'image', 'quote', 'code', 'page_break']),
    level: z.number().optional(),
    text: str.optional(),
    items: z.array(str).optional(),
    ordered: z.boolean().optional(),
    table: tableShape.optional(),
    chart: chartShape.optional(),
    image: imageShape.optional(),
  })
  .strict()
const slideShape = z
  .object({
    layout: z.enum(['bullets', 'two_column', 'chart', 'table', 'big_numbers', 'cards', 'image', 'section', 'closing']),
    title: str,
    bullets: z.array(str).optional(),
    left: bulletsShape.optional(),
    right: bulletsShape.optional(),
    chart: chartShape.optional(),
    table: tableShape.optional(),
    takeaway: str.optional(),
    stats: z.array(z.object({ value: str, label: str }).strict()).optional(),
    cards: z.array(z.object({ heading: str, text: str }).strict()).optional(),
    image: imageShape.optional(),
    notes: str.optional(),
    source: str.optional(),
  })
  .strict()
const sheetCell = z.union([str, z.number(), z.boolean(), z.null(), z.object({ formula: str }).strict(), z.object({ text: str, url: str }).strict()])
const sheetShape = z
  .object({
    name: str,
    columns: z.array(
      z
        .object({
          header: str,
          type: str.optional(),
          currency: str.optional(),
          total: str.optional(),
        })
        .strict(),
    ),
    rows: z.array(z.array(sheetCell)),
    notes: z.array(str).optional(),
  })
  .strict()

const specShape = z
  .object({
    markdown: str.optional(),
    blocks: z.array(blockShape).optional(),
    slides: z.array(slideShape).optional(),
    sheets: z.array(sheetShape).optional(),
    columns: z.array(str).optional(),
    rows: z.array(z.array(cell)).optional(),
    sources: z.array(z.object({ title: str, url: str.optional() }).strict()).optional(),
    title: str.optional(),
    subtitle: str.optional(),
    theme: str.optional(),
    page: z.enum(['letter', 'a4']).optional(),
    cover: z.boolean().optional(),
  })
  .strict()

const fileArgs = z
  .object({
    format: z.enum(FILE_FORMATS).describe('docx = Word, pptx = PowerPoint, xlsx = Excel, pdf, csv / tsv / md = a plain table'),
    // optional on purpose: a small model puts the title inside spec, or leaves it out; the file is then titled from its own content (titleFromSpec)
    title: z.string().min(1).max(200).optional().describe('Title of the document, deck or workbook (also the default file name)'),
    spec: specShape.describe('The content, shaped by format (see the tool description)'),
    fileName: z.string().max(120).optional().describe('File name without folder; default: from the title'),
    saveAs: z.boolean().optional().describe('Open the Save dialog so the user picks the place; only when they asked to choose'),
  })
  .strict()

type FileArgs = z.infer<typeof fileArgs>

const helpArgs = z.object({ format: z.enum(FILE_FORMATS).describe('docx, pptx, xlsx, pdf, csv, tsv or md') }).strict()

type Parsed =
  | { format: 'docx' | 'pdf'; spec: DocumentSpec }
  | { format: 'pptx'; spec: PresentationSpec }
  | { format: 'xlsx'; spec: SpreadsheetSpec }
  | { format: 'csv' | 'tsv' | 'md'; spec: TableExportSpec }

const EXT: Record<DocFormat, string> = { docx: 'docx', pptx: 'pptx', xlsx: 'xlsx', pdf: 'pdf', csv: 'csv', tsv: 'tsv', md: 'md', txt: 'txt' }
const FALLBACK: Record<FileFormat, string> = { docx: 'Document', pdf: 'Document', pptx: 'Presentation', xlsx: 'Spreadsheet', csv: 'Table', tsv: 'Table', md: 'Table' }
const KIND_LABEL: Record<string, string> = { docx: 'Word document', pptx: 'PowerPoint deck', xlsx: 'Excel workbook', pdf: 'PDF', csv: 'CSV file', tsv: 'TSV file', md: 'Markdown file' }

/**
 * A title for a call that has none (campaign FIL-1: the 8B model put "title" inside spec, or left it out, and the call was refused four times in a row):
 * spec.title, else the first heading / slide / sheet, else nothing (the caller falls back to the format's default name).
 */
export function titleFromSpec(spec: unknown): string | undefined {
  if (!spec || typeof spec !== 'object') return undefined
  const s = spec as { title?: unknown; markdown?: unknown; slides?: unknown; sheets?: unknown; blocks?: unknown }
  const clip = (t: unknown): string | undefined => (typeof t === 'string' && t.trim() ? t.trim().slice(0, 120) : undefined)
  const first = (list: unknown, key: string): string | undefined => (Array.isArray(list) && list[0] && typeof list[0] === 'object' ? clip((list[0] as Record<string, unknown>)[key]) : undefined)
  const heading = typeof s.markdown === 'string' ? /^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/m.exec(s.markdown)?.[1] : undefined
  const block = Array.isArray(s.blocks) ? (s.blocks.find((b) => b && typeof b === 'object' && (b as { type?: unknown }).type === 'heading') as { text?: unknown } | undefined)?.text : undefined
  return clip(s.title) ?? clip(heading) ?? clip(block) ?? first(s.slides, 'title') ?? first(s.sheets, 'name')
}

/** Validates the spec for its format with the full schemas. Throws invalid_args with what to fix and the format's guidance. */
export function parseFileSpec(a: Pick<FileArgs, 'format' | 'spec'> & { title?: string | undefined }): Parsed {
  // a spec the closed schema accepted can still carry what only a forgiving reader understands (a column typed "weight"): mended before the full validation
  const mended = mendFileInput({ format: a.format, title: a.title, spec: a.spec }) as { format: FileFormat; spec: Record<string, unknown> }
  const format = a.format
  const spec = mended.spec ?? (a.spec as Record<string, unknown>)
  const title = a.title?.trim() || titleFromSpec(spec) || FALLBACK[format]
  const fail = (issues: z.core.$ZodIssue[]): never => {
    const lines = issues.slice(0, 6).map((i) => `- ${i.path.length ? i.path.join('.') : 'spec'}: ${i.message}`)
    throw new CdpToolError('invalid_args', `create_file: the ${format} spec has problems:\n${lines.join('\n')}${issues.length > 6 ? `\n- and ${issues.length - 6} more` : ''}\n\nHow to build it:\n${specHelp(format)}`)
  }
  if (format === 'docx' || format === 'pdf') {
    const r = documentSchema.safeParse({ ...spec, title })
    if (!r.success) return fail(r.error.issues)
    const hasMd = typeof r.data.markdown === 'string' && r.data.markdown.trim().length > 0
    const hasBlocks = Array.isArray(r.data.blocks) && r.data.blocks.length > 0
    if (!hasMd && !hasBlocks) throw new CdpToolError('invalid_args', `create_file: a ${format} needs a body: spec.markdown (headings, paragraphs, lists, tables) or spec.blocks.\n\n${specHelp(format)}`)
    if (hasMd && hasBlocks) throw new CdpToolError('invalid_args', 'create_file: give either spec.markdown or spec.blocks, not both.')
    return { format, spec: r.data }
  }
  if (format === 'pptx') {
    const r = presentationSchema.safeParse({ ...spec, title })
    return r.success ? { format, spec: r.data } : fail(r.error.issues)
  }
  if (format === 'xlsx') {
    const r = spreadsheetSchema.safeParse({ ...spec, title })
    return r.success ? { format, spec: r.data } : fail(r.error.issues)
  }
  // csv / tsv / md
  const r = tableExportSchema.safeParse({ format, title, columns: spec.columns, rows: spec.rows })
  return r.success ? { format, spec: r.data } : fail(r.error.issues)
}

function summaryOf(format: DocFormat, stats: Record<string, number>): string {
  const n = (v: number | undefined, one: string, many = `${one}s`) => (v === undefined ? '' : `${v} ${v === 1 ? one : many}`)
  switch (format) {
    case 'pptx':
      return [n(stats.slides, 'slide'), stats.charts ? n(stats.charts, 'chart') : '', stats.tables ? n(stats.tables, 'table') : ''].filter(Boolean).join(', ')
    case 'xlsx':
      return [n(stats.sheets, 'sheet'), n(stats.rows, 'row'), stats.formulas ? n(stats.formulas, 'formula') : ''].filter(Boolean).join(', ')
    case 'docx':
    case 'pdf':
      return [stats.pages ? n(stats.pages, 'page') : '', stats.tables ? n(stats.tables, 'table') : '', stats.charts ? n(stats.charts, 'chart') : '', stats.images ? n(stats.images, 'image') : ''].filter(Boolean).join(', ')
    default:
      return [n(stats.rows, 'row'), n(stats.columns, 'column')].filter(Boolean).join(', ')
  }
}

function pdfPageCount(bytes: Uint8Array): number | undefined {
  const s = Buffer.from(bytes).toString('latin1')
  const counts = [...s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)].map((m) => Number(m[1]))
  if (counts.length > 0) return Math.max(...counts)
  const pages = s.match(/\/Type\s*\/Page(?![s\w])/g)
  return pages ? pages.length : undefined
}

/** Every image reference in a spec (document blocks, slides), as live objects of the given (cloned) spec. */
function imageRefs(spec: unknown): ImageRefSpec[] {
  const out: ImageRefSpec[] = []
  const s = spec as { blocks?: Array<{ type: string; image?: ImageRefSpec }>; slides?: Array<{ layout: string; image?: ImageRefSpec }> }
  for (const b of s.blocks ?? []) if (b.type === 'image' && b.image) out.push(b.image)
  for (const sl of s.slides ?? []) if (sl.image) out.push(sl.image)
  return out
}

async function resolveImages(ctx: ToolContext, docs: DocumentHost, spec: unknown, warnings: string[]): Promise<ImageMap> {
  const map: ImageMap = {}
  const refs = imageRefs(spec)
  let n = 0
  for (const ref of refs) {
    ref.ref = undefined
    if (n >= MAX_IMAGES) {
      warnings.push(`Only the first ${MAX_IMAGES} images were included.`)
      break
    }
    try {
      let bytes: Uint8Array | undefined
      if (ref.tab) {
        const tab = await requireTab(ctx, ref.tab) // claimed tabs only; password / card / code fields are masked by the host
        bytes = await ctx.host.captureTab(tab.tabId, { quality: 70, mask: true })
      } else if (ref.file) {
        if (!docs.canRead(ref.file)) {
          warnings.push(`An image file was not included: ${path.basename(ref.file)} is not a file the user attached.`)
          continue
        }
        bytes = await docs.readFile(ref.file, MAX_IMAGE_BYTES)
      } else {
        warnings.push('An image block named neither a tab nor a file, so it was left out.')
        continue
      }
      const info = bytes && bytes.byteLength > 0 ? imageInfo(bytes) : undefined
      if (!bytes || !info) {
        warnings.push('An image was left out (it was empty or not a PNG / JPEG).')
        continue
      }
      const id = `img${++n}`
      map[id] = { data: bytes, ...info }
      ref.ref = id
    } catch (e) {
      if (ctx.signal.aborted) throw e
      warnings.push(`An image was left out: ${e instanceof Error ? e.message.slice(0, 120) : 'it could not be captured'}.`)
    }
  }
  return map
}

const titleOf = (p: Parsed, a: { title?: string | undefined; format: FileFormat }): string => ('title' in p.spec && p.spec.title ? stripInline(p.spec.title) : a.title ?? FALLBACK[a.format])

/** A file name from the model's own name, else from the title; the extension is always the format's. */
function nameFor(name: string | undefined, title: string, format: FileFormat): string {
  const stem = safeFileName(title, FALLBACK[format], 'x').slice(0, -2)
  return safeFileName(name ?? stem, FALLBACK[format], EXT[format])
}

async function render(p: Parsed, images: ImageMap, docs: DocumentHost): Promise<RenderResult> {
  switch (p.format) {
    case 'docx': {
      const { renderDocx } = await import('../docgen/docx')
      return renderDocx(p.spec, { images })
    }
    case 'pdf': {
      const { renderPdfHtml } = await import('../docgen/html')
      const page = renderPdfHtml(p.spec, { images })
      const bytes = await docs.printToPdf!(page.html, { pageSize: p.spec.page === 'a4' ? 'A4' : 'Letter', landscape: !!p.spec.landscape, title: page.title })
      const { MEDIA_TYPES } = await import('../docgen/spec')
      return { bytes, format: 'pdf', mediaType: MEDIA_TYPES.pdf, stats: page.stats, warnings: page.warnings }
    }
    case 'pptx': {
      const { renderPptx } = await import('../docgen/pptx')
      return renderPptx(p.spec, { images })
    }
    case 'xlsx': {
      const { renderXlsx } = await import('../docgen/xlsx')
      return renderXlsx(p.spec, { images })
    }
    default: {
      const { renderTableExport } = await import('../docgen/tables')
      return renderTableExport(p.spec)
    }
  }
}

// ---------------------------------------------------------------------------------------------
// create_file
// ---------------------------------------------------------------------------------------------

// A deck whose length is not what the person asked for ("a 5-slide deck", campaign FIL-1: the 8B model made one slide and called it done) is sent back ONCE
// with the number to fix and the shape to copy; after that it is saved as it is and the result says how far off it is, so a model that cannot count never loops and
// never ends with no file at all (run 11: two refusals, then the model gave up). One slide more than asked is accepted: people count the title slide or not.
const DECK_REFUSALS = new Map<string, number>()
const MAX_DECK_REFUSALS = 1

/** The sentence to send back (nothing is saved), or undefined when the deck is the length asked for, nothing was asked, or the model has been told twice. */
export function deckLengthProblem(ctx: Pick<ToolContext, 'runId' | 'userMessages'>, parsed: Parsed, warnings: string[]): string | undefined {
  if (parsed.format !== 'pptx') return undefined
  const wanted = requestedSlideCount((ctx.userMessages?.() ?? []).slice(-2))
  if (wanted === undefined) return undefined
  const titleSlide = parsed.spec.title_slide === false ? 0 : 1
  const have = parsed.spec.slides.length + titleSlide
  if (have === wanted || have === wanted + 1) return undefined
  const told = DECK_REFUSALS.get(ctx.runId) ?? 0
  if (told >= MAX_DECK_REFUSALS) {
    warnings.push(`The user asked for a ${wanted}-slide deck; this one has ${have}. Say so in your answer.`)
    return undefined
  }
  if (DECK_REFUSALS.size > 200) DECK_REFUSALS.clear()
  DECK_REFUSALS.set(ctx.runId, told + 1)
  const need = wanted - titleSlide
  return `The user asked for a ${wanted}-slide deck, but this one would have ${have} (${parsed.spec.slides.length} in spec.slides${titleSlide ? ' plus the automatic title slide' : ''}). Nothing was saved. Call create_file again with ${need} slides in spec.slides (one message per slide, using all the pages and values you collected). Shape: ${pptxExample(need)}`
}

const DESCRIPTION =
  'Make a file from what you found and save it for the user (Downloads\\Acira): docx (Word), pptx (PowerPoint), xlsx (Excel), pdf, or csv / tsv / md (a plain table). ' +
  'spec: docx / pdf = {markdown} (## headings, - bullets, | tables |; do not repeat the title) or {blocks} for charts and images; pptx = {slides}, one message per slide; xlsx = {sheets}, real numbers, a type per column, totals via "total" or {formula:"=B{row}*C{row}"}, row 1 is the header; csv / tsv / md = {columns, rows}. file_spec_help(format) has the details; a wrong spec returns what to fix.'

export const createFileTool: AciraTool<FileArgs> = {
  name: 'create_file',
  description: DESCRIPTION,
  inputSchema: fileArgs,
  repairInput: mendFileInput,
  effect: 'write',
  async facts(ctx, args): Promise<ActionFacts> {
    const docs = docsOf(ctx, args.format)
    const parsed = parseFileSpec(args) // a bad spec is refused here, before anything is approved or written
    // the name is shown on the card and in the log: made from the scrubbed title / name so a secret never appears there either
    const fileName = nameFor(args.fileName === undefined ? undefined : scrubFor(ctx.host, args.fileName), scrubFor(ctx.host, titleOf(parsed, args)), args.format)
    // a screenshot taken for the file belongs to a tab (and so an account): the account checks apply to the file too
    let profileId: string | undefined
    let origin: string | undefined
    let url: string | undefined
    const tabRef = imageRefs(parsed.spec).find((r) => r.tab)
    if (tabRef?.tab) {
      const tab = await requireTab(ctx, tabRef.tab)
      profileId = tab.profileId
      url = tab.url
      try {
        origin = new URL(tab.url).origin
      } catch {
        origin = undefined
      }
    }
    return {
      tool: 'create_file',
      kind: 'file_write',
      effect: 'write',
      ...(profileId ? { profileId } : {}),
      ...(origin ? { origin } : {}),
      ...(url ? { url } : {}),
      files: [path.join(docs.outputDir(), fileName)],
      fileWrite: { format: args.format, fileName, folder: args.saveAs ? 'dialog' : 'output', text: collectText(parsed.spec) },
    }
  },
  async run(ctx, args): Promise<ToolResult> {
    let wrote = false
    try {
      const docs = docsOf(ctx, args.format)
      const format = args.format
      const parsed = parseFileSpec(args)
      const warnings: string[] = []
      const deckProblem = deckLengthProblem(ctx, parsed, warnings)
      if (deckProblem) return err('invalid_args', deckProblem, 'not_sent')
      // 1. the secret scrub: nothing the agent saw as a secret may land in a file (the file NAME included: it is made from the scrubbed title)
      const scrubbed = scrubStrings(parsed.spec, (t) => scrubFor(ctx.host, t))
      if (scrubbed.redacted > 0) warnings.push(`${scrubbed.redacted} piece(s) of text looked like a secret (a password, key or card number) and were replaced with [REDACTED].`)
      const clean = { ...parsed, spec: scrubbed.value } as Parsed
      const fileName = nameFor(args.fileName === undefined ? undefined : scrubFor(ctx.host, args.fileName), titleOf(clean, { ...args, title: scrubFor(ctx.host, args.title ?? '') }), format)
      // 2. images (screenshots of claimed tabs, files the user attached)
      const images = await resolveImages(ctx, docs, clean.spec, warnings)
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the file was written.', 'not_sent')
      // 3. render
      const result = await render(clean, images, docs)
      warnings.push(...result.warnings)
      if (result.bytes.byteLength === 0) return err('internal', 'The file came out empty.', 'not_sent', true)
      if (result.bytes.byteLength > MAX_OUTPUT_BYTES) return err('invalid_args', `The file would be ${(result.bytes.byteLength / 1048576).toFixed(1)} MB (the limit is ${MAX_OUTPUT_BYTES / 1048576} MB). Make it smaller: fewer images, rows or slides, or split it into several files.`, 'not_sent')
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the file was written.', 'not_sent')
      // 4. save (never replaces a file; a taken name gets " (2)")
      wrote = true
      const saved = await docs.save({ fileName, bytes: result.bytes, mediaType: result.mediaType, mode: args.saveAs ? 'dialog' : 'output', runId: ctx.runId })
      if ('canceled' in saved) {
        return err('denied_by_user', 'The user closed the Save dialog without saving, so nothing was written. Tell them; offer to save it in the Acira folder instead.', 'not_sent')
      }
      const stats = { ...result.stats }
      if (format === 'pdf') {
        const pages = pdfPageCount(result.bytes)
        if (pages) stats.pages = pages
      }
      const summary = summaryOf(format, stats)
      const file: StepFile = {
        name: saved.name,
        path: saved.path,
        format,
        bytes: saved.bytes,
        ...(summary ? { summary } : {}),
        folder: path.basename(saved.folder || path.dirname(saved.path)),
      }
      const kb = saved.bytes < 1024 * 1024 ? `${Math.max(1, Math.round(saved.bytes / 1024))} KB` : `${(saved.bytes / 1048576).toFixed(1)} MB`
      const missing = stillWanted(ctx, format)
      const lines = [
        `Saved ${saved.name} (${KIND_LABEL[format] ?? format}${summary ? `, ${summary}` : ''}, ${kb}) to ${saved.folder || path.dirname(saved.path)}${saved.renamed ? ' (the name was taken, so it got a number)' : ''}.`,
        missing.length > 0
          ? `Not finished: the user also asked for ${missing.map((f) => { const l = KIND_LABEL[f] ?? f; return `${/^[AEIOU]/i.test(l) ? 'an' : 'a'} ${l} (format "${f}")` }).join(' and ')}. Make ${missing.length > 1 ? 'them' : 'it'} now with create_file, before you answer. Then say in two or three sentences what is in each file (the user sees file cards; do not paste the content).`
          : 'The user sees a file card with Open and Show in folder. Do not paste the file content again: say in two or three sentences what is in it and name the file.',
        ...(warnings.length ? [`Notes: ${warnings.slice(0, 8).join(' | ')}`] : []),
      ]
      return ok({ text: lines.join('\n'), file, stats, warnings }, 'done')
    } catch (error) {
      return toToolErr(error, { writes: wrote ? 1 : 0 })
    }
  },
}

// Per run: the formats already saved. Campaign FIL-1 (qwen3:8b, "a comparison spreadsheet and a 5-slide deck"): the deck was saved first, its result said
// "say in two or three sentences what is in it", and the model wrapped up without the spreadsheet. The result of a save now names the files still owed.
const savedFormats = new Map<string, Set<string>>()

/** The formats the person's last messages ask for that this run has not saved yet (after recording `format` as saved). */
export function stillWanted(ctx: Pick<ToolContext, 'runId' | 'userMessages'>, format: string): FileFormat[] {
  const key = ctx.runId || ''
  const done = savedFormats.get(key) ?? new Set<string>()
  done.add(format)
  savedFormats.delete(key)
  savedFormats.set(key, done)
  while (savedFormats.size > 200) savedFormats.delete(savedFormats.keys().next().value as string)
  const asked = fileIntent((ctx.userMessages?.() ?? []).slice(-2), false).formats // the same reading the prompt's list of files uses
  return asked.filter((f) => !done.has(f))
}

function docsOf(ctx: ToolContext, format: FileFormat): DocumentHost {
  const docs = ctx.host.documents
  if (!docs) throw new CdpToolError('invalid_args', 'create_file: saving files is not available in this browser build.')
  if (format === 'pdf' && !docs.printToPdf) throw new CdpToolError('invalid_args', 'create_file: this browser build cannot make PDFs. Offer a Word document (format docx) instead.')
  return docs
}

// ---------------------------------------------------------------------------------------------
// file_spec_help
// ---------------------------------------------------------------------------------------------

export const fileSpecHelpTool: AciraTool<z.infer<typeof helpArgs>> = {
  name: 'file_spec_help',
  description: 'How to build the spec for create_file in one format: every layout, column type, option and limit. Call it once before the first file of a format, or when create_file reports a problem.',
  inputSchema: helpArgs,
  effect: 'read',
  async facts(): Promise<ActionFacts> {
    return { tool: 'file_spec_help', kind: 'meta', effect: 'read' }
  },
  async run(_ctx, args) {
    return ok({ text: specHelp(args.format) })
  },
}

/** Fresh array of the file tools: create_file and file_spec_help (offered only on file intent). */
export function createDocumentTools(): AciraTool[] {
  return [createFileTool, fileSpecHelpTool] as AciraTool[]
}
