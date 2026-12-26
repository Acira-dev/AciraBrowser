// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { ConnectForm } from './ConnectForm'
import { ConnectPanel } from './connectHost'
import { detectKind, disclosureFor, maskedKey } from './providerTemplates'

let calls: Array<[string, any]>
function mockIpc(handlers: Record<string, (p: any) => unknown>) {
  calls = []
  setIpcForTests({ invoke: (async (name: string, payload?: unknown) => { calls.push([name, payload]); return handlers[name]?.(payload) }) as never })
}

beforeEach(() => appStore.set(s => ({ ...s, providers: [], providersLoaded: true, localFound: [], settings: {} })))

describe('provider templates', () => {
  it('detects the provider from the key prefix', () => {
    expect(detectKind('sk-ant-api03-abc')).toBe('anthropic')
    expect(detectKind('sk-or-v1-abc')).toBe('openrouter')
    expect(detectKind('AIzaSyabc')).toBe('google')
    expect(detectKind('sk-proj-abc')).toBe('openai')
    expect(detectKind('hello')).toBeUndefined()
  })
  it('discloses where page text goes, per provider, and that local models stay local', () => {
    expect(disclosureFor('anthropic')).toBe('Keys stay on this computer, encrypted by Windows. Page text and screenshots go to Anthropic while Acira works.')
    expect(disclosureFor('ollama')).toBe('Everything stays on this computer.')
    expect(maskedKey('3f9a')).toBe('Key saved · ends in 3f9a')
  })
})

// R101 UI-2: the first run is the shared Connect component (features/connect-ai) through the panel's host adapter. The same flows as before, through its views.
async function openProvider(name: RegExp | string) {
  render(<ConnectPanel start="ways" layout="auto" />)
  fireEvent.click(await screen.findByRole('button', { name: /^API key/ }))
  fireEvent.click(await screen.findByRole('button', { name: typeof name === 'string' ? new RegExp(`^${name}`) : name }))
  return await screen.findByLabelText('API key')
}
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }

