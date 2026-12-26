// SPDX-License-Identifier: AGPL-3.0-only
// D2: Word documents. Built with the `docx` library (MIT) from the typed spec: real Title / Heading styles (navigation pane works),
// real list numbering (never typed bullets), page numbers, tables with explicit widths + repeated header row + light borders,
// native editable charts, sources with live links. Fonts: Calibri throughout.

import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  PageNumber,
  Packer,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx'
import { ChartRun } from 'docx/charts'
import { type DocumentSpec, type Block, type ChartSpec, type ImageMap, MEDIA_TYPES, type RenderResult, type TableSpec } from './spec'
import { type Palette, lighten, paletteFor, readableOn } from './themes'
import { cellText, columnAlign, columnWeights, markdownToBlocks, numberFormatCode, parseInline, safeHttpUrl, stripInline, todayLabel } from './text'

type Child = Paragraph | Table
type Align = (typeof AlignmentType)[keyof typeof AlignmentType]

const PAGE = {
  letter: { width: 12240, height: 15840 },
  a4: { width: 11906, height: 16838 },
} as const
const SIDE_MARGIN = 1296 // 0.9 in
const TWIP_PER_PX = 15

const ALIGN: Record<'left' | 'center' | 'right', Align> = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT }

export interface DocxOptions {
  images?: ImageMap
  now?: number
}

interface Ctx {
  p: Palette
  contentWidth: number
  images: ImageMap
  numbering: Array<{ reference: string }>
  nextList: number
  warnings: string[]
  counts: { tables: number; charts: number; images: number; headings: number; paragraphs: number }
}

// ---------------------------------------------------------------------------------------------
// runs
// ---------------------------------------------------------------------------------------------

interface RunStyle {
  size?: number
  color?: string
  bold?: boolean
  italics?: boolean
}

function runsFor(text: string, base: RunStyle = {}): Array<TextRun | ExternalHyperlink> {
  const out: Array<TextRun | ExternalHyperlink> = []
  for (const r of parseInline(text)) {
    const style = {
      text: r.text,
      ...(base.size ? { size: base.size } : {}),
      ...(base.color ? { color: base.color } : {}),
      bold: r.bold || base.bold || undefined,
      italics: r.italic || base.italics || undefined,
      strike: r.strike || undefined,
      ...(r.code ? { font: 'Consolas', shading: { type: ShadingType.CLEAR, fill: 'F0F2F5', color: 'auto' } } : {}),
    }
    if (r.link) {
      out.push(new ExternalHyperlink({ link: r.link, children: [new TextRun({ ...style, style: 'Hyperlink' })] }))
    } else out.push(new TextRun(style))
  }
  if (out.length === 0) out.push(new TextRun({ text: '', ...(base.size ? { size: base.size } : {}) }))
  return out
}

// ---------------------------------------------------------------------------------------------
// blocks
// ---------------------------------------------------------------------------------------------

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3]

function heading(ctx: Ctx, level: number, text: string): Paragraph {
  ctx.counts.headings++
  return new Paragraph({ heading: HEADINGS[Math.min(3, Math.max(1, level)) - 1], keepNext: true, children: runsFor(text) })
}

function list(ctx: Ctx, items: string[], ordered: boolean, levels?: number[]): Paragraph[] {
  let reference = 'bullets'
  if (ordered) {
    reference = `numbers-${++ctx.nextList}`
    ctx.numbering.push({ reference })
  }
  return items.map(
    (text, i) =>
      new Paragraph({
        numbering: { reference, level: Math.min(2, levels?.[i] ?? 0) },
        spacing: { after: 60 },
        children: runsFor(text),
      }),
  )
}

function tableWidths(ctx: Ctx, t: TableSpec): number[] {
  const weights = columnWeights(t)
  const sum = weights.reduce((a, b) => a + b, 0)
  const min = Math.min(900, Math.floor(ctx.contentWidth / t.columns.length))
  let widths = weights.map((w) => Math.max(min, Math.round((w / sum) * ctx.contentWidth)))
  // normalize so the columns add up to the content width exactly (Word wants columnWidths to sum to the table width)
  const total = widths.reduce((a, b) => a + b, 0)
  const diff = ctx.contentWidth - total
  const widest = widths.indexOf(Math.max(...widths))
  widths = widths.map((w, i) => (i === widest ? w + diff : w))
  return widths
}

