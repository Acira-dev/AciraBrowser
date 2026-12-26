// SPDX-License-Identifier: AGPL-3.0-only
// SPEED3 (REAL38 block E, live47): a category page of 25 products, read in 3 parts, took 170 s; the extract step alone 90 s (live46: 9 s). The cause was ours: a column that was empty in every row
// of a part ("sponsored", a yes/no mark the page did not show; "position", a rank the page does not print) made the engine ask the WHOLE part again, so 6 requests instead of 3, each writing all
// 25 rows again (about 5 000 output tokens instead of 600). The rule now:
//  - a yes/no column that is empty everywhere is an answer ("not shown"), not a fault: no second request, no warning;
//  - a number column that is empty everywhere may be a fault (a price column with no price): the engine asks ONCE more, but ONLY for that column (the items numbered, the number and the value back),
//    never the whole part again; what comes back fills the rows (matched by number, never by position in the answer), what stays empty is a warning;
//  - every request is recorded per part (start, duration, tokens, attempt, why a second one) as numbers and closed words, never page text.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { extractRows, type ExtractionOut, type Fields, type StructuredCall } from '../../src/agent/page-extract'

const TAG = 'sp3tag0'
const envelope = (body: string): string => `[UNTRUSTED origin=https://shop.test tag=${TAG}]\n${body}\n[/UNTRUSTED tag=${TAG}]`
/** 30 products, one paragraph each: with 10 blocks to a part the page is read in 3 parts. */
const N = 30
const priceOf = (k: number): number => 100 + k
const titleOf = (k: number): string => `ITEM ${k} wireless mouse`
const PAGE = envelope(Array.from({ length: N }, (_, k) => `${titleOf(k + 1)} price ${priceOf(k + 1)}`).join('\n\n'))
const PARTS = { chunk: { blocks: 10 }, partsAtOnce: 3 }

type Row = Record<string, unknown>
const F3: Fields = { title: 'string', price: 'number', sponsored: 'boolean' }