describe('first run (S1): Connect your AI', () => {
  it('shows the entry first, then the ways; nothing is open and no field has focus', async () => {
    mockIpc({ 'providers.detectAll': () => ({ servers: [], agents: [], keys: [] }), 'acp.status': () => ({ engine: '', agents: [] }) })
    render(<ConnectPanel start="entry" layout="fill" />)
    expect(screen.getByText('Connect your AI to start')).toBeInTheDocument()
    expect(screen.queryByLabelText('API key')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    for (const n of [/^Sign in with a plan/, /^API key/, /^Coding agent/, /^Local model/, /^Other server/]) expect(await screen.findByRole('button', { name: n })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Ready to use/ })).toBeNull() // nothing was found on this computer
    expect(document.activeElement instanceof HTMLInputElement).toBe(false)
  })

  it('"Ready to use" appears only when the scan found something', async () => {
    mockIpc({ 'providers.detectAll': () => ({ servers: [{ id: 'ollama', name: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', status: 'running', models: [{ id: 'qwen3:8b' }] }], agents: [], keys: [] }) })
    render(<ConnectPanel start="ways" layout="auto" />)
    expect(await screen.findByRole('button', { name: /^Ready to use/ })).toBeInTheDocument()
  })

  it('pasting a key: Connect tests then saves, the key goes out once and the field is cleared; the first AI becomes the default', async () => {
    mockIpc({
      'providers.detectAll': () => undefined,
      'providers.test': () => ({ ok: true, models: ['claude-sonnet-4-5'] }),
      'providers.save': (p: any) => ({ id: 'prov-9', kind: p.kind, model: p.model, hasKey: true, keyLast4: p.apiKey.slice(-4) }),
      'providers.list': () => [{ id: 'prov-9', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: 'f9a1' }],
    })
    const key = (await openProvider('Anthropic')) as HTMLInputElement
    expect(key.type).toBe('password')
    expect(document.activeElement).not.toBe(key) // nothing is focused on mount
    fireEvent.change(key, { target: { value: 'sk-ant-secret-key-f9a1' } })
    await press('Connect')
    expect(calls.map(c => c[0]).filter(n => n.startsWith('providers.') && !['providers.detectAll', 'providers.presets'].includes(n))).toEqual(['providers.test', 'providers.save', 'providers.list'])
    expect(calls.find(c => c[0] === 'providers.save')![1]).toMatchObject({ kind: 'anthropic', apiKey: 'sk-ant-secret-key-f9a1' })
    expect(await screen.findByText(/Connected\. Acira will use/)).toBeInTheDocument()
    expect((screen.getByLabelText('API key') as HTMLInputElement).value).not.toContain('secret')
    expect(calls.find(c => c[0] === 'settings.set')![1]).toEqual({ key: 'defaultProviderId', value: 'prov-9' })
    expect(JSON.stringify(appStore.get())).not.toContain('secret-key') // the key never lands in panel state
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
  })

  it('names the provider and its reason when the key is rejected, focuses the field, and offers Connect again', async () => {
    mockIpc({ 'providers.detectAll': () => undefined, 'providers.test': () => ({ ok: false, error: 'invalid x-api-key' }) })
    const key = await openProvider('Anthropic')
    fireEvent.change(key, { target: { value: 'sk-ant-bad' } })
    await press('Connect')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Anthropic does not recognize this key.')
    expect(alert).toHaveTextContent('Check for a missing character or a space, or make a new key.')
    await act(async () => { await new Promise(r => setTimeout(r, 5)) })
    expect(document.activeElement).toBe(screen.getByLabelText('API key')) // the field is ready for a new key
    expect(calls.some(c => c[0] === 'providers.save')).toBe(false)
  })

  it('AC-03: hosted providers guess NO model: the test goes out without one, and the model that PASSED (picked by main from the catalog) is what gets saved', async () => {
    mockIpc({
      'providers.detectAll': () => undefined,
      'providers.test': () => ({ ok: true, model: 'gemini-3.5-flash', models: ['gemini-3.5-flash', 'gemini-3.1-pro-preview'] }),
      'providers.save': (p: any) => ({ id: 'prov-g', kind: p.kind, model: p.model, hasKey: true }),
      'providers.list': () => [],
    })
    fireEvent.change(await openProvider('Google Gemini'), { target: { value: 'AIzaSy-free-tier-key' } })
    await press('Connect')
    const test = calls.find(c => c[0] === 'providers.test')![1]
    expect(test.kind).toBe('google')
    expect(test.model).toBeUndefined() // no stale hard-coded id (gemini-2.5-pro) leaves the panel
    expect(calls.find(c => c[0] === 'providers.save')![1]).toMatchObject({ kind: 'google', model: 'gemini-3.5-flash' })
  })

  it('AC-03: "key works, quota exceeded" is a success with a note, never an invalid-key error', async () => {
    mockIpc({
      'providers.detectAll': () => undefined,
      'providers.test': () => ({ ok: true, keyWorks: true, quotaExceeded: true, model: 'gemini-3.5-flash', warning: 'Your key works, but its quota is used up for the models I tried (Quota exceeded). Runs will fail until the quota resets.' }),
      'providers.save': (p: any) => ({ id: 'prov-q', kind: p.kind, model: p.model, hasKey: true }),
      'providers.list': () => [],
    })
    fireEvent.change(await openProvider('Google Gemini'), { target: { value: 'AIzaSy-quota-key' } })
    await press('Connect')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(calls.some(c => c[0] === 'providers.save')).toBe(true)
    expect(await screen.findByText(/Your key works, but its quota is used up/)).toBeInTheDocument()
  })

  it('R101 SEC-L2b (K6): a model server that other computers can reach is said in the note under "Connected" (a success, not an error)', async () => {
    mockIpc({
      'providers.detectAll': () => undefined,
      'providers.test': () => ({ ok: true, model: 'gemini-3.5-flash', exposure: { id: 'say.provider.on_network' } }),
      'providers.save': (p: any) => ({ id: 'prov-x', kind: p.kind, model: p.model, hasKey: true }),
      'providers.list': () => [],
    })
    fireEvent.change(await openProvider('Google Gemini'), { target: { value: 'AIzaSy-key' } })
    await press('Connect')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(calls.some(c => c[0] === 'providers.save')).toBe(true)
    expect(await screen.findByText(/This model server is on your network, not on this computer/)).toBeInTheDocument()
  })

  it('AC-03: only an auth failure says the key is wrong; a timeout or an unreachable provider says that instead', async () => {
    mockIpc({ 'providers.detectAll': () => undefined, 'providers.test': () => ({ ok: false, code: 'timeout', error: 'Timed out after 15s waiting for google' }) })
    fireEvent.change(await openProvider('Google Gemini'), { target: { value: 'AIzaSy-key' } })
    await press('Connect')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Couldn’t reach Google.')
    expect(alert).not.toHaveTextContent('does not recognize this key')
  })

  it('a local server needs no key: it is connected from the scan with its first model, never a guessed one', async () => {
    mockIpc({
      'providers.detectAll': () => ({ servers: [{ id: 'ollama', name: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', status: 'running', models: [{ id: 'llama3.1:8b' }, { id: 'qwen2.5:14b' }] }], agents: [], keys: [] }),
      'providers.test': () => ({ ok: true }),
      'providers.save': (p: any) => ({ id: 'prov-l', kind: p.kind, model: p.model, hasKey: false, local: true }),
      'providers.list': () => [],
    })
    render(<ConnectPanel start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Use' })) })
    expect(calls.find(c => c[0] === 'providers.test')![1]).toMatchObject({ kind: 'ollama', model: 'llama3.1:8b', baseUrl: 'http://127.0.0.1:11434' })
    expect(calls.find(c => c[0] === 'providers.save')![1]).toMatchObject({ kind: 'ollama', model: 'llama3.1:8b', baseUrl: 'http://127.0.0.1:11434' })
    expect(calls.find(c => c[0] === 'providers.save')![1].apiKey).toBeUndefined()
    expect(await screen.findByText(/Connected · Using/)).toBeInTheDocument()
  })
})

describe('replace key', () => {
  it('keeps the saved key when the field is left empty', async () => {
    mockIpc({ 'providers.test': () => ({ ok: true }), 'providers.save': () => ({ id: 'p1', kind: 'openai', model: 'gpt-5', hasKey: true }), 'providers.list': () => [] })
    const onConnected = vi.fn()
    render(<ConnectForm kind="openai" replace={{ id: 'p1', kind: 'openai', model: 'gpt-5', hasKey: true, keyLast4: '1234' }} submitLabel="Replace key" onConnected={onConnected} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Replace key' })) })
    expect(calls.find(c => c[0] === 'providers.save')![1]).toMatchObject({ id: 'p1', model: 'gpt-5' })
    expect(calls.find(c => c[0] === 'providers.save')![1].apiKey).toBeUndefined()
    expect(onConnected).toHaveBeenCalled()
  })
})