const BORDER = (color: string) => ({ style: BorderStyle.SINGLE, size: 4, color })

function table(ctx: Ctx, t: TableSpec): Child[] {
  ctx.counts.tables++
  const out: Child[] = []
  const widths = tableWidths(ctx, t)
  const border = BORDER(ctx.p.border)
  const borders = { top: border, bottom: border, left: border, right: border }
  const headFill = ctx.p.primary
  const headText = readableOn(headFill)
  const compact = t.columns.length > 6
  const size = compact ? 18 : 20
  if (t.caption) {
    out.push(new Paragraph({ keepNext: true, spacing: { before: 200, after: 80 }, children: runsFor(t.caption, { bold: true, size: 20, color: ctx.p.primary }) }))
  }
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: t.columns.map(
      (c, i) =>
        new TableCell({
          width: { size: widths[i]!, type: WidthType.DXA },
          verticalAlign: VerticalAlign.CENTER,
          shading: { type: ShadingType.CLEAR, fill: headFill, color: 'auto' },
          margins: { top: 80, bottom: 80, left: 110, right: 110 },
          borders,
          children: [new Paragraph({ alignment: ALIGN[columnAlign(t, i)] === AlignmentType.RIGHT ? AlignmentType.RIGHT : AlignmentType.LEFT, children: runsFor(c, { bold: true, size, color: headText }) })],
        }),
    ),
  })
  const rows = t.rows.map(
    (row, r) =>
      new TableRow({
        cantSplit: true,
        children: t.columns.map(
          (_c, i) =>
            new TableCell({
              width: { size: widths[i]!, type: WidthType.DXA },
              verticalAlign: VerticalAlign.CENTER,
              shading: { type: ShadingType.CLEAR, fill: r % 2 === 1 ? ctx.p.tint : 'FFFFFF', color: 'auto' },
              margins: { top: 70, bottom: 70, left: 110, right: 110 },
              borders,
              children: [new Paragraph({ alignment: ALIGN[columnAlign(t, i)], children: runsFor(typeof row[i] === 'string' ? (row[i] as string) : cellText(row[i]), { size }) })],
            }),
        ),
      }),
  )
  out.push(
    new Table({
      width: { size: ctx.contentWidth, type: WidthType.DXA },
      columnWidths: widths,
      layout: TableLayoutType.FIXED,
      rows: [header, ...rows],
    }),
  )
  out.push(new Paragraph({ spacing: { before: 0, after: t.note ? 40 : 160 }, children: t.note ? runsFor(t.note, { size: 17, color: ctx.p.muted, italics: true }) : [] }))
  if (t.note) out.push(new Paragraph({ spacing: { after: 120 }, children: [] }))
  return out
}

