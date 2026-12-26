// SPDX-License-Identifier: AGPL-3.0-only
// EXTRACT2 (a real shop results page: two extract steps of 74.5 s and 61 s, almost all of it the model WRITING the rows of the 3 parts of one page, one part after the other): the parts of one page
// are asked at the same time. The result must be the SAME as one after the other: rows in page order, a product cut by a part border neither lost nor doubled, a part that fails is retried one
// at a time and named when it still fails, a "slow down" answer ends the parallel asking, and Stop ends every request at once.
// The stand-in model answers only from the part it is shown (the BU6 parser idea), takes the meaning of a column only from a table header it can see, and can answer late, in reverse order,
// repeat the carried lines, or fail.
import { describe, expect, it } from 'vitest'
import { extractRows, type Fields, type StructuredCall } from '../../src/agent/page-extract'

const TAG = 'abc123def'
const envelope = (body: string): string => `[UNTRUSTED origin=https://shop.test tag=${TAG}]\n${body}\n[/UNTRUSTED tag=${TAG}]`
const F: Fields = { title: 'string', value: 'number' }
const table = (name: string, n: number, a = 'Name', b = 'Value'): string => [`| ${a} | ${b} |`, '| --- | --- |', ...Array.from({ length: n }, (_, i) => `| ${name}${i + 1} | ${i + 1} |`)].join('\n')
const expectRows = (name: string, header: string, n: number) => Array.from({ length: n }, (_, i) => ({ title: `${header}:${name}${i + 1}`, value: i + 1 }))

interface Model {
  prompts: string[]
  inflight: number
  maxInflight: number
  /** the part (1-based) of every request, in the order the requests were STARTED */
  started: number[]
  finished: number[]
}
interface Behaviour {
  /** ms a request for part i (1-based) takes */
  lateMs?: (part: number, attempt: number) => number
  /** the answer instead of rows for part i on this attempt (1-based) */
  fail?: (part: number, attempt: number) => Record<string, unknown> | undefined
  /** answer the carried context lines too (a model that repeats the overlap) */
  echoContext?: boolean
}
const cellsOf = (l: string): string[] => l.trim().slice(1, -1).split('|').map((c) => c.trim())
function standIn(m: Model, b: Behaviour = {}): StructuredCall {
  const attempts = new Map<number, number>()
  return async (req) => {
    const part = Number(/part (\d+) of \d+/.exec(req.prompt)?.[1] ?? 1)
    const attempt = (attempts.get(part) ?? 0) + 1
    attempts.set(part, attempt)
    m.prompts.push(req.prompt)
    m.started.push(part)
    m.inflight++
    m.maxInflight = Math.max(m.maxInflight, m.inflight)
    try {
      const ms = b.lateMs?.(part, attempt) ?? 0
      if (ms > 0) await new Promise<void>((resolve) => setTimeout(resolve, ms))
      const failure = b.fail?.(part, attempt)
      if (failure) return failure as never
      const ctxBlock = /Context carried over[^\n]*\n\[UNTRUSTED[^\n]*\]\n([\s\S]*?)\n\[\/UNTRUSTED[^\n]*\]/.exec(req.prompt)?.[1] ?? ''
      const body = /Page text(?: \(part \d+ of \d+\))?:\n\[UNTRUSTED[^\n]*\]\n([\s\S]*?)\n\[\/UNTRUSTED[^\n]*\]/.exec(req.prompt)?.[1] ?? ''
      let header: string | undefined
      const rows: Array<Record<string, unknown>> = []
      const lines = [...ctxBlock.split('\n'), '\u0000', ...body.split('\n')]
      let inPart = false
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i] as string
        if (l === '\u0000') {
          inPart = true
          continue
        }
        if (!/^\s*\|.*\|\s*$/.test(l)) continue
        const next = lines[i + 1] ?? ''
        if (/^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(next) || /^\s*\|\s*---/.test(next)) {
          header = cellsOf(l)[0]
          continue
        }
        if (/^\s*\|\s*---/.test(l)) continue
        if (!inPart && !b.echoContext) continue
        if (header === undefined) throw new Error(`row without a table header in view: ${l}`)
        const c = cellsOf(l)
        rows.push({ title: `${header}:${c[0]}`, value: Number(c[1]) })
      }
      return { ok: true, value: { rows, not_found: rows.length ? null : 'no rows in this part' }, usage: { inputTokens: 1, outputTokens: 1 } } as never
    } finally {
      m.inflight--
      m.finished.push(part)
    }
  }
}
const newModel = (): Model => ({ prompts: [], inflight: 0, maxInflight: 0, started: [], finished: [] })
const page = (n: number): string => envelope(`# Catalogue\n\n${table('Book', n)}`)

