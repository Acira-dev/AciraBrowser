// SPDX-License-Identifier: AGPL-3.0-only
// AC-03: the first-run test call uses the catalog's models, skips ids that do not exist, and tells "key works, quota exceeded" from "bad key".
import { describe, expect, it, vi } from 'vitest'
import type { ResolvedProvider } from '../../src/contracts'
import { RECOMMENDED_MODELS } from '../../src/providers/models'
import { candidateModels, isModelMissing, isQuotaFailure, testProviderChain } from '../../src/providers/test-chain'
import type { ConnectionTestResult } from '../../src/providers/test-connection'

const base = (kind: ResolvedProvider['kind'], model = ''): ResolvedProvider => ({ id: 't', kind, model, apiKey: 'k-test-123' }) as ResolvedProvider
const ok = (): ConnectionTestResult => ({ ok: true, latencyMs: 5 })
const fail = (error: string, errorCode?: any): ConnectionTestResult => ({ ok: false, latencyMs: 5, error, errorCode })

describe('candidate order comes from the catalog (one source)', () => {
  it('hosted kinds: asked id first, then the catalog default, then verified alternatives, at most 4', () => {
    for (const kind of ['anthropic', 'openai', 'google', 'openrouter'] as const) {
      const def = RECOMMENDED_MODELS[kind].find((m) => m.isDefault)!.id
      expect(candidateModels(kind)[0]).toBe(def)
      expect(candidateModels(kind).length).toBeLessThanOrEqual(4)
      expect(candidateModels(kind, 'old-model')[0]).toBe('old-model')
      expect(candidateModels(kind, def)).toEqual(candidateModels(kind)) // no duplicates
    }
    // the stale hard-coded ids the panel used to send are NOT in the catalog defaults
    expect(candidateModels('google')[0]).toBe('gemini-3.5-flash')
    expect(candidateModels('anthropic')[0]).toBe('claude-sonnet-5-5')
    expect(candidateModels('openai')[0]).toBe('gpt-5.6')
  })
  it('local and custom endpoints test exactly what was typed', () => {
    expect(candidateModels('ollama', 'qwen3:8b')).toEqual(['qwen3:8b'])
    expect(candidateModels('openai-compatible', 'my-model')).toEqual(['my-model'])
    expect(candidateModels('lmstudio')).toEqual([])
  })
})

describe('error classification', () => {
  it('quota / rate limit vs missing model vs everything else', () => {
    expect(isQuotaFailure(fail('Quota exceeded for metric generate_content_free_tier_requests', 'rate_limited'))).toBe(true)
    expect(isQuotaFailure(fail('You exceeded your current quota, please check your plan and billing details.'))).toBe(true)
    expect(isQuotaFailure(fail('Invalid API key', 'auth_failed'))).toBe(false)
    expect(isModelMissing(fail('models/gemini-2.5-pro is not found for API version v1beta'))).toBe(true)
    expect(isModelMissing(fail('The model `gpt-5` does not exist', 'provider_config'))).toBe(true)
    expect(isModelMissing(fail('The model does not exist', 'auth_failed'))).toBe(false)
  })
})

describe('testProviderChain', () => {
  it('founder case: a free-tier Gemini key, the panel sends the retired Pro id: quota on it, the default Flash passes and is the model to save', async () => {
    const test = vi.fn(async (p: ResolvedProvider) => (p.model === 'gemini-2.5-pro' ? fail('Quota exceeded for quota metric generate_content_free_tier_requests, limit: 0', 'rate_limited') : ok()))
    const r = await testProviderChain(base('google', 'gemini-2.5-pro'), { test })
    expect(r).toMatchObject({ ok: true, model: 'gemini-3.5-flash', tried: ['gemini-2.5-pro', 'gemini-3.5-flash'] })
    expect(r.quotaExceeded).toBeUndefined()
  })

  it('no model asked: the catalog default is tried first and nothing else when it works (one tiny call)', async () => {
    const seen: string[] = []
    const test = vi.fn(async (p: ResolvedProvider) => {
      seen.push(p.model)
      return ok()
    })
    const r = await testProviderChain(base('anthropic'), { test })
    expect(test).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['claude-sonnet-5-5'])
    expect(r.model).toBe('claude-sonnet-5-5')
  })

  it('a retired id is skipped, not reported as a bad key', async () => {
    const test = vi.fn(async (p: ResolvedProvider) => (p.model === 'claude-sonnet-4-5' ? fail('model: claude-sonnet-4-5 not found', 'provider_config') : ok()))
    const r = await testProviderChain(base('anthropic', 'claude-sonnet-4-5'), { test })
    expect(r.ok).toBe(true)
    expect(r.model).toBe('claude-sonnet-5-5')
  })

  it('every candidate over quota: ok (the key is valid and can be saved) with quotaExceeded + an honest warning, never "key didn\'t work"', async () => {
    const test = vi.fn(async () => fail('You exceeded your current quota, please check your plan and billing details.', 'rate_limited'))
    const r = await testProviderChain(base('openai'), { test })
    expect(r).toMatchObject({ ok: true, quotaExceeded: true })
    expect(r.warning).toMatch(/^Your key works, but its quota is used up/)
    expect(test.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it('a wrong key stops at once and is reported as such', async () => {
    const test = vi.fn(async () => fail('API key not valid. Please pass a valid API key.', 'auth_failed'))
    const r = await testProviderChain(base('google'), { test })
    expect(r).toMatchObject({ ok: false, errorCode: 'auth_failed' })
    expect(test).toHaveBeenCalledTimes(1)
  })

  it('unreachable / timeout stops at once; a custom endpoint is tested as typed with no fallback', async () => {
    const t1 = vi.fn(async () => fail('Timed out after 15s waiting for google', 'timeout'))
    expect((await testProviderChain(base('google'), { test: t1 })).ok).toBe(false)
    expect(t1).toHaveBeenCalledTimes(1)
    const t2 = vi.fn(async () => fail('model not found'))
    const r2 = await testProviderChain(base('openai-compatible', 'my-model'), { test: t2 })
    expect(r2.ok).toBe(false)
    expect(t2).toHaveBeenCalledTimes(1)
  })
})
