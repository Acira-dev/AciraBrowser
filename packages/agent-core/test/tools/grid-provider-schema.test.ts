// SPDX-License-Identifier: AGPL-3.0-only
// SHEETS2 (defect 2): the first natural call of grid_write ({op:"cells", at, rows:[[...],[...]]}) must reach the dispatcher as a valid call on EVERY provider route. The real run's first two calls came back
// with an empty result in the recording; the cause was not the schema (they were refused by the dispatcher: "the page changed first", then "no grid"), but the same class of bug that hit the `extract`
// tool (LONG6: a strict json_schema needs every property required and every object closed) is excluded here the way LONG6 did it: the schema goes through the REAL provider request-building code
// (OpenAI Responses = the ChatGPT plan route, OpenAI chat, Anthropic, Gemini) with a fetch that captures the request body, and the arguments a model sends in each natural form go through the tool's
// own repair + schema.
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { asSchema } from 'ai'
import { describe, expect, it } from 'vitest'
import { repairShape } from '../../src/agent/repair'
import { gridReadTool, gridWriteTool } from '../../src/tools/grid'

type Json = Record<string, any>

const specOf = async (t: { name: string; inputSchema: unknown }) => ({ type: 'function' as const, name: t.name, inputSchema: (await Promise.resolve((asSchema(t.inputSchema as never) as { jsonSchema: unknown }).jsonSchema)) as Json })

const capture = async (make: (fetch: typeof globalThis.fetch) => any): Promise<Json> => {
  const toolSpecs = await Promise.all([gridReadTool, gridWriteTool].map(specOf))
  let body: Json | undefined
  const fetch = (async (_u: unknown, init?: { body?: unknown }) => {
    body = JSON.parse(String(init?.body ?? '{}'))
    return new Response('{"error":{"message":"captured"}}', { status: 400, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof globalThis.fetch
  await make(fetch).doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: toolSpecs, maxRetries: 0 }).catch(() => undefined)
  return body ?? {}
}

/** What OpenAI strict function calling refuses: an object whose `required` is not every property, or that is open. */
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
  return out
}

describe('grid_read / grid_write reach every provider route as valid tools', () => {
  it('OpenAI Responses (the ChatGPT plan route): both tools sent; when the route marks them strict, the schema is strict-valid', async () => {
    const body = await capture((fetch) => createOpenAI({ apiKey: 'k', fetch }).responses('gpt-test'))
    const tools: Json[] = body.tools ?? []
    expect(tools.map((t) => t.name).sort()).toEqual(['grid_read', 'grid_write'])
    for (const t of tools) {
      expect(t.parameters.type, t.name).toBe('object')
      if (t.strict === true) expect(strictViolations(t.parameters), `${t.name} is sent strict: every property must be required and every object closed`).toEqual([])
    }
    const w = tools.find((t) => t.name === 'grid_write')!
    expect(w.parameters.properties.rows.type).toBe('array')
    expect(w.parameters.properties.rows.items.type).toBe('array')
    expect(w.parameters.properties.rows.items.items.type).toBe('string')
  })
  it('OpenAI chat, Anthropic and Gemini carry the same tools with the rows / csv / at arguments', async () => {
    const oa = await capture((fetch) => createOpenAI({ apiKey: 'k', fetch }).chat('gpt-5-mini'))
    const w = (oa.tools as Json[]).find((t) => t.function.name === 'grid_write')!
    expect(Object.keys(w.function.parameters.properties)).toEqual(expect.arrayContaining(['op', 'at', 'rows', 'csv', 'method', 'name']))
    if (w.function.strict === true) expect(strictViolations(w.function.parameters)).toEqual([])
    const an = await capture((fetch) => createAnthropic({ apiKey: 'k', fetch })('claude-sonnet-5-5'))
    expect((an.tools as Json[]).map((t) => t.name).sort()).toEqual(['grid_read', 'grid_write'])
    let gbody: Json | undefined
    const google = createGoogleGenerativeAI({
      apiKey: 'k',
      fetch: (async (_u: string, init: { body: string }) => {
        gbody = JSON.parse(init.body)
        return new Response('{"error":{"message":"captured"}}', { status: 400, headers: { 'content-type': 'application/json' } })
      }) as never,
    })
    await Promise.resolve(google("gemini-3-flash").doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: await Promise.all([gridReadTool, gridWriteTool].map(specOf)), maxRetries: 0 } as never)).catch(() => undefined)
    const decl = (gbody?.tools?.[0]?.functionDeclarations ?? []) as Json[]
    expect(decl.map((d) => d.name).sort()).toEqual(['grid_read', 'grid_write'])
  })
})

describe('the arguments a model sends for the first call are accepted (each natural form)', () => {
  const rows = [['Date', 'Item', 'Amount'], ['2026-11-02', 'Printer paper', '24.50'], ['', 'Total', '=SUM(C2:C2)']]
  const forms: Array<[string, unknown]> = [
    ['rows as arrays of strings', { op: 'cells', at: 'A1', rows, method: 'auto' }],
    ['no op, no method (the defaults)', { at: 'A1', rows }],
    ['numbers and null inside rows', { at: 'A1', rows: [['Amount'], [24.5], [null], [true]] }],
    ['values / data / cells instead of rows', { at: 'A1', values: rows }],
    ['start cell under another name', { start_cell: 'A1', rows }],
    ['csv text', { at: 'A1', csv: 'Date,Item\n2026-11-02,Paper' }],
  ]
  for (const [label, input] of forms) {
    it(label, async () => {
      const repaired = gridWriteTool.repairInput ? gridWriteTool.repairInput(input) : input
      const parsed = (gridWriteTool.inputSchema as { safeParse(v: unknown): { success: boolean; error?: unknown } }).safeParse(repaired)
      expect(parsed.success, JSON.stringify(parsed.error)).toBe(true)
    })
  }
  it('the shape repair leaves a valid call as it is', () => {
    const input = { op: 'cells', at: 'A1', rows }
    const out = repairShape(input, gridWriteTool.inputSchema)
    expect(out.value).toEqual(input)
  })
})
