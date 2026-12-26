// SPDX-License-Identifier: AGPL-3.0-only
// D2: every format is generated from a spec and VERIFIED by re-parsing the bytes (docx XML, pptx slides, xlsx cells / formulas / formats),
// then read back through the attachment reader. Samples are also written to .scratch/.runtime/d2-samples for a human look.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { describe, expect, test } from 'vitest'
import { renderDocx } from '../../src/docgen/docx'
import { pageText, readDocx, readOffice, readPptx, readXlsx } from '../../src/docgen/read'
import { renderPptx } from '../../src/docgen/pptx'
import { documentSchema, presentationSchema, spreadsheetSchema, tableExportSchema } from '../../src/docgen/spec'
import { renderTableExport } from '../../src/docgen/tables'
import { markdownToBlocks } from '../../src/docgen/text'
import { renderXlsx } from '../../src/docgen/xlsx'
import { DECK, LAPTOPS, REPORT, REPORT_WITH_CHART, WORKBOOK } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const SAMPLES = path.resolve(here, '../../../../.scratch/.runtime/d2-samples')
mkdirSync(SAMPLES, { recursive: true })
const keep = (name: string, bytes: Uint8Array): void => {
  try {
    writeFileSync(path.join(SAMPLES, name), bytes)
  } catch {
    /* a sample open in Word / Excel is locked: the test is about the bytes, not the sample file */
  }
}

const zipOf = (b: Uint8Array) => JSZip.loadAsync(b)
const xmlOf = async (b: Uint8Array, name: string): Promise<string> => (await (await zipOf(b)).file(name)!.async('string'))

describe('spec validation', () => {
  test('the fixtures satisfy their schemas', () => {
    expect(documentSchema.safeParse(REPORT).success).toBe(true)
    expect(documentSchema.safeParse(REPORT_WITH_CHART).success).toBe(true)
    expect(presentationSchema.safeParse(DECK).success).toBe(true)
    expect(spreadsheetSchema.safeParse(WORKBOOK).success).toBe(true)
  })
  test('unknown keys and oversize content are refused', () => {
    expect(documentSchema.safeParse({ title: 'x', markdown: 'y', extra: 1 }).success).toBe(false)
    expect(presentationSchema.safeParse({ title: 'x', slides: [{ layout: 'bullets', title: 't', bullets: [] }] }).success).toBe(false)
    expect(presentationSchema.safeParse({ title: 'x', slides: Array.from({ length: 41 }, () => ({ layout: 'section', title: 's' })) }).success).toBe(false)
    expect(spreadsheetSchema.safeParse({ sheets: [{ name: 'a', columns: [{ header: 'h' }], rows: [[{ formula: 'x'.repeat(600) }]] }] }).success).toBe(false)
  })
})

describe('markdown to blocks', () => {
  test('headings, tables, nested lists, quotes, code', () => {
    const blocks = markdownToBlocks(`# One\n\nPara line a\nline b\n\n| a | b |\n|:--|--:|\n| 1 | 2 |\n\n- x\n  - y\n- z\n\n1. first\n2. second\n\n> quoted\n\n\`\`\`\ncode\n\`\`\`\n`)
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'table', 'list', 'list', 'quote', 'code'])
    const para = blocks[1] as { text: string }
    expect(para.text).toBe('Para line a line b')
    const table = blocks[2] as { table: { columns: string[]; rows: string[][]; align?: string[] } }
    expect(table.table.columns).toEqual(['a', 'b'])
    expect(table.table.align).toEqual(['left', 'right'])
    const list = blocks[3] as { items: string[]; levels?: number[]; ordered?: boolean }
    expect(list.items).toEqual(['x', 'y', 'z'])
    expect(list.levels).toEqual([0, 1, 0])
    expect((blocks[4] as { ordered?: boolean }).ordered).toBe(true)
  })
})

