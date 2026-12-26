// SPDX-License-Identifier: AGPL-3.0-only
// D2: the typed specs the model fills to produce a file. The model never writes OOXML or code: it describes the CONTENT (headings,
// paragraphs, lists, tables, charts, slides, sheets) and a deterministic generator makes the file with a designed default theme.
// Every limit here is a hard cap: a spec that is too big is refused with a message that says how to split it.

import { z } from 'zod'

export const DOC_FORMATS = ['docx', 'pptx', 'xlsx', 'pdf', 'csv', 'md', 'tsv', 'txt'] as const
export type DocFormat = (typeof DOC_FORMATS)[number]

export const THEME_IDS = ['ocean', 'forest', 'graphite', 'berry', 'sunset', 'slate'] as const
export type ThemeId = (typeof THEME_IDS)[number]

const hex = z
  .string()
  .regex(/^#?[0-9a-fA-F]{6}$/, 'a 6-digit hex color such as 1F4E79')
  .describe('6-digit hex color, with or without #')

const theme = z.enum(THEME_IDS).optional().describe('Color theme: ocean (default, blue), forest, graphite, berry, sunset, slate.')
const accent = hex.optional().describe('Optional accent color override.')

const inline = (max: number) => z.string().max(max)

// ---------------------------------------------------------------------------------------------
// shared: tables, charts, images
// ---------------------------------------------------------------------------------------------

export const cellSchema = z.union([z.string().max(3000), z.number().finite(), z.boolean(), z.null()])
export type Cell = z.infer<typeof cellSchema>

export const tableSchema = z
  .object({
    columns: z.array(z.string().max(160)).min(1).max(24).describe('Column headers.'),
    rows: z.array(z.array(cellSchema).max(24)).max(600).describe('Rows of cells (text or numbers). Numbers are right-aligned.'),
    align: z.array(z.enum(['left', 'center', 'right'])).max(24).optional().describe('Optional per-column alignment.'),
    widths: z.array(z.number().positive().max(100)).max(24).optional().describe('Optional relative column widths (for example [3,1,1]).'),
    caption: z.string().max(300).optional().describe('Short caption shown above the table.'),
    note: z.string().max(800).optional().describe('Small note shown below the table (units, source).'),
  })
  .strict()
export type TableSpec = z.infer<typeof tableSchema>

export const CHART_TYPES = ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'stacked_column'] as const
export const chartSchema = z
  .object({
    type: z.enum(CHART_TYPES).describe('column = vertical bars, bar = horizontal bars, line, area, pie, doughnut, stacked_column.'),
    title: z.string().max(200).optional(),
    categories: z.array(z.string().max(80)).min(1).max(40).describe('Category labels (x axis, or one slice each for a pie).'),
    series: z
      .array(z.object({ name: z.string().max(80), values: z.array(z.number().finite()).max(40) }).strict())
      .min(1)
      .max(8)
      .describe('Data series; each needs one value per category. Pie / doughnut use the first series.'),
    unit: z.string().max(20).optional().describe('Unit shown in labels, for example "$", "%" or "ms".'),
    caption: z.string().max(300).optional(),
  })
  .strict()
export type ChartSpec = z.infer<typeof chartSchema>

export const imageRefSchema = z
  .object({
    tab: z.string().max(80).optional().describe('Tab id from the tabs tool: the image is a fresh screenshot of that tab (password / card fields are masked). Only when the user asked for screenshots.'),
    file: z.string().max(1024).optional().describe('Absolute path of an image file the user attached.'),
    caption: z.string().max(300).optional(),
    alt: z.string().max(300).optional().describe('Alt text describing the image.'),
    width: z.number().min(10).max(100).optional().describe('Width as a percentage of the page width (default 80).'),
    /** Set by the tool after it resolved tab / file (never by the model). */
    ref: z.string().max(40).optional(),
  })
  .strict()
export type ImageRefSpec = z.infer<typeof imageRefSchema>

// ---------------------------------------------------------------------------------------------
// documents (docx / pdf)
// ---------------------------------------------------------------------------------------------

export const blockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heading'), level: z.number().int().min(1).max(3), text: inline(300) }).strict(),
  z.object({ type: z.literal('paragraph'), text: inline(6000).describe('Text. **bold**, *italic*, `code` and [label](https://url) work inside it.') }).strict(),
  z
    .object({
      type: z.literal('list'),
      items: z.array(inline(1500)).min(1).max(80),
      ordered: z.boolean().optional(),
      levels: z.array(z.number().int().min(0).max(2)).max(80).optional().describe('Optional indent level (0-2) per item for nested lists.'),
    })
    .strict(),
  z.object({ type: z.literal('table'), table: tableSchema }).strict(),
  z.object({ type: z.literal('chart'), chart: chartSchema }).strict(),
  z.object({ type: z.literal('image'), image: imageRefSchema }).strict(),
  z.object({ type: z.literal('quote'), text: inline(2000), source: inline(300).optional() }).strict(),
  z.object({ type: z.literal('code'), text: inline(6000) }).strict(),
  z.object({ type: z.literal('page_break') }).strict(),
])
export type Block = z.infer<typeof blockSchema>

