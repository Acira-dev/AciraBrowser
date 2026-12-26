// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Local models and their memory: "Memory: 16k tokens", Ollama "Prepare model" (only when providers.test says tooSmall, only on a click),
// "Preparing <model> for Acira (more room)..." then "previous -> model, memory 16k tokens", LM Studio warning. Mock backend plus
// custom IPC for the timing-sensitive steps.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { createMockBridge, type MockBridge, type MockOptions } from '../../ipc/mock'
import type { ProviderInfo } from '../../ipc/types'
import { appStore, loadProviders } from '../../state/app'
import { ConnectForm } from './ConnectForm'
import { ConnectPanel } from './connectHost'
import { ModelSection } from './ModelSection'
import { adviceFor, doneText, formatTokens, normalizeContext, prepareModel, prepareWarning, raiseWarning } from './localContext'

const OLLAMA: ProviderInfo = { id: 'p-ol', kind: 'ollama', model: 'llama3.1:8b', baseUrl: 'http://127.0.0.1:11434', hasKey: false, local: true }
const LMS: ProviderInfo = { id: 'p-lm', kind: 'lmstudio', model: 'qwen2.5-14b', baseUrl: 'http://127.0.0.1:1234', hasKey: false, local: true }
const OLLAMA_WARNING = 'Ollama is serving this model with 4,096 tokens; Acira needs at least 12,288. Press "Prepare model" to make a copy with a larger window (nothing is downloaded).'

describe('memory rules', () => {
  it('writes memory as k tokens for the usual sizes', () => {
    expect(formatTokens(16384)).toBe('16k tokens')
    expect(formatTokens(4096)).toBe('4k tokens')
    expect(formatTokens(12288)).toBe('12k tokens')
    expect(formatTokens(10000)).toBe('10,000 tokens')
  })

  it('normalizes what providers.test reports: main’s verdict and plain warning, positive whole numbers only', () => {
    expect(normalizeContext({ served: 4096, max: 40960, tooSmall: true, warning: 'Ollama is serving this model with 4,096 tokens.' })).toEqual({ served: 4096, max: 40960, tooSmall: true, warning: 'Ollama is serving this model with 4,096 tokens.' })
    expect(normalizeContext({ served: -1, max: 'x' })).toBeUndefined()
    expect(normalizeContext(null)).toBeUndefined()
    expect(normalizeContext({ max: 8192 })).toEqual({ max: 8192 })
    expect(normalizeContext({ served: 16384, tooSmall: false })).toEqual({ served: 16384, tooSmall: false })
    expect(normalizeContext({ served: 4096, tooSmall: true, warning: '<b>x</b>‮' })!.warning).toBe('<b>x</b>')
  })

  it('"Prepare model" is for Ollama only and only when main says tooSmall; LM Studio only gets a warning', () => {
    expect(adviceFor('ollama', { served: 4096, tooSmall: true })).toBe('prepare')
    expect(adviceFor('ollama', { served: 16384, tooSmall: false })).toBe('ok')
    expect(adviceFor('ollama', { served: 4096 })).toBe('ok') // main did not say tooSmall: the panel does not guess
    expect(adviceFor('lmstudio', { served: 4096, tooSmall: true })).toBe('raise')
    expect(adviceFor('lmstudio', { served: 8192, tooSmall: false })).toBe('ok')
    expect(adviceFor('ollama', undefined)).toBe('unknown')
    expect(adviceFor('anthropic', { served: 100, tooSmall: true })).toBe('ok')
  })

  it('uses main’s warning text; falls back to its own words only when main sent none', () => {
    expect(prepareWarning('llama3.1:8b', { served: 4096, tooSmall: true, warning: OLLAMA_WARNING })).toBe(OLLAMA_WARNING)
    expect(prepareWarning('llama3.1:8b', { served: 4096, tooSmall: true })).toContain('llama3.1:8b is running in Ollama with room for about 3,000 words')
    expect(raiseWarning('tiny', { served: 2048, max: 4096, tooSmall: true })).toContain('This model can hold up to about 3,000 words of chat.')
  })

  it('success text reads "previous -> model, memory 16k tokens"', () => {
    expect(doneText({ kind: 'done', model: 'acira-llama3.1-8b-16k', numCtx: 16384, created: true, previousModel: 'llama3.1:8b' })).toBe('Done: llama3.1:8b → acira-llama3.1-8b-16k. It now remembers about 12,500 words of chat. Your original model is unchanged.')
    expect(doneText({ kind: 'done', model: 'acira-llama3.1-8b-16k', numCtx: 16384, created: false })).toBe('Done: acira-llama3.1-8b-16k. It now remembers about 12,500 words of chat.')
  })

  it('prepareModel sends only the provider id; done, refused with a reason, thrown (older shell), or malformed', async () => {
    const seen: unknown[] = []
    const run = async (answer: () => unknown) => {
      setIpcForTests({ invoke: (async (_n: string, p: unknown) => { seen.push(p); return answer() }) as never })
      return prepareModel('p-ol')
    }
    expect(await run(() => ({ ok: true, model: 'acira-llama3.1-8b-16k', numCtx: 16384, created: true, previousModel: 'llama3.1:8b' }))).toEqual({ kind: 'done', model: 'acira-llama3.1-8b-16k', numCtx: 16384, created: true, previousModel: 'llama3.1:8b' })
    expect(seen[0]).toEqual({ providerId: 'p-ol' })
    expect(await run(() => ({ ok: false, error: 'Ollama /api/create: HTTP 500' }))).toEqual({ kind: 'failed', message: 'Ollama /api/create: HTTP 500' })
    expect(await run(() => { throw new Error('Channel not allowed') })).toEqual({ kind: 'failed', message: 'Channel not allowed' })
    expect(await run(() => ({ ok: true }))).toEqual({ kind: 'failed', message: 'Ollama did not say why' })
    expect(await run(() => undefined)).toEqual({ kind: 'failed', message: 'Ollama did not say why' })
    setIpcForTests(undefined)
  })
})