describe('docx', () => {
  test('a report has real styles, a table with a header row, numbering, links, sources and page numbers', async () => {
    const r = await renderDocx(REPORT, { now: Date.parse('2026-11-16T10:00:00Z') })
    keep('laptop-report.docx', r.bytes)
    const zip = await zipOf(r.bytes)
    const doc = await xmlOf(r.bytes, 'word/document.xml')
    expect(doc).toContain('w:pStyle w:val="Title"')
    expect(doc).toContain('Laptop comparison for the design team')
    expect(doc).toMatch(/w:pStyle w:val="Heading1"/)
    expect(doc).toMatch(/w:pStyle w:val="Heading2"/)
    expect(doc).toContain('<w:tbl>')
    expect(doc).toContain('<w:tblHeader')
    expect(doc).toContain('w:fill="1F3A5F"')
    expect(doc).not.toContain('w:val="solid"') // shading must be "clear", never solid (renders black in Word)
    expect(doc).toContain('Dune X1')
    expect(doc).toContain('<w:hyperlink')
    expect(doc).toContain('<w:numPr>')
    expect(doc).toContain('Sources')
    expect(doc).toContain('https://example.org/battery-2026')
    // table widths: every cell and the grid carry DXA widths and add up to the table width
    const grid = [...doc.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) => Number(m[1]))
    expect(grid.length).toBe(5)
    expect(grid.reduce((a, b) => a + b, 0)).toBe(12240 - 1296 * 2)
    const footers = Object.keys(zip.files).filter((f) => f.startsWith('word/footer'))
    expect(footers.length).toBeGreaterThan(0)
    const footer = await zip.file(footers[0]!)!.async('string')
    expect(footer).toMatch(/PAGE/)
    expect(footer).toMatch(/NUMPAGES/)
    const styles = await xmlOf(r.bytes, 'word/styles.xml')
    expect(styles).toContain('w:styleId="Hyperlink"')
    expect(r.stats.tables).toBe(1)
    // the cached listing of bullets uses numbering definitions, never a typed bullet character in the text
    expect(doc).not.toContain('<w:t>\u2022')
  })

  test('charts are native Word charts; images, quotes, code and page breaks render', async () => {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
    const spec = { ...REPORT_WITH_CHART, blocks: [...REPORT_WITH_CHART.blocks!, { type: 'image' as const, image: { ref: 'img1', caption: 'A pixel', alt: 'one pixel', width: 30 } }] }
    const r = await renderDocx(spec, { images: { img1: { data: png, mediaType: 'image/png', width: 1, height: 1 } } })
    keep('chart-report.docx', r.bytes)
    const zip = await zipOf(r.bytes)
    const charts = Object.keys(zip.files).filter((f) => /^word\/charts\/chart\d*\.xml$/.test(f))
    expect(charts.length).toBe(2)
    const c1 = await zip.file(charts[0]!)!.async('string')
    expect(c1).toContain('Battery life (hours)')
    expect(c1).toContain('Aero 14')
    expect(Object.keys(zip.files).some((f) => f.startsWith('word/media/'))).toBe(true)
    const doc = await xmlOf(r.bytes, 'word/document.xml')
    expect(doc).toContain('<w:pageBreakBefore')
    expect(doc).toContain('Consolas')
    expect(doc).toContain('The best laptop')
    expect(r.stats.charts).toBe(2)
    expect(r.stats.images).toBe(1)
  })

  test('a cover page makes its own section and a landscape A4 page keeps its size', async () => {
    const r = await renderDocx({ title: 'Cover test', markdown: '## A\n\ntext', cover: true, page: 'a4', landscape: true })
    const doc = await xmlOf(r.bytes, 'word/document.xml')
    expect((doc.match(/<w:sectPr/g) ?? []).length).toBe(2)
    expect(doc).toContain('w:orient="landscape"')
    expect(doc).toMatch(/w:pgSz[^>]*w:w="16838"/)
  })

  test('unsafe link schemes never become hyperlinks', async () => {
    const r = await renderDocx({ title: 'Links', markdown: '[bad](javascript:alert(1)) and [file](file:///C:/x) and [ok](https://example.com/a)' })
    const doc = await xmlOf(r.bytes, 'word/document.xml')
    const rels = await xmlOf(r.bytes, 'word/_rels/document.xml.rels')
    expect(rels).toContain('https://example.com/a')
    expect(rels).not.toContain('javascript')
    expect(rels).not.toContain('file:///')
    expect(doc).toContain('bad')
  })

  test('the file re-reads through the attachment reader with headings, list items and the table', async () => {
    const r = await renderDocx(REPORT)
    const t = await readDocx(r.bytes)
    expect(t.text).toContain('# Laptop comparison for the design team')
    expect(t.text).toContain('## Summary')
    expect(t.text).toMatch(/\| Laptop \| Price \(USD\) \|/)
    expect(t.text).toContain('| Dune X1 | 1499 | 1.35 | 16 | 4.7 |')
    expect(t.text).toContain('- Battery life above 16 hours')
    expect(t.text).toContain('[the vendor page](https://example.com/aero-14)')
    expect(t.kind).toBe('docx')
  })
})