export const sourceSchema = z
  .object({ title: z.string().max(300), url: z.string().max(2048).optional(), accessed: z.string().max(40).optional() })
  .strict()
export type SourceSpec = z.infer<typeof sourceSchema>

export const documentSchema = z
  .object({
    title: z.string().min(1).max(200).describe('Document title: plain words naming the subject and purpose.'),
    subtitle: z.string().max(300).optional(),
    author: z.string().max(120).optional(),
    date: z.string().max(60).optional().describe('Shown on the title block; default today.'),
    markdown: z
      .string()
      .max(200_000)
      .optional()
      .describe('The body as Markdown: # headings, paragraphs, - bullets, 1. numbered lists, | pipe | tables |, > quotes, ``` code ```, **bold**, *italic*, [links](https://...). Do NOT repeat the title as a # heading. Use either markdown or blocks.'),
    blocks: z.array(blockSchema).max(400).optional().describe('The body as typed blocks (heading, paragraph, list, table, chart, image, quote, code, page_break). Use either markdown or blocks.'),
    sources: z.array(sourceSchema).max(60).optional().describe('Sources, numbered in order: cite them in the text as [1], [2].'),
    theme,
    accent,
    page: z.enum(['letter', 'a4']).optional().describe('Page size (default letter).'),
    landscape: z.boolean().optional(),
    cover: z.boolean().optional().describe('A separate title page (default false: the title block sits on page 1).'),
    contents: z.boolean().optional().describe('A short contents list of the headings after the title block (no page numbers).'),
  })
  .strict()
export type DocumentSpec = z.infer<typeof documentSchema>

// ---------------------------------------------------------------------------------------------
// presentations (pptx)
// ---------------------------------------------------------------------------------------------

const bullets = z.array(inline(400)).min(1).max(24)
const slideCommon = {
  notes: z.string().max(4000).optional().describe('Speaker notes (also the place for sources of the slide).'),
  source: z.string().max(400).optional().describe('One short visible footnote, for example "Source: vendor price pages, 16 Nov 2026".'),
}

export const slideSchema = z.discriminatedUnion('layout', [
  z.object({ layout: z.literal('section'), title: inline(160), subtitle: inline(300).optional(), ...slideCommon }).strict(),
  z.object({ layout: z.literal('bullets'), title: inline(160), bullets, image: imageRefSchema.optional(), ...slideCommon }).strict(),
  z
    .object({
      layout: z.literal('two_column'),
      title: inline(160),
      left: z.object({ heading: inline(120).optional(), bullets }).strict(),
      right: z.object({ heading: inline(120).optional(), bullets }).strict(),
      ...slideCommon,
    })
    .strict(),
  z.object({ layout: z.literal('chart'), title: inline(160), chart: chartSchema, takeaway: inline(300).optional().describe('One sentence that says what the chart shows.'), ...slideCommon }).strict(),
  z.object({ layout: z.literal('table'), title: inline(160), table: tableSchema, takeaway: inline(300).optional(), ...slideCommon }).strict(),
  z
    .object({
      layout: z.literal('big_numbers'),
      title: inline(160),
      stats: z.array(z.object({ value: inline(24), label: inline(120), note: inline(200).optional() }).strict()).min(1).max(4),
      ...slideCommon,
    })
    .strict(),
  z.object({ layout: z.literal('image'), title: inline(160), image: imageRefSchema, ...slideCommon }).strict(),
  z
    .object({
      layout: z.literal('cards'),
      title: inline(160),
      cards: z.array(z.object({ heading: inline(80), text: inline(300) }).strict()).min(2).max(4).describe('Two to four short cards (options, pillars, steps).'),
      ...slideCommon,
    })
    .strict(),
  z.object({ layout: z.literal('closing'), title: inline(160), bullets: bullets.optional(), ...slideCommon }).strict(),
])
export type SlideSpec = z.infer<typeof slideSchema>

export const presentationSchema = z
  .object({
    title: z.string().min(1).max(200).describe('Deck title (used on the title slide).'),
    subtitle: z.string().max(300).optional(),
    author: z.string().max(120).optional(),
    date: z.string().max(60).optional(),
    slides: z.array(slideSchema).min(1).max(40).describe('Slides after the title slide (the tool adds the title slide).'),
    title_slide: z.boolean().optional().describe('Add a title slide from title / subtitle (default true).'),
    theme,
    accent,
    dark_title: z.boolean().optional().describe('Dark title and closing slides (default true).'),
  })
  .strict()
