// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): the live model list a provider sends back for the model picker. One odd entry (a number for an id, an object where a list should be, null) must not blank the
// whole picker, and a broken list must say so in plain words. Fake fetch only: no provider, no key.
import { describe, expect, it } from 'vitest'
import type { ProviderKind, ResolvedProvider } from '../../src/contracts'
import { listModels } from '../../src/providers/list-models'
import { detectLocalProviders } from '../../src/providers/local-detect'

const P = (kind: ProviderKind, extra: Partial<ResolvedProvider> = {}): ResolvedProvider => ({ id: kind, kind, model: 'm', apiKey: 'sk-test-key-123456', ...extra })
const answer = (body: unknown, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const kinds: Array<{ kind: ProviderKind; good: unknown; wrap: (entries: unknown[]) => unknown; extra?: Partial<ResolvedProvider> }> = [
  { kind: 'openai', good: { id: 'gpt-5.4-mini' }, wrap: (data) => ({ data }) },
  { kind: 'openrouter', good: { id: 'acme/chat-1', name: 'Chat 1' }, wrap: (data) => ({ data }) },
  { kind: 'openai-compatible', good: { id: 'my-model' }, wrap: (data) => ({ data }), extra: { baseUrl: 'https://models.example.com/v1' } },
  { kind: 'lmstudio', good: { id: 'qwen3-8b' }, wrap: (data) => ({ data }), extra: { baseUrl: 'http://localhost:1234/v1' } },
  { kind: 'google', good: { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] }, wrap: (models) => ({ models }) },
  { kind: 'anthropic', good: { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', type: 'model' }, wrap: (data) => ({ data, has_more: false }) },
]

describe.each(kinds)('the model list of $kind', ({ kind, good, wrap, extra }) => {
  const odd: Array<[string, unknown]> = [
    ['a number for an id', { id: 12345 }],
    ['an object for an id', { id: { x: 1 } }],
    ['a null entry', null],
    ['a string entry', 'just-a-string'],
    ['an empty object', {}],
    ['an id with an array for the name', { id: 'weird', name: ['a'], display_name: ['a'], displayName: ['a'] }],
    ['a huge id', { id: 'x'.repeat(200_000) }],
    ['control characters in an id', { id: 'bad\u0000id\u001b[31m' }],
  ]
  it.each(odd)('%s does not blank the picker: the good model is still listed', async (_n, entry) => {
    const r = await listModels(P(kind, extra), { fetch: answer(wrap([entry, good])) as never })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    if (r.ok) {
      expect(r.models.some((m) => typeof m.id === 'string' && m.id.length > 0 && m.id.length < 1000)).toBe(true)
      for (const m of r.models) {
        expect(typeof m.id).toBe('string')
        expect(typeof m.name).toBe('string')
      }
    }
  })

  it.each([
    ['null', 'null'],
    ['a list instead of an object', '[]'],
    ['a number', '5'],
    ['the wrong member type', JSON.stringify({ data: 'nope', models: 'nope' })],
    ['the wrong member object', JSON.stringify({ data: { a: 1 }, models: { a: 1 } })],
    ['an HTML page', '<html><body>Welcome to our gateway</body></html>'],
    ['nothing at all', ''],
  ])('%s answers with a plain sentence or an empty list, never a stack or a dump', async (_n, body) => {
    const r = await listModels(P(kind, extra), { fetch: answer(body) as never })
    if (r.ok) {
      expect(Array.isArray(r.models)).toBe(true)
      return
    }
    expect(r.error.length).toBeGreaterThan(5)
    expect(r.error).not.toMatch(/Cannot read propert|is not iterable|is not a function|undefined|\bat \S+ \(|^\s*[\[{]/)
    expect(r.error).not.toContain('sk-test-key-123456')
  })
})

describe('the model list and the failure of the provider', () => {
  it('a bad key is said in the provider\'s words, scrubbed, with the auth code', async () => {
    const r = await listModels(P('openai'), { fetch: answer({ error: { message: 'Incorrect API key provided: sk-test-key-123456' } }, 401) as never })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.errorCode).toBe('auth_failed')
      expect(r.error).not.toContain('sk-test-key-123456')
    }
  })

  it('a server that never answers is ended by the time limit, not left to hang', async () => {
    const hang = (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason ?? new Error('aborted'))))
    const t = Date.now()
    const r = await listModels(P('openai'), { fetch: hang as never, timeoutMs: 80 })
    expect(Date.now() - t).toBeLessThan(2000)
    expect(r.ok).toBe(false)
  })

  it('Stop ends the list at once', async () => {
    const hang = (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason ?? new Error('aborted'))))
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 30)
    const t = Date.now()
    const r = await listModels(P('openai'), { fetch: hang as never, signal: ac.signal, timeoutMs: 30_000 })
    expect(Date.now() - t).toBeLessThan(2000)
    expect(r.ok).toBe(false)
  })

  it('a five-page list from Anthropic that keeps saying "more" stops after five pages', async () => {
    let calls = 0
    const f = async () => {
      calls++
      return new Response(JSON.stringify({ data: [{ id: `claude-${calls}`, type: 'model' }], has_more: true, last_id: `id-${calls}` }), { status: 200 })
    }
    const r = await listModels(P('anthropic'), { fetch: f as never })
    expect(calls).toBeLessThanOrEqual(5)
    expect(r.ok).toBe(true)
  })
})