describe('pptx', () => {
  test('a deck has the right slides, titles, chart, table, notes and no corrupting hex colors', async () => {
    const r = await renderPptx(DECK, { now: Date.parse('2026-11-16T10:00:00Z') })
    keep('laptop-deck.pptx', r.bytes)
    const zip = await zipOf(r.bytes)
    const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    expect(slides.length).toBe(9) // title + 8
    expect(r.stats.slides).toBe(9)
    const all = (await Promise.all(slides.map((s) => zip.file(s)!.async('string')))).join('\n')
    for (const word of ['Laptop refresh for the design team', 'Summary', 'Battery life by laptop', 'Price and weight', 'The numbers that matter', 'Three ways to buy', 'Next steps']) expect(all).toContain(word)
    expect(all).toContain('<a:tbl>')
    expect(all).not.toMatch(/val="#[0-9A-Fa-f]{6}"/)
    expect(all).not.toMatch(/srgbClr val="[0-9A-Fa-f]{8}"/)
    expect(Object.keys(zip.files).some((f) => /^ppt\/charts\/chart\d+\.xml$/.test(f))).toBe(true)
    const notes = Object.keys(zip.files).filter((f) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(f))
    expect(notes.length).toBeGreaterThan(0)
    expect((await Promise.all(notes.map((n) => zip.file(n)!.async('string')))).join('')).toContain('Say the recommendation first.')
    // real title placeholders so the outline view and screen readers work
    expect(all).toMatch(/<p:ph\s+idx="\d+"\s+type="title"/)
    expect(r.stats.charts).toBe(1)
    expect(r.stats.tables).toBe(1)
  })

  test('a slide with too much text continues on the next slide instead of shrinking below 14 pt', async () => {
    const bullets = Array.from({ length: 16 }, (_x, i) => `Point number ${i + 1}: ${'detail '.repeat(10)}`)
    const r = await renderPptx({ title: 'Long', slides: [{ layout: 'bullets', title: 'Many points', bullets }], title_slide: false })
    const zip = await zipOf(r.bytes)
    const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    expect(slides.length).toBeGreaterThan(1)
    const xml = (await Promise.all(slides.map((s) => zip.file(s)!.async('string')))).join('')
    expect(xml).toContain('Many points (continued)')
    const sizes = [...xml.matchAll(/sz="(\d+)"/g)].map((m) => Number(m[1]))
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(1100) // slide numbers are 11 pt, text 14 pt and up
  })

  test('a long table splits across slides with a repeated header', async () => {
    const rows = Array.from({ length: 30 }, (_x, i) => [`Row ${i + 1}`, i * 10, 'some text here'])
    const r = await renderPptx({ title: 'T', slides: [{ layout: 'table', title: 'Big table', table: { columns: ['A', 'B', 'C'], rows } }], title_slide: false })
    const zip = await zipOf(r.bytes)
    const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    expect(slides.length).toBeGreaterThan(2)
    const xml = await Promise.all(slides.map((s) => zip.file(s)!.async('string')))
    expect(xml.every((x) => x.includes('<a:t>A</a:t>'))).toBe(true)
  })

  test('the deck re-reads with slide titles, bullets, table, chart values and notes', async () => {
    const r = await renderPptx(DECK)
    const t = await readPptx(r.bytes)
    expect(t.units).toBe(9)
    expect(t.text).toContain('## Slide 1: Laptop refresh for the design team')
    expect(t.text).toContain('## Slide 2: Summary')
    expect(t.text).toContain('- Ember 13 is the cheapest at $849')
    expect(t.text).not.toMatch(/- Brisa Pro 16 costs the most and weighs the most\n- 2\b/) // the slide number placeholder is not content
    expect(t.text).toContain('| Laptop | Price (USD) | Weight (kg) | Rating |')
    expect(t.text).toContain('Notes: Say the recommendation first.')
    expect(t.text).toMatch(/\[Chart: Hours of battery\]/)
    expect(t.text).toContain('Cobalt Air=20')
  })
})