export type PresentationSpec = z.infer<typeof presentationSchema>

// ---------------------------------------------------------------------------------------------
// spreadsheets (xlsx)
// ---------------------------------------------------------------------------------------------

export const COLUMN_TYPES = ['text', 'number', 'integer', 'currency', 'percent', 'date', 'datetime', 'url'] as const

export const sheetCellSchema = z.union([
  z.string().max(5000),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.object({ formula: z.string().max(500).describe('A formula starting with =, for example =SUM(B2:B9). Only common functions are allowed.') }).strict(),
  z.object({ text: z.string().max(2000), url: z.string().max(2048) }).strict(),
])
export type SheetCell = z.infer<typeof sheetCellSchema>

export const AGGREGATES = ['sum', 'average', 'min', 'max', 'count'] as const

export const sheetSchema = z
  .object({
    name: z.string().min(1).max(31).describe('Sheet tab name (max 31 characters; no : \\ / ? * [ ]).'),
    columns: z
      .array(
        z
          .object({
            header: z.string().min(1).max(120),
            type: z.enum(COLUMN_TYPES).optional().describe('Cell type; numbers must be real numbers (1299.99), never "1,299.99". currency needs the currency code.'),
            currency: z.string().regex(/^[A-Za-z]{3}$/).optional().describe('ISO code for currency columns (USD, EUR, GBP).'),
            decimals: z.number().int().min(0).max(6).optional(),
            width: z.number().min(4).max(80).optional().describe('Column width in characters; default fits the content.'),
            wrap: z.boolean().optional().describe('Wrap long text in this column.'),
            total: z.enum(AGGREGATES).optional().describe('Add a totals row with a real formula (sum, average, min, max, count) for this column.'),
          })
          .strict(),
      )
      .min(1)
      .max(60),
    rows: z
      .array(z.array(sheetCellSchema).max(60))
      .max(20_000)
      .describe('Rows of cells. Row 1 of the sheet is the header row, so the first data row is row 2. Dates as "2026-11-16". Calculated cells: {"formula":"=B{row}*C{row}"} where {row} becomes that row\'s own number.'),
    notes: z.array(z.string().max(1000)).max(40).optional().describe('Notes under the table (assumptions, sources).'),
    freeze: z.boolean().optional().describe('Freeze the header row (default true).'),
    filter: z.boolean().optional().describe('Add filter buttons to the header (default true).'),
    bars: z.array(z.string().max(120)).max(6).optional().describe('Headers of numeric columns to show as in-cell data bars.'),
  })
  .strict()
export type SheetSpec = z.infer<typeof sheetSchema>

export const spreadsheetSchema = z
  .object({
    title: z.string().max(200).optional().describe('Workbook title (file properties and the file name).'),
    author: z.string().max(120).optional(),
    sheets: z.array(sheetSchema).min(1).max(16),
    sources: z.array(sourceSchema).max(60).optional().describe('Adds a Sources sheet.'),
    theme,
    accent,
  })
  .strict()
export type SpreadsheetSpec = z.infer<typeof spreadsheetSchema>

// ---------------------------------------------------------------------------------------------
// table export (csv / tsv / md)
// ---------------------------------------------------------------------------------------------

export const tableExportSchema = z
  .object({
    format: z.enum(['csv', 'tsv', 'md']).describe('csv (comma separated, UTF-8 with BOM for Excel), tsv, or md (a Markdown table).'),
    columns: z.array(z.string().max(160)).min(1).max(60),
    rows: z.array(z.array(cellSchema).max(60)).max(50_000),
    title: z.string().max(200).optional().describe('Used for md (a heading above the table).'),
  })
  .strict()
export type TableExportSpec = z.infer<typeof tableExportSchema>

// ---------------------------------------------------------------------------------------------
// results
// ---------------------------------------------------------------------------------------------

export interface ResolvedImage {
  data: Uint8Array
  mediaType: 'image/png' | 'image/jpeg'
  width: number
  height: number
}
export type ImageMap = Record<string, ResolvedImage>

export interface RenderResult {
  bytes: Uint8Array
  format: DocFormat
  mediaType: string
  /** Pages (pdf), slides (pptx), sheets (xlsx), rows (csv) ... for the receipt line. */
  stats: Record<string, number>
  warnings: string[]
}

export const MEDIA_TYPES: Record<DocFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  md: 'text/markdown',
  txt: 'text/plain',
}
