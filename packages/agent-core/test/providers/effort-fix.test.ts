// SPDX-License-Identifier: AGPL-3.0-only
// EFFORT-FIX (23 Nov): "no way to control the thinking intensity" on the ChatGPT plan: gpt-6.x had no levels (the family table stopped at gpt-5). Proven here, by test and at the wire:
//   - the connection x family matrix (levels shown + the level in the request body),
//   - the plan's OWN list (supported_reasoning_levels, service_tiers) is read and wins over every table,
//   - an unknown NEWER model of a family that reasons has the family's levels (never silently "no control"),
//   - a level the backend refuses is dropped from the request once, learned for the model and told to the run,
//   - a walk over the bundled model catalogue: a chat model of a reasoning family without levels fails.
import { generateText } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderKind, ResolvedProvider } from '../../src/contracts'
import { bundledCatalog } from '../../src/providers/catalog'
import { forgetRefusedLevels, isChatModelId, thinkingFor, type ModelFacts } from '../../src/providers/capabilities'
import { effortFallbackFetch } from '../../src/providers/effort-fallback'
import { createLanguageModel } from '../../src/providers/factory'
import { buildReasoningConfig, type ReasoningEffort } from '../../src/providers/reasoning'
import { adaptCodexBody } from '../../src/providers/subscriptions/fetch'
import { codexModelFacts } from '../../src/providers/subscriptions/flows'

afterEach(() => forgetRefusedLevels())

const lv = (kind: string, id: string, facts?: ModelFacts): string => (thinkingFor(kind, id, facts)?.levels ?? []).join(',') || '-'

// the real shape of the ChatGPT plan's model list (GET chatgpt.com/backend-api/codex/models, as the Codex CLI caches it)
const PLAN_LIST = {
  models: [
    { slug: 'gpt-6.1-sol', visibility: 'list', priority: 4, default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }, { effort: 'max' }, { effort: 'ultra' }], service_tiers: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }] },
    { slug: 'gpt-6-luna', visibility: 'list', priority: 9, default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }, { effort: 'max' }], service_tiers: [{ id: 'priority', name: 'Fast', description: '1.5x speed' }] },
    { slug: 'plain-model', visibility: 'list', priority: 10 },
  ],
}

describe('the ChatGPT plan: the control exists and follows the plan\'s own list', () => {
  const facts = codexModelFacts(PLAN_LIST)
  it('reads levels, default and the faster tier per model from the plan\'s own list', () => {
    expect(facts['gpt-6.1-sol']).toMatchObject({ levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultLevel: 'low', fast: { id: 'priority', name: 'Fast' } })
    expect(facts['gpt-6-luna']!.levels).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(facts['plain-model']).toBeUndefined()
  })
  it('the menu\'s Thinking row: every gpt-6.x model of the plan has levels, with the plan\'s own default', () => {
    expect(lv('openai', 'gpt-6.1-sol', facts['gpt-6.1-sol'])).toBe('low,medium,high,xhigh,max,ultra')
    expect(thinkingFor('openai', 'gpt-6.1-sol', facts['gpt-6.1-sol'])!.default).toBe('low')
    expect(lv('openai', 'gpt-6-luna', facts['gpt-6-luna'])).toBe('low,medium,high,xhigh,max')
  })
  it('offline (no list read yet) the family table still gives gpt-6.x levels, never "no control"', () => {
    expect(lv('openai', 'gpt-6.1-sol')).toBe('low,medium,high,xhigh,max')
    expect(lv('openai', 'gpt-6.2-astra')).toBe('low,medium,high,xhigh,max')
  })
  it('the level and the Fast tier go out in the request body (and survive the Codex body adapter)', async () => {
    const wire = await bodyOf('openai', 'gpt-6.1-sol', 'ultra', facts['gpt-6.1-sol'], 'fast')
    expect(wire.reasoning?.effort).toBe('ultra')
    expect(wire.service_tier).toBe('priority')
    const adapted = adaptCodexBody({ ...wire, stream: true }).body
    expect((adapted.reasoning as { effort?: string }).effort).toBe('ultra')
    expect(adapted.service_tier).toBe('priority')
    const low = await bodyOf('openai', 'gpt-6.1-sol', 'low', facts['gpt-6.1-sol'])
    expect(low.reasoning?.effort).toBe('low')
    expect(low.service_tier).toBeUndefined()
  })
  it('Fast is sent only when the provider\'s own list offered it for that model', async () => {
    expect((await bodyOf('openai', 'gpt-6.1-sol', 'high', undefined, 'fast')).service_tier).toBeUndefined()
  })
})