describe('xlsx', () => {
  test('typed cells, real formulas, formats, frozen header, filter, widths, bars and a Sources sheet', async () => {
    const r = await renderXlsx(WORKBOOK)
    keep('laptop-comparison.xlsx', r.bytes)
    expect(r.warnings).toEqual([])
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(r.bytes as never)
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Laptops', 'Summary', 'Sources'])
    const ws = wb.getWorksheet('Laptops')!
    expect(ws.getCell('A1').value).toBe('Laptop')
    expect(ws.getCell('B2').value).toBe(1299) // a number, not "1299"
    expect(ws.getCell('B2').numFmt).toContain('"$"#,##0.00')
    expect(ws.getCell('C2').numFmt).toBe('#,##0.00')
    expect(ws.getCell('D2').numFmt).toBe('#,##0')
    expect(ws.getCell('G2').value).toBeInstanceOf(Date)
    expect(ws.getCell('G2').numFmt).toBe('yyyy-mm-dd')
    const calc = ws.getCell('F2').value as { formula: string }
    expect(calc.formula).toBe('B2/E2') // {row} became the real row
    expect((ws.getCell('F6').value as { formula: string }).formula).toBe('B6/E6')
    const total = ws.getCell('B7').value as { formula: string; result?: number }
    expect(total.formula).toBe('AVERAGE(B2:B6)')
    expect(total.result).toBeCloseTo((1299 + 1799 + 999 + 1499 + 849) / 5)
    expect((ws.getCell('D7').value as { formula: string }).formula).toBe('MAX(D2:D6)')
    expect(ws.getCell('A7').value).toBe('Total')
    expect(ws.getCell('H2').value).toMatchObject({ text: 'Page', hyperlink: 'https://example.com/aero-14' })
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1, showGridLines: false })
    expect(ws.autoFilter).toBeTruthy()
    expect((ws.getColumn(1).width ?? 0)).toBeGreaterThan(8)
    expect(ws.getCell('A9').value).toContain('Prices in USD')
    expect(await xmlOf(r.bytes, 'xl/worksheets/sheet1.xml')).toContain('<dataBar')
    const sum = wb.getWorksheet('Summary')!
    expect((sum.getCell('B2').value as { formula: string }).formula).toBe('MIN(Laptops!B2:B6)')
    expect(wb.getWorksheet('Sources')!.getCell('C2').value).toMatchObject({ hyperlink: 'https://example.com/aero-14' })
    expect(r.stats.formulas).toBeGreaterThanOrEqual(10)
    // the workbook recalculates when Excel opens it
    expect(await xmlOf(r.bytes, 'xl/workbook.xml')).toContain('fullCalcOnLoad="1"')
  })

  test('numbers sent as text are converted, bad ones stay text with a warning, dates become dates, percents become fractions', async () => {
    const r = await renderXlsx({
      sheets: [
        {
          name: 'Data/Q1: 2026',
          columns: [{ header: 'Item' }, { header: 'Cost', type: 'currency', currency: 'EUR' }, { header: 'Share', type: 'percent' }, { header: 'Due', type: 'date' }, { header: 'Qty', type: 'integer' }],
          rows: [
            ['a', '$1,299.00', '15%', '2026-11-16', '3'],
            ['b', '(250.50)', 20, '16 Nov 2026', 'n/a'],
          ],
        },
      ],
    })
    expect(r.warnings.join('\n')).toMatch(/renamed "Data-Q1- 2026"/)
    expect(r.warnings.join('\n')).toMatch(/"n\/a" is not a number/)
    expect(r.warnings.join('\n')).toMatch(/not a date/)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(r.bytes as never)
    const ws = wb.worksheets[0]!
    expect(ws.getCell('B2').value).toBe(1299)
    expect(ws.getCell('B3').value).toBe(-250.5)
    expect(ws.getCell('B2').numFmt).toContain('\u20AC')
    expect(ws.getCell('C2').value).toBeCloseTo(0.15)
    expect(ws.getCell('C3').value).toBeCloseTo(0.2) // 20 became 20%
    expect(ws.getCell('C2').numFmt).toBe('0.0%')
    expect(ws.getCell('D3').value).toBe('16 Nov 2026')
    expect(ws.getCell('E2').value).toBe(3)
    expect(ws.getCell('E3').value).toBe('n/a')
  })

  test('formulas outside the whitelist are refused and kept as text', async () => {
    const r = await renderXlsx({
      sheets: [
        {
          name: 'S',
          columns: [{ header: 'A', type: 'number' }, { header: 'B' }],
          rows: [
            [1, { formula: '=HYPERLINK("http://evil.example","x")' }],
            [2, { formula: "=[1]Sheet1!A1" }],
            [3, { formula: '=WEBSERVICE("http://x")' }],
            [4, { formula: '=cmd|\' /C calc\'!A0' }],
            [5, { formula: '=SUM(Nope!A1:A2)' }],
            [6, { formula: '=SUM(A2:A3)+IF(A2>1,1,0)' }],
          ],
        },
      ],
    })
    expect(r.warnings.length).toBe(5)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(r.bytes as never)
    const ws = wb.worksheets[0]!
    expect(typeof ws.getCell('B2').value).toBe('string')
    expect(ws.getCell('B2').value).not.toMatchObject({ formula: expect.anything() })
    expect((ws.getCell('B7').value as { formula: string }).formula).toBe('SUM(A2:A3)+IF(A2>1,1,0)')
    expect(r.stats.formulas).toBe(1)
  })

  test('the workbook re-reads with sheet names, values and formulas', async () => {
    const r = await renderXlsx(WORKBOOK)
    const t = await readXlsx(r.bytes)
    expect(t.text).toContain('## Sheet: Laptops')
    expect(t.text).toContain('| Laptop | Price |')
    expect(t.text).toContain('| Aero 14 | 1299 |')
    expect(t.text).toMatch(/=B2\/E2/)
    expect(t.text).toContain('## Sheet: Sources')
    expect(t.summary).toContain('Laptops')
  })
})

