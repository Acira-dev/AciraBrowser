// SPDX-License-Identifier: AGPL-3.0-only
// D2: PowerPoint decks. Built with pptxgenjs (MIT) on a 13.33 x 7.5 in canvas: three slide layouts with real title placeholders (outline
// view and screen readers work), slide numbers, one dominant color plus one accent, dark title / section / closing slides and light
// content slides, native editable charts and tables, text that is sized to fit (a slide with too much text continues on the next one
// instead of shrinking below 14 pt), speaker notes. Hex colors are written without "#" and option objects are never shared between
// calls (pptxgenjs mutates them).

import PptxGenJS from 'pptxgenjs'
import { type ChartSpec, type ImageMap, type ImageRefSpec, MEDIA_TYPES, type PresentationSpec, type RenderResult, type SlideSpec, type TableSpec } from './spec'
import { type Palette, lighten, paletteFor } from './themes'
import { cellText, columnAlign, columnWeights, numberFormatCode, parseInline, stripInline, todayLabel } from './text'

export interface PptxOptions {
  images?: ImageMap
  now?: number
}

const W = 13.333
const H = 7.5
const MX = 0.6
const CW = W - MX * 2
const BODY_TOP = 1.65
const BODY_BOTTOM = 6.75

interface Ctx {
  pres: PptxGenJS
  p: Palette
  images: ImageMap
  warnings: string[]
  slides: number
  charts: number
  tables: number
  imagesUsed: number
  deckTitle: string
}

const tidyTitle = (t: string): string => {
  const s = stripInline(t).replace(/\s+/g, ' ').trim()
  return /\.$/.test(s) && s.split(' ').length <= 12 && !/\.\s/.test(s) ? s.slice(0, -1) : s
}

function titleSize(t: string): number {
  return t.length <= 48 ? 30 : t.length <= 72 ? 26 : t.length <= 100 ? 22 : 20
}

// ---------------------------------------------------------------------------------------------
// text fitting
// ---------------------------------------------------------------------------------------------

/** Estimated height in inches of `items` set in a box `w` inches wide at `size` pt (Calibri averages ~0.5 em per character). */
function bulletHeight(items: string[], w: number, size: number, gap = 0.14): number {
  const cpl = Math.max(8, Math.floor(((w - 0.35) * 72) / (size * 0.5)))
  let h = 0
  for (const it of items) {
    const lines = Math.max(1, Math.ceil(stripInline(it).length / cpl))
    h += (lines * size * 1.2) / 72 + gap
  }
  return h
}

const SIZES = [24, 22, 20, 18, 16, 15, 14]

/** Largest font size at which `items` fit a w x h box; when even 14 pt does not fit, how many items do. */
function fitBullets(items: string[], w: number, h: number): { size: number; count: number } {
  for (const size of SIZES) if (bulletHeight(items, w, size) <= h) return { size, count: items.length }
  let count = items.length
  while (count > 1 && bulletHeight(items.slice(0, count), w, 14) > h) count--
  return { size: 14, count }
}

// ---------------------------------------------------------------------------------------------
// building blocks
// ---------------------------------------------------------------------------------------------

type TextItem = { text: string; options?: Record<string, unknown> }

function bulletRuns(ctx: Ctx, items: string[], size: number, color: string, opts: { bullets?: boolean; gap?: number } = {}): TextItem[] {
  const out: TextItem[] = []
  const useBullet = opts.bullets !== false
  items.forEach((it, i) => {
    const runs = parseInline(it)
    if (runs.length === 0) runs.push({ text: ' ' })
    runs.forEach((r, ri) => {
      const options: Record<string, unknown> = {
        fontSize: size,
        fontFace: ctx.p.bodyFont,
        color: r.link ? '0563C1' : color,
        ...(r.bold ? { bold: true } : {}),
        ...(r.italic ? { italic: true } : {}),
        ...(r.strike ? { strike: 'sngStrike' } : {}),
        ...(r.code ? { fontFace: 'Consolas' } : {}),
        ...(r.link ? { hyperlink: { url: r.link }, underline: { style: 'sng' } } : {}),
      }
      if (ri === 0) {
        if (useBullet) options.bullet = { indent: Math.round(size * 0.9) }
        options.paraSpaceAfter = Math.round((opts.gap ?? 0.12) * 72)
      }
      if (ri === runs.length - 1 && i < items.length - 1) options.breakLine = true
      out.push({ text: r.text, options })
    })
  })
  return out
}

