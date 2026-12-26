// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: the shared Connect component (src/features/connect-ai), tested through the panel's vitest: the provider list data, the plan list and its
// truthful sign-in states, the coding-agent rows, the setup card's adapter, and the marks (never a letter or a dashed placeholder).
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BrandMark, ConnectAI, createSetupConnectApi, entriesFrom, explainFailure, hasMark, markOfId, visiblePlans, type AgentRow, type ConnectApi, type PlanView } from '@browser/features/connect-ai'
import { renderToStaticMarkup } from 'react-dom/server'

const plan = (id: string, name: string, extra: Partial<PlanView> = {}): PlanView => ({ id, name, button: `Sign in with ${name}`, plans: 'Plus', method: 'browser', keyOnly: false, status: 'none', ...extra })

function fakeApi(over: Partial<ConnectApi> = {}): ConnectApi {
  return {
    providers: async () => entriesFrom([]),
    plans: async () => [plan('chatgpt', 'ChatGPT'), plan('chatgpt-codex', 'ChatGPT (Codex)'), plan('claude', 'Claude'), plan('gemini', 'Gemini'), plan('copilot', 'GitHub Copilot', { method: 'device' })],
    signIn: async id => plan(id, id, { status: 'pending', pending: { authUrl: 'https://auth.example/x' } }),
    pasteCode: async id => plan(id, id),
    cancelSignIn: async () => undefined,
    finishPlan: async () => ({ ok: true }),
    openPage: () => undefined,
    connectProvider: async () => ({ ok: true }),
    useFound: async () => ({ ok: true }),
    ...over,
  }
}

describe('provider entries', () => {
  it('core kinds first (the four popular ones), then the table; a table entry that repeats a core kind is dropped; Other server is always reachable', () => {
    const list = entriesFrom([{ id: 'groq', name: 'Groq', recipient: 'Groq', needsKey: true, local: false, fields: [{ key: 'apiKey', label: 'API key', kind: 'secret', required: true }], hasCatalog: true, liveModels: true }, { id: 'openrouter', name: 'OpenRouter', recipient: 'OpenRouter', needsKey: true, local: false, fields: [] }])
    expect(list.filter(e => e.popular).map(e => e.id)).toEqual(['anthropic', 'openai', 'google', 'openrouter'])
    expect(list.filter(e => e.id === 'openrouter')).toHaveLength(1)
    expect(list.find(e => e.id === 'groq')).toMatchObject({ preset: 'groq', sub: 'Fast open models · Groq key', mark: 'groq' })
    expect(list.some(e => e.other)).toBe(true) // with no table the core OpenAI-compatible kind stands in
  })

  it('a provider with no model list of its own asks for the model once (a deployment name); a local server needs no key and no model', () => {
    const [azure, llama] = entriesFrom([
      { id: 'azure', name: 'Azure OpenAI', recipient: 'Microsoft Azure (your resource)', needsKey: true, local: false, fields: [{ key: 'endpoint', label: 'Endpoint', kind: 'url', required: true }, { key: 'apiKey', label: 'API key', kind: 'secret', required: true }], hasCatalog: false, liveModels: false, modelLabel: 'Deployment name' },
      { id: 'llamacpp', name: 'llama.cpp server', recipient: 'nobody', needsKey: false, local: true, fields: [], baseUrl: 'http://127.0.0.1:8080/v1', baseUrlEditable: true, hasCatalog: false, liveModels: true },
    ]).filter(e => e.preset)
    expect(azure!.fields.map(f => [f.key, !!f.required])).toEqual([['endpoint', true], ['apiKey', true], ['model', true]])
    expect(azure!.fields[2]!.label).toBe('Deployment name')
    expect(llama).toMatchObject({ local: true, note: 'Start it with the --jinja option so Acira can use tools.' })
    expect(llama!.fields.some(f => f.required)).toBe(true) // the address
    expect(llama!.fields.find(f => f.key === 'model')?.required).toBe(false)
  })

  it('every preset id the core ships has a real mark or the neutral glyph; no letter tile, no dashed placeholder', () => {
    for (const id of ['azure', 'bedrock', 'vertex', 'mistral', 'groq', 'xai', 'deepseek', 'together', 'fireworks', 'cerebras', 'perplexity', 'moonshot', 'zai', 'minimax', 'qwen', 'cohere', 'deepinfra', 'nebius', 'huggingface', 'vercel', 'cloudflare-gateway', 'cloudflare-workers', 'nvidia', 'sambanova', 'novita', 'poe', 'baseten', 'vllm', 'ollama-cloud']) expect(hasMark(markOfId(id)), id).toBe(true)
    for (const id of ['llamacpp', 'jan', 'koboldcpp', 'custom']) expect(hasMark(markOfId(id)), id).toBe(false) // no lobehub mark: the neutral glyph
    const neutral = renderToStaticMarkup(<BrandMark id="llamacpp" size={16} />)
    expect(neutral).toContain('ed-editor-icon')
    expect(neutral).not.toContain('<text')
    expect(neutral).not.toContain('stroke-dasharray')
    expect(renderToStaticMarkup(<BrandMark id="groq" size={16} />)).toContain('<path')
  })
})