describe('Settings > Model: memory of local providers (mock backend)', () => {
  let bridge: MockBridge
  const boot = async (providers: ProviderInfo[], localContext?: MockOptions['localContext']) => {
    bridge = createMockBridge({ speed: 25, providers: providers.map(p => ({ ...p })), localContext })
    window.aciraAgent = bridge
    setIpcForTests(undefined)
    appStore.set(s => ({ ...s, providers: [], providersLoaded: false, settings: {}, localFound: [] }))
    await loadProviders()
  }
  afterEach(() => { delete window.aciraAgent; setIpcForTests(undefined) })
  const called = (name: string) => bridge.calls.filter(c => c.channel === `acira-agent:${name}`)

  it('shows "Memory: 16k tokens" and no warning when Ollama serves enough', async () => {
    await boot([OLLAMA], { ollama: 16384 })
    render(<ModelSection />)
    expect(await screen.findByTestId('local-memory')).toBeInTheDocument()
    expect(screen.queryByTestId('memory-warning')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Prepare model' })).toBeNull()
  })

  it('Ollama tooSmall: main’s plain warning and a Prepare model button; nothing is created until it is pressed', async () => {
    await boot([OLLAMA], { ollama: 4096, max: 131072 })
    render(<ModelSection />)
    expect(await screen.findByText('Remembers about 3,000 words of chat')).toBeInTheDocument()
    const warn = screen.getByTestId('memory-warning')
    expect(warn).toHaveTextContent(OLLAMA_WARNING)
    expect(warn).toHaveTextContent('Nothing is downloaded and your own model is left as it is.')
    await new Promise(r => setTimeout(r, 30))
    expect(called('providers.prepare')).toHaveLength(0)
  })

  it('pressing Prepare model: spinner step, then "previous -> model, memory 16k tokens"; the provider row switches and the warning goes', async () => {
    await boot([OLLAMA], { ollama: 4096 })
    render(<ModelSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare model' }))
    await waitFor(() => expect(called('providers.prepare')).toHaveLength(1))
    expect(called('providers.prepare')[0]!.payload).toEqual({ providerId: 'p-ol' })
    const done = await screen.findByTestId('memory-done')
    expect(done).toHaveTextContent('Done: llama3.1:8b → acira-llama3.1-8b-16k. It now remembers about 12,500 words of chat. Your original model is unchanged.')
    await waitFor(() => expect(appStore.get().providers[0]).toMatchObject({ model: 'acira-llama3.1-8b-16k', contextWindow: 16384 }))
    await waitFor(() => expect(screen.getByTestId('local-memory')).toBeInTheDocument())
    expect(screen.queryByTestId('memory-warning')).toBeNull()
    // the panel never saved anything itself: main switched the row
    expect(called('providers.save')).toHaveLength(0)
  })

  it('a failed preparation says why, keeps the original model and offers Try again (and the env var)', async () => {
    await boot([OLLAMA], { ollama: 4096, prepareFails: 'Ollama /api/create: HTTP 500' })
    render(<ModelSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare model' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Couldn’t prepare llama3.1:8b: Ollama /api/create: HTTP 500. You can also start Ollama with OLLAMA_CONTEXT_LENGTH=16384.")
    expect(appStore.get().providers[0]!.model).toBe('llama3.1:8b')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('LM Studio tooSmall: main’s warning as plain text, how to raise Context Length, Check again; nothing is prepared', async () => {
    await boot([LMS], { lmstudio: 4096, max: 32768 })
    render(<ModelSection />)
    expect(await screen.findByText('Remembers about 3,000 words of chat')).toBeInTheDocument()
    const warn = screen.getByTestId('memory-warning')
    expect(warn).toHaveTextContent('LM Studio is serving this model with 4,096 tokens. Acira needs at least 8,192: raise the context length when you load the model in LM Studio.')
    expect(warn).toHaveTextContent("open the model’s settings, set Context Length to 16384 or more, and load the model again")
    expect(screen.queryByRole('button', { name: 'Prepare model' })).toBeNull()
    expect(called('providers.prepare')).toHaveLength(0)
    const before = called('providers.test').length
    fireEvent.click(within(warn).getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(called('providers.test').length).toBe(before + 1))
  })

  it('LM Studio at 8k or more, and a server that reports nothing, show no warning', async () => {
    await boot([LMS], { lmstudio: 8192 })
    const { unmount } = render(<ModelSection />)
    expect(await screen.findByTestId('local-memory')).toBeInTheDocument()
    expect(screen.queryByTestId('memory-warning')).toBeNull()
    unmount()
    await boot([OLLAMA])
    render(<ModelSection />)
    await waitFor(() => expect(screen.queryByText('Checking memory...')).toBeNull())
    expect(screen.queryByTestId('local-memory')).toBeNull()
  })

  it('a provider row that carries only contextWindow still shows its memory', async () => {
    await boot([{ ...OLLAMA, contextWindow: 16384 }])
    render(<ModelSection />)
    expect(await screen.findByTestId('local-memory')).toBeInTheDocument()
    expect(screen.queryByTestId('memory-warning')).toBeNull()
  })

  it('hosted providers have no memory row', async () => {
    await boot([{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }], { ollama: 4096 })
    render(<ModelSection />)
    await screen.findAllByText(/Claude Sonnet 4\.5/)
    expect(screen.queryByTestId('local-memory')).toBeNull()
  })
})

describe('Prepare model: the wait (custom IPC)', () => {
  let invoke: ReturnType<typeof vi.fn>
  afterEach(() => setIpcForTests(undefined))

  it('shows "Preparing <model> for Acira (more room)..." with the wait, no second press, until main answers', async () => {
    let finish: (v: unknown) => void = () => undefined
    let tests = 0
    invoke = vi.fn(async (name: string) => {
      if (name === 'providers.test') return { ok: true, context: tests++ === 0 ? { served: 4096, tooSmall: true, warning: OLLAMA_WARNING } : { served: 16384, tooSmall: false } }
      if (name === 'providers.prepare') return new Promise(r => { finish = r })
      if (name === 'providers.list') return [{ ...OLLAMA, model: 'acira-llama3.1-8b-16k', contextWindow: 16384 }]
      return { ok: true }
    })
    setIpcForTests({ invoke: invoke as never })
    appStore.set(s => ({ ...s, providers: [OLLAMA], providersLoaded: true, settings: {} }))
    render(<ModelSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare model' }))
    const busy = await screen.findByTestId('memory-preparing')
    expect(busy).toHaveTextContent('Preparing llama3.1:8b for Acira (more room)... This can take up to a minute.')
    expect(screen.queryByRole('button', { name: 'Prepare model' })).toBeNull()
    expect(invoke.mock.calls.filter(c => c[0] === 'providers.prepare')).toHaveLength(1)
    await act(async () => { finish({ ok: true, model: 'acira-llama3.1-8b-16k', numCtx: 16384, created: false, previousModel: 'llama3.1:8b' }) })
    expect(await screen.findByTestId('memory-done')).toHaveTextContent('Done: llama3.1:8b → acira-llama3.1-8b-16k. It now remembers about 12,500 words of chat.')
    expect(screen.queryByTestId('memory-preparing')).toBeNull()
  })
})

describe('connecting a local model never creates anything', () => {
  let invoke: ReturnType<typeof vi.fn>
  const install = (handlers: Record<string, (p: any) => unknown>) => {
    invoke = vi.fn(async (name: string, payload?: unknown) => handlers[name]?.(payload))
    setIpcForTests({ invoke: invoke as never })
  }
  beforeEach(() => appStore.set(s => ({ ...s, providers: [], providersLoaded: true, localFound: [], settings: {}, toast: undefined, view: 'chat', settingsSection: undefined })))
  afterEach(() => setIpcForTests(undefined))
  const saved = () => invoke.mock.calls.filter(c => c[0] === 'providers.save').map(c => c[1])
  const noPrepare = () => expect(invoke.mock.calls.some(c => c[0] === 'providers.prepare')).toBe(false)

  it('Ollama too small: it connects the model as chosen, tells the person, and offers Open Model settings; no prepare call', async () => {
    install({
      'providers.test': () => ({ ok: true, models: ['qwen3:8b'], context: { served: 4096, max: 40960, tooSmall: true, warning: OLLAMA_WARNING } }),
      'providers.save': (p: any) => ({ id: 'prov-1', ...p, hasKey: false }), 'providers.list': () => [],
    })
    render(<ConnectForm kind="ollama" foundModels={['qwen3:8b']} foundBaseUrl="http://127.0.0.1:11434" />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(saved()).toHaveLength(1))
    expect(saved()[0]).toEqual({ kind: 'ollama', model: 'qwen3:8b', baseUrl: 'http://127.0.0.1:11434' })
    noPrepare()
    const toast = appStore.get().toast!
    expect(toast.text).toBe(`Connected. ${OLLAMA_WARNING}`)
    expect(toast.action?.label).toBe('Open Model settings')
    toast.action!.run()
    // 98 D13: Settings is the browser's Settings › Acira page; "model" is its Model page. No sheet opens over the chat.
    expect(appStore.get()).toMatchObject({ view: 'chat', settingsSection: 'model' })
    expect(invoke).toHaveBeenCalledWith('shell.expand', { openSettings: 'model' })
  })

  it('enough memory, or a server that does not report it: connects quietly', async () => {
    install({ 'providers.test': () => ({ ok: true, models: ['qwen3:8b'], context: { served: 16384, tooSmall: false } }), 'providers.save': (p: any) => ({ id: 'x', ...p }), 'providers.list': () => [] })
    const { unmount } = render(<ConnectForm kind="ollama" foundModels={['qwen3:8b']} />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(saved()).toHaveLength(1))
    expect(appStore.get().toast?.text).toBe('Ollama is connected.')
    unmount()
    install({ 'providers.test': () => ({ ok: true, models: ['qwen3:8b'] }), 'providers.save': (p: any) => ({ id: 'x', ...p }), 'providers.list': () => [] })
    render(<ConnectForm kind="ollama" foundModels={['qwen3:8b']} />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(saved()).toHaveLength(1))
    expect(appStore.get().toast?.text).toBe('Ollama is connected.')
    noPrepare()
  })

  it('LM Studio too small: connects and the toast carries main’s warning and how to raise Context Length', async () => {
    install({
      'providers.test': () => ({ ok: true, models: ['qwen2.5-14b'], context: { served: 4096, max: 32768, tooSmall: true, warning: 'LM Studio is serving this model with 4,096 tokens. Acira needs at least 8,192: raise the context length when you load the model in LM Studio.' } }),
      'providers.save': (p: any) => ({ id: 'x', ...p }), 'providers.list': () => [],
    })
    render(<ConnectForm kind="lmstudio" foundModels={['qwen2.5-14b']} foundBaseUrl="http://127.0.0.1:1234" />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(saved()).toHaveLength(1))
    noPrepare()
    expect(appStore.get().toast?.text).toContain('LM Studio is serving this model with 4,096 tokens.')
    expect(appStore.get().toast?.text).toContain('set Context Length to 16384 or more')
    expect(appStore.get().toast?.action).toBeUndefined()
  })

  it('first run, found local server: the same quiet connect, nothing prepared, and the caution is said under the row', async () => {
    install({
      'providers.detectAll': () => ({ servers: [{ id: 'ollama', name: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', status: 'running', models: [{ id: 'qwen3:8b' }] }], agents: [], keys: [] }),
      'providers.test': () => ({ ok: true, models: ['qwen3:8b'], context: { served: 4096, tooSmall: true } }),
      'providers.save': (p: any) => ({ id: 'x', ...p }), 'providers.list': () => [],
    })
    render(<ConnectPanel start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use' }))
    await waitFor(() => expect(saved()).toHaveLength(1))
    expect(saved()[0]).toMatchObject({ model: 'qwen3:8b' })
    noPrepare()
    expect(await screen.findByText(/qwen3:8b is running in Ollama with room for about 3,000 words/)).toBeInTheDocument()
  })
})
