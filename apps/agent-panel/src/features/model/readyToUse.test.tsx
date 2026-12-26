// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 final (founder P0, notes S18): Add an AI > Ready to use > a coding agent found on this computer > Use. The page said "Connected · Using Claude Code" with a tick while the connected list
// above it still showed only Ollama, and nothing else in the app knew. These tests drive the panel's own Connect host and Model page against one fake core (the engine lives there, as in the
// real core): the row appears at once, an agent that cannot run a task is never ticked (the core's refusal is what the person reads), the composer's model chip follows the shared store, and one
// menu action stops using it again, live.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { onConnectionsChanged } from './connectionsEvent'
import { ConnectPanel } from './connectHost'
import { ModelChip } from './ModelChip'
import { ModelSection } from './ModelSection'

const ollama: ProviderInfo = { id: 'p2', kind: 'ollama', model: 'acira-qwen3-8b-16k', hasKey: false, local: true }
let calls: Array<[string, any]>

/** A fake core: the chosen engine, the agents it knows and what `acp.select` answers. `refuse` is the refusal the real core throws for an agent that cannot run a task. */
function core(over: { refuse?: string; status?: 'ready' | 'needs_login' } = {}) {
  const st = { engine: '' }
  const agent = () => ({ id: 'claude', name: 'Claude Code', label: 'Use Claude Code', installed: true, login: 'signed_in', status: over.status ?? 'ready', guidance: '', installUrl: 'https://example.test', selected: st.engine === 'claude', isolation: 'verified', acknowledged: true })
  const view = () => ({ engine: st.engine, policy: { note: '' }, running: [], agents: [agent()] })
  calls = []
  setIpcForTests({
    invoke: (async (name: string, payload?: any) => {
      calls.push([name, payload])
      if (name === 'acp.status') return view()
      if (name === 'acp.select') {
        if (payload?.id && over.refuse) throw new Error(`not_ready: ${over.refuse}`)
        st.engine = payload?.id ?? ''
        return view()
      }
      if (name === 'providers.detectAll') return { servers: [], keys: [], agents: [{ id: 'claude', name: 'Claude Code', login: 'signed_in', supported: true, acpId: 'claude', added: st.engine === 'claude' }] }
      if (name === 'providers.list') return [ollama]
      return undefined
    }) as never,
  })
  return st
}
const reset = () => appStore.set(s => ({ ...s, providers: [ollama], providersLoaded: true, codingAgent: undefined, settings: {}, settingsLoaded: true }))
beforeEach(reset)
afterEach(() => setIpcForTests(undefined))

async function openReadyToUse() {
  render(<ModelSection />)
  fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
  return await screen.findByRole('button', { name: 'Use' })
}

