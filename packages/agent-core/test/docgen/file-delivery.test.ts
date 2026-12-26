// SPDX-License-Identifier: AGPL-3.0-only
// D2 (campaign FIL-1): a small local model was asked for "a spreadsheet and a 5-slide deck", researched, then answered in text and claimed the files existed
// without calling create_file. Three pieces fix it: the files the person named (requestedFormats), a prompt line with one valid example call per format
// (deliverablesLine / FILE_EXAMPLES), and a re-ask when a turn ends in words while a requested file is still not saved (missingFileNudge).
import { describe, expect, it } from 'vitest'
import { announceNudgeMiddleware, FILE_NUDGE_PREFIX, missingFileNudge } from '../../src/agent'
import { deliverablesLine, documentToolLines, FILE_EXAMPLES, pptxExample } from '../../src/agent/prompt-documents'
import { FILE_FORMATS } from '../../src/docgen/help'
import { fileIntent, requestedFormats, requestedSlideCount } from '../../src/docgen/intent'
import { deckLengthProblem, parseFileSpec, stillWanted, titleFromSpec } from '../../src/tools/documents'

describe('requestedFormats', () => {
  it.each([
    ['Research these 3 laptops and give me a comparison spreadsheet and a 5-slide deck', ['xlsx', 'pptx']],
    ['make a 5-slide deck and a spreadsheet of the prices', ['pptx', 'xlsx']],
    ['export this table to CSV', ['csv']],
    ['save it as a PDF', ['pdf']],
    ['write a PDF report about these pages', ['pdf']], // "report" does not add a Word file next to an explicit PDF
    ['turn this into a Word report and a PDF', ['docx', 'pdf']],
    ['fais-moi un rapport sur ces prix', ['docx']],
    ['Find the cheapest flight to Lisbon', []],
  ])('%s', (text, formats) => expect(requestedFormats([text])).toEqual(formats))

  it('fileIntent carries the formats only when the file tools are wanted', () => {
    expect(fileIntent(['a spreadsheet and a deck'], false).formats).toEqual(['xlsx', 'pptx'])
    expect(fileIntent(['buy a mug'], false).formats).toEqual([])
  })
})

describe('the prompt names the files and shows a valid call for each', () => {
  it.each(FILE_FORMATS)('the %s example is a create_file call the schema accepts', (format) => {
    const example = FILE_EXAMPLES[format]
    const m = /^create_file\((\{.*\})\)$/.exec(example)
    expect(m, example).toBeTruthy()
    const args = JSON.parse(m![1]!) as { format: typeof format; title: string; spec: unknown }
    expect(args.format).toBe(format)
    expect(() => parseFileSpec(args as never)).not.toThrow()
  })

  it('names each file once, says a file does not exist until "Saved", and stays short', () => {
    const line = deliverablesLine(['xlsx', 'pptx'], true)
    expect(line).toContain('an Excel spreadsheet (format "xlsx") and a PowerPoint deck (format "pptx")')
    expect(line).toContain('ONE create_file call for each')
    expect(line).toContain('NEVER say you created')
    expect(line).toContain(FILE_EXAMPLES.xlsx)
    expect(line).toContain(FILE_EXAMPLES.pptx)
    expect(line).not.toContain(FILE_EXAMPLES.docx)
    expect(line.length).toBeLessThan(2200) // about 600 tokens: the compact profile pays it on every step of a file task only
    expect(deliverablesLine([], true)).toBe('')
  })

  it('goes into the prompt before the generic create_file line, and only when create_file is offered', () => {
    const lines = documentToolLines((t) => t === 'create_file', true, ['xlsx'])
    expect(lines[0]).toContain('THE USER ASKED FOR FILES')
    expect(lines.length).toBe(2)
    expect(documentToolLines(() => false, true, ['xlsx'])).toEqual([])
    expect(documentToolLines((t) => t === 'create_file', false, [])[0]).not.toContain('THE USER ASKED FOR FILES')
  })
})

type Msg = { role: string; content: unknown }
const text = (t: string): Msg => ({ role: 'user', content: [{ type: 'text', text: t }] })
const saved = (name: string): Msg => ({
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'create_file', output: { type: 'text', value: `Saved ${name} (Excel spreadsheet, 1 sheet, 12.4 KB) to Downloads\\Acira.` } }],
})
const offered = [{ name: 'navigate' }, { name: 'create_file' }]
const ASK = 'Research these 3 laptops and make me a comparison spreadsheet and a 5-slide deck'
const CLAIM = 'I have created a comparison spreadsheet and a 5-slide deck. You can find them in your Downloads folder.'