const fieldNamesOf = (schema: z.ZodType<ExtractionOut>): string[] => {
  const js = z.toJSONSchema(schema, { io: 'input' }) as { properties?: { rows?: { items?: { properties?: Record<string, unknown> } } } }
  return Object.keys(js.properties?.rows?.items?.properties ?? {})
}
const bodyOf = (prompt: string): string => /Page text \(part \d+ of \d+\):\n\[UNTRUSTED[^\n]*\]\n([\s\S]*?)\n\[\/UNTRUSTED/.exec(prompt)?.[1] ?? ''
const itemsOf = (prompt: string): Array<{ k: number; title: string }> =>
  [...bodyOf(prompt).matchAll(/ITEM (\d+) wireless mouse price (\d+)/g)].map((m) => ({ k: Number(m[1]), title: titleOf(Number(m[1])) }))

interface Seen {
  full: number
  column: number
  prompts: string[]
  schemas: string[][]
}
interface Model {
  /** the price of a full-row answer (null = the model could not find the price), per part (1-based) */
  priceInFull?: (part: number, k: number) => number | null
  /** what the short second request answers: the value for item number `no` (the number in the list the engine sent) of `title`, or 'drop' */
  priceInColumn?: (title: string, no: number) => number | null | 'drop'
  /** the second request fails (a provider error) */
  columnFails?: boolean
  /** shift the numbers of the answer of the second request by this many (a model that miscounts) */
  numberShift?: number
}
function standIn(seen: Seen, m: Model = {}): StructuredCall {
  return async (req) => {
    const names = fieldNamesOf(req.schema)
    seen.prompts.push(req.prompt)
    seen.schemas.push(names)
    const isColumn = !names.includes('title')
    if (isColumn) {
      seen.column++
      if (m.columnFails) return { ok: false, code: 'model_error', reason: 'the provider refused', errorCode: 'server_error' } as never
      // the list the engine sent: "<number>. <title>" lines
      const listed = [...req.prompt.matchAll(/^(\d+)\. (ITEM (\d+) wireless mouse)$/gm)].map((x) => ({ no: Number(x[1]), title: x[2] as string, k: Number(x[3]) }))
      const colName = names.find((n) => n !== 'item_no' && n !== 'item_number' && n !== 'row_number') as string
      const idName = names.find((n) => n !== colName) as string
      const rows: Row[] = []
      for (const it of listed) {
        const v = m.priceInColumn ? m.priceInColumn(it.title, it.no) : priceOf(it.k)
        if (v === 'drop') continue
        rows.push({ [idName]: it.no + (m.numberShift ?? 0), [colName]: v })
      }
      return { ok: true, value: { rows, not_found: null }, usage: { inputTokens: 7, outputTokens: 3 } } as never
    }
    seen.full++
    const part = Number(/part (\d+) of \d+/.exec(req.prompt)?.[1] ?? 1)
    const rows: Row[] = itemsOf(req.prompt).map((it) => {
      const row: Row = {}
      for (const f of names) row[f] = f === 'title' ? it.title : f === 'price' ? (m.priceInFull ? m.priceInFull(part, it.k) : priceOf(it.k)) : null
      return row
    })
    return { ok: true, value: { rows, not_found: null }, usage: { inputTokens: 1000, outputTokens: 600 } } as never
  }
}
const fresh = (): Seen => ({ full: 0, column: 0, prompts: [], schemas: [] })
const run = (call: StructuredCall, fields: Fields = F3, extra: Record<string, unknown> = {}) => extractRows({ instruction: 'the price of every mouse', fields, pageText: PAGE, call, uniqueBy: ['title'], ...PARTS, ...extra } as never)

describe('SPEED3: a yes/no column that is empty in every row is "not shown", never a second request', () => {
  it('the real shape: 3 parts, "sponsored" null everywhere: 3 requests (not 6), 30 rows, no warning about it', async () => {
    const seen = fresh()
    const r = await run(standIn(seen))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.chunks).toBe(3)
    expect(seen.full).toBe(3)
    expect(seen.column).toBe(0)
    expect(r.calls).toBe(3)
    expect(r.rows).toHaveLength(N)
    expect(r.warnings.join(' ')).not.toContain('sponsored')
    expect(r.warnings).toEqual([])
    // the values are what the page shows
    expect(r.rows.map((x) => x.price)).toEqual(Array.from({ length: N }, (_, k) => priceOf(k + 1)))
  })

  it('a single-part page with an empty yes/no column: one request, no warning', async () => {
    const seen = fresh()
    const small = envelope(Array.from({ length: 5 }, (_, k) => `${titleOf(k + 1)} price ${priceOf(k + 1)}`).join('\n\n'))
    const call: StructuredCall = async (req) => ({ ok: true, value: { rows: [...req.prompt.matchAll(/ITEM (\d+) wireless mouse price (\d+)/g)].map((m) => ({ title: titleOf(Number(m[1])), price: Number(m[2]), sponsored: null })), not_found: null }, usage: { inputTokens: 1, outputTokens: 1 } }) as never
    const counted: StructuredCall = async (req) => (seen.full++, call(req))
    const r = await extractRows({ instruction: 'every mouse', fields: F3, pageText: small, call: counted })
    expect(r.ok && r.warnings).toEqual([])
    expect(seen.full).toBe(1)
  })
})

