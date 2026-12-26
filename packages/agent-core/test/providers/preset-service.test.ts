// SPDX-License-Identifier: AGPL-3.0-only
// I6: the provider service with preset providers, end to end over a stub network: saving (secrets split, encrypted, never echoed), the model
// picker's data (live list + catalogue, tool gating), Test (honest verdicts), the agent's model resolution (a no-tools model is refused),
// prices (known = used, unknown = unknown) and the local-server auto-probe.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedProvider, Store } from '../../src/contracts'
import { createProviderService } from '../../src/core/providers-service'
import { ModelCatalog, parseModelsDev } from '../../src/providers/catalog'
import { detectLocalPresets } from '../../src/providers/local-probes'
import { contextWindowFor, forgetModelFacts, supportsImagesFor } from '../../src/providers/models'
import { buildPresetRow, coreModelList, presetModelList, testPresetProvider } from '../../src/providers/preset-service'
import { pricingForRun } from '../../src/providers/pricing'
import { MemStore } from '../runtime/helpers'

const RAW = {
  groq: {
    name: 'Groq',
    models: {
      'openai/gpt-oss-120b': { id: 'openai/gpt-oss-120b', name: 'GPT OSS 120B', tool_call: true, reasoning: true, modalities: { input: ['text'], output: ['text'] }, limit: { context: 131072 }, cost: { input: 0.15, output: 0.6 }, release_date: '2025-08-05' },
      'qwen/qwen3.8-27b': { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B', tool_call: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 131072 }, cost: { input: 0.8, output: 4 }, release_date: '2026-03-01' },
      'meta-llama/llama-prompt-guard-2-22m': { id: 'meta-llama/llama-prompt-guard-2-22m', name: 'Prompt Guard 2', tool_call: false, modalities: { input: ['text'], output: ['text'] }, limit: { context: 512 }, cost: { input: 0.03, output: 0.03 } },
    },
  },
  azure: {
    name: 'Azure',
    models: { 'gpt-5-mini': { id: 'gpt-5-mini', name: 'GPT-5 Mini', tool_call: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 400000 }, cost: { input: 0.25, output: 2 } } },
  },
  nvidia: {
    name: 'Nvidia',
    models: { 'nvidia/free-model': { id: 'nvidia/free-model', name: 'Free', tool_call: true, modalities: { input: ['text'], output: ['text'] }, limit: { context: 65536 }, cost: { input: 0, output: 0 } } },
  },
  openai: { name: 'OpenAI', models: { 'gpt-4.1': { id: 'gpt-4.1', name: 'GPT-4.1', tool_call: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1047576 }, cost: { input: 2, output: 8 } } } },
}
const catalog = () => new ModelCatalog({ initial: parseModelsDev(RAW, undefined, Date.now()) })

