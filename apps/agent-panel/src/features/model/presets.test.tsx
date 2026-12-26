// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// I6: the provider picker (search over the core providers and the preset table), the preset form built from a preset's own fields, the
// model picker (context / vision / tools / price, chat-only models disabled), and the saved-provider row for a preset provider.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { setIpcForTests } from '../../ipc/client'
import { normalizeProvider } from '../../ipc/normalize'
import type { ModelCatalogEntry, PresetsResult, ProviderPresetView } from '../../ipc/types'
import { appStore } from '../../state/app'
import { resetPresetCache } from './presetsLoader'
import { ConnectPanel } from './connectHost'
import { ModelPicker } from './ModelPicker'
import { ModelSection } from './ModelSection'
import { PresetConnect } from './PresetConnect'
import { failureText, formatContext, formatPrice, formPayload, initialValues, matchesQuery, missingRequired, modelBadges, visibleFields } from './presetLogic'

const verified = { verified: true, checkedAt: '2026-11-16', docs: 'https://docs.example/' }
const preset = (p: Partial<ProviderPresetView> & Pick<ProviderPresetView, 'id' | 'name'>): ProviderPresetView => ({
  group: 'hosted', groupLabel: 'Model providers', description: `${p.name} models`, recipient: p.name, needsKey: true, local: false,
  fields: [{ key: 'apiKey', label: 'API key', kind: 'secret', secret: true, required: true }], baseUrlEditable: false, modelLabel: 'Model', liveModels: true, hasCatalog: true,
  verified: true, verification: verified, ...p,
})
const GROQ = preset({ id: 'groq', name: 'Groq' })
const AZURE = preset({
  id: 'azure', name: 'Azure OpenAI', group: 'cloud', groupLabel: 'Cloud platforms', modelLabel: 'Deployment name', liveModels: false, recipient: 'Microsoft Azure (your resource)',
  fields: [
    { key: 'endpoint', label: 'Endpoint', kind: 'url', secret: false, required: true, placeholder: 'https://my-resource.openai.azure.com' },
    { key: 'apiKey', label: 'API key', kind: 'secret', secret: true, required: true },
  ],
})
const BEDROCK = preset({
  id: 'bedrock', name: 'Amazon Bedrock', group: 'cloud', groupLabel: 'Cloud platforms', liveModels: false,
  fields: [
    { key: 'region', label: 'Region', kind: 'select', secret: false, required: true, defaultValue: 'us-east-1', options: [{ value: 'us-east-1', label: 'us-east-1' }, { value: 'eu-central-1', label: 'eu-central-1' }] },
    { key: 'authType', label: 'Sign in with', kind: 'select', secret: false, required: true, defaultValue: 'apiKey', options: [{ value: 'apiKey', label: 'Bedrock API key' }, { value: 'accessKey', label: 'Access key and secret' }] },
    { key: 'apiKey', label: 'Bedrock API key', kind: 'secret', secret: true, required: true, showWhen: { key: 'authType', value: 'apiKey' } },
    { key: 'accessKeyId', label: 'Access key ID', kind: 'secret', secret: true, required: true, showWhen: { key: 'authType', value: 'accessKey' } },
    { key: 'secretAccessKey', label: 'Secret access key', kind: 'secret', secret: true, required: true, showWhen: { key: 'authType', value: 'accessKey' } },
  ],
})
const LLAMACPP = preset({
  id: 'llamacpp', name: 'llama.cpp server', group: 'local', groupLabel: 'On this computer', local: true, needsKey: false, baseUrl: 'http://127.0.0.1:8080/v1', baseUrlEditable: true, probePort: 8080,
  recipient: 'nobody (it stays on this computer)', fields: [{ key: 'apiKey', label: 'API key (only if you started the server with --api-key)', kind: 'secret', secret: true }], hasCatalog: false,
})
const VLLM = preset({ id: 'vllm', name: 'vLLM', group: 'local', groupLabel: 'On this computer', local: true, needsKey: false, baseUrl: 'http://127.0.0.1:8000/v1', baseUrlEditable: true, fields: [], hasCatalog: false, verified: false, verification: { verified: false, checkedAt: '2026-11-16', docs: 'https://docs.example/vllm', note: 'Default port 8000 is vLLM convention; the docs page is not machine-readable.' } })
const PRESETS: PresetsResult = { presets: [AZURE, BEDROCK, GROQ, LLAMACPP, VLLM], catalogFetchedAt: 1, catalogStale: false }