function addTitle(ctx: Ctx, slide: PptxGenJS.Slide, text: string): void {
  const t = tidyTitle(text)
  slide.addText(t, { placeholder: 'title', fontSize: titleSize(t) })
}

function footnote(ctx: Ctx, slide: PptxGenJS.Slide, source: string | undefined): void {
  if (!source) return
  slide.addText(stripInline(source), { x: MX, y: 6.95, w: 10.6, h: 0.3, fontSize: 11, fontFace: ctx.p.bodyFont, color: ctx.p.muted, margin: 0, valign: 'middle', isTextBox: true })
}

function notesFor(slide: PptxGenJS.Slide, s: { notes?: string; source?: string }): void {
  const parts = [s.notes?.trim(), s.source ? `Source: ${stripInline(s.source).replace(/^Source:\s*/i, '')}` : ''].filter(Boolean)
  if (parts.length) slide.addNotes(parts.join('\n\n'))
}

function motifCircle(ctx: Ctx, slide: PptxGenJS.Slide, x: number, y: number, d: number, transparency: number): void {
  slide.addShape(ctx.pres.ShapeType.ellipse, { x, y, w: d, h: d, fill: { color: ctx.p.accent, transparency }, line: { type: 'none' } })
}

function imageData(img: { data: Uint8Array; mediaType: string }): string {
  return `${img.mediaType};base64,${Buffer.from(img.data).toString('base64')}`
}

function placeImage(ctx: Ctx, slide: PptxGenJS.Slide, ref: ImageRefSpec, box: { x: number; y: number; w: number; h: number }): boolean {
  const img = ref.ref ? ctx.images[ref.ref] : undefined
  if (!img) {
    ctx.warnings.push('An image could not be included (it was not available).')
    return false
  }
  const scale = Math.min(box.w / img.width, box.h / img.height)
  const w = img.width * scale
  const h = img.height * scale
  slide.addImage({ data: imageData(img), x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h, altText: ref.alt ?? ref.caption ?? 'Image' })
  ctx.imagesUsed++
  return true
}

function chartOptions(ctx: Ctx, c: ChartSpec, box: { x: number; y: number; w: number; h: number }): { type: string; data: Array<{ name: string; labels: string[]; values: number[] }>; opts: Record<string, unknown> } {
  const colors = ctx.p.chart
  const pie = c.type === 'pie' || c.type === 'doughnut'
  const single = c.series.length === 1
  const data = (pie ? [c.series[0]!] : c.series).map((s) => ({ name: s.name, labels: c.categories, values: c.categories.map((_x, i) => (Number.isFinite(s.values[i]) ? (s.values[i] as number) : 0)) }))
  const many = c.categories.length > 10 || (!pie && c.series.length > 3)
  const fmt = numberFormatCode(data.flatMap((s) => s.values), c.unit)
  const common: Record<string, unknown> = {
    ...box,
    chartColors: pie ? c.categories.map((_x, i) => colors[i % colors.length]!) : data.map((_s, i) => colors[i % colors.length]!),
    showLegend: pie || !single,
    legendPos: pie ? 'r' : 'b',
    legendFontSize: 13,
    legendFontFace: ctx.p.bodyFont,
    legendColor: ctx.p.text,
    showTitle: !!c.title,
    ...(c.title ? { title: stripInline(c.title), titleFontSize: 16, titleColor: ctx.p.primary, titleFontFace: ctx.p.bodyFont } : {}),
    altText: `${c.type} chart${c.title ? `: ${c.title}` : ''}`,
  }
  if (pie) {
    return {
      type: c.type === 'pie' ? 'pie' : 'doughnut',
      data,
      opts: { ...common, showPercent: true, showValue: false, showLabel: false, dataLabelFontSize: 13, dataLabelColor: 'FFFFFF', dataLabelFontFace: ctx.p.bodyFont, dataBorder: { pt: 1, color: 'FFFFFF' }, ...(c.type === 'doughnut' ? { holeSize: 55 } : {}) },
    }
  }
  const axis = {
    catAxisLabelColor: ctx.p.muted,
    catAxisLabelFontSize: 13,
    catAxisLabelFontFace: ctx.p.bodyFont,
    valAxisLabelColor: ctx.p.muted,
    valAxisLabelFontSize: 12,
    valAxisLabelFontFace: ctx.p.bodyFont,
    valAxisLabelFormatCode: fmt,
    valGridLine: { color: 'E3E7ED', size: 0.75 },
    catGridLine: { style: 'none' },
    valAxisLineShow: false,
  }
  const labels = many
    ? { showValue: false }
    : { showValue: true, dataLabelFontSize: 12, dataLabelFontFace: ctx.p.bodyFont, dataLabelColor: ctx.p.text, dataLabelFormatCode: fmt }
  if (c.type === 'line') return { type: 'line', data, opts: { ...common, ...axis, ...labels, dataLabelPosition: 't', lineSize: 3, lineDataSymbol: 'circle', lineDataSymbolSize: 8 } }
  if (c.type === 'area') return { type: 'area', data, opts: { ...common, ...axis, showValue: false } }
  const stacked = c.type === 'stacked_column'
  return {
    type: 'bar',
    data,
    opts: { ...common, ...axis, ...labels, barDir: c.type === 'bar' ? 'bar' : 'col', barGrouping: stacked ? 'stacked' : 'clustered', barGapWidthPct: 60, dataLabelPosition: stacked ? 'ctr' : 'outEnd' },
  }
}