const GROQ_LIVE = { object: 'list', data: [{ id: 'openai/gpt-oss-120b' }, { id: 'meta-llama/llama-prompt-guard-2-22m' }, { id: 'brand-new-model' }, { id: 'whisper-large-v3-turbo' }] }
const completion = (text = 'ok') => ({ id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Call { url: string; method: string; auth?: string; body: string }
function network(routes: Array<[RegExp, (call: Call) => Response]>) {
  const calls: Call[] = []
  const f: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    const h = new Headers(init?.headers)
    const call: Call = { url, method: init?.method ?? 'GET', auth: h.get('authorization') ?? undefined, body: typeof init?.body === 'string' ? init.body : '' }
    calls.push(call)
    for (const [re, fn] of routes) if (re.test(url)) return fn(call)
    return json({ error: { message: `no route for ${url}` } }, 404)
  }
  return { calls, f }
}

function makeService(f: typeof fetch, extra: { encrypt?: boolean } = {}) {
  const store: Store = new MemStore()
  const settings = new Map<string, unknown>()
  const svc = createProviderService({
    store,
    secrets: extra.encrypt === false ? { available: () => false, encrypt: () => '', decrypt: () => '' } : { available: () => true, encrypt: (s) => `enc:${Buffer.from(s).toString('base64')}`, decrypt: (s) => Buffer.from(s.slice(4), 'base64').toString() },
    settings: { get: ((k: string, d?: unknown) => (settings.has(k) ? settings.get(k) : d)) as never, set: (k, v) => void settings.set(k, v), all: () => Object.fromEntries(settings) },
    env: {},
    catalog: catalog(),
    fetch: f,
  })
  return { svc, store, settings }
}

afterEach(() => forgetModelFacts())

describe('buildPresetRow', () => {
  it('splits the form: plain fields stay in the row, secrets are packed for encryption', () => {
    const r = buildPresetRow({ preset: 'bedrock', model: 'amazon.nova-pro-v1:0', fields: { region: 'us-east-1', authType: 'accessKey', accessKeyId: 'AKIAEXAMPLE0000000', secretAccessKey: 'shh-secret-value' } })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.parts.presetFields).toEqual({ region: 'us-east-1', authType: 'accessKey' })
    expect(JSON.parse(r.parts.packedSecret!)).toEqual({ accessKeyId: 'AKIAEXAMPLE0000000', secretAccessKey: 'shh-secret-value' })
    expect(r.parts.kind).toBe('openai-compatible')
    expect(r.parts.baseUrl).toBeUndefined()
    expect(JSON.stringify(r.parts.presetFields)).not.toContain('shh-secret-value')
  })

  it('a hosted vendor gets its address; a local server is the lmstudio bucket', () => {
    const g = buildPresetRow({ preset: 'groq', fields: { apiKey: 'gsk_abcdefgh1234' } })
    expect(g.ok && g.parts.baseUrl).toBe('https://api.groq.com/openai/v1')
    expect(g.ok && g.parts.keyLast4).toBe('1234')
    const l = buildPresetRow({ preset: 'llamacpp', fields: { baseUrl: 'http://127.0.0.1:8080/v1' } })
    expect(l.ok && l.parts.kind).toBe('lmstudio')
    expect(l.ok && l.parts.packedSecret).toBeUndefined()
  })

  it('editing: an empty secret keeps the saved one, a new one replaces it, a switched sign-in type drops what no longer applies', () => {
    const saved = { presetFields: { region: 'us-east-1', authType: 'accessKey' }, secret: JSON.stringify({ accessKeyId: 'AKIAOLD0000000000', secretAccessKey: 'old-secret', sessionToken: 'old-token' }) }
    const keep = buildPresetRow({ preset: 'bedrock', fields: { region: 'eu-west-1' } }, saved)
    expect(keep.ok && JSON.parse(keep.parts.packedSecret!)).toEqual({ accessKeyId: 'AKIAOLD0000000000', secretAccessKey: 'old-secret', sessionToken: 'old-token' })
    expect(keep.ok && keep.parts.presetFields.region).toBe('eu-west-1')
    const replace = buildPresetRow({ preset: 'bedrock', fields: { secretAccessKey: 'new-secret' } }, saved)
    expect(replace.ok && JSON.parse(replace.parts.packedSecret!)).toEqual({ accessKeyId: 'AKIAOLD0000000000', secretAccessKey: 'new-secret', sessionToken: 'old-token' })
    const switched = buildPresetRow({ preset: 'bedrock', fields: { authType: 'apiKey' } }, saved)
    expect(switched.ok).toBe(false) // the Bedrock API key is required now and was not entered
    if (!switched.ok) expect(switched.error).toBe('Bedrock API key is required.')
    const switchedOk = buildPresetRow({ preset: 'bedrock', fields: { authType: 'apiKey', apiKey: 'ABSK-new-api-key-0000' } }, saved)
    expect(switchedOk.ok && switchedOk.parts.packedSecret).toBe(JSON.stringify({ apiKey: 'ABSK-new-api-key-0000' })) // Bedrock holds several secrets, so it is packed as JSON
    expect(switchedOk.ok && switchedOk.parts.packedSecret).not.toContain('old-secret')
  })

  it('says what is wrong in plain words', () => {
    expect(buildPresetRow({ preset: 'nope' })).toEqual({ ok: false, error: 'Choose one of the listed providers.' })
    expect(buildPresetRow({ preset: 'azure', fields: { apiKey: 'k' } })).toEqual({ ok: false, error: 'Endpoint is required.' })
    expect(buildPresetRow({ preset: 'cloudflare-workers', fields: { apiKey: 'tok', accountId: 'a/b' } }).ok).toBe(false)
  })
})