describe('the local servers (Ollama, LM Studio) answer in odd ways', () => {
  const route = (ollama: () => Response | Promise<Response>, lmstudio: () => Response | Promise<Response> = () => new Response('{"data":[]}')) =>
    (async (url: string) => (String(url).includes(':11434') ? ollama() : lmstudio())) as unknown as typeof fetch
  const json = (b: unknown, status = 200) => new Response(typeof b === 'string' ? b : JSON.stringify(b), { status })

  it.each([
    ['a number for a name', { models: [{ name: 5 }, { name: 'llama3:8b' }] }],
    ['null entries', { models: [null, { name: 'llama3:8b' }] }],
    ['an object where the list should be', { models: { a: 1 } }],
    ['null', null],
    ['an array', []],
  ])('Ollama: %s never ends in a program error sentence', async (_n, body) => {
    const [ollama] = await detectLocalProviders({ fetch: route(() => json(body)) })
    if (!ollama!.reachable) {
      expect(ollama!.error ?? '').not.toMatch(/Cannot read propert|is not iterable|is not a function|undefined|Unexpected token|JSON/)
    } else {
      for (const m of ollama!.models) expect(typeof m.id).toBe('string')
    }
  })

  it('Ollama: the good model next to a broken entry is still found', async () => {
    const [ollama] = await detectLocalProviders({ fetch: route(() => json({ models: [null, { name: 5 }, { name: 'llama3:8b', size: 'big' }, 'x'] })) })
    expect(ollama!.reachable).toBe(true)
    expect(ollama!.models.map((m) => m.id)).toEqual(['llama3:8b'])
  })

  it('LM Studio: odd entries and an odd list are survived the same way', async () => {
    const both = await detectLocalProviders({ fetch: route(() => json({ models: [] }), () => json({ data: [null, { id: 5 }, { id: 'qwen3-8b' }, 'x'] })) })
    expect(both[1]!.reachable).toBe(true)
    expect(both[1]!.models.map((m) => m.id)).toEqual(['qwen3-8b'])
    const broken = await detectLocalProviders({ fetch: route(() => json({ models: [] }), () => json({ data: 'nope' })) })
    expect(broken[1]!.error ?? '').not.toMatch(/is not iterable|Cannot read/)
  })

  it('something else listens on the port and answers with a web page: the words say it is not an Ollama, not a JSON error', async () => {
    const [ollama] = await detectLocalProviders({ fetch: route(() => json('<!DOCTYPE html><html><body>Hello</body></html>')) })
    expect(ollama!.reachable).toBe(false)
    expect(ollama!.error).toBeDefined()
    expect(ollama!.error).not.toMatch(/Unexpected token|JSON|DOCTYPE|<html/i)
  })

  it('a server that answers 500 or never answers is "not reachable" in a plain sentence', async () => {
    const slow = route(() => new Promise<Response>(() => undefined))
    const t = Date.now()
    const [a] = await detectLocalProviders({ fetch: ((url: string, init?: RequestInit) => new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(init.signal!.reason)))) as never, timeoutMs: 60 })
    expect(Date.now() - t).toBeLessThan(2000)
    expect(a!.reachable).toBe(false)
    expect(a!.error).toMatch(/no response/)
    const [b] = await detectLocalProviders({ fetch: route(() => json('boom', 500)) })
    expect(b!.reachable).toBe(false)
    void slow
  })
})