function addChart(ctx: Ctx, slide: PptxGenJS.Slide, c: ChartSpec, box: { x: number; y: number; w: number; h: number }): void {
  const o = chartOptions(ctx, c, box)
  const types = ctx.pres.ChartType
  const t = ({ bar: types.bar, line: types.line, area: types.area, pie: types.pie, doughnut: types.doughnut } as Record<string, PptxGenJS.CHART_NAME>)[o.type]!
  slide.addChart(t, o.data, o.opts as never)
  ctx.charts++
}

/** Estimated row heights in inches (header first) for `t` at `fs` pt in `w` inches: wrapped text makes a row taller; short tables get roomy rows. */
function tableRowHeights(t: TableSpec, w: number, fs: number): number[] {
  const weights = columnWeights(t)
  const sum = weights.reduce((a, b) => a + b, 0)
  const colW = weights.map((x) => (x / sum) * w)
  const minRow = fs >= 16 ? 0.52 : fs >= 14 ? 0.44 : 0.36
  const heightOf = (cells: string[]): number => {
    let lines = 1
    cells.forEach((c, i) => {
      const cpl = Math.max(4, Math.floor(((colW[i]! - 0.2) * 72) / (fs * 0.52)))
      lines = Math.max(lines, Math.ceil(c.length / cpl))
    })
    return Math.max(minRow, (lines * fs * 1.2) / 72 + 0.24)
  }
  return [heightOf(t.columns.map((c) => stripInline(c))), ...t.rows.map((r) => heightOf(t.columns.map((_c, i) => cellText(r[i]))))]
}

/** Font size for a table: roomy when it is small, 12 pt when it is wide. */
function tableFont(t: TableSpec): number {
  if (t.columns.length > 6) return 12
  return t.rows.length <= 7 && t.columns.length <= 5 ? 16 : 14
}

/** Greedy split of a table into slide-sized chunks. */
function tableChunks(t: TableSpec, w: number, availH: number, fs: number): TableSpec[] {
  const heights = tableRowHeights(t, w, fs)
  const head = heights[0]!
  const chunks: TableSpec[] = []
  let rows: TableSpec['rows'] = []
  let used = head
  t.rows.forEach((r, i) => {
    const h = heights[i + 1]!
    if (rows.length > 0 && used + h > availH) {
      chunks.push({ ...t, rows })
      rows = []
      used = head
    }
    rows.push(r)
    used += h
  })
  chunks.push({ ...t, rows })
  return chunks
}