const entry = (id: string, extra: Partial<ModelCatalogEntry> = {}): ModelCatalogEntry => ({ id, name: id, vision: false, reasoning: false, tools: 'yes', agentUsable: true, known: true, ...extra })
const MODELS: ModelCatalogEntry[] = [
  entry('openai/gpt-oss-120b', { name: 'GPT OSS 120B', contextWindow: 131072, reasoning: true, inPerM: 0.15, outPerM: 0.6, recommended: true }),
  entry('qwen/qwen3.8-27b', { name: 'Qwen3.8 27B', contextWindow: 131072, vision: true, inPerM: 0.8, outPerM: 4 }),
  entry('brand-new-model', { name: 'brand-new-model', tools: 'unknown', known: false }),
  entry('meta-llama/llama-prompt-guard-2-22m', { name: 'Prompt Guard 2', tools: 'no', agentUsable: false, contextWindow: 512 }),
]

let calls: Array<[string, any]>
function mockIpc(handlers: Record<string, (p: any) => unknown>) {
  calls = []
  setIpcForTests({ invoke: (async (name: string, payload?: unknown) => { calls.push([name, payload]); return handlers[name]?.(payload) }) as never })
}
const names = () => calls.map(c => c[0])

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  resetPresetCache()
  appStore.set(s => ({ ...s, providers: [], providersLoaded: true, localFound: [], settings: {} }))
})

describe('helpers', () => {
  it('search matches every word against name, description and id', () => {
    expect(matchesQuery('', 'Groq')).toBe(true)
    expect(matchesQuery('azure open', 'Azure OpenAI', 'Your resource')).toBe(true)
    expect(matchesQuery('azure bedrock', 'Azure OpenAI')).toBe(false)
    expect(matchesQuery('LLAMA', undefined, 'llama.cpp server')).toBe(true)
  })

  it('fields apply by the sign-in type chosen, defaults fill in, only visible fields are sent, empty secrets are left out', () => {
    expect(visibleFields(BEDROCK, {}).map(f => f.key)).toEqual(['region', 'authType', 'apiKey'])
    expect(visibleFields(BEDROCK, { authType: 'accessKey' }).map(f => f.key)).toEqual(['region', 'authType', 'accessKeyId', 'secretAccessKey'])
    expect(initialValues(BEDROCK)).toEqual({ region: 'us-east-1', authType: 'apiKey' })
    expect(initialValues(LLAMACPP)).toEqual({ baseUrl: 'http://127.0.0.1:8080/v1' })
    expect(formPayload(BEDROCK, { region: 'eu-central-1', authType: 'apiKey', apiKey: ' k ', accessKeyId: 'hidden-for-this-type' })).toEqual({ region: 'eu-central-1', authType: 'apiKey', apiKey: 'k' })
    expect(formPayload(LLAMACPP, { baseUrl: ' http://10.0.0.5:8080/v1 ', apiKey: '' })).toEqual({ baseUrl: 'http://10.0.0.5:8080/v1' })
    expect(missingRequired(AZURE, { endpoint: '' }, false).map(f => f.key)).toEqual(['endpoint', 'apiKey'])
    expect(missingRequired(AZURE, { endpoint: 'https://x' }, true)).toEqual([]) // a saved secret counts
  })

  it('formats context windows and prices; an unknown price is said, never shown as $0', () => {
    expect(formatContext(131072)).toBe('131K')
    expect(formatContext(1_048_576)).toBe('1.0M')
    expect(formatContext(1_000_000)).toBe('1M')
    expect(formatContext(undefined)).toBeUndefined()
    expect(formatPrice({ inPerM: 0.15, outPerM: 0.6 })).toBe('$0.15 in / $0.60 out per 1M tokens')
    expect(formatPrice({ inPerM: 3, outPerM: 15 })).toBe('$3 in / $15 out per 1M tokens')
    expect(formatPrice({})).toBe('price unknown')
    expect(formatPrice({ inPerM: 1 })).toBe('price unknown')
  })

  it('badges say what the model can do, and flag chat-only and unconfirmed tool use', () => {
    expect(modelBadges(MODELS[0]!).map(b => b.text)).toEqual(['Reasoning', '131K context'])
    expect(modelBadges(MODELS[1]!).map(b => b.text)).toEqual(['Vision', '131K context'])
    expect(modelBadges(MODELS[2]!)).toEqual([{ text: 'Tools unconfirmed', tone: 'warn' }])
    expect(modelBadges(MODELS[3]!)[0]).toEqual({ text: 'No tools: chat only', tone: 'bad' })
  })

  it('failure text: only an auth failure says the key is wrong; a model without tools says so; a local server says where it looked', () => {
    expect(failureText({ ok: false, code: 'auth_failed', error: 'Invalid API Key' }, 'Groq', false)).toBe("Groq does not recognize this key. Check for a missing character or a space, or make a new key.")
    expect(failureText({ ok: false, code: 'timeout', error: 'Timed out after 15s' }, 'Groq', false)).toBe("Couldn’t reach Groq. Check your internet connection, then try again.")
    expect(failureText({ ok: false, code: 'no_tools', error: 'GPT cannot call tools, so it cannot drive the browser.' }, 'Groq', false)).toBe('GPT cannot call tools, so it cannot drive the browser.')
    expect(failureText({ ok: false, code: 'provider_config', error: 'Endpoint is required.' }, 'x', false)).toBe('Endpoint is required.')
    expect(failureText({ ok: false, error: 'connection refused' }, 'nobody (it stays on this computer)', true, 'http://127.0.0.1:8080/v1')).toBe("Couldn’t reach the server at http://127.0.0.1:8080/v1. Check that it is running, then try again.")
    expect(failureText({ ok: false, code: 'auth_failed', error: 'x' }, 'Microsoft Azure (your resource)', false)).toContain('Microsoft Azure does not recognize this key')
  })

  it('the provider row keeps the preset name, its plain settings and the catalogue verdict (and drops anything else)', () => {
    const p = normalizeProvider({ id: 'p', kind: 'openai-compatible', model: 'm', preset: 'bedrock', presetName: 'Amazon Bedrock', presetFields: { region: 'us-east-1', n: 5 }, toolSupport: 'yes', vision: true, apiKey: 'sk-should-not-be-here' })!
    expect(p).toMatchObject({ preset: 'bedrock', presetName: 'Amazon Bedrock', presetFields: { region: 'us-east-1' }, toolSupport: 'yes', vision: true })
    expect(JSON.stringify(p)).not.toContain('sk-should-not-be-here')
    expect(normalizeProvider({ id: 'p', kind: 'anthropic', model: 'm' })).not.toHaveProperty('preset')
    expect(normalizeProvider({ id: 'p', kind: 'openai-compatible', model: 'm', preset: 'x', toolSupport: 'maybe' })).not.toHaveProperty('toolSupport')
  })
})

