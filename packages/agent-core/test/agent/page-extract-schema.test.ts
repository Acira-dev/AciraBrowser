// SPDX-License-Identifier: AGPL-3.0-only
// LONG6: the extraction request's schema, as the strict providers receive it. The real task "long-crawl-50" scored 0 of 5 because the ChatGPT plan
// (OpenAI Responses, strict json_schema) answered 400 invalid_json_schema to EVERY extraction request: the row fields were optional, and a strict schema
// needs every property listed in `required` and `additionalProperties:false` at every level. The unit tests never saw it because their model is a mock.
// This runs the schema through the REAL provider code (AI SDK OpenAI chat + responses, Google, Anthropic) with a fetch that captures the request body.
import { createOpenAI } from '@ai-sdk/openai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { DEFAULT_FIELDS, extractionSchemaOf, type Fields } from '../../src/agent/page-extract'
import { generateStructured } from '../../src/agent/structured'

type Json = Record<string, any>

/** What OpenAI strict structured output refuses: an object whose `required` is not every property, or that is open. */
function strictViolations(node: any, at = '$'): string[] {
  const out: string[] = []
  if (!node || typeof node !== 'object') return out
  if (node.type === 'object') {
    const props = Object.keys(node.properties ?? {})
    const req: string[] = node.required ?? []
    for (const p of props) if (!req.includes(p)) out.push(`${at}: "${p}" is not in required`)
    if (node.additionalProperties !== false) out.push(`${at}: additionalProperties is not false`)
  }
  for (const [k, v] of Object.entries(node.properties ?? {})) out.push(...strictViolations(v, `${at}.${k}`))
  if (node.items) out.push(...strictViolations(node.items, `${at}[]`))
  for (const k of ['anyOf', 'oneOf']) for (const v of node[k] ?? []) out.push(...strictViolations(v, `${at}.${k}`))
  return out
}

const FIELD_SETS: Fields[] = [DEFAULT_FIELDS, { title: 'string', price: 'number', in_stock: 'boolean', rating: 'number' }]

