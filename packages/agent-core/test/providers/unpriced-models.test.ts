// SPDX-License-Identifier: AGPL-3.0-only
// AC-11: spending caps and the cost figure for models the family price table cannot price (OpenRouter, custom endpoints, unknown ids):
// OpenRouter's own prices are learned at provider setup and cached; where no price is known the run says "cost unknown", is capped by
// TOKENS, and nothing claims a dollar cap is enforced.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelRole, Store } from '../../src/contracts'
import { BudgetTracker } from '../../src/agent'
import { createProviderService } from '../../src/core/providers-service'
import { listModels } from '../../src/providers/list-models'
import { parseOpenRouterPricing, pricingFor, pricingForRun, UNKNOWN_PRICE_ASSUMED_USD_PER_M, unknownPriceTokenCap } from '../../src/providers/pricing'
import { MemStore } from '../runtime/helpers'

const OR_MODELS = {
  data: [
    { id: 'vendor/cheap-7b', name: 'Cheap 7B', context_length: 32000, pricing: { prompt: '0.0000002', completion: '0.0000004' }, supported_parameters: ['tools'] },
    { id: 'vendor/big-1', name: 'Big 1', context_length: 200000, pricing: { prompt: '0.000003', completion: '0.000015', input_cache_read: '0.0000003', input_cache_write: '0.00000375' }, supported_parameters: ['tools'] },
    { id: 'openrouter/auto', name: 'Auto router', pricing: { prompt: '-1', completion: '-1' }, supported_parameters: ['tools'] },
    { id: 'vendor/free', name: 'Free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] },
  ],
}

afterEach(() => vi.unstubAllGlobals())

describe('pricing helpers', () => {
  it('parses OpenRouter per-token strings to per-million figures; router "-1" prices and junk are unknown', () => {
    expect(parseOpenRouterPricing(OR_MODELS.data[1])).toEqual({ inPerM: 3, outPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75, estimate: true })
    expect(parseOpenRouterPricing(OR_MODELS.data[0])).toEqual({ inPerM: 0.2, outPerM: 0.4, estimate: true })
    expect(parseOpenRouterPricing(OR_MODELS.data[3])).toEqual({ inPerM: 0, outPerM: 0, estimate: true })
    expect(parseOpenRouterPricing(OR_MODELS.data[2])).toBeUndefined()
    expect(parseOpenRouterPricing({})).toBeUndefined()
    expect(parseOpenRouterPricing(undefined)).toBeUndefined()
  })

  it('the family table wins; a learned price fills the gap; no price anywhere = unknown', () => {
    const learned = { inPerM: 9, outPerM: 9, estimate: true }
    expect(pricingForRun('anthropic', 'claude-sonnet-5-5', learned)).toEqual(pricingFor('anthropic', 'claude-sonnet-5-5'))
    expect(pricingForRun('openrouter', 'vendor/big-1', learned)).toBe(learned)
    expect(pricingForRun('openrouter', 'vendor/big-1')).toBeUndefined()
    expect(pricingForRun('openai-compatible', 'my-model')).toBeUndefined()
    expect(pricingForRun('openai', 'gpt-4.1')).toBeUndefined() // an id outside the table is unknown, not "free"
    expect(pricingForRun('ollama', 'qwen3:8b')).toMatchObject({ inPerM: 0 })
  })

  it('the token cap stands in for a dollar cap: about what the dollars buy on a mid-priced model, never starving a short task', () => {
    expect(UNKNOWN_PRICE_ASSUMED_USD_PER_M).toBe(3)
    expect(unknownPriceTokenCap(1)).toBe(333_333)
    expect(unknownPriceTokenCap(0.05)).toBe(150_000) // floor
    expect(unknownPriceTokenCap(500)).toBe(1_500_000) // ceiling
    expect(unknownPriceTokenCap(500, 800_000)).toBe(800_000)
  })
})

describe('budget: cost unknown', () => {
  it('marks the run, lowers (never raises) the token limit, wraps up and stops by tokens, and never reports a cost', () => {
    const b = new BudgetTracker({ maxTokens: 1_500_000, maxSteps: 100 })
    expect(b.snapshot().costUnknown).toBeUndefined()
    b.markCostUnknown(333_333)
    b.markCostUnknown(900_000) // a later, looser cap does not raise it
    expect(b.effectiveMaxTokens).toBe(333_333)
    expect(b.snapshot()).toMatchObject({ costUnknown: true, maxTokens: 333_333 })
    expect(b.snapshot().costUsd).toBeUndefined()
    b.addStep({ inputTokens: 300_000, outputTokens: 5_000 }) // 305k, past the 90% wrap-up line
    expect(b.wrapUpReason()).toBe('max_tokens')
    b.addStep({ inputTokens: 50_000, outputTokens: 1_000 })
    expect(b.exceeded()).toBe('max_tokens')
    expect(b.costExceeded()).toBeUndefined() // a $ cap can not fire without a price, and none is claimed
  })

  it('without a cap the flag still says "cost unknown" and the configured token limit stays', () => {
    const b = new BudgetTracker({ maxTokens: 700_000 })
    b.markCostUnknown()
    expect(b.effectiveMaxTokens).toBe(700_000)
    expect(b.isCostUnknown).toBe(true)
  })
})

describe('listModels(openrouter) carries prices', () => {
  it('each listed model has its parsed pricing; routers without a price have none', async () => {
    const fetchStub = vi.fn(async () => new Response(JSON.stringify(OR_MODELS), { status: 200, headers: { 'content-type': 'application/json' } }))
    const r = await listModels({ id: 'x', kind: 'openrouter', model: 'vendor/big-1', apiKey: 'sk-or-test' } as never, { fetch: fetchStub as never })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.models.find((m) => m.id === 'vendor/big-1')?.pricing).toMatchObject({ inPerM: 3, outPerM: 15 })
    expect(r.models.find((m) => m.id === 'openrouter/auto')?.pricing).toBeUndefined()
  })
})