describe('the model list a person picks from', () => {
  const groq = (apiKey = 'gsk_test_key_1234'): ResolvedProvider => ({ id: 'x', kind: 'openai-compatible', model: '', baseUrl: 'https://api.groq.com/openai/v1', apiKey, preset: { id: 'groq', fields: {} } })

  it('joins the key\'s live list with the catalogue: facts for known models, tool-less ones flagged, junk filtered, default chosen', async () => {
    const net = network([[/groq\.com\/openai\/v1\/models$/, () => json(GROQ_LIVE)]])
    const list = await presetModelList(groq(), catalog(), { fetch: net.f })
    expect(list.ok).toBe(true)
    expect(list.source).toBe('live')
    expect(net.calls[0]).toMatchObject({ url: 'https://api.groq.com/openai/v1/models', auth: 'Bearer gsk_test_key_1234' })
    const by = Object.fromEntries(list.models.map((m) => [m.id, m]))
    expect(by['openai/gpt-oss-120b']).toMatchObject({ tools: 'yes', agentUsable: true, contextWindow: 131072, inPerM: 0.15, outPerM: 0.6, known: true, vision: false, recommended: true })
    expect(by['meta-llama/llama-prompt-guard-2-22m']).toMatchObject({ tools: 'no', agentUsable: false })
    expect(by['brand-new-model']).toMatchObject({ tools: 'unknown', agentUsable: true, known: false })
    expect(by['whisper-large-v3-turbo']).toBeUndefined() // an audio model is not a chat model
    expect(list.defaultModel).toBe('openai/gpt-oss-120b')
    // agent-usable first, chat-only last
    expect(list.models.at(-1)!.id).toBe('meta-llama/llama-prompt-guard-2-22m')
  })

  it('falls back to the catalogue alone when the vendor has no list or the call fails, and says where the data came from', async () => {
    const net = network([[/models$/, () => json({ error: { message: 'Invalid API Key' } }, 401)]])
    const list = await presetModelList(groq(), catalog(), { fetch: net.f })
    expect(list.ok).toBe(true)
    expect(list.source).toBe('catalog')
    expect(list.models.map((m) => m.id)).toContain('openai/gpt-oss-120b')
    const noKey = await presetModelList(groq(''), catalog(), { fetch: net.f })
    expect(noKey.source).toBe('catalog')
    expect(net.calls).toHaveLength(1) // no key: no live call
  })

  it('accepts a bare array (Together) and never lists models for a provider without a list endpoint', async () => {
    const together: ResolvedProvider = { id: 't', kind: 'openai-compatible', model: '', baseUrl: 'https://api.together.xyz/v1', apiKey: 'k'.repeat(20), preset: { id: 'together', fields: {} } }
    const net = network([[/together\.xyz\/v1\/models$/, () => json([{ id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' }, { id: 'togethercomputer/m2-bert-80M-8k-retrieval' }])]])
    const list = await presetModelList(together, catalog(), { fetch: net.f })
    expect(list.source).toBe('live')
    expect(list.models.map((m) => m.id)).toEqual(['meta-llama/Llama-3.3-70B-Instruct-Turbo']) // the embedding model is filtered
    const net2 = network([])
    const azure: ResolvedProvider = { id: 'a', kind: 'openai-compatible', model: 'my-deploy', apiKey: 'k', preset: { id: 'azure', fields: { endpoint: 'https://r.openai.azure.com' } } }
    const al = await presetModelList(azure, catalog(), { fetch: net2.f })
    expect(al.source).toBe('catalog')
    expect(net2.calls).toHaveLength(0) // Azure lists deployments, not models: nothing to call
  })

  it('a local server has no catalogue: its own list is the answer', async () => {
    const llama: ResolvedProvider = { id: 'l', kind: 'lmstudio', model: '', baseUrl: 'http://127.0.0.1:8080/v1', preset: { id: 'llamacpp', fields: {} } }
    const net = network([[/8080\/v1\/models$/, () => json({ data: [{ id: 'qwen3-8b-q4_k_m.gguf' }] })]])
    const list = await presetModelList(llama, catalog(), { fetch: net.f })
    expect(list.models.map((m) => m.id)).toEqual(['qwen3-8b-q4_k_m.gguf'])
    expect(net.calls[0]!.auth).toBeUndefined()
  })

  it('the four core cloud kinds get the same entries: live list enriched with the catalogue, else the catalogue', async () => {
    const listed = async () => ({ ok: true as const, models: [{ id: 'gpt-4.1', name: 'gpt-4.1' }, { id: 'gpt-5.9-new', name: 'gpt-5.9-new' }] })
    const r = await coreModelList({ id: 'o', kind: 'openai', model: '', apiKey: 'sk-test' }, catalog(), listed)
    expect(r.source).toBe('live')
    expect(r.models.find((m) => m.id === 'gpt-4.1')).toMatchObject({ contextWindow: 1047576, vision: true, inPerM: 2, outPerM: 8, tools: 'yes' })
    expect(r.models.find((m) => m.id === 'gpt-5.9-new')).toMatchObject({ known: false, tools: 'unknown' })
    const none = await coreModelList({ id: 'o', kind: 'openai', model: '' }, catalog(), listed)
    expect(none.source).toBe('catalog')
    expect(none.models.map((m) => m.id)).toEqual(['gpt-4.1'])
  })
})

describe('Test: honest verdicts', () => {
  const groq = (model = ''): ResolvedProvider => ({ id: 'x', kind: 'openai-compatible', model, baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'gsk_test_key_1234', preset: { id: 'groq', fields: {} } })

  it('with no model chosen the catalogue picks one (preferred, tool-capable) and reports what passed, the key\'s models and the facts', async () => {
    const net = network([
      [/\/models$/, () => json(GROQ_LIVE)],
      [/chat\/completions$/, () => json(completion())],
    ])
    const r = await testPresetProvider(groq(), catalog(), { fetch: net.f })
    expect(r).toMatchObject({ ok: true, model: 'openai/gpt-oss-120b', toolSupport: 'yes', contextWindow: 131072, vision: false })
    expect(r.models).toContain('openai/gpt-oss-120b')
    const chat = net.calls.find((c) => /chat\/completions/.test(c.url))!
    expect(chat.auth).toBe('Bearer gsk_test_key_1234')
    expect(JSON.parse(chat.body).model).toBe('openai/gpt-oss-120b')
  })

  it('a model the catalogue says cannot call tools is refused BEFORE any generation call: it could not drive the browser', async () => {
    const net = network([[/\/models$/, () => json(GROQ_LIVE)], [/chat\/completions$/, () => json(completion())]])
    const r = await testPresetProvider(groq('meta-llama/llama-prompt-guard-2-22m'), catalog(), { fetch: net.f })
    expect(r).toMatchObject({ ok: false, code: 'no_tools', toolSupport: 'no' })
    expect(r.error).toContain('cannot call tools')
    expect(net.calls.some((c) => /chat\/completions/.test(c.url))).toBe(false)
  })

  it('a wrong key says so (from the model list), a quota answer is "key works, quota used up", an unknown model is skipped', async () => {
    const bad = network([[/\/models$/, () => json({ error: { message: 'Invalid API Key' } }, 401)], [/chat\/completions$/, () => json({ error: { message: 'Invalid API Key' } }, 401)]])
    const r1 = await testPresetProvider(groq('openai/gpt-oss-120b'), catalog(), { fetch: bad.f })
    expect(r1.ok).toBe(false)
    expect(r1.code).toBe('auth_failed')
    expect(r1.error).not.toContain('gsk_test_key_1234')

    const quota = network([[/\/models$/, () => json(GROQ_LIVE)], [/chat\/completions$/, () => json({ error: { message: 'You exceeded your current quota', type: 'insufficient_quota', param: null, code: 'insufficient_quota' } }, 429)]])
    const r2 = await testPresetProvider(groq('openai/gpt-oss-120b'), catalog(), { fetch: quota.f })
    expect(r2).toMatchObject({ ok: true, quotaExceeded: true, keyWorks: true })
    expect(r2.warning).toMatch(/quota is used up/)

    // no model chosen: the first pick does not exist, the next one does
    const skip = network([
      [/\/models$/, () => json(GROQ_LIVE)],
      [/chat\/completions$/, (c) => (JSON.parse(c.body).model === 'openai/gpt-oss-120b' ? json({ error: { message: 'The model `openai/gpt-oss-120b` does not exist', type: 'invalid_request_error', param: null, code: 'model_not_found' } }, 404) : json(completion()))],
    ])
    const r3 = await testPresetProvider(groq(), catalog(), { fetch: skip.f })
    expect(r3.ok).toBe(true)
    expect(r3.model).not.toBe('openai/gpt-oss-120b')
  })

  it('without a model and with nothing to suggest it asks the person to type one, in plain words', async () => {
    const azure: ResolvedProvider = { id: 'a', kind: 'openai-compatible', model: '', apiKey: 'k', preset: { id: 'azure', fields: { endpoint: 'https://r.openai.azure.com' } } }
    const r = await testPresetProvider(azure, new ModelCatalog({ initial: parseModelsDev({}, undefined, 1) }), { fetch: network([]).f })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Type the Deployment name to use/)
  })

  it('a local server: the window it runs with is reported, and a small one is called out', async () => {
    const llama: ResolvedProvider = { id: 'l', kind: 'lmstudio', model: 'qwen3-8b', baseUrl: 'http://127.0.0.1:8080/v1', preset: { id: 'llamacpp', fields: {} } }
    const mk = (n: number) => network([[/\/models$/, () => json({ data: [{ id: 'qwen3-8b' }] })], [/\/props$/, () => json({ default_generation_settings: { n_ctx: n } })], [/chat\/completions$/, () => json(completion())]])
    const small = await testPresetProvider(llama, catalog(), { fetch: mk(4096).f })
    expect(small).toMatchObject({ ok: true, context: { served: 4096, tooSmall: true } })
    expect(small.context?.warning).toMatch(/-c 16384/)
    const big = await testPresetProvider(llama, catalog(), { fetch: mk(32768).f })
    expect(big.context).toMatchObject({ served: 32768, tooSmall: false })
  })
})

describe('provider service with preset providers', () => {
  const okNet = () =>
    network([
      [/api\.groq\.com\/openai\/v1\/models$/, () => json(GROQ_LIVE)],
      [/chat\/completions$/, () => json(completion())],
    ])

  it('save: secrets are encrypted and never come back; the row holds only plain fields; the panel sees hasKey + last 4', async () => {
    const { svc, store } = makeService(okNet().f)
    const info = await svc.ipc['providers.save']({ preset: 'bedrock', model: 'amazon.nova-pro-v1:0', fields: { region: 'us-east-1', authType: 'accessKey', accessKeyId: 'AKIAEXAMPLE0000000', secretAccessKey: 'super-secret-value-9999' } })
    expect(info).toMatchObject({ preset: 'bedrock', presetName: 'Amazon Bedrock', kind: 'openai-compatible', hasKey: true, model: 'amazon.nova-pro-v1:0', presetFields: { region: 'us-east-1', authType: 'accessKey' } })
    expect(JSON.stringify(info)).not.toContain('super-secret-value-9999')
    expect(JSON.stringify(info)).not.toContain('AKIAEXAMPLE0000000')
    const row = store.repo<any>('providers').list()[0]
    expect(row.keyCipher).toMatch(/^enc:/)
    expect(JSON.stringify({ ...row, keyCipher: undefined })).not.toContain('super-secret-value-9999')
    // the runtime gets the decrypted packed key; the list never does
    const listed = await svc.ipc['providers.list']()
    expect(JSON.stringify(listed)).not.toContain('super-secret-value-9999')
    const resolved = svc.lookup('actor')!
    expect(resolved.preset).toEqual({ id: 'bedrock', fields: { region: 'us-east-1', authType: 'accessKey' } })
    expect(JSON.parse(resolved.apiKey!)).toMatchObject({ secretAccessKey: 'super-secret-value-9999' })
  })

  it('save without an OS secret store keeps the key in memory only, never in the row', async () => {
    const { svc, store } = makeService(okNet().f, { encrypt: false })
    await svc.ipc['providers.save']({ preset: 'groq', model: 'openai/gpt-oss-120b', fields: { apiKey: 'gsk_in_memory_only_1234' } })
    expect(JSON.stringify(store.repo<any>('providers').list())).not.toContain('gsk_in_memory_only_1234')
    expect(svc.lookup('actor')!.apiKey).toBe('gsk_in_memory_only_1234')
  })

  it('save validates in plain words and refuses a model that cannot call tools', async () => {
    const { svc } = makeService(okNet().f)
    await expect(svc.ipc['providers.save']({ preset: 'azure', model: 'x', fields: { apiKey: 'k' } })).rejects.toThrow(/invalid_fields: Endpoint is required/)
    await expect(svc.ipc['providers.save']({ preset: 'groq', fields: { apiKey: 'gsk_abcdefgh1234' } })).rejects.toThrow(/invalid_model/)
    await expect(svc.ipc['providers.save']({ preset: 'groq', model: 'meta-llama/llama-prompt-guard-2-22m', fields: { apiKey: 'gsk_abcdefgh1234' } })).rejects.toThrow(/no_tools: .* cannot call tools/)
    await expect(svc.ipc['providers.save']({ preset: 'zzz', model: 'm' })).rejects.toThrow(/invalid_fields: Choose one of the listed providers/)
    expect(await svc.ipc['providers.list']()).toEqual([])
  })

  it('edit: keeps the key when none is sent, changes the model, and never loses the other fields', async () => {
    const { svc } = makeService(okNet().f)
    const a = await svc.ipc['providers.save']({ preset: 'groq', model: 'openai/gpt-oss-120b', fields: { apiKey: 'gsk_abcdefgh1234' } })
    const b = await svc.ipc['providers.save']({ id: a.id, model: 'qwen/qwen3.8-27b' })
    expect(b).toMatchObject({ id: a.id, model: 'qwen/qwen3.8-27b', hasKey: true, keyLast4: '1234', preset: 'groq' })
    expect(svc.lookup('actor')!.apiKey).toBe('gsk_abcdefgh1234')
    expect((await svc.ipc['providers.list']()).length).toBe(1)
  })

  it('the agent can use a tool-capable preset model; a model the catalogue says has no tools is refused with plain words (the investigator may use it)', async () => {
    const { svc, store } = makeService(okNet().f)
    const a = await svc.ipc['providers.save']({ preset: 'groq', model: 'openai/gpt-oss-120b', fields: { apiKey: 'gsk_abcdefgh1234' } })
    const ok = await svc.models('actor')
    expect(ok.ok).toBe(true)
    // make the saved row point at a tool-less model (a catalogue that changed after saving)
    store.repo<any>('providers').put({ ...store.repo<any>('providers').get(a.id), model: 'meta-llama/llama-prompt-guard-2-22m' })
    const refused = await svc.models('actor')
    expect(refused).toMatchObject({ ok: false, code: 'provider_config' })
    if (!refused.ok) expect(refused.reason).toContain('cannot call tools')
    expect((await svc.models('investigator')).ok).toBe(true)
  })

  it('Test: validates, tests with the catalogue picks, remembers a local server\'s window, and scrubs every secret from errors', async () => {
    const net = network([
      [/api\.groq\.com\/openai\/v1\/models$/, () => json(GROQ_LIVE)],
      [/chat\/completions$/, () => json(completion())],
    ])
    const { svc } = makeService(net.f)
    const r = await svc.ipc['providers.test']({ preset: 'groq', fields: { apiKey: 'gsk_abcdefgh1234' } })
    expect(r).toMatchObject({ ok: true, model: 'openai/gpt-oss-120b', toolSupport: 'yes' })
    const bad = await svc.ipc['providers.test']({ preset: 'azure', fields: { apiKey: 'k' } })
    expect(bad).toMatchObject({ ok: false, error: 'Endpoint is required.', code: 'provider_config' })

    // an upstream error that echoes the key is redacted
    const leaky = network([[/models$/, () => json({ error: { message: 'bad key gsk_abcdefgh1234' } }, 401)], [/chat/, () => json({ error: { message: 'bad key gsk_abcdefgh1234' } }, 401)]])
    const { svc: svc2 } = makeService(leaky.f)
    const r2 = await svc2.ipc['providers.test']({ preset: 'groq', model: 'openai/gpt-oss-120b', fields: { apiKey: 'gsk_abcdefgh1234' } })
    expect(r2.ok).toBe(false)
    expect(JSON.stringify(r2)).not.toContain('gsk_abcdefgh1234')
  })

  it('R101 SEC-L2b (K6): Test says plainly when the model server can be reached by other computers (a LAN address, or this computer opened to the network); nothing for this computer only', async () => {
    const local = [[/\/models$/, () => json({ object: 'list', data: [{ id: 'qwen3-8b' }] })], [/chat\/completions$/, () => json(completion())]] as Array<[RegExp, (call: Call) => Response]>
    const { svc } = makeService(network(local).f)
    const lan = (await svc.ipc['providers.test']({ preset: 'llamacpp', model: 'qwen3-8b', fields: { baseUrl: 'http://192.168.1.20:8080/v1' } })) as { ok: boolean; exposure?: { id: string } }
    expect(lan.ok).toBe(true)
    expect(lan.exposure?.id).toBe('say.provider.on_network')
    const here = (await svc.ipc['providers.test']({ preset: 'llamacpp', model: 'qwen3-8b', fields: { baseUrl: 'http://127.0.0.1:8080/v1' } })) as { ok: boolean; exposure?: unknown }
    expect(here.ok).toBe(true)
    expect(here.exposure).toBeUndefined()
    // a hosted provider is not a "local server": no sentence
    const hosted = (await svc.ipc['providers.test']({ preset: 'groq', fields: { apiKey: 'gsk_abcdefgh1234' } })) as { exposure?: unknown }
    expect(hosted.exposure).toBeUndefined()
  })

  it('providers.models for a preset row lists agent-usable models only; providers.catalog lists all with facts', async () => {
    const { svc } = makeService(okNet().f)
    const a = await svc.ipc['providers.save']({ preset: 'groq', model: 'openai/gpt-oss-120b', fields: { apiKey: 'gsk_abcdefgh1234' } })
    const ids = await svc.ipc['providers.models']({ providerId: a.id })
    expect(ids).toContain('openai/gpt-oss-120b')
    expect(ids).not.toContain('meta-llama/llama-prompt-guard-2-22m')
    const cat = (await svc.ipc['providers.catalog']({ providerId: a.id })) as { ok: boolean; models: Array<{ id: string; agentUsable: boolean }> }
    expect(cat.ok).toBe(true)
    expect(cat.models.find((m) => m.id === 'meta-llama/llama-prompt-guard-2-22m')).toMatchObject({ agentUsable: false })
    // before anything is saved, straight from the typed form
    const typed = (await svc.ipc['providers.catalog']({ preset: 'groq', fields: { apiKey: 'gsk_abcdefgh1234' } })) as { models: unknown[]; source: string }
    expect(typed.source).toBe('live')
    const missing = (await svc.ipc['providers.catalog']({ preset: 'azure', fields: {} })) as { ok: boolean; error?: string }
    expect(missing).toMatchObject({ ok: false, error: 'Endpoint is required.' })
  })

  it('prices: a catalogue price is used for that provider + model; no catalogue price stays unknown (no fake dollar cap); local is free', async () => {
    const { svc } = makeService(okNet().f)
    expect(svc.pricingOf({ kind: 'openai-compatible', model: 'openai/gpt-oss-120b', preset: { id: 'groq' } })).toEqual({ inPerM: 0.15, outPerM: 0.6, estimate: true, source: 'catalog' })
    expect(svc.pricingOf({ kind: 'openai-compatible', model: 'brand-new-model', preset: { id: 'groq' } })).toBeUndefined()
    expect(svc.pricingOf({ kind: 'openai-compatible', model: 'nvidia/free-model', preset: { id: 'nvidia' } })).toBeUndefined() // a "0" in the catalogue is unknown, not free
    expect(svc.pricingOf({ kind: 'openai-compatible', model: 'prod-chat-1', preset: { id: 'azure', fields: { baseModel: 'gpt-5-mini' } } })).toMatchObject({ inPerM: 0.25, outPerM: 2 })
    expect(svc.pricingOf({ kind: 'lmstudio', model: 'qwen3', preset: { id: 'llamacpp' } })).toMatchObject({ inPerM: 0, outPerM: 0, estimate: false })
    // how the run uses it
    const learned = svc.pricingOf({ kind: 'openai-compatible', model: 'openai/gpt-oss-120b', preset: { id: 'groq' } })
    expect(pricingForRun('openai-compatible', 'openai/gpt-oss-120b', learned)).toMatchObject({ inPerM: 0.15 })
    expect(pricingForRun('openai-compatible', 'brand-new-model', svc.pricingOf({ kind: 'openai-compatible', model: 'brand-new-model', preset: { id: 'groq' } }))).toBeUndefined()
    // a core kind: the catalogue fills what the family table cannot price, and never overrides the table
    expect(svc.pricingOf({ kind: 'openai', model: 'gpt-4.1' })).toMatchObject({ inPerM: 2, outPerM: 8, source: 'catalog' })
    expect(svc.pricingOf({ kind: 'openai', model: 'gpt-5.5' })).toBeUndefined() // the family table prices this one itself
  })

  it('the agent loop sizes compaction and screenshots from the catalogue for preset models', async () => {
    const { svc } = makeService(okNet().f)
    await svc.ipc['providers.save']({ preset: 'groq', model: 'qwen/qwen3.8-27b', fields: { apiKey: 'gsk_abcdefgh1234' } })
    svc.lookup('actor') // resolving registers the catalogue's facts
    expect(contextWindowFor('openai-compatible', 'qwen/qwen3.8-27b')).toBe(131072)
    expect(supportsImagesFor('openai-compatible', 'qwen/qwen3.8-27b')).toBe(true)
    expect(supportsImagesFor('openai-compatible', 'something-else')).toBe(false)
    expect(contextWindowFor('openai-compatible', 'something-else')).toBe(128_000)
  })

  it('info: tool support and vision from the catalogue; "experimental" only where tool use is unconfirmed or the server is local', async () => {
    const { svc } = makeService(okNet().f)
    const a = await svc.ipc['providers.save']({ preset: 'groq', model: 'openai/gpt-oss-120b', fields: { apiKey: 'gsk_abcdefgh1234' } })
    expect(a).toMatchObject({ toolSupport: 'yes', vision: false, contextWindow: 131072 })
    expect(a.experimental).toBeUndefined()
    const b = await svc.ipc['providers.save']({ preset: 'groq', model: 'brand-new-model', fields: { apiKey: 'gsk_abcdefgh1234' } })
    expect(b).toMatchObject({ toolSupport: 'unknown', experimental: true })
    const c = await svc.ipc['providers.save']({ preset: 'llamacpp', model: 'qwen3', fields: {} })
    expect(c).toMatchObject({ local: true, experimental: true, kind: 'lmstudio', hasKey: false })
  })

  it('providers.presets returns the whole table, JSON-safe', async () => {
    const { svc } = makeService(okNet().f)
    const r = (await svc.ipc['providers.presets']()) as { presets: Array<{ id: string }>; catalogFetchedAt: number }
    // R101 parity (ours-only.ts): llama.cpp and the other local servers neither BrowserOS nor Aside offers are not listed
    expect(r.presets.map((p) => p.id)).toEqual(expect.arrayContaining(['azure', 'bedrock', 'vertex', 'groq']))
    expect(r.presets.map((p) => p.id)).not.toContain('llamacpp')
    expect(JSON.parse(JSON.stringify(r))).toEqual(r)
  })

  it('removing a preset provider forgets its in-memory key', async () => {
    const { svc } = makeService(okNet().f, { encrypt: false })
    const a = await svc.ipc['providers.save']({ preset: 'groq', model: 'openai/gpt-oss-120b', fields: { apiKey: 'gsk_abcdefgh1234' } })
    await svc.ipc['providers.remove']({ id: a.id })
    expect(svc.allKeys()).toEqual([])
  })

  it('scrub knows each value inside a multi-secret key, not just the whole JSON', async () => {
    const { svc } = makeService(okNet().f)
    await svc.ipc['providers.save']({ preset: 'bedrock', model: 'amazon.nova-pro-v1:0', fields: { region: 'us-east-1', authType: 'accessKey', accessKeyId: 'AKIAEXAMPLE0000000', secretAccessKey: 'super-secret-value-9999' } })
    const text = svc.scrub('request failed for AKIAEXAMPLE0000000 using super-secret-value-9999')
    expect(text).not.toContain('AKIAEXAMPLE0000000')
    expect(text).not.toContain('super-secret-value-9999')
  })
})

describe('Local only mode with preset providers', () => {
  const net = () => network([[/models$/, () => json({ data: [{ id: 'm' }] })], [/chat\/completions$/, () => json(completion())]])
  it('a hosted preset is blocked; a local server on this machine is allowed; one pointed at a public host is blocked; a self-hosted NIM on localhost is allowed', async () => {
    const { svc, settings } = makeService(net().f)
    settings.set('localOnly', true)
    const groq = await svc.ipc['providers.save']({ preset: 'groq', model: 'openai/gpt-oss-120b', fields: { apiKey: 'gsk_abcdefgh1234' } })
    expect(await svc.models('actor', groq.id)).toMatchObject({ ok: false, code: 'local_only' })
    const llama = await svc.ipc['providers.save']({ preset: 'llamacpp', model: 'qwen3', fields: {} })
    expect((await svc.models('actor', llama.id)).ok).toBe(true)
    const lan = await svc.ipc['providers.save']({ preset: 'llamacpp', model: 'qwen3', fields: { baseUrl: 'http://192.168.1.20:8080/v1' } })
    expect((await svc.models('actor', lan.id)).ok).toBe(true)
    const remote = await svc.ipc['providers.save']({ preset: 'vllm', model: 'x', fields: { baseUrl: 'https://gpu.example.com/v1' } })
    expect(await svc.models('actor', remote.id)).toMatchObject({ ok: false, code: 'local_only' })
    const nim = await svc.ipc['providers.save']({ preset: 'nvidia', model: 'meta/llama-3.1-8b-instruct', fields: { apiKey: 'unused-local-nim-key', baseUrl: 'http://localhost:8000/v1' } })
    expect((await svc.models('actor', nim.id)).ok).toBe(true)
    settings.set('localOnly', false)
    expect((await svc.models('actor', groq.id)).ok).toBe(true)
  })
})

describe('catalogue cache file', () => {
  it('writes atomically, reads back, and never throws on a missing or unwritable path', async () => {
    const { mkdtempSync, readFileSync, readdirSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { fileCatalogCache } = await import('../../src/providers/catalog-cache')
    const dir = mkdtempSync(join(tmpdir(), 'acira-cat-'))
    try {
      const cache = fileCatalogCache(join(dir, 'sub', 'model-catalog.json'))
      expect(cache.read()).toBeUndefined()
      cache.write('{"v":1}')
      expect(cache.read()).toBe('{"v":1}')
      expect(readFileSync(join(dir, 'sub', 'model-catalog.json'), 'utf8')).toBe('{"v":1}')
      expect(readdirSync(join(dir, 'sub'))).toEqual(['model-catalog.json']) // no temp file left behind
      expect(() => fileCatalogCache(join(dir, 'sub', 'model-catalog.json', 'nope', 'x.json')).write('x')).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('local server auto-probe', () => {
  const props = (n: number) => json({ default_generation_settings: { n_ctx: n } })
  it('finds llama.cpp, vLLM, Jan (asks for a key) and KoboldCpp on their default ports, with models and the window', async () => {
    const net = network([
      [/127\.0\.0\.1:8080\/v1\/models$/, () => json({ data: [{ id: 'qwen3-8b' }, { id: 'nomic-embed-text' }] })],
      [/127\.0\.0\.1:8080\/props$/, () => props(16384)],
      [/127\.0\.0\.1:8000\/v1\/models$/, () => json({ data: [{ id: 'Qwen/Qwen3-8B', owned_by: 'vllm', max_model_len: 40960 }] })],
      [/127\.0\.0\.1:1337\/v1\/models$/, () => json({ error: 'unauthorized' }, 401)],
      [/127\.0\.0\.1:5001\/v1\/models$/, () => json({ data: [{ id: 'koboldcpp/model' }] })],
    ])
    const found = await detectLocalPresets({ fetch: net.f })
    const by = Object.fromEntries(found.map((d) => [d.preset, d]))
    expect(by.llamacpp).toMatchObject({ reachable: true, baseUrl: 'http://127.0.0.1:8080/v1', contextWindow: 16384, kind: 'lmstudio' })
    expect(by.llamacpp!.models.map((m) => m.id)).toEqual(['qwen3-8b']) // the embedding model is not offered
    expect(by.vllm).toMatchObject({ reachable: true, contextWindow: 40960 })
    expect(by.jan).toMatchObject({ reachable: true, needsKey: true })
    expect(by.koboldcpp).toMatchObject({ reachable: true })
    expect(net.calls.every((c) => c.method === 'GET' && /^http:\/\/127\.0\.0\.1:/.test(c.url))).toBe(true)
  })

  it('does not mistake other servers for them: port 8000 must say it is vLLM, 8080 must answer /props, errors say why', async () => {
    const net = network([
      [/:8000\/v1\/models$/, () => json({ data: [{ id: 'some-dev-server' }] })],
      [/:8080\/v1\/models$/, () => json({ data: [{ id: 'x' }] })],
      [/:8080\/props$/, () => json({ error: 'not found' }, 404)],
    ])
    const found = await detectLocalPresets({ fetch: net.f })
    const by = Object.fromEntries(found.map((d) => [d.preset, d]))
    expect(by.vllm).toMatchObject({ reachable: false, error: 'answered, but not like vLLM' })
    expect(by.llamacpp).toMatchObject({ reachable: false })
    expect(by.jan!.reachable).toBe(false)
    expect(by.koboldcpp!.reachable).toBe(false)
  })

  it('a refused connection is "not running", and the service merges presets into providers.detectLocal', async () => {
    const f: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes(':8080/v1/models')) return json({ data: [{ id: 'm1' }] })
      if (url.includes(':8080/props')) return props(8192)
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    }
    const { svc } = makeService(f)
    const out = await svc.ipc['providers.detectLocal']()
    expect(out).toContainEqual({ kind: 'lmstudio', preset: 'llamacpp', baseUrl: 'http://127.0.0.1:8080/v1', models: ['m1'], contextWindow: 8192 })
    expect(out.some((d) => d.preset === 'vllm')).toBe(false)
    const refused = await detectLocalPresets({ fetch: f, only: ['vllm'] })
    expect(refused[0]).toMatchObject({ reachable: false, error: 'not running (connection refused)' })
  })
})

vi.stubGlobal('fetch', async () => {
  throw new Error('the real network must not be used in these tests')
})