describe('pdf html', () => {
  test('the printable page has native tables, vector charts, nested lists, a sources list, no script and no network', async () => {
    const { renderPdfHtml } = await import('../../src/docgen/html')
    const spec = {
      ...REPORT_WITH_CHART,
      sources: [{ title: 'S <1>', url: 'https://example.com/a?x=1&y=2' }, { title: 'bad', url: 'javascript:alert(1)' }],
      blocks: [
        ...REPORT_WITH_CHART.blocks!,
        { type: 'list' as const, items: ['a', 'b', 'c', 'd', 'e'], levels: [0, 1, 2, 1, 0] },
        { type: 'paragraph' as const, text: '<img src=x onerror=alert(1)> **bold** & done' },
      ],
    }
    const page = renderPdfHtml(spec, { now: Date.parse('2026-11-16T10:00:00Z') })
    writeFileSync(path.join(SAMPLES, 'chart-report.html'), page.html)
    writeFileSync(path.join(SAMPLES, 'laptop-report.html'), renderPdfHtml(REPORT, { now: Date.parse('2026-11-16T10:00:00Z') }).html)
    const h = page.html
    expect(h).toContain("default-src 'none'")
    expect(h).not.toMatch(/<script/i)
    expect(h).not.toMatch(/onerror=alert\(1\)>/)
    expect(h).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(h).toContain('<thead>')
    expect(h).toContain('<svg')
    expect(h).toContain('Battery life (hours)')
    expect(h).toContain('href="https://example.com/a?x=1&amp;y=2"')
    expect(h).not.toContain('javascript:')
    expect(h).toContain('S &lt;1&gt;')
    // list nesting is balanced
    const lists = h.slice(h.indexOf('<ul><li>a'), h.indexOf('</li></ul>', h.indexOf('<li>e')) + 10)
    expect(lists).toBe('<ul><li>a<ul><li>b<ul><li>c</li></ul></li><li>d</li></ul></li><li>e</li></ul>')
    expect((lists.match(/<ul>/g) ?? []).length).toBe((lists.match(/<\/ul>/g) ?? []).length)
    expect((lists.match(/<li>/g) ?? []).length).toBe((lists.match(/<\/li>/g) ?? []).length)
    expect(page.stats).toMatchObject({ tables: 1, charts: 2 })
  })
})

