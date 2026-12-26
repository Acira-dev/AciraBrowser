// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): what the person pastes into AI settings. A key with a line break, a fancy dash or an invisible character in it (copied from a web page or a wrapped line) used to reach the network layer
// and come back as "Headers.append: ... is an invalid header value" or as the generic problem sentence; a model name with a space or a line break at its end went to the provider as typed. Fake fetch: nothing leaves.
import { generateText } from 'ai'
import { describe, expect, it } from 'vitest'
import type { ProviderKind, ResolvedProvider } from '../../src/contracts'
import { toChatError } from '../../src/providers/chat-error'
import { createLanguageModel } from '../../src/providers/factory'

const P = (kind: ProviderKind, extra: Partial<ResolvedProvider> = {}): ResolvedProvider => ({ id: kind, kind, model: 'some-model', apiKey: 'sk-test-abcdefghijklmnop', ...extra })

function recording() {
  const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = []
  const fetch = (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: String(init?.body ?? '') })
    return new Response(JSON.stringify({ error: { message: 'stop here' } }), { status: 500 })
  }) as unknown as typeof globalThis.fetch
  return { fetch, seen }
}

const badKeys: Array<[string, string]> = [
  ['a line break in the middle', 'sk-test-abcdefghijkl\nsk-test-mnopqrstuvwx'],
  ['a tab', 'sk-test-abcdefghijkl\tmnopqrstuvwx'],
  ['a fancy dash', 'sk-test-abcdefghijkl–mnopqrstuvwx'],
  ['an invisible space (zero width)', 'sk-test-abcdefghijkl​mnopqrstuvwx'],
  ['a non-breaking space', 'sk-test-abcdefghijkl mnopqrstuvwx'],
  ['a letter of another alphabet', 'sk-test-abcdefghijklاmnopqrstuvwx'],
  ['an emoji', 'sk-test-abcdefghijkl😀mnopqrstuvwx'],
]
const keyed: ProviderKind[] = ['openai', 'anthropic', 'google', 'openrouter', 'openai-compatible', 'acira']

describe.each(keyed)('%s: a key that cannot be sent', (kind) => {
  it.each(badKeys)('%s is said in plain words, before anything is sent, and the key is not repeated', (_n, key) => {
    const { fetch, seen } = recording()
    const p = P(kind, { apiKey: key, ...(kind === 'openai-compatible' || kind === 'acira' ? { baseUrl: 'https://models.example.com/v1' } : {}) })
    let thrown: unknown
    try {
      createLanguageModel(p, { fetch, stallGuard: false })
    } catch (e) {
      thrown = e
    }
    expect(thrown, 'the model is not even built').toBeDefined()
    const e = toChatError(thrown, { provider: kind, secrets: [key] })
    expect(e.code).toBe('provider_config')
    expect(e.message).toMatch(/key/i)
    expect(e.message).not.toMatch(/Headers\.append|ByteString|header/i)
    expect(JSON.stringify(e)).not.toContain(key)
    expect(seen).toHaveLength(0)
  })

  it('a key with spaces or a line break only at its ends is the same key (the paste is trimmed)', async () => {
    const { fetch, seen } = recording()
    const p = P(kind, { apiKey: '  sk-test-abcdefghijklmnop \n', ...(kind === 'openai-compatible' || kind === 'acira' ? { baseUrl: 'https://models.example.com/v1' } : {}) })
    const model = createLanguageModel(p, { fetch, stallGuard: false })
    await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => undefined)
    expect(seen.length).toBeGreaterThan(0)
    const auth = seen[0]!.headers.authorization ?? seen[0]!.headers['x-api-key'] ?? seen[0]!.headers['x-goog-api-key']
    expect(auth).toBeDefined()
    expect(auth).not.toMatch(/\s$/)
  })
})

describe('local servers take an optional key; a bad one is said the same way', () => {
  it.each(['ollama', 'lmstudio'] as const)('%s with a line break in the key', (kind) => {
    expect(() => createLanguageModel(P(kind, { apiKey: 'abc\ndef' }), { fetch: recording().fetch, stallGuard: false })).toThrow(/key/i)
  })
  it('no key at all is fine for a local server', () => {
    expect(() => createLanguageModel(P('ollama', { apiKey: undefined }), { fetch: recording().fetch, stallGuard: false })).not.toThrow()
  })
})

describe('the model name the person typed', () => {
  it.each(['openai', 'anthropic', 'google', 'openrouter'] as const)('%s: spaces and line breaks around the model name are not sent to the provider', async (kind) => {
    const { fetch, seen } = recording()
    const model = createLanguageModel(P(kind, { model: '  some-model \n' }), { fetch, stallGuard: false })
    expect((model as unknown as { modelId: string }).modelId).toBe('some-model')
    await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => undefined)
    const sent = seen[0]
    expect(sent).toBeDefined()
    expect(`${sent!.url} ${sent!.body}`).not.toMatch(/some-model[ \n%]|[ \n]some-model/)
    expect(`${sent!.url} ${sent!.body}`).toMatch(/some-model/)
  })

  it('an empty or white-space model name is refused before anything is sent, in words about the model', () => {
    for (const model of ['', '   ', '\n']) {
      let thrown: unknown
      try {
        createLanguageModel(P('openai', { model }), { fetch: recording().fetch, stallGuard: false })
      } catch (e) {
        thrown = e
      }
      expect(thrown).toBeDefined()
      const e = toChatError(thrown, { provider: 'openai' })
      expect(e.code).toBe('provider_config')
      expect(e.message).toMatch(/model/i)
    }
  })
})