describe('plans', () => {
  it('ChatGPT is listed once (the Codex route), Claude and Copilot follow, the hidden dynamic-agent flow never shows', () => {
    const names = visiblePlans([plan('copilot', 'GitHub Copilot'), plan('chatgpt', 'ChatGPT'), plan('claude', 'Claude'), plan('chatgpt-codex', 'ChatGPT (Codex)'), plan('gemini', 'Gemini')]).map(p => p.id)
    expect(names).toEqual(['chatgpt-codex', 'claude', 'gemini', 'copilot'])
  })

  it('the plan view lists ChatGPT once with plain words; Gemini leads to the API key form instead of a sign-in Google refuses', async () => {
    const signIn = vi.fn()
    render(<ConnectAI api={fakeApi({ signIn, providers: async () => entriesFrom([]) })} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    expect(await screen.findAllByText('ChatGPT')).toHaveLength(1)
    expect(screen.queryByText('ChatGPT (Codex)')).toBeNull()
    expect(screen.getByText('Google asks for an API key instead')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Gemini/ }))
    expect(await screen.findByLabelText('API key')).toBeInTheDocument() // Google Gemini's key form
    expect(screen.getByText('Encrypted on this computer. Sent only to Google.')).toBeInTheDocument()
    expect(signIn).not.toHaveBeenCalled()
  })

  it('a sign-in says "Finishing", then "connected" only when the service says so (never on the redirect alone), then Done', async () => {
    let status: PlanView['status'] = 'none' // nothing waits until the person starts it (a waiting sign-in found on mount is re-attached to, W-SIGNIN)
    const api = fakeApi({
      signIn: async id => { status = 'pending'; return plan(id, 'ChatGPT', { status: 'pending', pending: { authUrl: 'https://auth.example/x' } }) },
      plans: async () => [plan('chatgpt-codex', 'ChatGPT (Codex)', { status, ...(status === 'connected' ? { account: 'jo***@example.com' } : { pending: { authUrl: 'https://auth.example/x' } }) })],
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const done = vi.fn()
      render(<ConnectAI api={api} start="ways" layout="auto" onDone={done} />)
      fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
      expect(await screen.findByText('Waiting for you to sign in to ChatGPT')).toBeInTheDocument()
      expect(screen.queryByText(/is connected/)).toBeNull()
      expect(screen.getByRole('button', { name: 'Open the page again' })).toBeEnabled()
      status = 'connected'
      await act(async () => { await vi.advanceTimersByTimeAsync(1700) })
      expect(await screen.findByText('ChatGPT is connected')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      expect(done).toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('a sign-in that ends without connecting says so with the reason, offers Try again and, where a key can stand in, Use an API key', async () => {
    let status: PlanView['status'] = 'none'
    const api = fakeApi({
      providers: async () => entriesFrom([]),
      signIn: async id => { status = 'pending'; return plan(id, 'ChatGPT', { status: 'pending', pending: { authUrl: 'https://auth.example/x' } }) },
      plans: async () => [plan('chatgpt-codex', 'ChatGPT (Codex)', { status, error: 'The sign-in page closed before it finished.' })],
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(<ConnectAI api={api} start="ways" layout="auto" />)
      fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
      await screen.findByText('Waiting for you to sign in to ChatGPT')
      status = 'error'
      await act(async () => { await vi.advanceTimersByTimeAsync(1700) })
      expect(await screen.findByText('ChatGPT did not connect')).toBeInTheDocument()
      expect(screen.getByText('The sign-in page closed before it finished.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Use an API key' }))
      expect(await screen.findByText('Encrypted on this computer. Sent only to OpenAI.')).toBeInTheDocument()
    } finally { vi.useRealTimers() }
  })
})

describe('sign-in: the person is sent to the provider\'s tab (W-SIGNIN)', () => {
  it('leaving the view while the sign-in waits does NOT cancel it (the host swaps Settings / the side panel away when the sign-in tab takes the focus), and coming back re-attaches to the same sign-in without starting another', async () => {
    let started = false
    const signIn = vi.fn(async (id: string) => { started = true; return plan(id, 'ChatGPT', { status: 'pending', pending: { authUrl: 'https://auth.example/x' } }) })
    const cancelSignIn = vi.fn(async () => undefined)
    const plans = async () => [plan('chatgpt-codex', 'ChatGPT (Codex)', started ? { status: 'pending', pending: { authUrl: 'https://auth.example/x' } } : {})]
    const first = render(<ConnectAI api={fakeApi({ signIn, cancelSignIn, plans })} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
    await screen.findByText('Waiting for you to sign in to ChatGPT')
    expect(signIn).toHaveBeenCalledTimes(1)
    first.unmount() // the surface was swapped away
    expect(cancelSignIn).not.toHaveBeenCalled()
    render(<ConnectAI api={fakeApi({ signIn, cancelSignIn, plans })} start="ways" layout="auto" />)
    await screen.findByText('Waiting for you to sign in to ChatGPT') // the same waiting view, straight away
    expect(signIn).toHaveBeenCalledTimes(1) // never a second sign-in
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(cancelSignIn).toHaveBeenCalledWith('chatgpt-codex') // only the person's own Cancel ends it
  })

  it('a page the person closed themselves, or one whose time is over, is no failure: the view goes back to the plans (A1-05)', async () => {
    for (const errorCode of ['cancelled', 'timeout', 'expired']) {
      const signIn = async (id: string) => plan(id, 'ChatGPT', { status: 'error', errorCode, error: 'The sign-in tab was closed before it finished.' })
      const { container, unmount } = render(<ConnectAI api={fakeApi({ signIn })} start="ways" layout="auto" />)
      fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
      await vi.waitFor(() => expect(container.querySelector('.cai-view:not(.cai-leaving) [data-cai-view="plan"]'), errorCode).not.toBeNull())
      expect(screen.queryByText('ChatGPT did not connect')).toBeNull()
      expect(screen.queryByText(/closed before it finished/)).toBeNull()
      unmount()
    }
  })
})

describe('sign-in: another browser (R101 N8)', () => {
  it('the waiting view offers a quiet "Use another browser" link only when the host can do it; it cancels the window or tab and signs in again through the system browser', async () => {
    const signIn = vi.fn(async (id: string) => plan(id, 'ChatGPT', { status: 'pending', pending: { authUrl: 'https://auth.example/x' } }))
    const cancelSignIn = vi.fn(async () => undefined)
    const { unmount } = render(<ConnectAI api={fakeApi({ signIn, cancelSignIn, canSignInElsewhere: true })} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
    await screen.findByText('Waiting for you to sign in to ChatGPT')
    expect(signIn).toHaveBeenLastCalledWith('chatgpt-codex', undefined)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use another browser' })) })
    expect(cancelSignIn).toHaveBeenCalledWith('chatgpt-codex')
    expect(signIn).toHaveBeenLastCalledWith('chatgpt-codex', { system: true })
    unmount()
    render(<ConnectAI api={fakeApi()} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
    await screen.findByText('Waiting for you to sign in to ChatGPT')
    expect(screen.queryByRole('button', { name: 'Use another browser' })).toBeNull()
  })

  it('a sign-in the provider refused says so with the service reason and offers Try again and Use an API key', async () => {
    let status: PlanView['status'] = 'none'
    const api = fakeApi({
      signIn: async id => { status = 'pending'; return plan(id, 'ChatGPT', { status: 'pending', pending: { authUrl: 'https://auth.example/x' } }) },
      plans: async () => [plan('chatgpt-codex', 'ChatGPT (Codex)', { status, error: 'OpenAI refused the sign-in.' })],
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(<ConnectAI api={api} start="ways" layout="auto" />)
      fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
      fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
      await screen.findByText('Waiting for you to sign in to ChatGPT')
      status = 'error'
      await act(async () => { await vi.advanceTimersByTimeAsync(1700) })
      expect(await screen.findByText('OpenAI refused the sign-in.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Use an API key' })).toBeInTheDocument()
    } finally { vi.useRealTimers() }
  })
})

describe('coding agents and ready-to-use rows', () => {
  const agents: AgentRow[] = [
    { id: 'claude', name: 'Claude Code', status: 'ready', selected: false, limited: false },
    { id: 'codex', name: 'Codex', status: 'ready', selected: false, limited: true },
    { id: 'gemini', name: 'Gemini CLI', status: 'not_installed', selected: false, limited: false, installUrl: 'https://example.test/gemini' },
  ]

  it('every row has one same-width button: Use for ready, Get for not installed; a limited agent asks in the confirm sheet ("Use it") before it is used', async () => {
    const useAgent = vi.fn(async () => ({ ok: true as const, using: 'Claude Code' }))
    const openPage = vi.fn()
    render(<ConnectAI api={fakeApi({ agents: async () => agents, useAgent, openPage })} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Coding agent/ }))
    await screen.findByText('Claude Code')
    const uses = screen.getAllByRole('button', { name: 'Use' })
    expect(uses).toHaveLength(2)
    fireEvent.click(uses[0]!)
    expect(await screen.findByText('Connected · Using Claude Code')).toBeInTheDocument()
    expect(useAgent).toHaveBeenCalledWith('claude', false)
    fireEvent.click(screen.getByRole('button', { name: 'Use' })) // Codex: limited
    expect(useAgent).toHaveBeenCalledTimes(1)
    const sheet = await screen.findByRole('dialog', { name: 'Use Codex with limited isolation?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use it' }))
    expect(useAgent).toHaveBeenLastCalledWith('codex', true)
    fireEvent.click(screen.getByRole('button', { name: 'Get' }))
    expect(openPage).toHaveBeenCalledWith('https://example.test/gemini')
  })

  it('a refused "Use" says why in the row and stays usable; nothing says connected', async () => {
    const api = fakeApi({ detect: async () => ({ servers: [], keys: [], agents: [{ id: 'claude', name: 'Claude Code', login: 'signed_in', supported: true, acpId: 'claude' }] }), useFound: async () => ({ ok: false, reason: 'Claude Code could not be started.', next: 'Open it once in a terminal.' }) })
    render(<ConnectAI api={api} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Use' })) })
    const row = (await screen.findByText(/Claude Code could not be started\./)).closest('.cai-grow') as HTMLElement
    expect(within(row).getByRole('button', { name: 'Use' })).toBeEnabled()
    expect(screen.queryByText(/Connected/)).toBeNull()
  })
})

describe('the way boxes', () => {
  it('six equal boxes in 2 columns (the setup card, Settings), a logo strip and chevron in 1 column (the side panel); Ready to use only when something was found', async () => {
    const found = { servers: [{ id: 'ollama', name: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', status: 'running' as const, models: [{ id: 'q' }] }], agents: [{ id: 'claude', name: 'Claude Code', login: 'signed_in' as const, supported: true, acpId: 'claude' }, { id: 'codex', name: 'Codex', login: 'signed_in' as const, supported: true, acpId: 'codex' }], keys: [] }
    const { container } = render(<ConnectAI api={fakeApi({ detect: async () => found, agents: async () => [] })} start="ways" layout="auto" columns={2} />)
    await screen.findByText('3 found on this computer')
    const boxes = screen.getAllByRole('button')
    expect(boxes.map(b => b.querySelector('b')?.textContent)).toEqual(['Ready to use', 'Sign in with a plan', 'API key', 'Coding agent', 'Local model', 'Other server'])
    expect(screen.getByText('3 found on this computer')).toBeInTheDocument()
    expect(container.querySelectorAll('.cai-tile .cai-logos svg')).toHaveLength(0) // 2 columns: no logo strip
  })

  it('in 1 column the box shows what was found by name with its marks, and no chevron-less box', async () => {
    const found = { servers: [], keys: [], agents: [{ id: 'claude', name: 'Claude Code', login: 'signed_in' as const, supported: true, acpId: 'claude' }] }
    const { container } = render(<ConnectAI api={fakeApi({ detect: async () => found })} start="ways" layout="auto" columns={1} />)
    expect(await screen.findByText('Claude Code')).toBeInTheDocument()
    expect(container.querySelectorAll('.cai-tile .cai-chev')).toHaveLength(container.querySelectorAll('.cai-tile').length)
    expect(container.querySelector('.cai-tile[data-way="found"] .cai-logos svg')).not.toBeNull()
  })
})

describe('the setup card adapter', () => {
  it('maps the setup actions: the key of a core provider goes to connect-key, a table provider to connect-preset with only its own fields, a found item to use-found by id; failures are plain words', async () => {
    const asked: Array<Record<string, unknown>> = []
    const api = createSetupConnectApi(async req => {
      asked.push(req)
      if (req.action === 'presets') return { ok: true, presets: [{ id: 'groq', name: 'Groq', recipient: 'Groq', needsKey: true, local: false, fields: [{ key: 'apiKey', label: 'API key', kind: 'secret', required: true }], hasCatalog: true, liveModels: true, keyUrl: 'https://console.groq.com/keys' }] }
      if (req.action === 'connect-preset') return { ok: false, error: 'invalid x-api-key', code: 'auth_failed' }
      if (req.action === 'connect-key') return { ok: true, model: 'claude-sonnet-5-5' }
      return { ok: true }
    })
    const entries = await api.providers()
    const anthropic = entries.find(e => e.id === 'anthropic')!, groq = entries.find(e => e.id === 'groq')!
    expect(await api.connectProvider(anthropic, { apiKey: 'sk-ant-x' })).toEqual({ ok: true, model: 'claude-sonnet-5-5' })
    expect(asked.find(r => r.action === 'connect-key')).toEqual({ action: 'connect-key', kind: 'anthropic', apiKey: 'sk-ant-x' })
    const bad = await api.connectProvider(groq, { apiKey: ' k ', model: '', other: '' })
    expect(bad).toMatchObject({ ok: false, reason: 'Groq does not recognize this key.', keyBad: true })
    expect(asked.find(r => r.action === 'connect-preset')).toEqual({ action: 'connect-preset', preset: 'groq', fields: { apiKey: 'k' } })
    await api.useFound({ type: 'key', key: { id: 'openai', name: 'OpenAI', kind: 'openai', envVars: ['OPENAI_API_KEY'], usable: true } })
    expect(asked.find(r => r.action === 'use-found')).toEqual({ action: 'use-found', type: 'key', id: 'openai' })
    api.openPage('https://console.groq.com/keys')
    await Promise.resolve()
    expect(asked.some(r => r.action === 'open-key-page' && r.id === 'groq')).toBe(true)
    api.openPage('https://evil.example') // an address the card supplies is never opened
    await Promise.resolve()
    expect(asked.filter(r => r.action === 'open-key-page')).toHaveLength(1)
  })

  it('a failed check is explained without the provider\'s own developer words', () => {
    expect(explainFailure({ name: 'Ollama', recipient: 'nobody', local: true }, { code: 'connection_failed', error: 'ECONNREFUSED' }, 'http://127.0.0.1:11434')).toMatchObject({ ok: false, reason: 'Couldn’t reach Ollama at http://127.0.0.1:11434.' })
  })
})