/** Adds the table and returns its height in inches (so the takeaway can sit right under it). */
function addTable(ctx: Ctx, slide: PptxGenJS.Slide, t: TableSpec, box: { x: number; y: number; w: number }, fs: number): number {
  const weights = columnWeights(t)
  const sum = weights.reduce((a, b) => a + b, 0)
  const colW = weights.map((x) => Math.round(((x / sum) * box.w) * 100) / 100)
  const rowH = tableRowHeights(t, box.w, fs).map((h) => Math.round(h * 100) / 100)
  const border = { type: 'solid', pt: 0.5, color: ctx.p.border }
  const head = t.columns.map((c, i) => ({
    text: stripInline(c),
    options: { bold: true, color: 'FFFFFF', fill: { color: ctx.p.primary }, align: columnAlign(t, i) === 'right' ? 'right' : 'left', valign: 'middle', fontFace: ctx.p.bodyFont, fontSize: fs, border: { ...border } },
  }))
  const body = t.rows.map((r, ri) =>
    t.columns.map((_c, i) => ({
      text: cellText(r[i]),
      options: { color: ctx.p.text, fill: { color: ri % 2 === 1 ? ctx.p.tint : 'FFFFFF' }, align: columnAlign(t, i), valign: 'middle', fontFace: ctx.p.bodyFont, fontSize: fs, border: { ...border } },
    })),
  )
  slide.addTable([head, ...body] as never, { x: box.x, y: box.y, w: box.w, colW, rowH, margin: [0.05, 0.1, 0.05, 0.1], autoPage: false })
  ctx.tables++
  return rowH.reduce((a, b) => a + b, 0)
}

// ---------------------------------------------------------------------------------------------
// slides
// ---------------------------------------------------------------------------------------------

function contentSlide(ctx: Ctx, title: string): PptxGenJS.Slide {
  const slide = ctx.pres.addSlide({ masterName: 'CONTENT' })
  ctx.slides++
  addTitle(ctx, slide, title)
  return slide
}

function darkSlide(ctx: Ctx, master: 'TITLE' | 'SECTION'): PptxGenJS.Slide {
  const slide = ctx.pres.addSlide({ masterName: master })
  ctx.slides++
  return slide
}

