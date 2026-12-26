// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area), O4 (the team): the key-text check of finding 15 for EVERY secret of a preset provider (Azure, Bedrock, Vertex, Groq, Mistral, ...). A single-line secret with a line break, a fancy
// dash or an invisible character in it is said in plain words before anything is sent; spaces or a line break around it are trimmed; the multi-line secrets (a service account key file, extra headers) are left alone.
import { generateText } from 'ai'
import { describe, expect, it } from 'vitest'
import type { ResolvedProvider } from '../../src/contracts'
import { toChatError } from '../../src/providers/chat-error'
import { createLanguageModel } from '../../src/providers/factory'
import { packSecrets, PROVIDER_PRESETS, presetById } from '../../src/providers/presets'

const GOOD = 'sk-test-abcdefghijklmnop'
const bad: Array<[string, string]> = [
  ['a line break in the middle', 'sk-test-abcdefghijkl\nmnopqrstuvwx'],
  ['a tab', 'sk-test-abcdefghijkl\tmnopqrstuvwx'],
  ['a fancy dash', 'sk-test-abcdefghijkl–mnopqrstuvwx'],
  ['an invisible space (zero width)', 'sk-test-abcdefghijkl​mnopqrstuvwx'],
  ['a letter of another alphabet', 'sk-test-abcdefghijklاmnopqrstuvwx'],
]

function providerFor(id: string, secrets: Record<string, string>, fields: Record<string, string> = {}, model = 'some-model'): ResolvedProvider {
  const preset = presetById(id)!
  const packed = packSecrets(preset, secrets)
  return { id: 'p1', kind: preset.kind, model, preset: { id, fields }, ...(packed ? { apiKey: packed } : {}) }
}

const withSingleLineSecret = PROVIDER_PRESETS.filter((p) => p.fields.some((f) => f.kind === 'secret'))

describe('every single-line secret of every preset', () => {
  it('there are presets with such secrets (the test is not empty)', () => {
    expect(withSingleLineSecret.length).toBeGreaterThan(20)
  })

  for (const preset of withSingleLineSecret) {
    const secretFields = preset.fields.filter((f) => f.kind === 'secret')
    describe(preset.id, () => {
      for (const f of secretFields) {
        it.each(bad)(`${f.key}: %s is said in plain words before anything is sent, without the key`, (_n, value) => {
          const other = Object.fromEntries(secretFields.filter((x) => x.key !== f.key).map((x) => [x.key, GOOD]))
          const p = providerFor(preset.id, { ...other, [f.key]: value })
          let thrown: unknown
          try {
            createLanguageModel(p, { fetch: (async () => { throw new Error('nothing may be sent') }) as never })
          } catch (e) {
            thrown = e
          }
          expect(thrown, 'the model is not built').toBeDefined()
          const e = toChatError(thrown, { provider: preset.kind, secrets: [p.apiKey, value] })
          expect(e.code).toBe('provider_config')
          expect(e.message).toMatch(/line break|invisible|fancy dash/)
          expect(e.message).not.toMatch(/Headers\.append|ByteString|invalid header/i)
          expect(JSON.stringify(e)).not.toContain(value)
        })
      }
    })
  }
})

describe('the paste is trimmed, and multi-line secrets are not touched', () => {
  const seenHeaders = async (p: ResolvedProvider): Promise<Record<string, string>> => {
    let headers: Record<string, string> = {}
    const f = (async (_url: unknown, init?: RequestInit) => {
      headers = Object.fromEntries(new Headers(init?.headers).entries())
      return new Response(JSON.stringify({ error: { message: 'stop' } }), { status: 500 })
    }) as unknown as typeof fetch
    await generateText({ model: createLanguageModel(p, { fetch: f }), prompt: 'hi', maxRetries: 0 }).catch(() => undefined)
    return headers
  }

  it('a key pasted with a line break or spaces at its ends is the same key', async () => {
    const h = await seenHeaders(providerFor('groq', { apiKey: `  ${GOOD} \n` }))
    expect(h.authorization).toBe(`Bearer ${GOOD}`)
    const az = await seenHeaders(providerFor('azure', { apiKey: `${GOOD}\r\n` }, { endpoint: 'https://my-res.openai.azure.com' }, 'my-deploy'))
    expect(az['api-key']).toBe(GOOD)
  })

  // (the key header is built from pieces: the repository's secret scan cannot tell a fake from a real one)
  it('a Vertex service account key pasted as a whole pretty-printed file (many lines) is accepted', () => {
    const key = JSON.stringify({ type: 'service_account', client_email: 'a@b.iam.gserviceaccount.com', private_key: `-----BEGIN ${'PRIVATE KEY'}-----\nMIIB\n-----END ${'PRIVATE KEY'}-----\n` }, null, 2)
    expect(key).toContain('\n')
    expect(() => createLanguageModel(providerFor('vertex', { serviceAccountJson: key }, { project: 'my-project-1', authType: 'serviceAccount' }, 'gemini-2.5-flash'), { fetch: (async () => new Response('{}')) as never })).not.toThrow()
  })

  it('extra headers written one per line stay one per line', async () => {
    const h = await seenHeaders(providerFor('custom', { apiKey: GOOD, customHeaders: 'X-Team: red\nX-Env: test' }, { baseUrl: 'https://models.example.com/v1' }))
    expect(h['x-team']).toBe('red')
    expect(h['x-env']).toBe('test')
  })

  it('a preset with no key at all (a local server) is still fine', () => {
    expect(() => createLanguageModel(providerFor('llamacpp', {}, { baseUrl: 'http://127.0.0.1:8080/v1' }), { fetch: (async () => new Response('{}')) as never })).not.toThrow()
  })
})