describe('model picker', () => {
  it('shows context, vision, tools and price; chat-only models are listed but cannot be chosen; unknown prices are said', () => {
    const chosen: string[] = []
    render(<ModelPicker label="Model" models={MODELS} value="" onChange={id => chosen.push(id)} source="live" />)
    const list = screen.getByRole('listbox', { name: 'Model list' })
    const rows = within(list).getAllByRole('option')
    expect(rows).toHaveLength(4)
    const gpt = rows.find(r => /GPT OSS 120B/.test(r.textContent ?? ''))!
    expect(gpt).toHaveTextContent('Recommended')
    expect(gpt).toHaveTextContent('131K context')
    expect(gpt).toHaveTextContent('$0.15 in / $0.60 out per 1M tokens')
    const guard = rows.find(r => /Prompt Guard 2/.test(r.textContent ?? ''))!
    expect(guard).toBeDisabled()
    expect(guard).toHaveTextContent('No tools: chat only')
    expect(guard).toHaveTextContent('price unknown')
    fireEvent.click(guard)
    expect(chosen).toEqual([])
    fireEvent.click(gpt)
    expect(chosen).toEqual(['openai/gpt-oss-120b'])
    expect(screen.getByText('Models your account can use')).toBeInTheDocument()
  })

  it('search narrows the list, and a typed id that is not listed can be used as it is (custom ids, deployment names)', () => {
    const chosen: string[] = []
    render(<ModelPicker label="Deployment name" models={MODELS} value="" onChange={id => chosen.push(id)} source="catalog" />)
    const search = screen.getByLabelText('Search Deployment name')
    fireEvent.change(search, { target: { value: 'qwen' } })
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([expect.stringContaining('Use “qwen”'), expect.stringContaining('Qwen3.8 27B')]) // the typed text is offered as a custom id too
    fireEvent.change(search, { target: { value: 'my-prod-deployment' } })
    const use = screen.getByRole('option', { name: /Use “my-prod-deployment”/ })
    fireEvent.click(use)
    expect(chosen).toEqual(['my-prod-deployment'])
    expect(screen.getByText(/Models from the public catalog/)).toBeInTheDocument()
  })

  it('with no list at all it is a plain model id box', () => {
    const chosen: string[] = []
    render(<ModelPicker label="Model id" models={[]} value="" onChange={id => chosen.push(id)} placeholder="anthropic.claude-sonnet-4-5-20250929-v1:0" />)
    expect(screen.queryByRole('listbox')).toBeNull()
    const box = screen.getByLabelText('Search Model id') as HTMLInputElement
    expect(box.placeholder).toBe('anthropic.claude-sonnet-4-5-20250929-v1:0')
    fireEvent.change(box, { target: { value: 'amazon.nova-pro-v1:0' } })
    fireEvent.click(screen.getByRole('option', { name: /Use “amazon.nova-pro-v1:0”/ }))
    expect(chosen).toEqual(['amazon.nova-pro-v1:0'])
  })
})