describe('missingFileNudge', () => {
  it('re-asks when the turn ends in words and the requested files are not saved', () => {
    const n = missingFileNudge(CLAIM, [text(ASK)] as never, offered)
    expect(n).toBeTruthy()
    expect(n!.startsWith(FILE_NUDGE_PREFIX)).toBe(true)
    expect(n).toContain('the Excel spreadsheet and the PowerPoint deck')
    expect(n).toContain('format xlsx and pptx')
  })

  it('names only the files that are still missing', () => {
    const n = missingFileNudge('The spreadsheet is ready, now the deck.', [text(ASK), saved('Laptops.xlsx')] as never, offered)
    expect(n).toContain('the PowerPoint deck')
    expect(n).not.toContain('Excel')
  })

  it('leaves the turn alone once every requested file is saved, when create_file is not offered, or when the message asks for no file', () => {
    expect(missingFileNudge('Both files are saved: a spreadsheet and a deck.', [text(ASK), saved('Laptops.xlsx'), saved('Laptops.pptx')] as never, offered)).toBeUndefined()
    expect(missingFileNudge(CLAIM, [text(ASK)] as never, [{ name: 'navigate' }])).toBeUndefined()
    expect(missingFileNudge(CLAIM, [text(ASK)] as never, undefined)).toBeUndefined()
    expect(missingFileNudge('The cheapest laptop is the Dune X1 at $1,049, 4 hours cheaper battery-wise than Aero.', [text('Which laptop is the cheapest?')] as never, offered)).toBeUndefined()
    expect(missingFileNudge('ok', [text(ASK)] as never, offered)).toBeUndefined() // too short to be an answer
  })

  it('"a report" with no format named is satisfied by any saved file, and is only nudged when the answer claims one', () => {
    const ask = 'Please write a report on these laptops'
    expect(missingFileNudge('The Dune X1 is the cheapest at $1,049 and the Aero 14 lasts 18 hours.', [text(ask)] as never, offered)).toBeUndefined()
    expect(missingFileNudge('I have created the report and saved it in your Downloads folder.', [text(ask)] as never, offered)).toContain(FILE_NUDGE_PREFIX)
    expect(missingFileNudge('I have created the report and saved it in your Downloads folder.', [text(ask), saved('Report.pdf')] as never, offered)).toBeUndefined()
  })
})

describe('a call without a title still makes its file (campaign FIL-1: the 8B model put the title inside spec or left it out, 4 refusals in a row)', () => {
  it('titleFromSpec: spec.title, else the first heading / slide / sheet', () => {
    expect(titleFromSpec({ title: ' Laptops ', slides: [{ title: 'x' }] })).toBe('Laptops')
    expect(titleFromSpec({ markdown: 'Intro\n\n## Prices and ratings\n\ntext' })).toBe('Prices and ratings')
    expect(titleFromSpec({ blocks: [{ type: 'paragraph', text: 'a' }, { type: 'heading', text: 'Findings' }] })).toBe('Findings')
    expect(titleFromSpec({ slides: [{ layout: 'bullets', title: 'Summary', bullets: ['a'] }] })).toBe('Summary')
    expect(titleFromSpec({ sheets: [{ name: 'Laptops', columns: [], rows: [] }] })).toBe('Laptops')
    expect(titleFromSpec({ columns: ['a'], rows: [] })).toBeUndefined()
    expect(titleFromSpec(undefined)).toBeUndefined()
  })

  it('parseFileSpec accepts a missing title for every format and falls back to the content, then the format name', () => {
    const slides = parseFileSpec({ format: 'pptx', spec: { slides: [{ layout: 'bullets', title: 'Summary', bullets: ['a'] }] } as never })
    expect((slides.spec as { title: string }).title).toBe('Summary')
    const sheet = parseFileSpec({ format: 'xlsx', spec: { sheets: [{ name: 'Laptops', columns: [{ header: 'Laptop' }], rows: [['Aero']] }] } as never })
    expect((sheet.spec as { title: string }).title).toBe('Laptops')
    const doc = parseFileSpec({ format: 'docx', spec: { markdown: 'Just text, no heading.' } as never })
    expect((doc.spec as { title: string }).title).toBe('Document')
    const csv = parseFileSpec({ format: 'csv', spec: { columns: ['a'], rows: [[1]] } as never })
    expect((csv.spec as { title: string }).title).toBe('Table')
    // the model's own top-level title still wins
    expect((parseFileSpec({ format: 'pptx', title: 'Mine', spec: { title: 'Other', slides: [{ layout: 'bullets', title: 'S', bullets: ['a'] }] } as never }).spec as { title: string }).title).toBe('Mine')
  })
})