function chart(ctx: Ctx, c: ChartSpec): Child[] {
  ctx.counts.charts++
  const out: Child[] = []
  const colors = ctx.p.chart
  const width = Math.min(600, Math.floor(ctx.contentWidth / TWIP_PER_PX))
  const height = Math.round(width * 0.56)
  const pie = c.type === 'pie' || c.type === 'doughnut'
  const many = c.categories.length > 12 || c.series.length > 3
  const fmt = numberFormatCode(c.series.flatMap((s) => s.values), c.unit)
  const common = {
    ...(c.title ? { title: c.title } : {}),
    transformation: { width, height },
    altText: { name: 'Chart', title: c.title ?? 'Chart', description: `${c.type} chart: ${c.series.map((s) => s.name).join(', ')} by ${c.categories.slice(0, 6).join(', ')}` },
    legend: c.series.length > 1 || pie ? ({ position: 'bottom' } as const) : (false as const),
  }
  const seriesOf = (s: ChartSpec['series']) => s.map((x, i) => ({ name: x.name, values: x.values.slice(0, c.categories.length), color: colors[i % colors.length]! }))
  let run: ChartRun
  if (pie) {
    const first = c.series[0]!
    run = new ChartRun({
      ...common,
      type: c.type as 'pie' | 'doughnut',
      categories: c.categories,
      series: [{ name: first.name, values: first.values.slice(0, c.categories.length).map((v) => Math.max(0, v)), colors: c.categories.map((_x, i) => colors[i % colors.length]!) }],
      dataLabels: { percentage: true, position: 'outsideEnd' } as never,
    } as never)
  } else {
    const type = c.type === 'stacked_column' ? 'column' : c.type
    run = new ChartRun({
      ...common,
      type,
      categories: c.categories,
      series: seriesOf(c.series),
      ...(c.type === 'stacked_column' ? { stacking: 'stacked' } : {}),
      ...(many ? {} : { dataLabels: { value: true, position: type === 'line' ? 'above' : 'outsideEnd', numberFormat: fmt } }),
      valueAxis: { gridlines: true, numberFormat: fmt },
    } as never)
  }
  out.push(new Paragraph({ keepNext: !!c.caption, alignment: AlignmentType.CENTER, spacing: { before: 160, after: c.caption ? 40 : 160 }, children: [run] }))
  if (c.caption) out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: runsFor(c.caption, { size: 18, color: ctx.p.muted, italics: true }) }))
  return out
}

function image(ctx: Ctx, ref: { ref?: string; width?: number; caption?: string; alt?: string }): Child[] {
  const img = ref.ref ? ctx.images[ref.ref] : undefined
  if (!img) {
    ctx.warnings.push('An image could not be included (it was not available).')
    return []
  }
  ctx.counts.images++
  const maxW = Math.floor(ctx.contentWidth / TWIP_PER_PX)
  const w = Math.max(60, Math.round((maxW * (ref.width ?? 80)) / 100))
  const h = Math.min(560, Math.round((w * img.height) / img.width))
  const w2 = Math.round((h * img.width) / img.height)
  const out: Child[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: !!ref.caption,
      spacing: { before: 160, after: ref.caption ? 40 : 160 },
      children: [
        new ImageRun({
          type: img.mediaType === 'image/png' ? 'png' : 'jpg',
          data: img.data,
          transformation: { width: Math.min(w, w2), height: h },
          altText: { name: 'Image', title: ref.alt ?? ref.caption ?? 'Image', description: ref.alt ?? ref.caption ?? 'Image' },
        }),
      ],
    }),
  ]
  if (ref.caption) out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: runsFor(ref.caption, { size: 18, color: ctx.p.muted, italics: true }) }))
  return out
}

function blocksToChildren(ctx: Ctx, blocks: Block[]): Child[] {
  const out: Child[] = []
  for (const b of blocks) {
    switch (b.type) {
      case 'heading':
        out.push(heading(ctx, b.level, b.text))
        break
      case 'paragraph':
        ctx.counts.paragraphs++
        out.push(new Paragraph({ children: runsFor(b.text) }))
        break
      case 'list':
        out.push(...list(ctx, b.items, !!b.ordered, b.levels))
        out.push(new Paragraph({ spacing: { after: 60 }, children: [] }))
        break
      case 'table':
        out.push(...table(ctx, b.table))
        break
      case 'chart':
        out.push(...chart(ctx, b.chart))
        break
      case 'image':
        out.push(...image(ctx, b.image))
        break
      case 'quote':
        out.push(
          new Paragraph({
            indent: { left: 400 },
            border: { left: { style: BorderStyle.SINGLE, size: 18, color: ctx.p.accent, space: 12 } },
            spacing: { before: 120, after: b.source ? 40 : 160 },
            children: runsFor(b.text, { italics: true, color: '3A4553' }),
          }),
        )
        if (b.source) out.push(new Paragraph({ indent: { left: 400 }, spacing: { after: 160 }, children: runsFor(`- ${b.source}`, { size: 18, color: ctx.p.muted }) }))
        break
      case 'code':
        for (const line of b.text.split('\n').slice(0, 300)) {
          out.push(
            new Paragraph({
              spacing: { after: 0, line: 252 },
              shading: { type: ShadingType.CLEAR, fill: 'F0F2F5', color: 'auto' },
              indent: { left: 120, right: 120 },
              children: [new TextRun({ text: line.length ? line : ' ', font: 'Consolas', size: 19 })],
            }),
          )
        }
        out.push(new Paragraph({ spacing: { after: 120 }, children: [] }))
        break
      case 'page_break':
        out.push(new Paragraph({ pageBreakBefore: true, children: [] }))
        break
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// the document
// ---------------------------------------------------------------------------------------------

function listLevels(): Array<{ level: number; format: (typeof LevelFormat)[keyof typeof LevelFormat]; text: string; alignment: Align; style: { paragraph: { indent: { left: number; hanging: number } } } }> {
  const marks = ['•', '–', '▪']
  return [0, 1, 2].map((level) => ({
    level,
    format: LevelFormat.BULLET,
    text: marks[level]!,
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 540 + level * 360, hanging: 270 } } },
  }))
}