describe('provider list (the shared Connect component)', () => {
  const base = { 'providers.presets': () => PRESETS, 'providers.detectAll': () => undefined, 'providers.catalog': () => ({ ok: true, models: MODELS, source: 'live', defaultModel: 'openai/gpt-oss-120b' }) }
  const openKeyList = async (handlers: Record<string, (p: any) => unknown> = base) => {
    mockIpc(handlers)
    render(<ConnectPanel start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^API key/ }))
    await screen.findByRole('button', { name: /^Groq/ })
  }

  it('lists the four popular providers first, then every provider A to Z; search finds core providers and presets; a miss says so and points to Other server', async () => {
    await openKeyList()
    expect(screen.getByText('Popular')).toBeInTheDocument()
    expect(screen.getByText('All providers')).toBeInTheDocument()
    const rows = screen.getAllByRole('button').map(b => b.textContent ?? '').filter(t => /^(Anthropic|OpenAI|Google Gemini|OpenRouter|Azure OpenAI|Amazon Bedrock|Groq)/.test(t)).map(t => t.replace(/(Anthropic|OpenAI|Google Gemini|OpenRouter|Azure OpenAI|Amazon Bedrock|Groq).*/, '$1'))
    expect(rows).toEqual(['Anthropic', 'OpenAI', 'Google Gemini', 'OpenRouter', 'Amazon Bedrock', 'Azure OpenAI', 'Groq'])
    expect(screen.queryByRole('button', { name: /llama\.cpp/ })).toBeNull() // local servers are under "Local model"
    fireEvent.change(screen.getByLabelText('Search providers'), { target: { value: 'bed' } })
    expect(screen.getByRole('button', { name: /^Amazon Bedrock/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Groq/ })).toBeNull()
    fireEvent.change(screen.getByLabelText('Search providers'), { target: { value: 'zzz-nothing' } })
    expect(screen.getByText('No provider matches “zzz-nothing”')).toBeInTheDocument()
    expect(screen.getByText('Try another name, or use Other server.')).toBeInTheDocument()
  })

  it('a core provider opens a one-field key form; a preset opens the form built from its fields; neither is open before it is chosen', async () => {
    await openKeyList()
    expect(screen.queryByLabelText('API key')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Anthropic/ }))
    expect(await screen.findByLabelText('API key')).toBeInTheDocument()
    expect(screen.getByText('Encrypted on this computer. Sent only to Anthropic.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Azure OpenAI/ }))
    expect(await screen.findByLabelText('Endpoint')).toBeInTheDocument()
    expect(screen.getByText('Encrypted on this computer. Sent only to Microsoft Azure.')).toBeInTheDocument()
  })

  it('Local model: a server found on this computer says what it runs and connects with Use; one that is not there says so and offers Set up; the address is explained in plain words', async () => {
    mockIpc({ ...base, 'providers.detectAll': () => ({ servers: [{ id: 'llamacpp', name: 'llama.cpp', kind: 'lmstudio', preset: 'llamacpp', baseUrl: 'http://127.0.0.1:8080/v1', status: 'running', models: [{ id: 'qwen3-8b' }] }], agents: [], keys: [] }) })
    render(<ConnectPanel start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Local model/ }))
    expect(await screen.findByText('Running · qwen3-8b')).toBeInTheDocument()
    expect(screen.getAllByText('Not found on this computer').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: 'Set up' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: 'Use' })).toHaveLength(1)
  })

  it('the providers come from the one preset table (providers.presets) and the panel calls for it once', async () => {
    await openKeyList()
    expect(names().filter(n => n === 'providers.presets')).toHaveLength(1)
  })
})