describe('an unknown newer model of a reasoning family keeps the family\'s levels', () => {
  it.each([
    ['openai', 'gpt-6.3-sol'],
    ['openai', 'gpt-7'],
    ['openai', 'gpt-7.2-mini'],
    ['openai', 'gpt-5.9'],
    ['google', 'gemini-3.5-pro'],
    ['google', 'gemini-4-flash'],
    ['google', 'gemini-2.6-flash'],
    ['anthropic', 'claude-sonnet-6-1'],
    ['anthropic', 'claude-opus-5'],
    ['openrouter', 'openai/gpt-6.3'],
    ['openrouter', 'anthropic/claude-sonnet-5-5'],
    ['openrouter', 'google/gemini-3.5-flash'],
    ['openai-compatible', 'gpt-6.1-sol'],
  ])('%s %s', (kind, id) => {
    expect(thinkingFor(kind, id)?.levels.length ?? 0).toBeGreaterThanOrEqual(2)
  })
  it('a model that does not reason shows no row', () => {
    for (const [k, id] of [['openai', 'gpt-4.1'], ['openai', 'gpt-4o'], ['openai', 'gpt-5-chat-latest'], ['anthropic', 'claude-3-5-sonnet-latest'], ['google', 'gemini-2.0-flash'], ['ollama', 'llama3.2:3b']] as const) {
      expect(thinkingFor(k, id), `${k} ${id}`).toBeUndefined()
    }
  })
})

describe('a level the backend refuses', () => {
  it('is dropped from the request once, learned for the model, and told to the run', async () => {
    const seen: Array<Record<string, any>> = []
    const base = (async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      seen.push(body)
      if (body.reasoning?.effort === 'ultra') return new Response(JSON.stringify({ error: { message: "Unsupported value: 'reasoning.effort' does not support 'ultra' with this model." } }), { status: 400, headers: { 'content-type': 'application/json' } })
      return new Response('{"ok":true}', { status: 200 })
    }) as unknown as typeof fetch
    const told: Array<{ model: string; level: string }> = []
    const f = effortFallbackFetch(base, { kind: 'openai', model: 'gpt-6.3-sol', onRefused: (n) => told.push(n) })
    const facts: ModelFacts = { levels: ['low', 'medium', 'high', 'ultra'] }
    expect(lv('openai', 'gpt-6.3-sol', facts)).toContain('ultra')
    const res = await f('https://x.test/responses', { method: 'POST', body: JSON.stringify({ model: 'm', reasoning: { effort: 'ultra', summary: 'auto' } }) })
    expect(res.status).toBe(200)
    expect(seen).toHaveLength(2)
    expect(seen[1]!.reasoning).toEqual({ summary: 'auto' })
    expect(told).toEqual([{ model: 'gpt-6.3-sol', level: 'ultra' }])
    expect(lv('openai', 'gpt-6.3-sol', facts)).toBe('low,medium,high')
  })
  it('a 400 that is not about the setting passes through untouched', async () => {
    let n = 0
    const base = (async () => (n++, new Response('{"error":{"message":"context too long"}}', { status: 400 }))) as unknown as typeof fetch
    const f = effortFallbackFetch(base, { kind: 'openai', model: 'm' })
    const res = await f('https://x.test', { method: 'POST', body: JSON.stringify({ reasoning: { effort: 'high' } }) })
    expect(res.status).toBe(400)
    expect(n).toBe(1)
  })
  it('a refused Fast tier is dropped, not learned as a level', async () => {
    const seen: Array<Record<string, any>> = []
    const base = (async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      seen.push(body)
      return body.service_tier ? new Response('{"detail":"service_tier priority is not available"}', { status: 400 }) : new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const told: string[] = []
    const f = effortFallbackFetch(base, { kind: 'openai', model: 'm', onRefused: (n) => told.push(n.level) })
    // the 400 names the tier only: the effort words are absent, so the tier is what is dropped
    const res = await f('https://x.test', { method: 'POST', body: JSON.stringify({ service_tier: 'priority', input: 'x' }) })
    expect(res.status).toBe(200)
    expect(seen[1]!.service_tier).toBeUndefined()
    expect(told).toEqual(['fast'])
  })
})