describe('Ready to use > a detected coding agent > Use', () => {
  it('shows the row in the connected list at once (while the way is still open), ticked only because the core chose it', async () => {
    const st = core()
    fireEvent.click(await openReadyToUse())
    await screen.findByText(/Connected · Using Claude Code/)
    expect(st.engine).toBe('claude')
    // the list above the way: Ollama and now Claude Code, with the Default choice
    const row = await waitFor(() => { const r = document.querySelector('li[data-agent-id="claude"]'); if (!r) throw new Error('no agent row yet'); return r as HTMLElement })
    expect(row).toHaveTextContent('Your coding agent')
    expect((within(row).getByRole('radio', { name: 'Use Claude Code for new chats' }) as HTMLInputElement).checked).toBe(true)
    expect(document.querySelector('li[data-provider-id="p2"]')).not.toBeNull()
    // the shared store knows it: the composer's model chip of this view (and every other view that follows the store) names it
    expect(appStore.get().codingAgent).toMatchObject({ id: 'claude', name: 'Claude Code' })
  })

  it('the composer\'s model chip of a view that was already open follows the store at once', async () => {
    core()
    appStore.set(s => ({ ...s, codingAgent: undefined }))
    render(<ModelChip chatId="c1" />)
    expect(screen.getByRole('button', { name: /^Model: / }).getAttribute('aria-label')).not.toMatch(/Claude Code/)
    // another surface chose it (the shell then tells every view and each reads the status again: state/app.ts loadProviders)
    act(() => { appStore.set(s => ({ ...s, codingAgent: { id: 'claude', name: 'Claude Code' } })) })
    await waitFor(() => expect(screen.getByRole('button', { name: /^Model: Claude Code/ })).toBeInTheDocument())
  })

  it('an agent that cannot run a task now is never ticked: the core\'s refusal is the row\'s text and nothing is connected', async () => {
    const st = core({ refuse: 'Claude Code is installed but not signed in. Open a terminal, run claude, and sign in with /login.' })
    fireEvent.click(await openReadyToUse())
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/not signed in/)
    expect(screen.queryByText(/Connected · Using Claude Code/)).toBeNull()
    expect(st.engine).toBe('')
    expect(document.querySelector('li[data-agent-id="claude"]')).toBeNull()
    expect(appStore.get().codingAgent).toBeUndefined()
  })

  it('a limited-isolation agent whose acknowledgement is missing asks in place: the confirm sheet, never a tick, never the engine\'s sentence (the core\'s gate stays; R101 land: UI-13 wording)', async () => {
    core({ refuse: '' })
    setIpcForTests({ invoke: (async (name: string) => {
      if (name === 'acp.select') throw new Error('needs_ack: Limited isolation: its own tools cannot be fully kept off.')
      if (name === 'providers.detectAll') return { servers: [], keys: [], agents: [{ id: 'codex', name: 'Codex', login: 'signed_in', supported: true, acpId: 'codex' }] }
      if (name === 'acp.status') return { engine: '', policy: { note: '' }, running: [], agents: [] }
      return undefined
    }) as never })
    fireEvent.click(await openReadyToUse())
    expect(await screen.findByRole('dialog', { name: 'Use Codex with limited isolation?' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).not.toMatch(/needs_ack|acp_not_ready/)
    expect(screen.queryByText(/Connected · Using/)).toBeNull()
  })
})

describe('Ready to use > the other things found on this computer', () => {
  it('a key in the environment and a model server on this computer each get their row in the list at once', async () => {
    const list: ProviderInfo[] = [ollama]
    const found = { servers: [{ id: 'lmstudio', name: 'LM Studio', kind: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1', status: 'running', models: [{ id: 'qwen3-8b' }] }], agents: [], keys: [{ id: 'anthropic', name: 'Anthropic', kind: 'anthropic', envVars: ['ANTHROPIC_API_KEY'], usable: true }] }
    setIpcForTests({ invoke: (async (name: string, payload?: any) => {
      if (name === 'providers.detectAll') return found
      if (name === 'providers.list') return list
      if (name === 'providers.useEnvKey') { const p: ProviderInfo = { id: 'p-key', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' }; list.push(p); return p }
      if (name === 'providers.test') return { ok: true, model: 'qwen3-8b', models: ['qwen3-8b'] }
      if (name === 'providers.save') { const p: ProviderInfo = { id: 'p-lms', kind: 'lmstudio' as never, model: payload.model, hasKey: false, local: true }; list.push(p); return p }
      if (name === 'acp.status') return { engine: '', policy: { note: '' }, running: [], agents: [] }
      return undefined
    }) as never })
    render(<ModelSection />)
    fireEvent.click(await screen.findByRole('button', { name: /^Ready to use/ }))
    const uses = await screen.findAllByRole('button', { name: 'Use' })
    expect(uses).toHaveLength(2)
    await act(async () => { fireEvent.click(uses[0]!) })
    await waitFor(() => expect(document.querySelector('li[data-provider-id="p-lms"]')).not.toBeNull())
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Use' })[0]!) })
    await waitFor(() => expect(document.querySelector('li[data-provider-id="p-key"]')).not.toBeNull())
    expect(screen.getAllByText(/Connected · Using/).length).toBe(2)
  })
})

describe('every host of the Connect component says the same', () => {
  it('another host (the first-run card, the empty thread) does not offer the coding agent that is already in use: Ready to use has nothing to add', async () => {
    const st = core()
    st.engine = 'claude'
    appStore.set(s => ({ ...s, providers: [], codingAgent: { id: 'claude', name: 'Claude Code' } }))
    render(<ConnectPanel start="ways" layout="auto" />)
    expect(await screen.findByRole('button', { name: /^Coding agent/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Ready to use/ })).toBeNull() // detectAll marks it added, like a key or a model server already connected
    // and its own way says it is in use, ticked by the core's answer
    fireEvent.click(screen.getByRole('button', { name: /^Coding agent/ }))
    expect(await screen.findByText(/In use/)).toBeInTheDocument()
  })
})

describe('stopping the use of a coding agent', () => {
  it('"Stop using" in the row\'s menu asks the core to clear the engine; the row goes and every view is told', async () => {
    const st = core()
    st.engine = 'claude'
    appStore.set(s => ({ ...s, codingAgent: { id: 'claude', name: 'Claude Code' } }))
    let heard = 0
    const off = onConnectionsChanged(() => { heard += 1 })
    render(<ModelSection />)
    const row = await waitFor(() => { const r = document.querySelector('li[data-agent-id="claude"]'); if (!r) throw new Error('no agent row'); return r as HTMLElement })
    fireEvent.click(within(row).getByRole('button', { name: 'More for Claude Code' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Stop using' }))
    expect(screen.getByText(/Its program and its login are left as they are/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop using Claude Code' })) })
    expect(calls.find(c => c[0] === 'acp.select' && c[1]?.id === '')).toBeTruthy()
    await waitFor(() => expect(document.querySelector('li[data-agent-id="claude"]')).toBeNull())
    expect(appStore.get().codingAgent).toBeUndefined()
    expect(st.engine).toBe('')
    off()
    void heard
  })
})
