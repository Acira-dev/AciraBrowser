// SPDX-License-Identifier: AGPL-3.0-only
// Q-AG (hosted-model check, 17 Nov): every tool's input schema must work the same on Gemini's function-calling subset, OpenAI and Anthropic. Gemini
// wasted calls on argument errors, and the strictest provider decides what a schema may use. This walks EVERY tool the core registers (the browser
// tools, the runtime's own tools, rules, vault, memory, schedules, documents, ...) and checks the schema the AI SDK sends:
//   - the top level is a plain object with named properties (all three providers), no anyOf / oneOf / allOf / enum / not there (OpenAI);
//   - no $ref / $defs / definitions (Gemini has no references), no `type` arrays (Gemini: one type per node), enums of strings only (Gemini);
//   - every required key is a declared property; property names are plain identifiers;
//   - no object without named properties (Gemini rejects an OBJECT with empty `properties`; z.record() produces one);
//   - unions (anyOf / oneOf) only where listed below with a reason; nesting and size bounded so a small model is not handed a wall of schema.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { asSchema } from 'ai'
import { afterAll, describe, expect, it } from 'vitest'
import { createAciraCore, createStore, createVaultTools, type AciraCore } from '../../src'
import { createDocumentTools, readFileTool } from '../../src/tools'
import { FakeHost } from '../runtime/helpers'

type Json = Record<string, any>

const dir = mkdtempSync(join(tmpdir(), 'acira-schema-'))
const store = createStore({ dir })
const core: AciraCore = createAciraCore({ host: new FakeHost(), store, secrets: { available: () => true, encrypt: (s) => `enc:${s}`, decrypt: (s) => s.slice(4) }, emit: () => undefined, emitChunk: () => undefined, mcpPorts: [0] }) // the real browser tools (no browserTools override)
afterAll(async () => {
  await core.dispose?.()
  store.close?.()
  rmSync(dir, { recursive: true, force: true })
})

// everything the core registers, plus the tools registered only when the host has the port (vault, documents)
const tools = (): Array<{ name: string; inputSchema: unknown }> => {
  const reg = (core.runtime as unknown as { registry: { list(): Array<{ name: string; inputSchema: unknown }> } }).registry.list()
  const names = new Set(reg.map((t) => t.name))
  const extra = [...createVaultTools(), ...createDocumentTools(), readFileTool] as Array<{ name: string; inputSchema: unknown }>
  return [...reg, ...extra.filter((t) => !names.has(t.name) && (names.add(t.name), true))]
}
const jsonSchemaOf = async (t: { inputSchema: unknown }): Promise<Json> => (await Promise.resolve((asSchema(t.inputSchema as never) as { jsonSchema: unknown }).jsonSchema)) as Json

/** Unions kept on purpose (path inside the tool's schema -> why). Anything else is a finding. */
const UNIONS_ALLOWED: Record<string, string> = {}
/**
 * create_file's document spec keeps table / sheet cells as number-or-text (a spreadsheet needs real numbers) and nests charts inside slides: every
 * form is sent through the REAL Gemini, OpenAI (strict) and Anthropic provider code and checked in test/docgen/schema-providers.test.ts, and the tool
 * is only offered when the person asks for a file. Those three kinds of finding are accepted there and nowhere else.
 */
const accepted = (finding: string): boolean => finding.startsWith('create_file.spec.') && /type is a list \(string, number\)|: union \(anyOf\)|nested deeper than/.test(finding)
/** Schemas allowed above the size cap (tool -> why). */
const BIG_ALLOWED: Record<string, string> = {
  create_file: 'documents: one tool for docx/pptx/xlsx/pdf/csv/md; its own budget is asserted in test/docgen/schema-providers.test.ts',
}
const MAX_SCHEMA_CHARS = 7_000
const MAX_DEPTH = 7
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