describe('the slide count the person named', () => {
  it.each([
    ['a comparison spreadsheet and a 5-slide deck', 5],
    ['make me 6 slides about this', 6],
    ['a six-slide deck please', 6],
    ['five slides', 5],
    ['a 5 slide presentation', 5],
    ['a deck', undefined],
    ['2 slides', undefined], // below 3 is not a deck
    ['it has 400 slides', undefined],
  ])('%s', (text, n) => expect(requestedSlideCount([text])).toBe(n))

  it('only when a deck is asked for, and the prompt turns it into N-1 slides (the title slide is automatic)', () => {
    expect(fileIntent(['a spreadsheet and a 5-slide deck'], false)).toEqual({ make: true, read: true, formats: ['xlsx', 'pptx'], slides: 5 })
    expect(fileIntent(['a Word report with 5 sections'], false).slides).toBeUndefined()
    const line = deliverablesLine(['xlsx', 'pptx'], true, 5)
    expect(line).toContain('5 slides in all')
    expect(line).toContain('put 4 slides in spec.slides')
    expect(deliverablesLine(['xlsx'], true, 5)).not.toContain('slides in all')
    expect(deliverablesLine(['pptx'], true)).not.toContain('slides in all')
  })
})

describe('the file nudge shows the exact call for the missing file', () => {
  it('carries the example call of each missing format', () => {
    const n = missingFileNudge(CLAIM, [text(ASK), saved('Laptops.xlsx')] as never, offered)!
    expect(n).toContain(pptxExample(4)) // the deck length they named (5 slides, one of them the automatic title slide)
    expect(n).not.toContain(FILE_EXAMPLES.xlsx)
    expect(n).toContain('title and spec at the top level')
  })
})

describe('the examples carry placeholders, not data a model could copy (campaign FIL-1 copied "Dune X1 is the cheapest at $1,049" into its deck)', () => {
  it('no example holds a realistic product, price or URL', () => {
    for (const f of FILE_FORMATS) {
      expect(FILE_EXAMPLES[f], f).not.toMatch(/Aero|Dune|Ember|example\.com|\$\d/)
      expect(FILE_EXAMPLES[f], f).toContain('<')
    }
  })

  it.each([1, 2, 3, 4, 5, 8, 10, 25])('pptxExample(%i) is a valid deck with that many slides (at most 10 shown)', (count) => {
    const call = pptxExample(count)
    const args = JSON.parse(/^create_file\((\{.*\})\)$/.exec(call)![1]!) as { format: 'pptx'; title: string; spec: { slides: unknown[] } }
    expect(args.spec.slides.length).toBe(Math.min(10, count))
    expect(() => parseFileSpec(args as never)).not.toThrow()
  })

  it('a named deck length reaches the example, and the xlsx example asks for every attribute', () => {
    const line = deliverablesLine(['xlsx', 'pptx'], true, 5)
    expect(line).toContain(pptxExample(4))
    expect(line).not.toContain(FILE_EXAMPLES.pptx)
    expect(line).toContain('one column per attribute')
    expect(line).toContain('placeholder')
  })
})

