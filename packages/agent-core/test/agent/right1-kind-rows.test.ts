// SPDX-License-Identifier: AGPL-3.0-only
// RIGHT1 (REAL38 tv3 / REAL39 tv08): "cheapest tv" was answered "$89.99 refurbished"; the sorted page of ANOTHER kind of item (a combo list) held cheaper entries that the extraction had been told to skip ("first
// actual television"), so the answer could not say what was left out. The fix is one general sentence in the extract tool's column help: for the cheapest / best / first of something, add a short "kind"
// column, have the rows of other kinds or conditions returned instead of skipped, and name what was left out (with its price) and the condition of the pick. No new model call and no second page read:
// a "kind" column is one more TEXT column in the same request, so the number of requests stays the number of parts.
import { describe, expect, it } from 'vitest'
import { extractRows, type Fields, type StructuredCall } from '../../src/agent/page-extract'
import { createExtractTools, type ExtractToolHost } from '../../src/runtime/extract-tools'

const TAG = 'rt1tag0'
const envelope = (body: string): string => `[UNTRUSTED origin=https://shop.test tag=${TAG}]\n${body}\n[/UNTRUSTED tag=${TAG}]`
const N = 30
const kindOf = (k: number): string => (k % 7 === 0 ? 'combo' : k % 5 === 0 ? 'accessory' : 'item')
const conditionOf = (k: number): string => (k % 3 === 0 ? 'refurbished' : 'new')
const PAGE = envelope(Array.from({ length: N }, (_, k) => `ENTRY ${k + 1} price ${50 + k} ${kindOf(k + 1)} ${conditionOf(k + 1)}`).join('\n\n'))
/** the shape of the stored tv08 extract (title, price, shipping, condition, url) plus the new "kind" column */
const TV08_SHAPE: Fields = { title: 'string', price: 'number', shipping: 'string', condition: 'string', url: 'string', kind: 'string' }

describe('RIGHT1: a "kind" column costs no extra request', () => {
  it('the tv08 shape plus "kind", a page of 3 parts: 3 requests (one per part), every row back with its kind and condition, nothing skipped, no warning', async () => {
    let asked = 0
    const call: StructuredCall = async (req) => {
      asked++
      const body = /Page text \(part \d+ of \d+\):\n\[UNTRUSTED[^\n]*\]\n([\s\S]*?)\n\[\/UNTRUSTED/.exec(req.prompt)?.[1] ?? ''
      const rows = [...body.matchAll(/ENTRY (\d+) price (\d+) (\w+) (\w+)/g)].map((m) => ({ title: `Entry ${m[1]}`, price: Number(m[2]), shipping: 'Free Shipping', condition: m[4] as string, url: `https://shop.test/p/${m[1]}`, kind: m[3] as string }))
      return { ok: true, value: { rows, not_found: null }, usage: { inputTokens: 1000, outputTokens: 400 } } as never
    }
    const r = await extractRows({ instruction: 'the cheapest items, with their kind', fields: TV08_SHAPE, pageText: PAGE, call, uniqueBy: ['title'], chunk: { blocks: 10 }, partsAtOnce: 3 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.chunks).toBe(3)
    expect(asked).toBe(3)
    expect(r.calls).toBe(3)
    expect(r.parts).toHaveLength(3)
    expect(r.warnings).toEqual([])
    expect(r.rows).toHaveLength(N)
    // the rows of another kind or condition are IN the answer (nothing skipped silently)
    expect(r.rows.filter((x) => x.kind === 'combo').length).toBeGreaterThan(0)
    expect(r.rows.filter((x) => x.kind === 'accessory').length).toBeGreaterThan(0)
    expect(r.rows.filter((x) => x.condition === 'refurbished').length).toBeGreaterThan(0)
  })
})

describe('RIGHT1: the sentence in the extract tool help', () => {
  const host: ExtractToolHost = { findRun: () => undefined, dispatch: async () => ({ ok: false, delivery: 'not_sent', code: 'internal', message: 'x', retryable: false }) as never, structured: async () => ({ ok: false, code: 'model_error', reason: 'x' }) as never }
  const tool = createExtractTools(host).find((t) => t.name === 'extract')!
  const help = String((tool.inputSchema as unknown as { shape: Record<string, { description?: string }> }).shape.schema?.description ?? '')

  it('says: for the cheapest / best / first, add a "kind" column, have the other kinds or conditions returned not skipped, and name what was left out with its price and the condition of the pick', () => {
    expect(help).toMatch(/cheapest \/ best \/ first/)
    expect(help).toContain('"kind" column')
    expect(help).toMatch(/not skipped/)
    expect(help).toMatch(/what you left out \(with its price\)/)
    expect(help).toMatch(/condition \(new, refurbished, used\)/)
  })

  it('is short (the help is sent with every request): the new sentence is under 280 characters (about 60 tokens) and holds no shop, site or product word', () => {
    const sentence = help.slice(help.indexOf('For the cheapest'))
    expect(sentence.length).toBeGreaterThan(100)
    expect(sentence.length).toBeLessThan(280)
    expect(sentence).not.toMatch(/newegg|amazon|walmart|target|ebay|\btvs?\b|television|laptop|mouse|shop|store/i)
  })
})
