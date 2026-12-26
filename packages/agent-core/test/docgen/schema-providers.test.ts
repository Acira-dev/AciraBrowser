// SPDX-License-Identifier: AGPL-3.0-only
// D2: create_file's argument schema must be accepted by strict-schema providers. It is run through the REAL provider code (the AI SDK language models for
// Google Gemini, OpenAI chat + responses with strict:true, Anthropic and the OpenAI-compatible servers) with a fetch that captures the request body, and the
// schema that arrives is checked: every object closed (additionalProperties:false, named properties), every array typed, no open `{}`, nothing the provider
// dropped or rewrote. The token budget is asserted here too, so a later schema change that bloats it fails.
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { asSchema } from 'ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createDocumentTools, readFileTool } from '../../src/tools'

const [createFile, fileHelp] = createDocumentTools() as [any, any, ...any[]]

type Json = Record<string, any>
const sdkSchema = async (tool: any): Promise<Json> => (await Promise.resolve((asSchema(tool.inputSchema) as any).jsonSchema)) as Json

/** What a strict-schema provider refuses: open objects, untyped arrays, empty schemas. Returns the JSON paths that break a rule. */
function violations(node: any, at = '$'): string[] {
  const out: string[] = []
  if (node === null || typeof node !== 'object') return out
  if (Array.isArray(node)) return node.flatMap((n, i) => violations(n, `${at}[${i}]`))
  const keys = Object.keys(node).filter((k) => k !== '$schema' && k !== 'description' && k !== 'title' && k !== 'default')
  if (keys.length === 0) out.push(`${at}: empty schema {}`)
  if (node.type === 'object') {
    if (!node.properties || Object.keys(node.properties).length === 0) out.push(`${at}: object without named properties`)
    if (node.additionalProperties !== false) out.push(`${at}: object is open (additionalProperties is not false)`)
  }
  if (node.type === 'array' && (!node.items || (typeof node.items === 'object' && Object.keys(node.items).length === 0))) out.push(`${at}: array without typed items`)
  if (node.type === undefined && !node.anyOf && !node.oneOf && !node.enum && !node.const && !node.$ref && keys.length > 0) out.push(`${at}: no type`)
  for (const [k, v] of Object.entries(node)) {
    if (k === 'properties') for (const [pk, pv] of Object.entries(v as Json)) out.push(...violations(pv, `${at}.${pk}`))
    else if (k === 'items' || k === 'additionalProperties') out.push(...violations(v, `${at}.${k}`))
    else if (k === 'anyOf' || k === 'oneOf' || k === 'allOf') out.push(...violations(v, `${at}.${k}`))
  }
  return out
}

/** The request body a provider builds for a call that offers `tool`, captured before anything is sent. */
async function bodyOf(makeModel: (fetch: typeof globalThis.fetch) => any, tool: { name: string; description: string; schema: Json }, strict = false): Promise<Json> {
  let body: Json | undefined
  const fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    body = JSON.parse(String(init?.body ?? '{}'))
    return new Response('{"error":{"message":"captured"}}', { status: 400, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof globalThis.fetch
  const model = makeModel(fetch)
  await model
    .doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'make a file' }] }],
      tools: [{ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.schema, ...(strict ? { strict: true } : {}) }],
      maxRetries: 0,
    })
    .catch(() => undefined)
  if (!body) throw new Error('no request was captured')
  return body
}