describe('the nudge middleware while a file is asked for', () => {
  const finish = { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 2 } } }
  const textParts = (t: string) => [{ type: 'text-start', id: '0' }, { type: 'text-delta', id: '0', delta: t }, { type: 'text-end', id: '0' }]
  const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start: (c) => { for (const p of parts) c.enqueue(p); c.close() } }) })
  const drain = async (s: ReadableStream<unknown>) => {
    const out: Array<{ type: string; delta?: string; toolName?: string; id?: string }> = []
    const r = s.getReader()
    for (;;) {
      const { done, value } = await r.read()
      if (done) return out
      out.push(value as never)
    }
  }
  const call = { type: 'tool-call', toolCallId: 'c', toolName: 'create_file', input: '{"format":"pptx"}' }
  const params = { tools: offered, prompt: [text(ASK), saved('Laptops.xlsx')] }
  type Mw = { wrapStream: (o: unknown) => Promise<{ stream: ReadableStream<unknown> }> }
  const noReask = { doStream: async () => { throw new Error('no re-ask expected') } }

  it('holds the models text, drops a false claim that is nudged, and shows what the re-ask produced (the claim is not echoed back)', async () => {
    const asked: unknown[][] = []
    const model = { doStream: async (p: { prompt: unknown[] }) => { asked.push(p.prompt); return streamOf([{ type: 'stream-start', warnings: [] }, call, finish]) } }
    const mw = announceNudgeMiddleware() as unknown as Mw
    const out = await mw.wrapStream({ doStream: async () => streamOf([...textParts(CLAIM), finish]), params, model })
    const parts = await drain(out.stream)
    expect(parts.some((p) => p.type === 'text-delta' && /created/.test(p.delta ?? ''))).toBe(false) // the claim never reaches the chat
    expect(parts.filter((p) => p.type === 'tool-call').length).toBe(1)
    expect(parts.filter((p) => p.type === 'finish').length).toBe(1)
    expect(asked.length).toBe(1)
    expect(JSON.stringify(asked[0])).not.toContain('I have created')
    expect(JSON.stringify(asked[0]!.at(-1))).toContain(FILE_NUDGE_PREFIX)
  })

  it('an empty answer to the first re-ask is asked again (up to 3 times in all) with only the call to make', async () => {
    const asked: unknown[][] = []
    const answers = [[{ type: 'stream-start', warnings: [] }, finish], [{ type: 'stream-start', warnings: [] }, call, finish]]
    const model = { doStream: async (p: { prompt: unknown[] }) => { asked.push(p.prompt); return streamOf(answers[asked.length - 1]!) } }
    const mw = announceNudgeMiddleware() as unknown as Mw
    const out = await mw.wrapStream({ doStream: async () => streamOf([...textParts(CLAIM), finish]), params, model })
    const parts = await drain(out.stream)
    expect(asked.length).toBe(2)
    expect(JSON.stringify(asked[1]!.at(-1))).toContain('reply with only the call')
    expect(parts.filter((p) => p.type === 'tool-call').length).toBe(1)
    expect(parts.filter((p) => p.type === 'finish').length).toBe(1)
  })

  it('two empty answers in a row are still followed by a third ask (an unparseable call is resampled), and never a fourth', async () => {
    const asked: unknown[][] = []
    const nothing = [{ type: 'stream-start', warnings: [] }, finish]
    const answers = [nothing, nothing, [{ type: 'stream-start', warnings: [] }, call, finish], nothing]
    const model = { doStream: async (p: { prompt: unknown[] }) => { asked.push(p.prompt); return streamOf(answers[asked.length - 1]!) } }
    const mw = announceNudgeMiddleware() as unknown as Mw
    const parts = await drain((await mw.wrapStream({ doStream: async () => streamOf([...textParts(CLAIM), finish]), params, model })).stream)
    expect(asked.length).toBe(3)
    expect(parts.filter((p) => p.type === 'tool-call').length).toBe(1)
    // all three empty: the person is told what is true instead of the false claim (covered below), after exactly three asks
    const empty3: unknown[][] = []
    const silent = { doStream: async (p: { prompt: unknown[] }) => { empty3.push(p.prompt); return streamOf(nothing) } }
    const out = await drain((await (announceNudgeMiddleware() as unknown as Mw).wrapStream({ doStream: async () => streamOf([...textParts(CLAIM), finish]), params, model: silent })).stream)
    expect(empty3.length).toBe(3)
    expect(out.filter((p) => p.type === 'text-delta').map((p) => p.delta).join('')).toBe("I could not finish this: the PowerPoint deck was not created. The Excel spreadsheet was saved. Ask me to try the missing file again.")
  })

  it('a turn that is not nudged still shows its text (held only until the turn ends), in order', async () => {
    const done = { ...params, prompt: [text(ASK), saved('Laptops.xlsx'), saved('Laptops.pptx')] }
    const mw = announceNudgeMiddleware() as unknown as Mw
    const out = await mw.wrapStream({ doStream: async () => streamOf([...textParts('Both files are saved: a spreadsheet and a deck.'), finish]), params: done, model: noReask })
    const parts = await drain(out.stream)
    expect(parts.map((p) => p.type)).toEqual(['text-start', 'text-delta', 'text-end', 'finish'])
  })

  it('words before a tool call keep their place (text, then the call)', async () => {
    const mw = announceNudgeMiddleware() as unknown as Mw
    const out = await mw.wrapStream({ doStream: async () => streamOf([...textParts('Now the deck.'), call, finish]), params, model: noReask })
    const parts = await drain(out.stream)
    expect(parts.map((p) => p.type)).toEqual(['text-start', 'text-delta', 'text-end', 'tool-call', 'finish'])
  })
})

