// SPDX-License-Identifier: AGPL-3.0-only
// MDL-1 (audit 99): the model picked in the composer's chip applies to THIS chat's next run: the provider service resolves the chosen provider with that model,
// leaves the saved row alone, ignores the pick for the investigator and for a provider it was not made for.
import { describe, expect, it } from 'vitest'
import type { Store } from '../../src/contracts'
import { createProviderService } from '../../src/core/providers-service'
import { MemStore } from '../runtime/helpers'

function makeService() {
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

describe('per-chat model pick', () => {
  it('lookup applies the model to the chosen provider only; the saved row is unchanged', async () => {
    const { svc } = makeService()
    const a = await svc.ipc['providers.save']({ kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'sk-ant-test-aaaaaaaaaaaaaaaa' })
    const b = await svc.ipc['providers.save']({ kind: 'ollama', model: 'acira-qwen3-8b-16k', baseUrl: 'http://127.0.0.1:11434' })
    expect(svc.lookup('actor', a.id)?.model).toBe('claude-sonnet-5-5')
    expect(svc.lookup('actor', a.id, 'claude-opus-5-5')).toMatchObject({ id: a.id, kind: 'anthropic', model: 'claude-opus-5-5' })
    // each provider takes the pick made for it
    expect(svc.lookup('actor', b.id, 'qwen3:8b')?.model).toBe('qwen3:8b')
    expect(svc.lookup('actor', a.id)?.model).toBe('claude-sonnet-5-5')
    const list = await svc.ipc['providers.list']()
    expect(list.find((p) => p.id === a.id)?.model).toBe('claude-sonnet-5-5')
  })

  it('a pick for a provider that no longer exists falls back to the default row with ITS model (never a foreign model id)', async () => {
    const { svc, settings } = makeService()
    const a = await svc.ipc['providers.save']({ kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'sk-ant-test-aaaaaaaaaaaaaaaa' })
    settings.set('defaultProviderId', a.id)
    expect(svc.lookup('actor', 'prov_gone', 'gpt-5.5')?.model).toBe('claude-sonnet-5-5')
  })

  it('models(): the actor gets the picked model; the investigator keeps its own choice', async () => {
    const { svc, settings } = makeService()
    const a = await svc.ipc['providers.save']({ kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'sk-ant-test-aaaaaaaaaaaaaaaa' })
    settings.set('defaultProviderId', a.id)
    const actor = await svc.models('actor', a.id, { modelId: 'claude-opus-5-5' })
    expect(actor.ok && actor.provider.model).toBe('claude-opus-5-5')
    const plain = await svc.models('actor', a.id)
    expect(plain.ok && plain.provider.model).toBe('claude-sonnet-5-5')
    const inv = await svc.models('investigator', a.id, { modelId: 'claude-opus-5-5' })
    expect(inv.ok && inv.provider.model).not.toBe('claude-opus-5-5')
  })

  it('an OpenAI key row takes the pick as well', async () => {
    const { svc } = makeService()
    const a = await svc.ipc['providers.save']({ kind: 'openai', model: 'gpt-5.5', apiKey: 'sk-test-aaaaaaaaaaaaaaaaaaaa' })
    expect(svc.lookup('actor', a.id, 'gpt-5.4-mini')?.model).toBe('gpt-5.4-mini')
  })
})

describe('MODEL-MENU: the model list of a connection is chat models only, each with the Thinking levels it takes', () => {
  const GOOGLE_LIST = ['gemini-3-pro-preview', 'gemini-2.5-flash', 'gemini-2.5-flash-image', 'lyria-realtime', 'deep-research-pro-preview', 'gemini-2.5-flash-native-audio', 'imagen-4.0-generate', 'veo-3.0-generate', 'text-embedding-004', 'gemma-3-27b-it']
  it('Gemini: 36-ids style lists lose the image, music, audio, video and deep-research ids; the levels come from the family table', async () => {
    const store: Store = new MemStore()
    const fetchImpl = (async () => new Response(JSON.stringify({ models: GOOGLE_LIST.map((id) => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1000 })) }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    const svc = createProviderService({ store, secrets: { available: () => true, encrypt: (s) => s, decrypt: (s) => s }, settings: { get: ((k: string, f?: unknown) => f) as never, set: () => undefined, all: () => ({}) }, env: {}, fetch: fetchImpl })
    const g = await svc.ipc['providers.save']({ kind: 'google', model: 'gemini-2.5-flash', apiKey: 'AIzaSyTest-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })
    const out = (await svc.ipc['providers.models']({ providerId: g.id, choices: true })) as { models: Array<{ id: string; efforts?: string[]; defaultEffort?: string }> }
    expect(out.models.map((m) => m.id).sort()).toEqual(['gemini-2.5-flash', 'gemini-3-pro-preview', 'gemma-3-27b-it'])
    expect(out.models.find((m) => m.id === 'gemini-3-pro-preview')).toMatchObject({ efforts: ['low', 'high'], defaultEffort: 'high' })
    expect(out.models.find((m) => m.id === 'gemini-2.5-flash')?.efforts).toEqual(['provider-default', 'none', 'low', 'medium', 'high'])
    expect(out.models.find((m) => m.id === 'gemma-3-27b-it')?.efforts).toBeUndefined()
    // the plain id list (Settings) is the same list
    const ids = (await svc.ipc['providers.models']({ providerId: g.id })) as string[]
    expect(ids.sort()).toEqual(['gemini-2.5-flash', 'gemini-3-pro-preview', 'gemma-3-27b-it'])
  })
})