describe('the matrix: connection kind x model family -> levels shown, and the level in the request body', () => {
  const rows: Array<[ProviderKind, string, ModelFacts | undefined, ReasoningEffort, (b: Record<string, any>) => unknown, unknown]> = [
    ['openai', 'gpt-6.1-sol', undefined, 'max', (b) => b.reasoning?.effort, 'max'],
    ['openai', 'gpt-5.4', undefined, 'high', (b) => b.reasoning?.effort, 'high'],
    ['openai', 'o4-mini', undefined, 'low', (b) => b.reasoning?.effort, 'low'],
    ['anthropic', 'claude-sonnet-5-5', undefined, 'high', (b) => b.thinking?.type === 'enabled' || b.thinking?.type === 'adaptive', true],
    ['google', 'gemini-3.5-flash', undefined, 'low', (b) => b.generationConfig?.thinkingConfig?.thinkingLevel, 'low'],
    ['google', 'gemini-2.5-pro', undefined, 'high', (b) => b.generationConfig?.thinkingConfig?.thinkingBudget, 24576],
    ['openrouter', 'openai/gpt-6.3', undefined, 'high', (b) => b.reasoning?.effort, 'high'],
    ['openrouter', 'x/any', { reasoning: true }, 'low', (b) => b.reasoning?.effort, 'low'],
    ['ollama', 'qwen3:8b', undefined, 'none', (b) => b.reasoning_effort, 'none'],
    ['ollama', 'gpt-oss:20b', undefined, 'high', (b) => b.reasoning_effort, 'high'],
    ['lmstudio', 'openai/gpt-oss-20b', undefined, 'medium', (b) => b.reasoning_effort, 'medium'],
    ['openai-compatible', 'gpt-5.4', undefined, 'high', (b) => b.reasoning_effort, 'high'],
  ]
  it.each(rows)('%s %s', async (kind, id, facts, effort, read, expected) => {
    const t = thinkingFor(kind, id, facts)
    expect(t, 'a Thinking row').toBeDefined()
    expect((t!.levels as string[]).includes(effort), `${effort} is offered`).toBe(true)
    expect(read(await bodyOf(kind, id, effort, facts))).toEqual(expected)
  })
})

describe('the catalogue walk: a chat model of a reasoning family always has levels', () => {
  const NO_GRADATION = /(^|[-/])(o1-(mini|preview)|.*-pro(-|$)|.*-chat|.*-search|.*-codex-mini)/i
  it('OpenAI, Anthropic and Google models the catalogue marks as reasoning', () => {
    const data = bundledCatalog()
    const missing: string[] = []
    let checked = 0
    for (const [pid, kind] of [['openai', 'openai'], ['anthropic', 'anthropic'], ['google', 'google']] as const) {
      for (const m of Object.values(data.providers[pid]?.models ?? {})) {
        if (!m.reasoning || m.deprecated || m.tools === false) continue
        if (!isChatModelId(kind, m.id)) continue
        if (NO_GRADATION.test(m.id) || /^gemma-/.test(m.id)) continue // open-weight Gemma through the Gemini API takes no thinkingConfig
        checked++
        if (!thinkingFor(kind, m.id)) missing.push(`${pid}/${m.id}`)
      }
    }
    expect(checked).toBeGreaterThan(20)
    expect(missing).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------------------------
const OK: Record<string, unknown> = {
  openai: { id: 'resp_1', object: 'response', created_at: 1, model: 'm', status: 'completed', output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
  anthropic: { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } },
  google: { candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } },
  chat: { id: 'c1', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
}

async function bodyOf(kind: ProviderKind, model: string, effort: ReasoningEffort | undefined, facts?: ModelFacts, speed?: 'fast'): Promise<Record<string, any>> {
  let body: Record<string, any> = {}
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? '{}'))
    return new Response(JSON.stringify(kind === 'openai' ? OK.openai : kind === 'anthropic' ? OK.anthropic : kind === 'google' ? OK.google : OK.chat), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  const p: ResolvedProvider = { id: 'p', kind, model, apiKey: kind === 'ollama' || kind === 'lmstudio' ? undefined : 'k', ...(kind === 'openai-compatible' ? { baseUrl: 'http://127.0.0.1:1/v1' } : {}) } as ResolvedProvider
  const lm = createLanguageModel(p, { fetch: fetchImpl, stallGuard: false, env: {} })
  await generateText({ model: lm, prompt: 'hi', ...(buildReasoningConfig(kind, model, effort, facts, speed) as object), maxRetries: 0 } as never)
  return body
}