describe('deckLengthProblem: the deck is the length the person asked for', () => {
  const deck = (n: number, extra: Record<string, unknown> = {}) => parseFileSpec({ format: 'pptx', title: 'D', spec: { slides: Array.from({ length: n }, (_, i) => ({ layout: 'bullets', title: `S${i}`, bullets: ['a'] })), ...extra } as never })
  const ctx = (runId: string, messages: string[]) => ({ runId, userMessages: () => messages })

  it('accepts the length asked for (or one more: the title slide may or may not be counted), refuses a wrong one once with the number and the shape, then lets it through with a warning', () => {
    const w: string[] = []
    expect(deckLengthProblem(ctx('r-ok', ['a 5-slide deck']), deck(4), w)).toBeUndefined()
    expect(deckLengthProblem(ctx('r-ok', ['a 5-slide deck']), deck(5), w)).toBeUndefined() // 5 + the title slide = 6: one over is fine
    expect(deckLengthProblem(ctx('r-ok', ['a 5-slide deck']), deck(5, { title_slide: false }), w)).toBeUndefined()
    const first = deckLengthProblem(ctx('r-wrong', ['a 5-slide deck']), deck(1), w)
    expect(first).toContain('asked for a 5-slide deck')
    expect(first).toContain('would have 2')
    expect(first).toContain('4 slides in spec.slides')
    expect(first).toContain('Nothing was saved')
    expect(first).toContain('create_file({"format":"pptx"') // the shape to copy
    expect(w).toEqual([])
    expect(deckLengthProblem(ctx('r-wrong', ['a 5-slide deck']), deck(7), w)).toBeUndefined() // told once: saved as it is
    expect(w[0]).toContain('asked for a 5-slide deck; this one has 8')
    expect(deckLengthProblem(ctx('r-far', ['a 5-slide deck']), deck(9), []))?.toContain('would have 10')
  })

  it('does nothing when no length was named, for other formats, or when the number came from an older message', () => {
    expect(deckLengthProblem(ctx('r-none', ['make me a deck']), deck(2), [])).toBeUndefined()
    expect(deckLengthProblem(ctx('r-doc', ['a 5-slide deck']), parseFileSpec({ format: 'docx', title: 'T', spec: { markdown: 'x' } as never }), [])).toBeUndefined()
    expect(deckLengthProblem(ctx('r-old', ['a 5-slide deck', 'ok', 'now make a deck of the prices']), deck(2), [])).toBeUndefined()
    expect(deckLengthProblem({ runId: 'r-noctx' }, deck(2), [])).toBeUndefined()
  })
})