describe('provider service: OpenRouter prices learned at setup and cached', () => {
  const makeService = () => {
    const store: Store = new MemStore()
    const settings = new Map<string, unknown>()
    const svc = createProviderService({
      store,
      secrets: { available: () => true, encrypt: (s) => s, decrypt: (s) => s },
      settings: { get: ((k: string, f?: unknown) => (settings.has(k) ? settings.get(k) : f)) as never, set: (k, v) => void settings.set(k, v), all: () => Object.fromEntries(settings) },
      env: {},
    })
    return { svc, settings }
  }
  const stubNetwork = () => {
    const seen: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) => {
        const u = String(url)
        seen.push(u)
        if (u.endsWith('/models')) return new Response(JSON.stringify(OR_MODELS), { status: 200, headers: { 'content-type': 'application/json' } })
        // the tiny test call (chat completions)
        return new Response(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'vendor/big-1', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }),
    )
    return seen
  }

  it('providers.test with a model learns its price from the list it already fetched; pricingOf serves it with no network', async () => {
    stubNetwork()
    const { svc, settings } = makeService()
    const out = (await svc.ipc['providers.test']({ kind: 'openrouter', model: 'vendor/big-1', apiKey: 'sk-or-test' })) as { ok: boolean }
    expect(out.ok).toBe(true)
    expect(svc.pricingOf({ kind: 'openrouter', model: 'vendor/big-1' })).toEqual({ inPerM: 3, outPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75, estimate: true })
    expect(svc.pricingOf({ kind: 'openrouter', model: 'vendor/other' })).toBeUndefined()
    expect(svc.pricingOf({ kind: 'anthropic', model: 'vendor/big-1' })).toBeUndefined() // keyed by provider kind
    expect(JSON.stringify(settings.get('modelPricing'))).toContain('vendor/big-1')
    vi.unstubAllGlobals() // a later run needs no network
    expect(svc.pricingOf({ kind: 'openrouter', model: 'vendor/big-1' })?.inPerM).toBe(3)
  })

  it('providers.save fetches the price in the background for a model that has none yet; the cache keeps at most 40 entries', async () => {
    const seen = stubNetwork()
    const { svc, settings } = makeService()
    svc.ipc['providers.save']({ kind: 'openrouter', model: 'vendor/cheap-7b', apiKey: 'sk-or-test' })
    await vi.waitFor(() => expect(svc.pricingOf({ kind: 'openrouter', model: 'vendor/cheap-7b' })).toEqual({ inPerM: 0.2, outPerM: 0.4, estimate: true }))
    expect(seen.some((u) => u.endsWith('/models'))).toBe(true)
    // cap
    const many: Record<string, unknown> = {}
    for (let i = 0; i < 60; i++) many[`openrouter/m${i}`] = { inPerM: 1, outPerM: 1, estimate: true, at: i }
    settings.set('modelPricing', many)
    svc.ipc['providers.save']({ id: undefined, kind: 'openrouter', model: 'vendor/big-1', apiKey: 'sk-or-test' })
    await vi.waitFor(() => expect(svc.pricingOf({ kind: 'openrouter', model: 'vendor/big-1' })).toBeDefined())
    expect(Object.keys(settings.get('modelPricing') as object).length).toBeLessThanOrEqual(40)
  })

  it('a model the list prices at "-1" (a router) learns nothing: cost stays unknown', async () => {
    stubNetwork()
    const { svc } = makeService()
    await svc.ipc['providers.test']({ kind: 'openrouter', model: 'openrouter/auto', apiKey: 'sk-or-test' })
    expect(svc.pricingOf({ kind: 'openrouter', model: 'openrouter/auto' })).toBeUndefined()
  })
})