describe('preset form', () => {
  const baseHandlers = { 'providers.catalog': () => ({ ok: true, models: MODELS, source: 'live' }), 'providers.list': () => [] }

  it('Connect tests with the typed fields (the chosen model), saves what passed, clears the secret and makes it the default', async () => {
    mockIpc({
      ...baseHandlers,
      'providers.test': () => ({ ok: true, model: 'qwen/qwen3.8-27b', toolSupport: 'yes', contextWindow: 131072, vision: true }),
      'providers.save': (p: any) => ({ id: 'prov-groq', kind: 'openai-compatible', model: p.model, hasKey: true, keyLast4: '1234', preset: 'groq' }),
    })
    const done: string[] = []
    render(<PresetConnect preset={GROQ} onConnected={p => done.push(p.id)} />)
    const key = screen.getByLabelText('API key') as HTMLInputElement
    expect(key.type).toBe('password')
    fireEvent.change(key, { target: { value: 'gsk_live_secret_1234' } })
    await screen.findByRole('option', { name: /Qwen3.8 27B/ })
    fireEvent.click(screen.getByRole('option', { name: /Qwen3.8 27B/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })) })
    const test = calls.find(c => c[0] === 'providers.test')![1]
    expect(test).toEqual({ preset: 'groq', model: 'qwen/qwen3.8-27b', fields: { apiKey: 'gsk_live_secret_1234' } })
    expect(calls.find(c => c[0] === 'providers.save')![1]).toEqual({ preset: 'groq', model: 'qwen/qwen3.8-27b', fields: { apiKey: 'gsk_live_secret_1234' } })
    expect(calls.find(c => c[0] === 'settings.set')![1]).toEqual({ key: 'defaultProviderId', value: 'prov-groq' })
    expect(done).toEqual(['prov-groq'])
    expect(key.value).toBe('') // the secret leaves the form
    expect(JSON.stringify(appStore.get())).not.toContain('gsk_live_secret')
  })

  it('with no model chosen the test goes out without one and the model that PASSED is saved', async () => {
    mockIpc({ ...baseHandlers, 'providers.test': () => ({ ok: true, model: 'openai/gpt-oss-120b' }), 'providers.save': (p: any) => ({ id: 'p1', kind: 'openai-compatible', model: p.model, hasKey: true }) })
    render(<PresetConnect preset={GROQ} />)
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'gsk_abcdefgh1234' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })) })
    expect(calls.find(c => c[0] === 'providers.test')![1].model).toBeUndefined()
    expect(calls.find(c => c[0] === 'providers.save')![1].model).toBe('openai/gpt-oss-120b')
  })

  it('Connect stays off until the required fields are filled; the catalogue loads without a key but waits for the endpoint', async () => {
    mockIpc({ ...baseHandlers })
    render(<PresetConnect preset={AZURE} />)
    const connect = screen.getByRole('button', { name: 'Connect' })
    expect(connect).toBeDisabled()
    expect(names()).not.toContain('providers.catalog') // endpoint missing: nothing to ask yet
    fireEvent.change(screen.getByLabelText('Endpoint'), { target: { value: 'https://my-res.openai.azure.com' } })
    expect(connect).toBeDisabled() // the key is still missing
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'azure-key-12345678' } })
    expect(connect).toBeEnabled()
  })

  it('Bedrock: the sign-in type decides which fields are shown and sent', async () => {
    mockIpc({ ...baseHandlers, 'providers.test': () => ({ ok: true, model: 'amazon.nova-pro-v1:0' }), 'providers.save': (p: any) => ({ id: 'b1', kind: 'openai-compatible', model: p.model, hasKey: true }) })
    render(<PresetConnect preset={BEDROCK} />)
    expect(screen.getByLabelText('Bedrock API key')).toBeInTheDocument()
    expect(screen.queryByLabelText('Access key ID')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Sign in with:/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Access key and secret' }))
    expect(screen.queryByLabelText('Bedrock API key')).toBeNull()
    fireEvent.change(screen.getByLabelText('Access key ID'), { target: { value: 'AKIAEXAMPLE0000000' } })
    fireEvent.change(screen.getByLabelText('Secret access key'), { target: { value: 'secret-value' } })
    fireEvent.click(screen.getByRole('button', { name: /^Region:/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'eu-central-1' }))
    fireEvent.change(screen.getByLabelText('Search Model'), { target: { value: 'amazon.nova-pro-v1:0' } })
    fireEvent.click(screen.getByRole('option', { name: /Use “amazon.nova-pro-v1:0”/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })) })
    expect(calls.find(c => c[0] === 'providers.test')![1]).toEqual({ preset: 'bedrock', model: 'amazon.nova-pro-v1:0', fields: { region: 'eu-central-1', authType: 'accessKey', accessKeyId: 'AKIAEXAMPLE0000000', secretAccessKey: 'secret-value' } })
  })

  it('a model without tools is refused with the reason, nothing is saved, and Try again is offered', async () => {
    mockIpc({ ...baseHandlers, 'providers.test': () => ({ ok: false, code: 'no_tools', error: 'Prompt Guard 2 cannot call tools, so it cannot drive the browser. Choose a model that supports tool calling (the list marks them).' }) })
    render(<PresetConnect preset={GROQ} />)
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'gsk_abcdefgh1234' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('cannot call tools')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(names()).not.toContain('providers.save')
  })

  it('a wrong key is named as such; an upstream outage is not blamed on the key', async () => {
    mockIpc({ ...baseHandlers, 'providers.test': () => ({ ok: false, code: 'auth_failed', error: 'Invalid API Key' }) })
    const { unmount } = render(<PresetConnect preset={GROQ} />)
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'gsk_bad_key_1234' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })) })
    expect(screen.getByRole('alert')).toHaveTextContent("Groq does not recognize this key.")
    unmount()
    mockIpc({ ...baseHandlers, 'providers.test': () => ({ ok: false, code: 'provider_unavailable', error: 'HTTP 503' }) })
    render(<PresetConnect preset={GROQ} />)
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'gsk_good_key_1234' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })) })
    expect(screen.getByRole('alert')).toHaveTextContent("Groq isn’t responding right now.")
  })

  it('says whether the address was confirmed in the vendor docs, and local servers say nothing leaves the computer', () => {
    mockIpc({ ...baseHandlers })
    const { unmount } = render(<PresetConnect preset={GROQ} />)
    expect(screen.getByTestId('address-verified')).toHaveTextContent("checked against Groq’s own documentation")
    unmount()
    render(<PresetConnect preset={VLLM} />)
    expect(screen.getByTestId('address-unverified')).toHaveTextContent('Default port 8000 is vLLM convention')
    expect(screen.getByTestId('preset-disclosure')).toHaveTextContent('Everything stays on this computer.')
  })

  it('a local server found on this computer prefills its address and models, needs no key, and connects with its model', async () => {
    mockIpc({ 'providers.test': () => ({ ok: true, model: 'qwen3-8b', context: { served: 16384, tooSmall: false } }), 'providers.save': (p: any) => ({ id: 'l1', kind: 'lmstudio', model: p.model, hasKey: false, preset: 'llamacpp' }), 'providers.list': () => [] })
    render(<PresetConnect preset={LLAMACPP} foundModels={['qwen3-8b']} foundBaseUrl="http://127.0.0.1:8080/v1" />)
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('http://127.0.0.1:8080/v1')
    expect(screen.getByRole('option', { name: /qwen3-8b/ })).toBeInTheDocument()
    expect(names()).not.toContain('providers.catalog') // the found list is used as it is
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })) })
    expect(calls.find(c => c[0] === 'providers.test')![1]).toEqual({ preset: 'llamacpp', model: 'qwen3-8b', fields: { baseUrl: 'http://127.0.0.1:8080/v1' } })
    expect(calls.find(c => c[0] === 'providers.save')![1]).toMatchObject({ preset: 'llamacpp', model: 'qwen3-8b' })
  })

  it('editing a saved provider: plain settings are prefilled, the secret is left empty to keep it, and the id is sent', async () => {
    mockIpc({ ...baseHandlers, 'providers.test': () => ({ ok: true, model: 'my-deploy' }), 'providers.save': (p: any) => ({ id: p.id, kind: 'openai-compatible', model: p.model, hasKey: true }) })
    const saved = { id: 'prov-az', kind: 'openai-compatible' as const, model: 'my-deploy', hasKey: true, keyLast4: '5678', preset: 'azure', presetFields: { endpoint: 'https://my-res.openai.azure.com' } }
    render(<PresetConnect preset={AZURE} replace={saved} submitLabel="Save" />)
    expect((screen.getByLabelText('Endpoint') as HTMLInputElement).value).toBe('https://my-res.openai.azure.com')
    expect(screen.getByText(/leave empty to keep the saved one/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(calls.find(c => c[0] === 'providers.test')![1]).toEqual({ preset: 'azure', model: 'my-deploy', fields: { endpoint: 'https://my-res.openai.azure.com' }, providerId: 'prov-az' })
    expect(calls.find(c => c[0] === 'providers.save')![1]).toEqual({ id: 'prov-az', preset: 'azure', model: 'my-deploy', fields: { endpoint: 'https://my-res.openai.azure.com' } })
  })
})