function findings(tool: string, schema: Json): string[] {
  const out: string[] = []
  if (schema.type !== 'object') out.push(`${tool}: the top level is not an object`)
  for (const k of ['anyOf', 'oneOf', 'allOf', 'enum', 'not']) if (k in schema) out.push(`${tool}: top-level ${k}`)
  const walk = (node: any, at: string, depth: number): void => {
    if (!node || typeof node !== 'object') return
    if (depth > MAX_DEPTH) out.push(`${tool}${at}: nested deeper than ${MAX_DEPTH}`)
    for (const k of ['$ref', '$defs', 'definitions']) if (k in node) out.push(`${tool}${at}: uses ${k}`)
    if (Array.isArray(node.type)) out.push(`${tool}${at}: type is a list (${node.type.join(', ')})`)
    if (Array.isArray(node.enum) && node.enum.some((v: unknown) => typeof v !== 'string')) out.push(`${tool}${at}: enum with non-string values`)
    if ((node.anyOf || node.oneOf) && !UNIONS_ALLOWED[`${tool}${at}`]) out.push(`${tool}${at}: union (${node.anyOf ? 'anyOf' : 'oneOf'})`)
    if (node.type === 'object') {
      const props = node.properties ?? {}
      // a tool that takes no arguments ({} at the top) is fine everywhere (the Gemini provider sends no parameters); a NESTED empty object is not
      if (Object.keys(props).length === 0 && at !== '') out.push(`${tool}${at}: object without named properties`)
      for (const r of node.required ?? []) if (!(r in props)) out.push(`${tool}${at}: required "${r}" is not a property`)
      for (const p of Object.keys(props)) if (!NAME.test(p)) out.push(`${tool}${at}: property name "${p}"`)
      for (const [p, v] of Object.entries(props)) walk(v, `${at}.${p}`, depth + 1)
      if (node.additionalProperties && typeof node.additionalProperties === 'object') walk(node.additionalProperties, `${at}{*}`, depth + 1)
    }
    if (node.type === 'array') {
      if (!node.items || typeof node.items !== 'object' || Object.keys(node.items).length === 0) out.push(`${tool}${at}: array without typed items`)
      else walk(node.items, `${at}[]`, depth + 1)
    }
    for (const k of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(node[k])) node[k].forEach((n: unknown, i: number) => walk(n, `${at}.${k}[${i}]`, depth + 1))
  }
  walk(schema, '', 0)
  const size = JSON.stringify(schema).length
  if (size > MAX_SCHEMA_CHARS && !BIG_ALLOWED[tool]) out.push(`${tool}: schema is ${size} characters (cap ${MAX_SCHEMA_CHARS})`)
  return out
}

describe('tool input schemas are portable (Gemini function calling, OpenAI, Anthropic)', () => {
  it('the core registers the tools this test is about', () => {
    const names = tools().map((t) => t.name)
    for (const n of ['act', 'snapshot', 'tabs', 'navigate', 'read', 'grep', 'set_progress', 'request_user_help', 'propose_task_rules']) expect(names).toContain(n)
    expect(names.length).toBeGreaterThan(25)
  })

  it('no tool uses a construct one of the providers rejects or handles differently', async () => {
    const all: string[] = []
    for (const t of tools()) all.push(...findings(t.name, await jsonSchemaOf(t)).filter((f) => !accepted(f)))
    expect(all).toEqual([])
  })

  it('OpenAI and Anthropic receive every tool with an object schema through their real provider code', async () => {
    const list = tools()
    const toolSpecs = await Promise.all(list.map(async (t) => ({ type: 'function' as const, name: t.name, inputSchema: await jsonSchemaOf(t) })))
    const capture = async (make: (fetch: typeof globalThis.fetch) => any): Promise<Json> => {
      let body: Json | undefined
      const fetch = (async (_u: unknown, init?: { body?: unknown }) => {
        body = JSON.parse(String(init?.body ?? '{}'))
        return new Response('{"error":{"message":"captured"}}', { status: 400, headers: { 'content-type': 'application/json' } })
      }) as unknown as typeof globalThis.fetch
      await make(fetch).doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: toolSpecs, maxRetries: 0 }).catch(() => undefined)
      return body ?? {}
    }
    const openai = await capture((fetch) => createOpenAI({ apiKey: 'k', fetch }).chat('gpt-5-mini'))
    const oaTools: Json[] = openai.tools ?? []
    expect(oaTools.map((t) => t.function?.name).sort()).toEqual(list.map((t) => t.name).sort())
    for (const t of oaTools) expect(t.function.parameters.type, t.function.name).toBe('object')
    const anthropic = await capture((fetch) => createAnthropic({ apiKey: 'k', fetch })('claude-sonnet-5-5'))
    const anTools: Json[] = anthropic.tools ?? []
    expect(anTools.map((t) => t.name).sort()).toEqual(list.map((t) => t.name).sort())
    for (const t of anTools) expect(t.input_schema.type, t.name).toBe('object')
  })

  it('every schema reaches Gemini intact through the real provider code (no tool dropped, no empty OBJECT)', async () => {
    let body: Json | undefined
    const google = createGoogleGenerativeAI({
      apiKey: 'test-key',
      fetch: (async (_url: string, init: { body: string }) => {
        body = JSON.parse(init.body)
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as never,
    })
    const list = tools()
    const toolSpecs = await Promise.all(list.map(async (t) => ({ type: 'function' as const, name: t.name, inputSchema: await jsonSchemaOf(t) })))
    await google('gemini-2.5-flash').doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: toolSpecs } as never)
    const decls: Json[] = body?.tools?.[0]?.functionDeclarations ?? []
    expect(decls.map((d) => d.name).sort()).toEqual(list.map((t) => t.name).sort())
    const empty: string[] = []
    const walk = (n: any, at: string) => {
      if (!n || typeof n !== 'object') return
      if (n.type === 'object' && (!n.properties || Object.keys(n.properties).length === 0)) empty.push(at)
      for (const [k, v] of Object.entries(n.properties ?? {})) walk(v, `${at}.${k}`)
      if (n.items) walk(n.items, `${at}[]`)
      for (const v of n.anyOf ?? []) walk(v, `${at}|`)
    }
    for (const d of decls) walk(d.parameters, d.name)
    expect(empty).toEqual([])
  })
})