describe('csv / markdown / tsv export', () => {
  const spec = { columns: ['Name', 'Note', 'Amount'], rows: [['Ann', 'said "hi", left', 12.5], ['=SUM(A1)', '@cmd', -3], ['Zoë', 'line\nbreak', null]] as Array<Array<string | number | null>> }
  test('csv: BOM, CRLF, quoting and formula neutralisation', () => {
    const r = renderTableExport({ format: 'csv', ...spec })
    expect(Array.from(r.bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const text = new TextDecoder().decode(r.bytes.slice(3))
    expect(text).toContain('\r\n')
    expect(text).toContain('Ann,"said ""hi"", left",12.5')
    expect(text).toContain("'=SUM(A1),'@cmd,-3")
    expect(text).toContain('Zoë,"line\nbreak",')
  })
  test('md: a pipe table with alignment and escaped pipes', () => {
    const r = renderTableExport({ format: 'md', title: 'People', columns: ['A', 'B'], rows: [['x|y', 1], ['z', 22]] })
    const t = new TextDecoder().decode(r.bytes)
    expect(t).toContain('# People')
    expect(t).toContain('| A | B |')
    expect(t).toContain('| --- | ---: |')
    expect(t).toContain('x\\|y')
  })
  test('tsv has no BOM', () => {
    const r = renderTableExport({ format: 'tsv', columns: ['a'], rows: [['b']] })
    expect(new TextDecoder().decode(r.bytes)).toBe('a\r\nb\r\n')
  })
  test('the table export schema caps columns and rows', () => {
    expect(tableExportSchema.safeParse({ format: 'csv', columns: ['a'], rows: [] }).success).toBe(true)
    expect(tableExportSchema.safeParse({ format: 'xlsx', columns: ['a'], rows: [] }).success).toBe(false)
  })
})

describe('reading', () => {
  test('readOffice picks the reader by extension and refuses other files', async () => {
    const docx = await renderDocx({ title: 'T', markdown: 'hello' })
    expect((await readOffice(docx.bytes, 'x.docx')).text).toContain('hello')
    await expect(readOffice(docx.bytes, 'x.txt')).rejects.toThrow(/Only .docx/)
    await expect(readOffice(new Uint8Array([1, 2, 3, 4, 5, 6]), 'x.docx')).rejects.toThrow(/not an Office file/)
  })
  test('pageText pages by character offset like the PDF reader', () => {
    const text = Array.from({ length: 200 }, (_x, i) => `line ${i}`).join('\n')
    const first = pageText(text, 0, 1000)
    expect(first.next).toBeGreaterThan(0)
    expect(first.total).toBe(text.length)
    const second = pageText(text, first.next!, 1000)
    expect(second.offset).toBe(first.next)
    expect(first.text + second.text + pageText(text, second.next!, 100000).text).toBe(text)
  })
  test('LAPTOPS fixture sanity', () => expect(LAPTOPS.length).toBe(5))
})