describe('numbers pasted as the page showed them become numbers', () => {
  it('a "$1,299.00" column is a currency column; a year stays 2024 (not 2,024), ids keep their zeros, another currency keeps its symbol as a format', async () => {
    const { renderXlsx } = await import('../../src/docgen/xlsx')
    const { readXlsx } = await import('../../src/docgen/read')
    const spec = parseFileSpec({
      format: 'xlsx',
      title: 'T',
      spec: {
        sheets: [{ name: 'S', columns: [{ header: 'Name' }, { header: 'Price' }, { header: 'Share' }, { header: 'Year' }, { header: 'Code' }, { header: 'Euro' }], rows: [['a', '$1,299.00', '12%', '2024', '007', '€5.00'], ['b', '$1,049.00', '8%', '2023', '012', '€6.00']] }],
      } as never,
    }).spec as never
    const r = await renderXlsx(spec, {})
    const read = await readXlsx(r.bytes)
    const text = JSON.stringify(read)
    expect(text).toContain('1299')
    expect(text).not.toContain('$1,299.00')
    expect(text).toContain('2024') // a year is not turned into 2,024
    expect(text).toContain('007') // an id keeps its zeros
    const ExcelJS = (await import('exceljs/lib/exceljs.bare')).default as unknown as { Workbook: new () => { xlsx: { load(b: Uint8Array): Promise<unknown> }; getWorksheet(n: string): { getCell(a: string): { value: unknown; numFmt: string } } } }
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(r.bytes)
    const ws = wb.getWorksheet('S')
    expect(ws.getCell('D2').value).toBe(2024) // a real number, shown as written
    expect(ws.getCell('D2').numFmt ?? 'General').toBe('General')
    expect(ws.getCell('E2').value).toBe('007')
    expect(ws.getCell('F2').value).toBe(5) // another currency is a number with its own symbol
    expect(ws.getCell('F2').numFmt).toContain('€')
  })

  it('campaign FIL-1: plain figures in text columns ("16", "512", "13.3", "1,024") are numbers; units, ids, phones and ZIP codes stay text', async () => {
    const { renderXlsx } = await import('../../src/docgen/xlsx')
    const spec = parseFileSpec({
      format: 'xlsx',
      title: 'T',
      spec: {
        sheets: [
          {
            name: 'S',
            columns: [{ header: 'Laptop Model' }, { header: 'Price' }, { header: 'RAM (GB)' }, { header: 'Storage (GB)' }, { header: 'Display Size (inches)' }, { header: 'ZIP' }, { header: 'Support line' }, { header: 'Cache', type: 'text' }],
            rows: [
              ['Aero 14', 1299, '16', '512', '14', '02139', '4155550123', '1,024'],
              ['Dune X1', 1049, '12', '256', '13.30', '90210', '555-0123', '−5'],
              ['Ember 13', 1549, '32', '1TB', '13.3', '10001', '+1 415 555 0100', '2.5 MB'],
            ],
          },
          { name: 'Specs', columns: [{ header: 'Feature' }, { header: 'Aero 14' }, { header: 'Dune X1' }], rows: [['RAM (GB)', '16', '12'], ['Model number', '4521', '4522'], ['Price', '1,299 USD', '£999'], ['Discount', '12.5%', '8%']] },
        ],
      } as never,
    }).spec as never
    const r = await renderXlsx(spec, {})
    const ExcelJS = (await import('exceljs/lib/exceljs.bare')).default as unknown as { Workbook: new () => { xlsx: { load(b: Uint8Array): Promise<unknown> }; getWorksheet(n: string): { getCell(a: string): { value: unknown; numFmt: string; alignment?: { horizontal?: string } } } } }
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(r.bytes)
    const s = wb.getWorksheet('S')
    expect(s.getCell('C2').value).toBe(16)
    expect(s.getCell('C2').alignment?.horizontal).toBe('right')
    expect(s.getCell('D2').value).toBe(512)
    expect(s.getCell('D4').value).toBe('1TB') // a unit stays text
    expect(s.getCell('E3').value).toBe(13.3)
    expect(s.getCell('E3').numFmt).toBe('0.00') // "13.30" keeps its two decimals
    expect(s.getCell('F2').value).toBe('02139') // ZIP: leading zero kept
    expect(s.getCell('F3').value).toBe('90210') // ZIP header: digits are a code
    expect(s.getCell('G2').value).toBe('4155550123') // 10 digits: a phone, not a quantity
    expect(s.getCell('G3').value).toBe('555-0123')
    expect(s.getCell('G4').value).toBe('+1 415 555 0100')
    expect(s.getCell('H2').value).toBe(1024) // an explicit text column still gets its figures as numbers
    expect(s.getCell('H2').numFmt).toBe('#,##0')
    expect(s.getCell('H3').value).toBe(-5)
    expect(s.getCell('H4').value).toBe('2.5 MB')
    const t = wb.getWorksheet('Specs')
    expect(t.getCell('B2').value).toBe(16)
    expect(t.getCell('B3').value).toBe('4521') // the row label names an identifier
    expect(t.getCell('B4').value).toBe(1299)
    expect(t.getCell('B4').numFmt).toContain('$')
    expect(t.getCell('C4').value).toBe(999)
    expect(t.getCell('C4').numFmt).toContain('£')
    expect(t.getCell('B5').value).toBeCloseTo(0.125)
    expect(t.getCell('B5').numFmt).toBe('0.0%')
    expect(t.getCell('C5').numFmt).toBe('0%')
  })

  it('a price or share in a text column (items across the columns, features down the rows) is still a number; units stay text', async () => {
    const { renderXlsx } = await import('../../src/docgen/xlsx')
    const { readXlsx } = await import('../../src/docgen/read')
    const spec = parseFileSpec({
      format: 'xlsx',
      title: 'T',
      spec: {
        sheets: [
          {
            name: 'S',
            columns: [{ header: 'Feature', type: 'text' }, { header: 'Aero 14', type: 'text' }, { header: 'Dune X1', type: 'text' }],
            rows: [['Price', '$1,299.00', '$1,049.00'], ['Weight', '1.24 kg', '1.58 kg'], ['Share', '12%', '8.5%'], ['Note', 'US$ 5', 'about $5']],
          },
        ],
      } as never,
    }).spec as never
    const r = await renderXlsx(spec, {})
    const text = JSON.stringify(await readXlsx(r.bytes))
    expect(text).toContain('1299')
    expect(text).not.toContain('$1,299.00')
    expect(text).toContain('1.24 kg')
    expect(text).toContain('US$ 5') // not a plain price: stays as written
    expect(text).toContain('about $5')
    const ExcelJS = (await import('exceljs/lib/exceljs.bare')).default as unknown as { Workbook: new () => { xlsx: { load(b: Uint8Array): Promise<unknown> }; getWorksheet(n: string): { getCell(a: string): { value: unknown; numFmt: string } } } }
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(r.bytes)
    const cell = wb.getWorksheet('S').getCell('B2')
    expect(cell.value).toBe(1299)
    expect(cell.numFmt).toContain('$')
    expect(wb.getWorksheet('S').getCell('B4').value).toBeCloseTo(0.12)
  })
})

