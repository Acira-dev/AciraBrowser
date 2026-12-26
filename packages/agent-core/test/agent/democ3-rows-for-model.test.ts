// SPDX-License-Identifier: AGPL-3.0-only
// DEMO-C3: the answer rows `extract` hands to the model: compact lines, nulls left out, bounded in rows and characters, and the guidance the prompt gives about extract.
import { describe, expect, it } from 'vitest'
import { EXTRACT_SHOW_ROWS, FACT_FIELDS, extractionSchemaOf, rowsForModel } from '../../src/agent/page-extract'
import { EXTRACT_MAX_URLS, createExtractTools } from '../../src/runtime/extract-tools'
import { buildSystemPrompt } from '../../src/agent'

describe('rowsForModel', () => {
  it('one line per row, column: value, nulls and blanks left out', () => {
    const r = rowsForModel([{ item: 'RHEL 9', answer: '31 May 2032', note: null, other: '' }, { item: 'RHEL 8', answer: '31 May 2029' }], 1000)
    expect(r.text).toBe('item: RHEL 9 | answer: 31 May 2032\nitem: RHEL 8 | answer: 31 May 2029')
    expect(r).toMatchObject({ shown: 2, cut: 0 })
  })
  it('bounded: at most the row cap and the character cap, and it says how many rows were left out', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ item: `Row ${i}`, answer: 'x'.repeat(100) }))
    const byRows = rowsForModel(rows, 1_000_000)
    expect(byRows.shown).toBe(EXTRACT_SHOW_ROWS)
    expect(byRows.cut).toBe(200 - EXTRACT_SHOW_ROWS)
    const byChars = rowsForModel(rows, 1000)
    expect(byChars.text.length).toBeLessThanOrEqual(1000)
    expect(byChars.shown + byChars.cut).toBe(200)
    expect(rowsForModel([{ a: 'y'.repeat(900) }], 100).text.length).toBeLessThanOrEqual(100) // one over-long first row is cut, never dropped to nothing
  })
  it('a cell is cut at 200 characters and kept on one line', () => {
    const r = rowsForModel([{ a: `line one\n\nline two ${'z'.repeat(400)}` }], 5000)
    expect(r.text.includes('\n')).toBe(false)
    expect(r.text.length).toBeLessThanOrEqual('a: '.length + 200)
  })
})

describe('extract without columns', () => {
  it('asks for text facts: item and answer, both text, closed schema (every property required)', () => {
    expect(FACT_FIELDS).toEqual({ item: 'string', answer: 'string' })
    expect(extractionSchemaOf(FACT_FIELDS).safeParse({ rows: [{ item: 'a', answer: null }], not_found: null }).success).toBe(true)
  })
  it('the tool takes urls up to the cap and nothing else is new', () => {
    const tool = createExtractTools({ findRun: () => undefined, dispatch: async () => ({ ok: true, delivery: 'done', data: {} }) as never, structured: async () => ({}) as never }).find((t) => t.name === 'extract')!
    const base = { instruction: 'the end date' }
    expect(tool.inputSchema.safeParse({ ...base, urls: ['https://a.test/1'] }).success).toBe(true)
    expect(tool.inputSchema.safeParse({ ...base, urls: Array.from({ length: EXTRACT_MAX_URLS + 1 }, (_, i) => `https://a.test/${i}`) }).success).toBe(false)
    expect(tool.inputSchema.safeParse({ ...base, urls: [] }).success).toBe(false)
    expect(tool.inputSchema.safeParse({ ...base, code: 'x' }).success).toBe(false)
  })
})

describe('the guidance in the prompt (lead and helper)', () => {
  const toolNames = ['extract', 'collect_pages', 'note', 'run_parallel', 'tally', 'track', 'read', 'navigate']
  for (const runKind of ['interactive', 'worker'] as const) {
    it(`${runKind}: a fact -> extract with the question; several known pages of one site -> one call with urls; never helpers for them`, () => {
      const text = buildSystemPrompt({ runKind, toolNames } as never)
      expect(text).toContain('call extract with the question instead of reading the whole page')
      expect(text).toContain('ONE extract call with urls')
      // RULED 14 Dec 2026 (founder: parallel work must really run, also on one site): helpers on one site are allowed for independent parts; only READING known pages of one site stays one extract call, never helpers
      if (runKind === 'interactive') expect(text).toContain('To only READ a fact from several known pages of one site, do not use helpers: ONE extract call with urls does it')
    })
  }
})

describe('EXTRACT2: the lead is told to ask a list it will compare ONCE, with typed columns', () => {
  it('names the schema, the text-rows reason and the url column', () => {
    const text = buildSystemPrompt({ runKind: 'interactive', toolNames: ['extract', 'collect_pages', 'note', 'run_parallel', 'tally', 'track', 'read', 'navigate'] } as never)
    expect(text).toContain('A list you will compare, rank or total (cheapest, best rated, the most reviews): ONE extract call WITH schema')
    expect(text).toContain('text rows cannot be sorted')
    expect(text).toContain('add a url column only if you will open the items')
  })
})
