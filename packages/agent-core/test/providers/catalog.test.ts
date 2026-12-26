// SPDX-License-Identifier: AGPL-3.0-only
// I6: the model catalogue (models.dev). Parsing, the honest handling of unknowns (a missing or zero price is UNKNOWN, tool support is
// only "no" when the catalogue says so), id matching across vendors' naming schemes, the compact snapshot, the cache + refresh, and the
// default-model choice. Network is a stub.
import { describe, expect, it } from 'vitest'
import {
  agentUsable,
  bundledCatalog,
  CATALOG_TTL_MS,
  decodeCatalog,
  encodeCatalog,
  idVariants,
  lookupModel,
  ModelCatalog,
  parseModelsDev,
  parseModelsDevModel,
  pickDefaultModel,
  toolSupportOf,
} from '../../src/providers/catalog'
import { pricingForRun } from '../../src/providers/pricing'

const RAW = {
  groq: {
    name: 'Groq',
    models: {
      'openai/gpt-oss-120b': { id: 'openai/gpt-oss-120b', name: 'GPT OSS 120B', tool_call: true, reasoning: true, modalities: { input: ['text'], output: ['text'] }, limit: { context: 131072, output: 65536 }, cost: { input: 0.15, output: 0.6 }, release_date: '2025-08-05' },
      'meta-llama/llama-prompt-guard-2-22m': { id: 'meta-llama/llama-prompt-guard-2-22m', name: 'Prompt Guard', tool_call: false, modalities: { input: ['text'], output: ['text'] }, limit: { context: 512, output: 512 }, cost: { input: 0.03, output: 0.03 } },
      'qwen/qwen3.8-27b': { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B', tool_call: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 131072 }, cost: { input: 0.8, output: 4, cache_read: 0.1 }, release_date: '2026-03-01' },
      'old-model': { id: 'old-model', name: 'Old', tool_call: true, status: 'deprecated', modalities: { input: ['text'], output: ['text'] }, limit: { context: 8000 } },
      'whisper-large-v3': { id: 'whisper-large-v3', name: 'Whisper', modalities: { input: ['audio'], output: ['text'] } },
      'orpheus-tts': { id: 'orpheus-tts', name: 'TTS', modalities: { input: ['text'], output: ['audio'] } },
      'no-flags': { id: 'no-flags', name: 'No flags' },
    },
  },
  nvidia: {
    name: 'Nvidia',
    models: {
      'free/model': { id: 'free/model', name: 'Free model', tool_call: true, modalities: { input: ['text'], output: ['text'] }, limit: { context: 65536 }, cost: { input: 0, output: 0 } },
    },
  },
  unwanted: { name: 'Nope', models: { x: { id: 'x', name: 'x' } } },
}

describe('parsing models.dev', () => {
  const cat = parseModelsDev(RAW, new Set(['groq', 'nvidia']), 1_700_000_000_000)

  it('keeps wanted providers only, and only text chat models that are not deprecated', () => {
    expect(Object.keys(cat.providers).sort()).toEqual(['groq', 'nvidia'])
    expect(Object.keys(cat.providers.groq!.models).sort()).toEqual(['meta-llama/llama-prompt-guard-2-22m', 'no-flags', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b'])
    expect(cat.fetchedAt).toBe(1_700_000_000_000)
  })

  it('reads context, output, vision, reasoning and the release date', () => {
    const m = cat.providers.groq!.models['qwen/qwen3.8-27b']!
    expect(m).toMatchObject({ contextWindow: 131072, vision: true, reasoning: false, tools: true, released: '2026-03-01' })
    expect(cat.providers.groq!.models['openai/gpt-oss-120b']).toMatchObject({ maxOutput: 65536, reasoning: true, vision: false })
  })

  it('prices: real prices become list prices flagged as catalogue estimates; zero or missing is UNKNOWN (never "free")', () => {
    expect(cat.providers.groq!.models['openai/gpt-oss-120b']!.pricing).toEqual({ inPerM: 0.15, outPerM: 0.6, estimate: true, source: 'catalog' })
    expect(cat.providers.groq!.models['qwen/qwen3.8-27b']!.pricing).toEqual({ inPerM: 0.8, outPerM: 4, cacheReadPerM: 0.1, estimate: true, source: 'catalog' })
    expect(cat.providers.groq!.models['no-flags']!.pricing).toBeUndefined()
    expect(cat.providers.nvidia!.models['free/model']!.pricing).toBeUndefined()
  })

  it('tool support is a three-way verdict: yes, no, or unknown (a model with no flag is not assumed capable or incapable)', () => {
    const g = cat.providers.groq!.models
    expect(toolSupportOf(g['openai/gpt-oss-120b'])).toBe('yes')
    expect(toolSupportOf(g['meta-llama/llama-prompt-guard-2-22m'])).toBe('no')
    expect(toolSupportOf(g['no-flags'])).toBe('unknown')
    expect(toolSupportOf(undefined)).toBe('unknown')
  })

  it('agent usability: a model that cannot call tools, or has a tiny window, is chat-only; unknown is allowed', () => {
    const g = cat.providers.groq!.models
    expect(agentUsable(g['openai/gpt-oss-120b']!)).toBe(true)
    expect(agentUsable(g['meta-llama/llama-prompt-guard-2-22m']!)).toBe(false)
    expect(agentUsable(g['no-flags']!)).toBe(true)
    expect(agentUsable({ id: 'x', name: 'x', tools: true, vision: false, reasoning: false, contextWindow: 8000 })).toBe(false)
  })

  it('junk in, empty out (never throws)', () => {
    expect(parseModelsDev(null).providers).toEqual({})
    expect(parseModelsDev('nope').providers).toEqual({})
    expect(parseModelsDev({ a: { models: { m: 7 } } }).providers).toEqual({})
    expect(parseModelsDevModel('k', 'x')).toBeUndefined()
  })

  it('a price that parses but is the price of a different tier is still just the base price (tiers are ignored, not guessed)', () => {
    const m = parseModelsDevModel('gpt-5.6-sol', { id: 'gpt-5.6-sol', name: 'x', cost: { input: 4, output: 20, tiers: [{ input: 8, output: 30 }] }, modalities: { input: ['text'], output: ['text'] } })!
    expect(m.pricing).toMatchObject({ inPerM: 4, outPerM: 20 })
  })
})

describe('compact snapshot encoding', () => {
  it('round-trips every field', () => {
    const cat = parseModelsDev(RAW, new Set(['groq', 'nvidia']), 5)
    const back = decodeCatalog(JSON.parse(JSON.stringify(encodeCatalog(cat))))
    expect(back).toEqual(cat)
  })

  it('the bundled snapshot is real: many providers, tens of chat models, tool flags and prices present', () => {
    const snap = bundledCatalog()
    expect(snap.fetchedAt).toBeGreaterThan(Date.parse('2026-11-01'))
    const all = Object.values(snap.providers).flatMap((p) => Object.values(p.models))
    expect(Object.keys(snap.providers).length).toBeGreaterThanOrEqual(30)
    expect(all.length).toBeGreaterThan(800)
    expect(all.some((m) => m.tools === false)).toBe(true)
    expect(all.filter((m) => m.pricing).length).toBeGreaterThan(300)
    expect(snap.providers.groq!.models['openai/gpt-oss-120b']).toMatchObject({ tools: true, contextWindow: 131072 })
    expect(Object.values(snap.providers.nvidia!.models).every((m) => m.pricing === undefined)).toBe(true) // NVIDIA's hosted tier lists no price: unknown
  })
})

describe('id matching', () => {
  const snap = bundledCatalog()
  it('region prefixes, version suffixes and router suffixes resolve to the catalogue entry', () => {
    expect(idVariants('us.anthropic.claude-sonnet-4-6')).toContain('anthropic.claude-sonnet-4-6')
    expect(idVariants('claude-sonnet-4-5@20250929')).toEqual(expect.arrayContaining(['claude-sonnet-4-5', 'claude-sonnet-4-5@default']))
    expect(idVariants('Qwen/Qwen3-235B:cerebras')).toContain('Qwen/Qwen3-235B')
    expect(idVariants('accounts/fireworks/models/kimi-k2')).toContain('kimi-k2')
  })

  it('finds Bedrock, Vertex and Azure models under the ids people actually type', () => {
    expect(lookupModel(snap, 'amazon-bedrock', 'us.anthropic.claude-sonnet-4-6')?.tools).toBe(true)
    expect(lookupModel(snap, 'amazon-bedrock', 'anthropic.claude-sonnet-5')?.vision).toBe(true)
    expect(lookupModel(snap, 'google-vertex', 'claude-opus-5-5@20260101')?.id).toBe('claude-opus-5-5@default')
    expect(lookupModel(snap, 'azure', 'GPT-5-MINI')?.id).toBe('gpt-5-mini') // case-insensitive
    expect(lookupModel(snap, 'azure', 'not-a-model')).toBeUndefined()
    expect(lookupModel(snap, 'no-such-provider', 'gpt-5-mini')).toBeUndefined()
    expect(lookupModel(snap, undefined, 'gpt-5-mini')).toBeUndefined()
  })
})

describe('AC-11 with the catalogue: price known = used, price unknown = unknown', () => {
  it('a catalogue price wins over the family-name guess for that exact provider + model; no price stays undefined', () => {
    const priced = parseModelsDevModel('gpt-5-mini', { id: 'gpt-5-mini', name: 'x', cost: { input: 0.3, output: 2.4 }, modalities: { input: ['text'], output: ['text'] } })!.pricing!
    expect(pricingForRun('openai', 'gpt-5-mini', priced)).toBe(priced) // not the family table's 0.25 / 2
    expect(pricingForRun('openai-compatible', 'some-model', undefined)).toBeUndefined()
    expect(pricingForRun('openai-compatible', 'some-model', priced)).toBe(priced)
  })
})

describe('default model choice', () => {
  const m = (id: string, extra: Partial<Parameters<typeof agentUsable>[0]> = {}) => ({ id, name: id, vision: false, reasoning: false, ...extra })
  it('prefers the first matching preference among tool-capable models, newest first', () => {
    const models = [m('a/old-70b', { tools: true, released: '2024-01-01' }), m('a/new-70b', { tools: true, released: '2026-01-01' }), m('a/guard', { tools: false }), m('a/gpt-oss-120b', { tools: true, released: '2025-08-01' })]
    expect(pickDefaultModel(models, { prefer: ['gpt-oss-120b'] })?.id).toBe('a/gpt-oss-120b')
    expect(pickDefaultModel(models, { prefer: ['70b'] })?.id).toBe('a/new-70b')
    expect(pickDefaultModel(models)?.id).toBe('a/new-70b')
  })
  it('never picks a model that cannot call tools, and respects the models the key can use', () => {
    const models = [m('x/no-tools', { tools: false }), m('x/yes', { tools: true })]
    expect(pickDefaultModel([models[0]!])).toBeUndefined()
    expect(pickDefaultModel(models, { available: new Set(['x/no-tools']) })).toBeUndefined()
    expect(pickDefaultModel(models, { available: new Set(['x/yes']) })?.id).toBe('x/yes')
  })
  it('confirmed tool support beats unknown; a bad preference expression is skipped', () => {
    const models = [m('u/unknown-newest', { released: '2026-05-01' }), m('t/confirmed', { tools: true, released: '2025-01-01' })]
    expect(pickDefaultModel(models, { prefer: ['('] })?.id).toBe('t/confirmed')
  })
})

describe('the live catalogue: cache and refresh', () => {
  const body = () => JSON.stringify(RAW)
  const fetchOk = (calls: string[]): typeof fetch => async (url) => {
    calls.push(String(url))
    return new Response(body(), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const startFrom = (fetchedAt: number) => {
    const initial = parseModelsDev(RAW, new Set(['groq', 'nvidia']), fetchedAt)
    return initial
  }

  it('is stale after 24 h, and refresh replaces the data, writes the cache and returns true', async () => {
    const calls: string[] = []
    const writes: string[] = []
    let now = 1_000_000
    const c = new ModelCatalog({ initial: startFrom(now), fetch: fetchOk(calls), cache: { read: () => undefined, write: (t) => writes.push(t) }, now: () => now })
    expect(c.isStale()).toBe(false)
    expect(await c.refresh()).toBe(false) // fresh: nothing to do
    expect(calls).toHaveLength(0)
    now += CATALOG_TTL_MS + 1
    expect(c.isStale()).toBe(true)
    expect(await c.refresh()).toBe(true)
    expect(calls).toEqual(['https://models.dev/api.json'])
    expect(c.fetchedAt).toBe(now)
    expect(writes).toHaveLength(1)
    expect(decodeCatalog(JSON.parse(writes[0]!)).providers.groq!.models['openai/gpt-oss-120b']!.pricing!.inPerM).toBe(0.15)
    expect(c.isStale()).toBe(false)
  })

  it('a newer cache file wins over the bundled data; an older one does not', () => {
    const newer = encodeCatalog(parseModelsDev({ groq: { name: 'Groq', models: { 'only-in-cache': { id: 'only-in-cache', name: 'c', tool_call: true, modalities: { input: ['text'], output: ['text'] } } } } }, undefined, 9_000))
    const c1 = new ModelCatalog({ initial: startFrom(5_000), cache: { read: () => JSON.stringify(newer), write: () => undefined } })
    expect(c1.lookup('groq', 'only-in-cache')?.name).toBe('c')
    const c2 = new ModelCatalog({ initial: startFrom(20_000), cache: { read: () => JSON.stringify(newer), write: () => undefined } })
    expect(c2.lookup('groq', 'only-in-cache')).toBeUndefined()
  })

  it('a broken or truncated answer never replaces good data; errors are reported, not thrown', async () => {
    const errors: string[] = []
    const now = CATALOG_TTL_MS + 100 // the data below was fetched at t=1: stale
    const mk = (f: typeof fetch) => new ModelCatalog({ initial: startFrom(1), fetch: f, now: () => now, onError: (w) => errors.push(w) })
    const html = mk(async () => new Response('<html>gateway timeout</html>', { status: 200 }))
    expect(await html.refresh()).toBe(false)
    expect(html.lookup('groq', 'openai/gpt-oss-120b')).toBeDefined()
    const empty = mk(async () => new Response('{}', { status: 200 }))
    expect(await empty.refresh()).toBe(false)
    expect(empty.lookup('groq', 'openai/gpt-oss-120b')).toBeDefined()
    const http500 = mk(async () => new Response('nope', { status: 500 }))
    expect(await http500.refresh()).toBe(false)
    const down = mk(async () => {
      throw new TypeError('fetch failed')
    })
    expect(await down.refresh()).toBe(false)
    expect(errors).toContain('catalog.refresh')
  })

  it('one refresh at a time', async () => {
    const calls: string[] = []
    let now = 1
    const c = new ModelCatalog({ initial: startFrom(now), fetch: fetchOk(calls), now: () => now })
    now += CATALOG_TTL_MS + 1
    await Promise.all([c.refresh(), c.refresh(), c.refresh()])
    expect(calls).toHaveLength(1)
  })
})