describe('the file nudge never fires too early, and never leaves an empty turn', () => {
  const finish = { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: {} }
  const textParts = (t: string) => [{ type: 'text-start', id: '0' }, { type: 'text-delta', id: '0', delta: t }, { type: 'text-end', id: '0' }]
  const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start: (c) => { for (const p of parts) c.enqueue(p); c.close() } }) })
  const drain = async (s: ReadableStream<unknown>) => {
    const out: Array<{ type: string; delta?: string }> = []
    const r = s.getReader()
    for (;;) {
      const { done, value } = await r.read()
      if (done) return out
      out.push(value as never)
    }
  }
  type Mw = { wrapStream: (o: unknown) => Promise<{ stream: ReadableStream<unknown> }> }

  it('a turn that announces the next research step gets the ordinary "make that call now" nudge, not a demand for the file', async () => {
    const asked: unknown[][] = []
    const model = { doStream: async (p: { prompt: unknown[] }) => { asked.push(p.prompt); return streamOf([{ type: 'stream-start', warnings: [] }, ...textParts('Reading.'), finish]) } }
    const mw = announceNudgeMiddleware() as unknown as Mw
    const params = { tools: offered, prompt: [text(ASK), saved('Laptops.xlsx')] }
    await drain((await mw.wrapStream({ doStream: async () => streamOf([...textParts('I have the prices. Now I will read the weight of the Aero 14 on its page.'), finish]), params, model })).stream)
    expect(asked.length).toBe(1)
    expect(JSON.stringify(asked[0]!.at(-1))).not.toContain(FILE_NUDGE_PREFIX)
    expect(JSON.stringify(asked[0]!.at(-1))).toContain('tool call now')
  })

  it('no research yet and no claim of a file: the middleware leaves the turn alone (the model has not started)', async () => {
    const noReask = { doStream: async () => { throw new Error('no re-ask expected') } }
    const mw = announceNudgeMiddleware() as unknown as Mw
    const params = { tools: offered, prompt: [text(ASK)] }
    const parts = await drain((await mw.wrapStream({ doStream: async () => streamOf([...textParts('Sure, I can do that for you. Which laptops do you mean?'), finish]), params, model: noReask })).stream)
    expect(parts.map((p) => p.type)).toEqual(['text-start', 'text-delta', 'text-end', 'finish'])
  })

  it('when the re-ask (and every retry) say nothing at all, the person gets what is true (which file exists, which does not) instead of the false claim or an empty turn', async () => {
    const empty = { doStream: async () => streamOf([{ type: 'stream-start', warnings: [] }, finish]) }
    const mw = announceNudgeMiddleware() as unknown as Mw
    const params = { tools: offered, prompt: [text(ASK), saved('Laptops.xlsx')] }
    const parts = await drain((await mw.wrapStream({ doStream: async () => streamOf([...textParts(CLAIM), finish]), params, model: empty })).stream)
    const said = parts.filter((p) => p.type === 'text-delta').map((p) => p.delta).join('')
    expect(said).toContain('the PowerPoint deck was not created')
    expect(said).not.toContain('I have created')
    expect(parts.filter((p) => p.type === 'finish').length).toBe(1)
  })
})