describe('SPEED3: a number column that is empty in every row of a part is asked for ALONE, once', () => {
  it('an empty price column in one part: one short second request for that part only, the prices it returns fill the rows (by number), no whole-part request again', async () => {
    const seen = fresh()
    const r = await run(standIn(seen, { priceInFull: (part, k) => (part === 2 ? null : priceOf(k)) }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(seen.full).toBe(3) // the three parts, each ONCE
    expect(seen.column).toBe(1) // the one part with the empty column, one short request
    expect(r.calls).toBe(4)
    // the short request names only the number and the empty column, never the other columns
    const asked = seen.schemas.find((n) => !n.includes('title'))!
    expect([...asked].sort()).toEqual(['item_no', 'price'])
    expect(r.rows).toHaveLength(N)
    expect(r.rows.map((x) => x.price)).toEqual(Array.from({ length: N }, (_, k) => priceOf(k + 1)))
    expect(r.warnings).toEqual([])
  })

  it('the short request is small: the list it sends holds the key of each row and no other column; the full request of the part is not repeated as an answer', async () => {
    const seen = fresh()
    await run(standIn(seen, { priceInFull: (part, k) => (part === 3 ? null : priceOf(k)) }))
    const column = seen.prompts[seen.schemas.findIndex((n) => !n.includes('title'))]!
    const listed = [...column.matchAll(/^(\d+)\. ITEM \d+ wireless mouse$/gm)]
    expect(listed).toHaveLength(10)
    expect(column).toContain('price')
    // the instruction to the model asks for ONLY the number and the column
    expect(column).toMatch(/ONLY the fields item_no/)
  })

  it('the price column stays empty after the short request: the rows are kept and a warning names the column (the protection is as before)', async () => {
    const seen = fresh()
    const r = await run(standIn(seen, { priceInFull: () => null, priceInColumn: () => null }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(seen.column).toBe(3)
    expect(seen.full).toBe(3)
    expect(r.rows).toHaveLength(N)
    expect(r.warnings.join(' ')).toContain('price')
    expect(r.warnings.join(' ')).toContain('every row')
  })

  it('numbers that do not match the list (a model that miscounts, an item left out) are never put on another row: out-of-range numbers are ignored, an item left out stays empty', async () => {
    const seen = fresh()
    const r = await run(standIn(seen, { priceInFull: (part, k) => (part === 1 ? null : priceOf(k)), priceInColumn: (_t, no) => (no === 4 ? 'drop' : priceOf(no)), numberShift: 0 }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const part1 = r.rows.slice(0, 10)
    expect(part1.filter((x) => x.price === null)).toHaveLength(1)
    expect(part1[3]?.price).toBeNull() // item number 4 was left out: still empty, never filled from another row
    expect(part1[0]?.price).toBe(priceOf(1))
    expect(part1[9]?.price).toBe(priceOf(10))
    // a shifted numbering puts nothing outside the list: the value of number 11 does not exist
    const seen2 = fresh()
    const shifted = await run(standIn(seen2, { priceInFull: (part, k) => (part === 1 ? null : priceOf(k)), numberShift: 1000 }))
    expect(shifted.ok && shifted.rows.slice(0, 10).every((x) => x.price === null)).toBe(true)
  })

  it('the short request fails (a provider error): the first answer is kept with its warning, the page is not lost, the whole part is not asked again', async () => {
    const seen = fresh()
    const r = await run(standIn(seen, { priceInFull: (part, k) => (part === 2 ? null : priceOf(k)), columnFails: true }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(seen.full).toBe(3)
    expect(r.rows).toHaveLength(N)
    expect(r.warnings.join(' ')).toContain('price')
  })

  it('a value of the wrong kind never fills a cell (a number column takes only numbers)', async () => {
    const seen = fresh()
    const r = await run(standIn(seen, { priceInFull: (part, k) => (part === 1 ? null : priceOf(k)), priceInColumn: () => Number.NaN }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.rows.slice(0, 10).every((x) => x.price === null)).toBe(true)
    expect(r.warnings.join(' ')).toContain('price')
  })

  it('Stop during the short request ends the page as stopped (nothing half-filled is returned), and the record keeps the request', async () => {
    const seen = fresh()
    const ac = new AbortController()
    const inner = standIn(seen, { priceInFull: (part, k) => (part === 2 ? null : priceOf(k)) })
    const call: StructuredCall = async (req) => {
      if (!fieldNamesOf(req.schema).includes('title')) {
        ac.abort()
        return { ok: false, code: 'aborted', reason: 'stopped' } as never
      }
      return inner(req)
    }
    const r = await run(call, F3, { signal: ac.signal })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe('aborted')
    expect(r.parts?.some((p) => p.kind === 'column' && p.result === 'aborted')).toBe(true)
  })
})

describe('SPEED3: what is NOT changed', () => {
  it('no rows and no reason is still asked again as a whole part (the old rule): a short column request never replaces it', async () => {
    let calls = 0
    const call: StructuredCall = async () => {
      calls++
      return { ok: true, value: { rows: calls === 1 ? [] : [{ title: 'A', price: 1, sponsored: null }], not_found: null }, usage: { inputTokens: 1, outputTokens: 1 } } as never
    }
    const page = envelope('x'.repeat(600))
    const r = await extractRows({ instruction: 'x', fields: F3, pageText: page, call })
    expect(calls).toBe(2)
    expect(r.ok && r.rows).toHaveLength(1)
  })

  it('an empty number column together with far fewer rows than before: the whole part is asked again, as before (one request, not a column one)', async () => {
    const asked: string[][] = []
    const call: StructuredCall = async (req) => {
      asked.push(fieldNamesOf(req.schema))
      const first = asked.length === 1
      return { ok: true, value: { rows: first ? [{ title: 'A', price: null, sponsored: null }] : Array.from({ length: 8 }, (_, i) => ({ title: `T${i}`, price: i, sponsored: null })), not_found: null }, usage: { inputTokens: 1, outputTokens: 1 } } as never
    }
    const r = await extractRows({ instruction: 'books', fields: F3, pageText: envelope('a book list '.repeat(60)), call, typicalRows: 10, page: '7' })
    expect(asked).toHaveLength(2)
    expect(asked[1]).toContain('title') // the second request is the full one
    expect(r.ok && r.rows).toHaveLength(8)
  })
})

describe('SPEED3: every request is recorded per part (numbers and closed words, never page text)', () => {
  it('the real shape: three entries, one per part, with start, duration, tokens, attempt and result', async () => {
    const seen = fresh()
    const r = await run(standIn(seen))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.parts).toHaveLength(3)
    for (const [i, p] of (r.parts ?? []).entries()) {
      expect(p.part).toBe(i + 1)
      expect(p.of).toBe(3)
      expect(p.kind).toBe('rows')
      expect(p.attempt).toBe(1)
      expect(typeof p.at).toBe('number')
      expect(p.ms).toBeGreaterThanOrEqual(0)
      expect(p.inputTokens).toBe(1000)
      expect(p.outputTokens).toBe(600)
      expect(p.rows).toBe(10)
      expect(p.result).toBe('ok')
      expect(p.why).toBeUndefined()
    }
  })

  it('a short second request is recorded as kind "column" with the reason "empty_column", the column name and the values it filled', async () => {
    const seen = fresh()
    const r = await run(standIn(seen, { priceInFull: (part, k) => (part === 2 ? null : priceOf(k)) }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const col = (r.parts ?? []).filter((p) => p.kind === 'column')
    expect(col).toHaveLength(1)
    expect(col[0]).toMatchObject({ part: 2, of: 3, attempt: 2, why: 'empty_column', columns: ['price'], rows: 10, result: 'ok', inputTokens: 7, outputTokens: 3 })
    expect(r.parts).toHaveLength(4)
  })

  it('a whole-part second request records its reason (a closed word), and a failed one records how it failed', async () => {
    let n = 0
    const call: StructuredCall = async () => {
      n++
      return n === 1 ? ({ ok: true, value: { rows: [], not_found: null }, usage: { inputTokens: 5, outputTokens: 2 } } as never) : ({ ok: true, value: { rows: [{ title: 'A', price: 1, sponsored: null }], not_found: null }, usage: { inputTokens: 6, outputTokens: 4 } } as never)
    }
    const r = await extractRows({ instruction: 'x', fields: F3, pageText: envelope('x'.repeat(600)), call })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.parts?.map((p) => [p.kind, p.attempt, p.why ?? null])).toEqual([['rows', 1, null], ['rows', 2, 'no_rows']])
    const failing: StructuredCall = async () => ({ ok: false, code: 'model_error', reason: 'x', errorCode: 'server_error' }) as never
    const f = await extractRows({ instruction: 'x', fields: F3, pageText: envelope('small page'), call: failing })
    expect(f.ok).toBe(false)
    expect(f.parts?.[0]).toMatchObject({ kind: 'rows', attempt: 1, result: 'model' })
  })

  it('the record holds no page text, no title, no value of a row: only numbers, closed words and the names of the columns', async () => {
    const seen = fresh()
    const r = await run(standIn(seen, { priceInFull: (part, k) => (part === 2 ? null : priceOf(k)) }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const text = JSON.stringify(r.parts)
    expect(text).not.toMatch(/ITEM|wireless|mouse|UNTRUSTED|shop\.test/)
    for (const p of r.parts ?? []) for (const [k, v] of Object.entries(p)) expect(['number', 'string', 'object'], `${k}`).toContain(typeof v)
  })
})
