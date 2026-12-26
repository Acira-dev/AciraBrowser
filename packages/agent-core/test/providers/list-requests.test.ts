// SPDX-License-Identifier: AGPL-3.0-only
// R101 BE-2: the other two calls every hosted provider needs besides chat: the live model list and the key/address check. For every preset that
// offers a list endpoint the request is `GET {address}/models` with the key as Bearer and never in the URL; and a wrong key, a wrong address, a rate limit
// and a dead network each come back as one plain sentence that names the provider's problem and never contains the key.
import { describe, expect, it } from 'vitest'
import type { ResolvedProvider } from '../../src/contracts'
import { buildPresetRow, fetchLiveModelIds, resolvedFromParts } from '../../src/providers/preset-service'
import { PROVIDER_PRESETS, type ProviderPreset } from '../../src/providers/presets'
import { testConnection } from '../../src/providers/test-connection'

const KEY = 'test-key-9a8b7c6d5e4f'

/** Presets whose address is fixed text (no region / account placeholder) and whose key is one plain secret. */
const simple = (p: ProviderPreset): boolean => !p.local && p.liveModels && !!p.baseUrl && !/[{]/.test(p.baseUrl) && p.fields.length === 1 && p.fields[0]!.key === 'apiKey' && p.sdk !== 'gateway' && p.id !== 'minimax'

function providerFor(p: ProviderPreset): ResolvedProvider {
  const built = buildPresetRow({ preset: p.id, model: 'm1', fields: { apiKey: KEY } })
  if (!built.ok) throw new Error(`${p.id}: ${built.error}`)
  return resolvedFromParts('t', built.parts, built.parts.packedSecret)
}

describe('model list request', () => {
  const presets = PROVIDER_PRESETS.filter(simple)

  it('covers the new providers', () => {
    const ids = presets.map((p) => p.id)
    for (const id of ['perplexity', 'ollama-cloud', 'sambanova', 'poe', 'novita', 'mistral', 'groq', 'xai', 'deepseek', 'together', 'fireworks', 'cerebras']) expect(ids, id).toContain(id)
  })

  for (const p of presets) {
    it(`${p.id}: GET ${p.baseUrl}/models with the key as Bearer, not in the URL`, async () => {
      const calls: Array<{ url: string; method: string; auth: string | null }> = []
      const f: typeof fetch = async (input, init) => {
        calls.push({ url: String(input), method: init?.method ?? 'GET', auth: new Headers(init?.headers).get('authorization') })
        return new Response(JSON.stringify({ object: 'list', data: [{ id: 'm1' }, { id: 'm2' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const r = await fetchLiveModelIds(providerFor(p), { fetch: f })
      expect(r).toEqual({ ok: true, ids: [{ id: 'm1' }, { id: 'm2' }] })
      expect(calls).toHaveLength(1)
      expect(calls[0]!.method).toBe('GET')
      expect(calls[0]!.url).toBe(`${p.baseUrl!.replace(/\/+$/, '')}/models`)
      expect(calls[0]!.url).not.toContain(KEY)
      expect(calls[0]!.auth).toBe(`Bearer ${KEY}`)
    })
  }
})

describe('the key / address check says what is wrong in plain words', () => {
  const perplexity = providerFor(PROVIDER_PRESETS.find((p) => p.id === 'perplexity')!)
  const respond = (status: number, message: string): typeof fetch => async () => new Response(JSON.stringify({ error: { message, type: 'x' } }), { status, headers: { 'content-type': 'application/json' } })

  it('a wrong key', async () => {
    const r = await testConnection(perplexity, { fetch: respond(401, `Incorrect API key provided: ${KEY}`) })
    expect(r.ok).toBe(false)
    expect(r.errorCode).toBe('auth_failed')
    expect(r.error).not.toContain(KEY)
  })

  it('a wrong address (404) and a rate limit (429)', async () => {
    const notFound = await testConnection(perplexity, { fetch: respond(404, 'no such route') })
    expect(notFound.ok).toBe(false)
    expect(notFound.error!.length).toBeGreaterThan(10)
    const limited = await testConnection(perplexity, { fetch: respond(429, 'slow down') })
    expect(limited.ok).toBe(false)
    expect(limited.errorCode).toBe('rate_limited')
  })

  it('a dead network', async () => {
    const dead: typeof fetch = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    }
    const r = await testConnection(perplexity, { fetch: dead })
    expect(r.ok).toBe(false)
    expect(r.errorCode).toBe('connection_failed')
    expect(r.error).not.toContain(KEY)
  })

  it('a list that fails because of the key says so in the same words', async () => {
    const r = await fetchLiveModelIds(perplexity, { fetch: respond(401, `bad key ${KEY}`) })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).not.toContain(KEY)
      expect(r.code).toBe('auth_failed')
    }
  })
})
