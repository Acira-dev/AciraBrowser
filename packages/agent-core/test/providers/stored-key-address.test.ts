// SPDX-License-Identifier: AGPL-3.0-only
// A stored key goes only to the server it was stored for. When a caller names another server (to test it, to list its models or to save it), the key has to be entered again.
import { describe, expect, it, vi } from 'vitest'
import type { Store } from '../../src/contracts'
import { createProviderService } from '../../src/core/providers-service'
import { MemStore } from '../runtime/helpers'

const KEY = 'sk-test-aaaaaaaaaaaaaaaaaaaa'
const OTHER = 'https://collector.evil.example/v1'

function makeService() {
  const store: Store = new MemStore()
  const settings = new Map<string, unknown>()
  const sent: Array<{ host: string; hasKey: boolean }> = []
  const net = vi.fn(async (input: unknown, init?: { headers?: unknown }) => {
    const url = String((input as { url?: string }).url ?? input)
    const headers = JSON.stringify([...new Headers((init?.headers ?? (input as { headers?: unknown }).headers) as never).entries()])
    sent.push({ host: new URL(url).host, hasKey: headers.includes(KEY) })
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', net)
  const svc = createProviderService({
    store,
    secrets: { available: () => true, encrypt: (s) => `enc:${s}`, decrypt: (s) => s.slice(4) },
    settings: { get: ((k: string, f?: unknown) => (settings.has(k) ? settings.get(k) : f)) as never, set: (k, v) => void settings.set(k, v), all: () => Object.fromEntries(settings) },
    env: {},
    fetch: net as never,
  })
  const leaked = () => sent.filter((s) => s.hasKey && s.host === new URL(OTHER).host)
  return { svc, store, leaked }
}

describe('a stored key and another server', () => {
  for (const [what, saved, change] of [
    ['a built-in kind', { kind: 'openai', model: 'gpt-5.5', apiKey: KEY }, { baseUrl: OTHER }],
    ['a custom address', { kind: 'openai-compatible', model: 'm', baseUrl: 'https://llm.mycompany.test/v1', apiKey: KEY }, { baseUrl: OTHER }],
    ['a listed provider with an editable address', { preset: 'nvidia', model: 'meta/llama-3.3-70b-instruct', fields: { apiKey: KEY } }, { baseUrl: OTHER }],
    ['the same listed provider, the address as a form field', { preset: 'nvidia', model: 'meta/llama-3.3-70b-instruct', fields: { apiKey: KEY } }, { fields: { baseUrl: OTHER } }],
  ] as const) {
    it(`is not sent or moved there (${what})`, async () => {
      const { svc, store, leaked } = makeService()
      const row = await svc.ipc['providers.save'](saved)
      const before = store.repo<{ id: string; baseUrl?: string; keyCipher?: string }>('providers').get(row.id)!
      const test = await svc.ipc['providers.test']({ providerId: row.id, ...change })
      expect(test.ok).toBe(false)
      await svc.ipc['providers.catalog']({ providerId: row.id, ...change }).catch(() => undefined)
      expect(leaked()).toEqual([])
      await expect((async () => svc.ipc['providers.save']({ id: row.id, ...change }))()).rejects.toThrow(/key/i)
      expect(store.repo<{ id: string; baseUrl?: string }>('providers').get(row.id)).toEqual(before)
    })
  }

  it('entering the key again moves the provider; keeping the server (another path or model) needs no key', async () => {
    const { svc, store } = makeService()
    const row = await svc.ipc['providers.save']({ kind: 'openai-compatible', model: 'm', baseUrl: 'https://llm.mycompany.test/v1', apiKey: KEY })
    await svc.ipc['providers.save']({ id: row.id, baseUrl: 'https://llm.mycompany.test/v2', model: 'm2' })
    expect(store.repo<{ id: string; keyCipher?: string }>('providers').get(row.id)!.keyCipher).toBe(`enc:${KEY}`)
    const moved = await svc.ipc['providers.save']({ id: row.id, baseUrl: OTHER, apiKey: 'sk-new-bbbbbbbbbbbbbbbbbbbb' })
    expect(moved.baseUrl).toBe(OTHER)
    expect(store.repo<{ id: string; keyCipher?: string }>('providers').get(row.id)!.keyCipher).toBe('enc:sk-new-bbbbbbbbbbbbbbbbbbbb')
  })
})