function renderSlide(ctx: Ctx, s: SlideSpec, darkEnds: boolean): void {
  const p = ctx.p
  switch (s.layout) {
    case 'section': {
      const slide = darkSlide(ctx, 'SECTION')
      motifCircle(ctx, slide, 9.6, 3.2, 5.2, 84)
      addTitle(ctx, slide, s.title)
      if (s.subtitle) slide.addText(stripInline(s.subtitle), { x: MX + 0.3, y: 4.2, w: 9.5, h: 1.0, fontSize: 20, fontFace: p.bodyFont, color: lighten(p.accent, 0.65), margin: 0, valign: 'top', isTextBox: true })
      notesFor(slide, s)
      return
    }
    case 'closing': {
      const slide = darkEnds ? darkSlide(ctx, 'SECTION') : contentSlide(ctx, s.title)
      if (darkEnds) {
        motifCircle(ctx, slide, 9.6, -1.6, 5.4, 84)
        addTitle(ctx, slide, s.title)
      }
      if (s.bullets?.length) {
        const fit = fitBullets(s.bullets, CW - 0.9, 3.6)
        slide.addText(bulletRuns(ctx, s.bullets.slice(0, fit.count), Math.min(fit.size, 24), darkEnds ? 'FFFFFF' : p.text, { gap: 0.2 }) as never, {
          x: MX + (darkEnds ? 0.3 : 0), y: darkEnds ? 3.6 : BODY_TOP, w: CW - 0.9, h: 3.3, valign: 'top', margin: 0, isTextBox: true,
        })
      }
      notesFor(slide, s)
      return
    }
    case 'bullets': {
      const hasImg = !!s.image?.ref && !!ctx.images[s.image.ref]
      const w = hasImg ? 6.9 : CW
      const availH = BODY_BOTTOM - BODY_TOP - (s.source ? 0.2 : 0)
      let remaining = s.bullets
      let part = 0
      while (remaining.length > 0) {
        const fit = fitBullets(remaining, w, availH)
        const chunk = remaining.slice(0, fit.count)
        remaining = remaining.slice(fit.count)
        const slide = contentSlide(ctx, part === 0 ? s.title : `${s.title} (continued)`)
        if (!hasImg) motifCircle(ctx, slide, 10.5, 3.9, 4.2, 91) // a quiet motif, drawn first so the text sits over it
        slide.addText(bulletRuns(ctx, chunk, fit.size, p.text, { gap: fit.size >= 20 ? 0.2 : 0.14 }) as never, { x: MX, y: BODY_TOP, w, h: availH, valign: 'top', margin: 0, isTextBox: true })
        if (hasImg && part === 0) placeImage(ctx, slide, s.image!, { x: MX + w + 0.5, y: BODY_TOP, w: CW - w - 0.5, h: availH })
        footnote(ctx, slide, s.source)
        notesFor(slide, part === 0 ? s : { source: s.source })
        part++
      }
      return
    }
    case 'two_column': {
      const slide = contentSlide(ctx, s.title)
      const colW = (CW - 0.5) / 2
      const availH = BODY_BOTTOM - BODY_TOP - 0.75 - (s.source ? 0.2 : 0)
      const size = Math.min(fitBullets(s.left.bullets, colW - 0.5, availH).size, fitBullets(s.right.bullets, colW - 0.5, availH).size)
      // the panels are as tall as their text needs (at least 3 in), not the whole slide
      const need = Math.max(bulletHeight(s.left.bullets, colW - 0.6, size, 0.2), bulletHeight(s.right.bullets, colW - 0.6, size, 0.2)) + 1.3
      const panelH = Math.min(BODY_BOTTOM - BODY_TOP - (s.source ? 0.2 : 0), Math.max(3.2, need))
      ;[s.left, s.right].forEach((col, i) => {
        const x = MX + i * (colW + 0.5)
        slide.addShape(ctx.pres.ShapeType.roundRect, { x, y: BODY_TOP, w: colW, h: panelH, fill: { color: p.tint }, line: { type: 'none' }, rectRadius: 0.08 })
        if (col.heading) slide.addText(stripInline(col.heading), { x: x + 0.3, y: BODY_TOP + 0.2, w: colW - 0.6, h: 0.5, fontSize: 20, bold: true, fontFace: p.bodyFont, color: p.accent, margin: 0, valign: 'middle', isTextBox: true })
        slide.addText(bulletRuns(ctx, col.bullets, size, p.text, { gap: 0.2 }) as never, { x: x + 0.3, y: BODY_TOP + (col.heading ? 0.85 : 0.3), w: colW - 0.6, h: panelH - (col.heading ? 1.0 : 0.5), valign: 'top', margin: 0, isTextBox: true })
      })
      footnote(ctx, slide, s.source)
      notesFor(slide, s)
      return
    }
    case 'chart': {
      const slide = contentSlide(ctx, s.title)
      const availH = BODY_BOTTOM - BODY_TOP - (s.source ? 0.2 : 0)
      if (s.takeaway) {
        addChart(ctx, slide, s.chart, { x: MX, y: BODY_TOP, w: 8.3, h: availH })
        slide.addText(stripInline(s.takeaway), { x: MX + 8.7, y: BODY_TOP + 0.3, w: CW - 8.7, h: availH - 0.6, fontSize: 22, bold: true, fontFace: p.bodyFont, color: p.primary, margin: 0, valign: 'middle', isTextBox: true })
      } else addChart(ctx, slide, s.chart, { x: MX, y: BODY_TOP, w: CW, h: availH })
      footnote(ctx, slide, s.source)
      notesFor(slide, s)
      return
    }
    case 'table': {
      const fs = tableFont(s.table)
      const availH = BODY_BOTTOM - BODY_TOP - (s.takeaway ? 0.9 : 0) - (s.source ? 0.2 : 0)
      const chunks = tableChunks(s.table, CW, availH, fs)
      chunks.forEach((chunk, i) => {
        const slide = contentSlide(ctx, i === 0 ? s.title : `${s.title} (continued)`)
        const tableH = addTable(ctx, slide, chunk, { x: MX, y: BODY_TOP, w: CW }, fs)
        if (s.takeaway && i === chunks.length - 1) {
          const y = Math.min(BODY_BOTTOM - 0.55, BODY_TOP + tableH + 0.35)
          slide.addText(stripInline(s.takeaway), { x: MX, y, w: CW, h: 0.55, fontSize: 20, bold: true, fontFace: p.bodyFont, color: p.primary, margin: 0, valign: 'middle', isTextBox: true })
        }
        footnote(ctx, slide, s.source)
        notesFor(slide, i === 0 ? s : { source: s.source })
      })
      return
    }
    case 'big_numbers': {
      const slide = contentSlide(ctx, s.title)
      const n = s.stats.length
      const gap = 0.4
      const cardW = (CW - gap * (n - 1)) / n
      s.stats.forEach((st, i) => {
        const x = MX + i * (cardW + gap)
        slide.addShape(ctx.pres.ShapeType.roundRect, { x, y: BODY_TOP + 0.3, w: cardW, h: 3.6, fill: { color: p.tint }, line: { type: 'none' }, rectRadius: 0.08 })
        const vsize = st.value.length <= 5 ? 60 : st.value.length <= 8 ? 48 : 36
        slide.addText(stripInline(st.value), { x: x + 0.25, y: BODY_TOP + 0.65, w: cardW - 0.5, h: 1.5, fontSize: vsize, bold: true, fontFace: p.headingFont, color: p.accent, margin: 0, valign: 'middle', isTextBox: true })
        slide.addText(stripInline(st.label), { x: x + 0.25, y: BODY_TOP + 2.25, w: cardW - 0.5, h: 0.7, fontSize: 18, bold: true, fontFace: p.bodyFont, color: p.primary, margin: 0, valign: 'top', isTextBox: true })
        if (st.note) slide.addText(stripInline(st.note), { x: x + 0.25, y: BODY_TOP + 2.95, w: cardW - 0.5, h: 0.8, fontSize: 14, fontFace: p.bodyFont, color: p.muted, margin: 0, valign: 'top', isTextBox: true })
      })
      footnote(ctx, slide, s.source)
      notesFor(slide, s)
      return
    }
    case 'image': {
      const slide = contentSlide(ctx, s.title)
      const capH = s.image.caption ? 0.45 : 0
      placeImage(ctx, slide, s.image, { x: MX, y: BODY_TOP, w: CW, h: BODY_BOTTOM - BODY_TOP - capH - (s.source ? 0.2 : 0) })
      if (s.image.caption) slide.addText(stripInline(s.image.caption), { x: MX, y: BODY_BOTTOM - capH - (s.source ? 0.2 : 0), w: CW, h: capH, fontSize: 12, italic: true, align: 'center', fontFace: p.bodyFont, color: p.muted, margin: 0, isTextBox: true })
      footnote(ctx, slide, s.source)
      notesFor(slide, s)
      return
    }
    case 'cards': {
      const slide = contentSlide(ctx, s.title)
      const n = s.cards.length
      const gap = 0.35
      const cardW = (CW - gap * (n - 1)) / n
      const textSize = n >= 4 ? 15 : 18
      s.cards.forEach((c, i) => {
        const x = MX + i * (cardW + gap)
        slide.addShape(ctx.pres.ShapeType.roundRect, { x, y: BODY_TOP + 0.2, w: cardW, h: 4.3, fill: { color: p.tint }, line: { type: 'none' }, rectRadius: 0.08 })
        slide.addShape(ctx.pres.ShapeType.ellipse, { x: x + 0.3, y: BODY_TOP + 0.5, w: 0.6, h: 0.6, fill: { color: p.accent }, line: { type: 'none' } })
        slide.addText(String(i + 1), { x: x + 0.3, y: BODY_TOP + 0.5, w: 0.6, h: 0.6, fontSize: 18, bold: true, align: 'center', valign: 'middle', fontFace: p.bodyFont, color: 'FFFFFF', margin: 0, isTextBox: true })
        slide.addText(stripInline(c.heading), { x: x + 0.3, y: BODY_TOP + 1.3, w: cardW - 0.6, h: 0.8, fontSize: 20, bold: true, fontFace: p.bodyFont, color: p.primary, margin: 0, valign: 'top', isTextBox: true })
        slide.addText(stripInline(c.text), { x: x + 0.3, y: BODY_TOP + 2.2, w: cardW - 0.6, h: 2.1, fontSize: textSize, fontFace: p.bodyFont, color: p.text, margin: 0, valign: 'top', isTextBox: true })
      })
      footnote(ctx, slide, s.source)
      notesFor(slide, s)
      return
    }
  }
}