describe('EXTRACT2: the parts of one page are asked at the same time', () => {
  it('600 rows (three parts or more): the rows are the same as one after the other, in page order, and the requests really overlap', async () => {
    const one = await extractRows({ instruction: 'every row', fields: F, pageText: page(600), call: standIn(newModel()) })
    const m = newModel()
    const r = await extractRows({ instruction: 'every row', fields: F, pageText: page(600), call: standIn(m, { lateMs: () => 15 }), partsAtOnce: 3 })
    expect(one.ok && r.ok).toBe(true)
    if (!one.ok || !r.ok) return
    expect(r.rows).toEqual(expectRows('Book', 'Name', 600))
    expect(r.rows).toEqual(one.rows)
    expect(r.chunks).toBe(one.chunks)
    expect(r.calls).toBe(r.chunks)
    expect(r.dropped).toBe(0)
    expect(r.truncated).toBe(false)
    expect(m.maxInflight).toBeGreaterThanOrEqual(2)
    expect(m.maxInflight).toBeLessThanOrEqual(3) // never more than asked for
  })

  it('the old way stays the default: with no partsAtOnce the parts are asked one after the other and each carries what was already collected', async () => {
    const m = newModel()
    const r = await extractRows({ instruction: 'every row', fields: F, pageText: page(400), call: standIn(m, { lateMs: () => 5 }) })
    expect(r.ok).toBe(true)
    expect(m.maxInflight).toBe(1)
    expect(m.prompts[1]).toMatch(/Rows already collected from the earlier parts of this page: \d+\./)
  })

  it('the request of every part says it is one of several asked at the same time, and carries no count of rows collected before it', async () => {
    const m = newModel()
    await extractRows({ instruction: 'every row', fields: F, pageText: page(400), call: standIn(m), partsAtOnce: 4 })
    expect(m.prompts.length).toBeGreaterThanOrEqual(2)
    for (const p of m.prompts) {
      expect(p).not.toContain('Rows already collected')
      expect(p).toContain('asked at the same time')
    }
    expect(m.prompts[1]).toContain('Context carried over') // the header and the last lines of the part before are still carried
    expect(m.prompts[1]).toContain('never return rows from it')
  })

  it('parts that answer in REVERSE order (the first part is the slowest): the rows are still in page order', async () => {
    const m = newModel()
    const r = await extractRows({ instruction: 'every row', fields: F, pageText: page(600), call: standIn(m, { lateMs: (part) => (5 - Math.min(part, 4)) * 40 }), partsAtOnce: 4 })
    expect(r.ok && r.rows).toEqual(expectRows('Book', 'Name', 600))
    expect(m.finished[0]).not.toBe(1) // the first part finished late: the answer order was not the page order
    expect(m.finished.indexOf(1)).toBeGreaterThan(0)
  })

  it('a product on a part border is neither lost nor doubled, also when a model repeats the carried lines (the overlap) at the top of its answer', async () => {
    const m = newModel()
    const r = await extractRows({ instruction: 'every row', fields: F, pageText: page(700), call: standIn(m, { echoContext: true }), partsAtOnce: 4 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.rows).toEqual(expectRows('Book', 'Name', 700))
    expect(r.dropped).toBeGreaterThan(0) // the repeats were seen and dropped at the seams
  })

  it('unique_by: a key repeated anywhere on the page is dropped, parts asked together or not', async () => {
    const md = `# Catalogue\n\n${table('Book', 500)}`
    const m = newModel()
    const r = await extractRows({ instruction: 'every row', fields: F, pageText: envelope(md), call: standIn(m, { echoContext: true }), partsAtOnce: 3, uniqueBy: ['title'] })
    expect(r.ok && r.rows).toEqual(expectRows('Book', 'Name', 500))
  })

  it('one part fails ONCE: it is asked again alone, one at a time, and the page is complete', async () => {
    const m = newModel()
    const r = await extractRows({
      instruction: 'every row',
      fields: F,
      pageText: page(600),
      call: standIn(m, { fail: (part, attempt) => (part === 2 && attempt === 1 ? { ok: false, code: 'model_error', reason: 'upstream fault', errorCode: 'provider_unavailable' } : undefined) }),
      partsAtOnce: 4,
    })
    expect(r.ok && r.rows).toEqual(expectRows('Book', 'Name', 600))
    expect(m.started.filter((p) => p === 2)).toHaveLength(2)
  })

  it('a "slow down" answer (rate limited): the part is asked again after the others, alone, nothing is lost, and the caller is told', async () => {
    const m = newModel()
    let told = 0
    const r = await extractRows({
      instruction: 'every row',
      fields: F,
      pageText: page(600),
      call: standIn(m, { lateMs: () => 10, fail: (part, attempt) => (part === 3 && attempt === 1 ? { ok: false, code: 'model_error', reason: 'slow down', errorCode: 'rate_limited' } : undefined) }),
      partsAtOnce: 4,
      onRateLimited: () => void told++,
    })
    expect(r.ok && r.rows).toEqual(expectRows('Book', 'Name', 600))
    expect(told).toBe(1)
    // the asked-again request ran when no other request of this page was in flight
    expect(m.started.filter((p) => p === 3)).toHaveLength(2)
  })

  it('a part that fails again is NAMED (never a silent gap): the page fails and says which part', async () => {
    const m = newModel()
    const r = await extractRows({
      instruction: 'every row',
      fields: F,
      pageText: page(600),
      call: standIn(m, { fail: (part) => (part === 2 ? { ok: false, code: 'model_error', reason: 'upstream fault', errorCode: 'provider_unavailable' } : undefined) }),
      partsAtOnce: 4,
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toMatch(/part 2 of \d+/)
    expect(m.started.filter((p) => p === 2)).toHaveLength(2) // asked once more, alone, before giving up
  })

  it('Stop ends every request at once: no part is asked after it, the result is "aborted"', async () => {
    const ctl = new AbortController()
    const m = newModel()
    const call = standIn(m, { lateMs: () => 60 })
    const wrapped: StructuredCall = async (req) => {
      const p = call(req)
      return p
    }
    const run = extractRows({ instruction: 'every row', fields: F, pageText: page(2500), call: wrapped, partsAtOnce: 2, signal: ctl.signal })
    setTimeout(() => ctl.abort(), 20)
    const r = await run
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe('aborted')
    expect(m.started.length).toBeLessThanOrEqual(2) // the two in flight; nothing started after Stop
  })

  it('Stop with three requests in flight that end when the signal fires: the call returns at once, none is left running, no fourth is started', async () => {
    const ctl = new AbortController()
    let started = 0
    let inflight = 0
    const call: StructuredCall = () =>
      new Promise((resolve) => {
        started++
        inflight++
        ctl.signal.addEventListener('abort', () => {
          inflight--
          resolve({ ok: false, code: 'aborted', reason: 'aborted' } as never)
        })
      })
    const run = extractRows({ instruction: 'every row', fields: F, pageText: page(2500), call, partsAtOnce: 3, signal: ctl.signal })
    await new Promise((r) => setTimeout(r, 30))
    expect(inflight).toBe(3)
    const t0 = Date.now()
    ctl.abort()
    const r = await run
    expect(Date.now() - t0).toBeLessThan(100)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe('aborted')
    expect(inflight).toBe(0)
    expect(started).toBe(3)
  })

  it('a page of one part is unchanged (one request, the old prompt)', async () => {
    const m = newModel()
    const r = await extractRows({ instruction: 'rows', fields: F, pageText: page(5), call: standIn(m), partsAtOnce: 4 })
    expect(r.ok && r.rows).toHaveLength(5)
    expect(m.prompts).toHaveLength(1)
    expect(m.prompts[0]).not.toContain('part 1 of')
  })
})