function numberLevels() {
  const fmts = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN]
  return [0, 1, 2].map((level) => ({
    level,
    format: fmts[level]!,
    text: `%${level + 1}.`,
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 540 + level * 360, hanging: 360 } } },
  }))
}

export function documentBlocks(spec: DocumentSpec): Block[] {
  if (spec.blocks && spec.blocks.length > 0) return spec.blocks
  return markdownToBlocks(spec.markdown ?? '')
}

export async function renderDocx(spec: DocumentSpec, opts: DocxOptions = {}): Promise<RenderResult> {
  const p = paletteFor(spec.theme, spec.accent)
  const size = PAGE[spec.page ?? 'letter']
  const landscape = !!spec.landscape
  const pageW = landscape ? size.height : size.width
  const ctx: Ctx = {
    p,
    contentWidth: pageW - SIDE_MARGIN * 2,
    images: opts.images ?? {},
    numbering: [],
    nextList: 0,
    warnings: [],
    counts: { tables: 0, charts: 0, images: 0, headings: 0, paragraphs: 0 },
  }
  const blocks = documentBlocks(spec)
  const body = blocksToChildren(ctx, blocks)
  const title = stripInline(spec.title)
  const dateText = spec.date ?? todayLabel(opts.now)
  const meta = [spec.author, dateText].filter(Boolean).join('  ·  ')

  const titleBlock: Child[] = [
    new Paragraph({ style: 'Title', children: [new TextRun({ text: title })] }),
    ...(spec.subtitle ? [new Paragraph({ style: 'Subtitle', children: runsFor(spec.subtitle) })] : []),
    new Paragraph({ spacing: { after: spec.cover ? 0 : 280 }, children: [new TextRun({ text: meta, size: 20, color: p.muted })] }),
  ]

  const contents: Child[] = []
  if (spec.contents) {
    const heads = blocks.filter((b): b is Extract<Block, { type: 'heading' }> => b.type === 'heading' && b.level <= 2)
    if (heads.length >= 3) {
      contents.push(new Paragraph({ spacing: { before: 120, after: 80 }, children: [new TextRun({ text: 'Contents', bold: true, size: 24, color: p.primary })] }))
      for (const h of heads) {
        contents.push(new Paragraph({ indent: { left: h.level === 2 ? 360 : 0 }, spacing: { after: 40 }, children: [new TextRun({ text: stripInline(h.text), size: 21, bold: h.level === 1 })] }))
      }
      contents.push(new Paragraph({ spacing: { after: 200 }, children: [] }))
    }
  }

  const sources: Child[] = []
  if (spec.sources && spec.sources.length > 0) {
    sources.push(new Paragraph({ heading: HeadingLevel.HEADING_1, keepNext: true, children: [new TextRun({ text: 'Sources' })] }))
    spec.sources.forEach((s, i) => {
      const url = safeHttpUrl(s.url)
      const label = `[${i + 1}]  ${stripInline(s.title)}${s.accessed ? ` (accessed ${s.accessed})` : ''}`
      sources.push(
        new Paragraph({
          indent: { left: 540, hanging: 540 },
          spacing: { after: 70 },
          children: [new TextRun({ text: label, size: 20 }), ...(url ? [new TextRun({ text: '  ', size: 20 }), new ExternalHyperlink({ link: url, children: [new TextRun({ text: url, style: 'Hyperlink', size: 19 })] })] : [])],
        }),
      )
    })
  }

  const footer = (): Footer =>
    new Footer({
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [
            new TextRun({ text: `${title.length > 60 ? `${title.slice(0, 57)}...` : title}  ·  Page `, size: 17, color: p.muted }),
            new TextRun({ children: [PageNumber.CURRENT], size: 17, color: p.muted }),
            new TextRun({ text: ' of ', size: 17, color: p.muted }),
            new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 17, color: p.muted }),
          ],
        }),
      ],
    })

  const pageProps = {
    page: {
      size: { width: size.width, height: size.height, ...(landscape ? { orientation: PageOrientation.LANDSCAPE } : {}) },
      margin: { top: 1260, bottom: 1200, left: SIDE_MARGIN, right: SIDE_MARGIN, footer: 560 },
    },
  }

  const coverSection = spec.cover
    ? [
        {
          properties: pageProps,
          children: [
            new Paragraph({ spacing: { before: 3200 }, children: [] }),
            new Paragraph({ style: 'Title', spacing: { after: 200 }, children: [new TextRun({ text: title, size: 64 })] }),
            ...(spec.subtitle ? [new Paragraph({ style: 'Subtitle', children: runsFor(spec.subtitle) })] : []),
            new Paragraph({ spacing: { before: 400 }, children: [new TextRun({ text: meta, size: 22, color: p.muted })] }),
          ] as Child[],
        },
      ]
    : []

  const doc = new Document({
    creator: spec.author || 'Acira',
    title,
    description: spec.subtitle ?? '',
    styles: {
      default: {
        document: { run: { font: p.bodyFont, size: 22, color: p.text }, paragraph: { spacing: { after: 140, line: 276 } } },
        heading1: { run: { font: p.headingFont, size: 32, bold: true, color: p.primary }, paragraph: { spacing: { before: 360, after: 120 }, keepNext: true } },
        heading2: { run: { font: p.headingFont, size: 26, bold: true, color: p.primary }, paragraph: { spacing: { before: 280, after: 100 }, keepNext: true } },
        heading3: { run: { font: p.headingFont, size: 23, bold: true, color: p.accent }, paragraph: { spacing: { before: 220, after: 80 }, keepNext: true } },
      },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: p.headingFont, size: 52, bold: true, color: p.primary }, paragraph: { spacing: { before: 0, after: 120, line: 240 } } },
        { id: 'Subtitle', name: 'Subtitle', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: p.bodyFont, size: 26, color: p.muted }, paragraph: { spacing: { after: 120 } } },
      ],
      characterStyles: [{ id: 'Hyperlink', name: 'Hyperlink', basedOn: 'DefaultParagraphFont', run: { color: '0563C1', underline: {} } }],
    },
    numbering: { config: [{ reference: 'bullets', levels: listLevels() }, ...ctx.numbering.map((n) => ({ reference: n.reference, levels: numberLevels() }))] },
    sections: [
      ...coverSection,
      {
        properties: { page: { ...pageProps.page, ...(spec.cover ? { pageNumbers: { start: 1 } } : {}) } },
        footers: { default: footer() },
        children: [...(spec.cover ? [] : titleBlock), ...contents, ...body, ...sources],
      },
    ],
  })

  const bytes = new Uint8Array(await Packer.toBuffer(doc))
  void lighten
  return {
    bytes,
    format: 'docx',
    mediaType: MEDIA_TYPES.docx,
    stats: { ...ctx.counts, sources: spec.sources?.length ?? 0 },
    warnings: ctx.warnings,
  }
}