// ---------------------------------------------------------------------------------------------
// the deck
// ---------------------------------------------------------------------------------------------

function defineMasters(ctx: Ctx): void {
  const { pres, p } = ctx
  const titlePh = (color: string, y: number, h: number, x: number, w: number, size: number) => ({
    placeholder: { options: { name: 'title', type: 'title', x, y, w, h, fontFace: p.headingFont, fontSize: size, bold: true, color, align: 'left', valign: 'middle', margin: 0 }, text: '' },
  })
  pres.defineSlideMaster({
    title: 'CONTENT',
    background: { color: 'FFFFFF' },
    objects: [titlePh(p.primary, 0.45, 1.0, MX, CW, 30)] as never,
    slideNumber: { x: 12.2, y: 7.02, w: 0.55, h: 0.3, fontFace: p.bodyFont, fontSize: 11, color: p.muted, align: 'right' },
  })
  pres.defineSlideMaster({ title: 'TITLE', background: { color: p.primary }, objects: [titlePh('FFFFFF', 2.1, 1.9, 0.9, 9.4, 44)] as never })
  pres.defineSlideMaster({ title: 'SECTION', background: { color: p.primary }, objects: [titlePh('FFFFFF', 1.9, 2.1, MX + 0.3, 9.6, 38)] as never })
}