describe('create_file schema, as the providers receive it', async () => {
  const schema = await sdkSchema(createFile)
  const tool = { name: createFile.name as string, description: createFile.description as string, schema }

  it('is closed at every level in the schema the AI SDK builds', () => {
    expect(violations(schema)).toEqual([])
    expect(schema.required.sort()).toEqual(['format', 'spec'])
    expect(schema.properties.format.enum).toEqual(['docx', 'pptx', 'xlsx', 'pdf', 'csv', 'tsv', 'md'])
    // the nested shapes are real shapes now, not open objects
    const slide = schema.properties.spec.properties.slides.items
    expect(slide.additionalProperties).toBe(false)
    expect(slide.properties.layout.enum).toContain('big_numbers')
    expect(slide.properties.chart.additionalProperties).toBe(false)
    expect(schema.properties.spec.properties.sheets.items.properties.columns.items.additionalProperties).toBe(false)
    expect(schema.properties.spec.properties.blocks.items.properties.table.properties.rows.items.items).toBeDefined()
  })

  it('Google Gemini: parametersJsonSchema arrives complete and closed', async () => {
    const body = await bodyOf((fetch) => createGoogleGenerativeAI({ apiKey: 'test', fetch })('gemini-2.5-flash'), tool)
    const decl = body.tools[0].functionDeclarations[0]
    expect(decl.name).toBe('create_file')
    const sent = decl.parametersJsonSchema ?? decl.parameters
    expect(sent).toBeDefined()
    expect(violations(sent)).toEqual([])
    expect(JSON.stringify(sent)).toBe(JSON.stringify(schema)) // nothing dropped or rewritten on the way
  })

  it('OpenAI chat with strict:true: the function parameters are closed (no open object a strict validator would refuse)', async () => {
    const body = await bodyOf((fetch) => createOpenAI({ apiKey: 'test', fetch }).chat('gpt-4.1'), tool, true)
    const fn = body.tools[0].function
    expect(fn.strict).toBe(true)
    expect(violations(fn.parameters)).toEqual([])
    expect(JSON.stringify(fn.parameters)).toBe(JSON.stringify(schema))
  })

  it('OpenAI responses with strict:true', async () => {
    const body = await bodyOf((fetch) => createOpenAI({ apiKey: 'test', fetch }).responses('gpt-4.1'), tool, true)
    const t = body.tools[0]
    expect(t.name).toBe('create_file')
    expect(t.strict).toBe(true)
    expect(violations(t.parameters)).toEqual([])
  })

  it('Anthropic and OpenAI-compatible servers (Ollama, LM Studio, OpenRouter ...)', async () => {
    const a = await bodyOf((fetch) => createAnthropic({ apiKey: 'test', fetch })('claude-sonnet-4-5'), tool)
    expect(violations(a.tools[0].input_schema)).toEqual([])
    expect(a.tools[0].input_schema.type).toBe('object')
    const c = await bodyOf((fetch) => createOpenAICompatible({ name: 'local', baseURL: 'http://127.0.0.1:1/v1', apiKey: 'x', fetch }).chatModel('llama'), tool)
    expect(violations(c.tools[0].function.parameters)).toEqual([])
  })

  it('the checker itself refuses an open schema (so the test above means something)', () => {
    expect(violations({ type: 'object', additionalProperties: {}, properties: { a: { type: 'array', items: {} } } }).length).toBeGreaterThanOrEqual(3)
    expect(violations({ type: 'object', properties: {} }).length).toBeGreaterThanOrEqual(1)
  })

  it('a spec the closed schema accepts still validates against the full schemas, and an unknown key is refused by the model-facing schema', () => {
    const ok = createFile.inputSchema.safeParse({ format: 'pptx', title: 'Deck', spec: { slides: [{ layout: 'bullets', title: 'A', bullets: ['x'] }, { layout: 'big_numbers', title: 'B', stats: [{ value: '1', label: 'one' }] }] } })
    expect(ok.success).toBe(true)
    expect(createFile.inputSchema.safeParse({ format: 'pptx', title: 'Deck', spec: { slides: [{ layout: 'bullets', title: 'A', bullets: ['x'], surprise: 1 }] } }).success).toBe(false)
    expect(createFile.inputSchema.safeParse({ format: 'docx', title: 'T', spec: { markdown: 'x', mystery: true } }).success).toBe(false)
  })
})

describe('the budget (closure audit N-02), now with closed shapes', () => {
  const chars = (t: any): number => JSON.stringify({ name: t.name, description: t.description, parameters: z.toJSONSchema(t.inputSchema) }).length
  const tokens = (n: number): number => Math.round(n / 3.6)
  it('create_file stays under 1.7k tokens, with file_spec_help under 1.85k, against about 9k for the six tools it replaced', () => {
    expect(tokens(chars(createFile))).toBeLessThanOrEqual(1700)
    expect(tokens(chars(createFile) + chars(fileHelp))).toBeLessThanOrEqual(1850)
    expect(tokens(chars(readFileTool))).toBeLessThanOrEqual(400)
  })
})