describe('Settings > Model with a preset provider', () => {
  const saved = { id: 'prov-groq', kind: 'openai-compatible' as const, model: 'openai/gpt-oss-120b', label: 'Groq', hasKey: true, keyLast4: '1234', preset: 'groq', presetName: 'Groq', toolSupport: 'yes' as const }

  it('shows the provider by name with its key hint, a searchable model list, and saves a model change as a preset save', async () => {
    mockIpc({ 'providers.presets': () => PRESETS, 'providers.catalog': () => ({ ok: true, models: MODELS, source: 'live' }), 'providers.save': (p: any) => ({ ...saved, model: p.model }), 'providers.list': () => [{ ...saved, model: 'qwen/qwen3.8-27b' }], 'providers.models': () => [] })
    appStore.set(s => ({ ...s, providers: [saved] }))
    render(<ModelSection />)
    expect(screen.getByText('Groq')).toBeInTheDocument()
    expect(screen.getByText('Key saved · ends in 1234')).toBeInTheDocument()
    await screen.findByRole('option', { name: /Qwen3.8 27B/ })
    fireEvent.click(screen.getByRole('option', { name: /Qwen3.8 27B/ }))
    await waitFor(() => expect(names()).toContain('providers.save'))
    expect(calls.find(c => c[0] === 'providers.save')![1]).toEqual({ id: 'prov-groq', preset: 'groq', model: 'qwen/qwen3.8-27b' })
    // the row's "..." menu: Rename, Edit settings or key, Remove
    fireEvent.click(screen.getByRole('button', { name: 'More for Groq' }))
    expect(await screen.findByRole('menuitem', { name: 'Edit settings or key' })).toBeInTheDocument()
  })

  it('a saved model that cannot call tools is called out', async () => {
    mockIpc({ 'providers.presets': () => PRESETS, 'providers.catalog': () => ({ ok: true, models: MODELS, source: 'catalog' }) })
    appStore.set(s => ({ ...s, providers: [{ ...saved, model: 'meta-llama/llama-prompt-guard-2-22m', toolSupport: 'no' }] }))
    render(<ModelSection />)
    expect(await screen.findByRole('alert')).toHaveTextContent('This model cannot call tools')
  })

  it('Settings > Model: "Add an AI" is the shared Connect component inline under its own title; with no AI it starts at the calm entry, then the ways, and "API key" has Popular first and a search', async () => {
    mockIpc({ 'providers.presets': () => PRESETS, 'providers.detectAll': () => undefined, 'subscriptions.list': () => ({ subscriptions: [] }), 'acp.status': () => ({ agents: [], engine: '', policy: { note: '' }, running: [] }) })
    render(<ModelSection />)
    expect(await screen.findByRole('heading', { name: 'Add an AI' })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: 'API key' })).toBeNull() // no tab strip any more
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }))
    fireEvent.click(await screen.findByRole('button', { name: /^API key/ }))
    expect(await screen.findByLabelText('Search providers')).toBeInTheDocument()
    expect(screen.getByText('Popular')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /^Amazon Bedrock/ })).toBeInTheDocument()
  })
})