describe('file nudges have their own allowance', () => {
  const finish = { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: {} }
  const call = { type: 'tool-call', toolCallId: 'c', toolName: 'create_file', input: '{}' }
  const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start: (c) => { for (const p of parts) c.enqueue(p); c.close() } }) })
  const drain = async (s: ReadableStream<unknown>) => {
    const out: Array<{ type: string }> = []
    const r = s.getReader()
    for (;;) {
      const { done, value } = await r.read()
      if (done) return out
      out.push(value as never)
    }
  }
  type Mw = { wrapStream: (o: unknown) => Promise<{ stream: ReadableStream<unknown> }> }

  it('five file nudges in one run even when the three general ones are spent; the sixth turn is left alone', async () => {
    const mw = announceNudgeMiddleware({ maxNudges: 0 }) as unknown as Mw
    const params = { tools: offered, prompt: [text(ASK), saved('Laptops.xlsx')] }
    const model = { doStream: async () => streamOf([{ type: 'stream-start', warnings: [] }, call, finish]) }
    const claim = [{ type: 'text-start', id: '0' }, { type: 'text-delta', id: '0', delta: CLAIM }, { type: 'text-end', id: '0' }, finish]
    for (let i = 0; i < 5; i++) {
      const parts = await drain((await mw.wrapStream({ doStream: async () => streamOf(claim), params, model })).stream)
      expect(parts.some((p) => p.type === 'tool-call'), `nudge ${i + 1}`).toBe(true)
    }
    const parts = await drain((await mw.wrapStream({ doStream: async () => streamOf(claim), params, model })).stream)
    expect(parts.map((p) => p.type)).toEqual(['text-start', 'text-delta', 'text-end', 'finish']) // spent: the turn ends as the model left it
  })
})

describe('the file nudge for a named deck length, and the JSON rule', () => {
  it('says how many slides to write and shows a shape with that many; the system line and the re-ask carry the JSON rule', () => {
    const n = missingFileNudge(CLAIM, [text(ASK), saved('Laptops.xlsx')] as never, offered)!
    expect(n).toContain('The deck has 5 slides in all: put 4 slides in spec.slides')
    expect(n).toContain(pptxExample(4))
    expect(n).not.toContain(FILE_EXAMPLES.pptx)
    expect(n).toContain('the call is JSON: write every number as a plain number')
    expect(deliverablesLine(['xlsx'], true)).toContain('write every number as a plain number (1299 or 4.6, never $1,299.00')
  })
})

describe('campaign FIL-1: a saved file names the files still owed, so the model does not wrap up after the first one', () => {
  const ctx = (runId: string, msgs: string[]) => ({ runId, userMessages: () => msgs })
  it('after the deck, the spreadsheet is still owed; after both, nothing', () => {
    const ask = ['Research the three laptops on these pages and give me a comparison spreadsheet and a 5-slide deck: http://a http://b']
    expect(stillWanted(ctx('fil-1', ask), 'pptx')).toEqual(['xlsx'])
    expect(stillWanted(ctx('fil-1', ask), 'xlsx')).toEqual([])
  })
  it('one file asked, one saved: nothing owed; runs are kept apart; no file words: nothing owed', () => {
    expect(stillWanted(ctx('one', ['Make me a spreadsheet of these prices']), 'xlsx')).toEqual([])
    expect(stillWanted(ctx('other-run', ['give me a comparison spreadsheet and a deck']), 'xlsx')).toEqual(['pptx'])
    expect(stillWanted(ctx('plain', ['what is the cheapest laptop?']), 'csv')).toEqual([])
  })
})