describe('the extraction schema is accepted by strict-schema providers', () => {
  for (const fields of FIELD_SETS) {
    it(`JSON schema for ${Object.keys(fields).join(',')}: every property required, every object closed`, () => {
      const js = z.toJSONSchema(extractionSchemaOf(fields), { io: 'input' }) as Json
      expect(strictViolations(js)).toEqual([])
    })
  }

  it('the request body the OpenAI Responses provider (the ChatGPT plan) sends is a strict json_schema whose objects are all closed', async () => {
    let body: Json | undefined
    const fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      body = JSON.parse(String(init?.body ?? '{}'))
      return new Response('{"error":{"message":"captured"}}', { status: 400, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof globalThis.fetch
    const model = createOpenAI({ apiKey: 'sk-test', fetch }).responses('gpt-test')
    const r = await generateStructured({ schema: extractionSchemaOf(FIELD_SETS[1]!), prompt: 'page text', model, maxRetries: 0 })
    expect(r.ok).toBe(false)
    const fmt = body?.text?.format
    expect(fmt?.type).toBe('json_schema')
    expect(fmt?.strict).toBe(true)
    expect(strictViolations(fmt?.schema)).toEqual([])
  })

  it('a row with a missing field is still not accepted as a good row (null is the "not on the page" value, an absent key is an error the model is asked again about)', () => {
    const schema = extractionSchemaOf({ title: 'string', price: 'number' })
    expect(schema.safeParse({ rows: [{ title: 'a', price: null }], not_found: null }).success).toBe(true)
    expect(schema.safeParse({ rows: [{ title: 'a' }], not_found: null }).success).toBe(false)
  })
})

// ---- what the schema cannot see: the answers that FIT it and are still wrong ----
import { extractRows, type StructuredCall } from '../../src/agent/page-extract'
import { inferPattern } from '../../src/runtime/extract-tools'

const LONG_PAGE = `Catalogue\n${'a book line with a price and some words. '.repeat(30)}`
const answers = (...list: Array<{ rows: Array<Record<string, unknown>>; not_found: string | null }>): { call: StructuredCall; asked: string[] } => {
  const asked: string[] = []
  let i = 0
  const call: StructuredCall = async (req) => {
    asked.push(req.prompt)
    const v = list[Math.min(i++, list.length - 1)]!
    return { ok: true, value: v, usage: { inputTokens: 1, outputTokens: 1 } } as never
  }
  return { call, asked }
}
const F: Fields = { title: 'string', price: 'number' }

describe('extractRows validates the answer against the instruction', () => {
  it('no rows and no reason on a page that has text: asked again once with the problem named; the second answer is used', async () => {
    const a = answers({ rows: [], not_found: null }, { rows: [{ title: 'A', price: 1 }], not_found: null })
    const r = await extractRows({ instruction: 'books', fields: F, pageText: LONG_PAGE, call: a.call })
    expect(r.ok && r.rows).toHaveLength(1)
    expect(a.asked).toHaveLength(2)
    expect(a.asked[1]).toContain('no rows and no reason')
  })

  it('still no rows and no reason after the second ask is an ERROR for that page, not zero rows', async () => {
    const a = answers({ rows: [], not_found: null })
    const r = await extractRows({ instruction: 'books', fields: F, pageText: LONG_PAGE, call: a.call })
    expect(r.ok).toBe(false)
    expect(a.asked).toHaveLength(2)
  })

  it('no rows WITH a stated reason is a legitimate empty page (one request)', async () => {
    const a = answers({ rows: [], not_found: 'no books are listed' })
    const r = await extractRows({ instruction: 'books', fields: F, pageText: LONG_PAGE, call: a.call })
    expect(r.ok && r.notFound).toBe('no books are listed')
    expect(a.asked).toHaveLength(1)
  })

  it('a numeric column that is null in every row is asked again; if it stays null the rows are kept with a warning naming the column', async () => {
    const a = answers({ rows: [{ title: 'A', price: null }, { title: 'B', price: null }], not_found: null })
    const r = await extractRows({ instruction: 'books and prices', fields: F, pageText: LONG_PAGE, call: a.call })
    expect(a.asked).toHaveLength(2)
    expect(r.ok && r.rows).toHaveLength(2)
    expect(r.ok && r.warnings.join(' ')).toContain('price')
  })

  it('far fewer rows than the pages before is asked again; rows with nothing in them are dropped', async () => {
    const a = answers({ rows: [{ title: 'A', price: 1 }, { title: null, price: null }], not_found: null }, { rows: Array.from({ length: 8 }, (_, i) => ({ title: `T${i}`, price: i })), not_found: null })
    const r = await extractRows({ instruction: 'books', fields: F, pageText: LONG_PAGE, call: a.call, typicalRows: 10, page: '7' })
    expect(a.asked[0]).toContain('This is page 7')
    expect(a.asked[0]).toContain('about 10 rows each')
    expect(a.asked).toHaveLength(2)
    expect(r.ok && r.rows).toHaveLength(8)
  })

  it('a page of more parts than the engine extracts is reported as truncated (BU6: no cut at a character limit any more)', async () => {
    const a = answers({ rows: [{ title: 'A', price: 1 }], not_found: null })
    const huge = Array.from({ length: 400 }, (_, i) => `paragraph ${i} ${'x'.repeat(900)}`).join('\n\n')
    const r = await extractRows({ instruction: 'books', fields: F, pageText: huge, call: a.call })
    expect(r.ok && r.truncated).toBe(true)
    expect(r.ok && r.chunks).toBe(12)
    const one = await extractRows({ instruction: 'books', fields: F, pageText: 'x'.repeat(70_000), call: answers({ rows: [{ title: 'A', price: 1 }], not_found: null }).call })
    expect(one.ok && one.truncated).toBe(false) // one block bigger than a part is allowed whole (the original's soft limit)
    const cut = await extractRows({ instruction: 'books', fields: F, pageText: 'a short page', cut: true, call: answers({ rows: [{ title: 'A', price: 1 }], not_found: null }).call })
    expect(cut.ok && cut.truncated).toBe(true)
  })
})

describe('inferPattern: the next page from the address of this one', () => {
  it('reads page-3.html, /page/3/, ?page=3 and p3', () => {
    expect(inferPattern('https://books.toscrape.com/catalogue/page-3.html')).toEqual({ template: 'https://books.toscrape.com/catalogue/page-{n}.html', n: 3 })
    expect(inferPattern('https://shop.example/list/page/12/')).toEqual({ template: 'https://shop.example/list/page/{n}/', n: 12 })
    expect(inferPattern('https://shop.example/list?sort=a&page=4')).toEqual({ template: 'https://shop.example/list?sort=a&page={n}', n: 4 })
    expect(inferPattern('https://shop.example/c/p3')).toEqual({ template: 'https://shop.example/c/p{n}', n: 3 })
  })
  it('an address with no page number gives nothing (the page\'s own next control is the way)', () => {
    expect(inferPattern('https://books.toscrape.com/index.html')).toBeUndefined()
    expect(inferPattern('https://shop.example/list/2024-report')).toBeUndefined()
    expect(inferPattern('file:///tmp/page-3.html')).toBeUndefined()
  })
})