export async function renderPptx(spec: PresentationSpec, opts: PptxOptions = {}): Promise<RenderResult> {
  const p = paletteFor(spec.theme, spec.accent)
  const pres = new PptxGenJS()
  pres.layout = 'LAYOUT_WIDE'
  pres.title = stripInline(spec.title)
  pres.author = spec.author || 'Acira'
  pres.subject = spec.subtitle ? stripInline(spec.subtitle) : ''
  pres.theme = { headFontFace: p.headingFont, bodyFontFace: p.bodyFont }
  const ctx: Ctx = { pres, p, images: opts.images ?? {}, warnings: [], slides: 0, charts: 0, tables: 0, imagesUsed: 0, deckTitle: stripInline(spec.title) }
  defineMasters(ctx)
  const darkEnds = spec.dark_title !== false

  if (spec.title_slide !== false) {
    const slide = darkSlide(ctx, 'TITLE')
    motifCircle(ctx, slide, 8.6, -1.3, 6.6, 82)
    motifCircle(ctx, slide, 10.9, 4.4, 3.4, 70)
    slide.addText(stripInline(spec.title), { placeholder: 'title', fontSize: spec.title.length > 60 ? 36 : 44 })
    if (spec.subtitle) slide.addText(stripInline(spec.subtitle), { x: 0.9, y: 4.2, w: 9.2, h: 1.0, fontSize: 22, fontFace: p.bodyFont, color: lighten(p.accent, 0.65), margin: 0, valign: 'top', isTextBox: true })
    const meta = [spec.author, spec.date ?? todayLabel(opts.now)].filter(Boolean).join('  ·  ')
    slide.addText(meta, { x: 0.9, y: 6.3, w: 9, h: 0.4, fontSize: 14, fontFace: p.bodyFont, color: lighten(p.primary, 0.7), margin: 0, valign: 'middle', isTextBox: true })
  }
  spec.slides.forEach((s, i) => {
    // a closing slide on a deck whose last slide is "closing" is dark; anywhere else it is an ordinary content slide
    renderSlide(ctx, s, darkEnds && (s.layout !== 'closing' || i === spec.slides.length - 1))
  })

  const out = (await pres.write({ outputType: 'nodebuffer' })) as Buffer
  return {
    bytes: new Uint8Array(out),
    format: 'pptx',
    mediaType: MEDIA_TYPES.pptx,
    stats: { slides: ctx.slides, charts: ctx.charts, tables: ctx.tables, images: ctx.imagesUsed },
    warnings: ctx.warnings,
  }
}
