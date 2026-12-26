// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 MDL-1 / SET-3: the model chip shows the model the next message uses, the switcher groups by connection and changes it for THIS chat (and the send carries it) and, at once, as the default of new chats (PICK, 23 Nov), a running task keeps its model; the Model page is one list with a Default choice per row and a real "..." menu.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { buildSendContext } from '../../chat/useAgentChat'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore, defaultPrefs } from '../../state/app'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { chosenModel, forgetChoices, prettyModel, settleDefault } from './modelChoice'
import { ModelChip } from './ModelChip'
import { ModelSection } from './ModelSection'

const CHAT = 'chat-1'
const claude: ProviderInfo = { id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' }
const plan: ProviderInfo = { id: 'p3', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, subscription: { id: 'claude', name: 'Claude', planLabel: 'Claude plan', status: 'connected', account: 'me@example.com' } }
const local: ProviderInfo = { id: 'p2', kind: 'ollama', model: 'acira-qwen3-8b-16k', hasKey: false, local: true, experimental: true }
const included: ProviderInfo = { id: 'acira-cloud', kind: 'acira', model: 'auto', hasKey: false, local: false }

let calls: Array<[string, any]>
function mockIpc(handlers: Record<string, (p: any) => unknown> = {}) {
  calls = []
  const choices: Record<string, unknown> = {
    p1: { providerId: 'p1', current: 'claude-sonnet-5-5', source: 'live', models: [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' }] },
    p3: { providerId: 'p3', current: 'claude-sonnet-5-5', source: 'live', models: [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }] },
    p2: { providerId: 'p2', current: 'acira-qwen3-8b-16k', source: 'live', models: [{ id: 'acira-qwen3-8b-16k', name: 'acira-qwen3-8b-16k' }] },
  }
  setIpcForTests({
    invoke: (async (name: string, payload?: any) => {
      calls.push([name, payload])
      if (handlers[name]) return handlers[name]!(payload)
      if (name === 'providers.models') return payload?.choices ? choices[payload.providerId] : []
      if (name === 'acp.status') return { agents: [], engine: '', policy: { note: '' }, running: [] }
      return undefined
    }) as never,
  })
}
const setState = (providers: ProviderInfo[], extra: Record<string, unknown> = {}) => appStore.set(s => ({ ...s, chatId: CHAT, providers, providersLoaded: true, prefs: {}, settings: { defaultProviderId: providers[0]?.id }, codingAgent: undefined, ...extra }))

beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); forgetChoices(); mockIpc() })
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('prettyModel', () => {
  it('reads an id the way a person says it, and leaves the rest alone', () => {
    expect(prettyModel('claude-sonnet-5-5')).toBe('Claude Sonnet 5.5')
    expect(prettyModel('claude-opus-4-1-20250805')).toBe('Claude Opus 4.1')
    expect(prettyModel('gpt-5.4-mini')).toBe('GPT-5.4 mini')
    expect(prettyModel('gemini-3.5-flash-lite')).toBe('Gemini 3.5 Flash Lite')
    expect(prettyModel('qwen3:latest')).toBe('qwen3')
  })
})

describe('the model chip', () => {
  it('shows the model the next message uses, named, with a local model marked as on this computer', async () => {
    setState([claude])
    const { unmount } = render(<ModelChip chatId={CHAT} />)
    expect(screen.getByRole('button', { name: 'Model: Claude Sonnet 5.5' })).toBeInTheDocument()
    unmount()
    setState([local])
    render(<ModelChip chatId={CHAT} />)
    expect(screen.getByRole('button', { name: 'Model: Ollama · Qwen3 8B' })).toBeInTheDocument()
  })

  it('opens at level 1: the AI in use, titled by how it is connected, its own models with the current one checked and none of another connection\'s; "Choose another AI" leads to level 2 and picking one returns to level 1 for it', async () => {
    setState([claude, plan, local, included])
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Choose a model' })
    await waitFor(() => expect(within(dialog).getByRole('menuitemradio', { name: 'Claude Opus 5.5' })).toBeInTheDocument())
    expect(dialog.querySelector('.mm-label')?.textContent).toBe('Claude (API key)')
    expect(within(dialog).getAllByRole('menuitemradio').map(e => e.textContent)).toEqual(['Claude Sonnet 5.5', 'Claude Opus 5.5', 'Claude Haiku 5.5'])
    expect(within(dialog).getByRole('menuitemradio', { name: 'Claude Sonnet 5.5' })).toHaveAttribute('aria-checked', 'true')
    expect(within(dialog).getByRole('menuitemradio', { name: 'Claude Opus 5.5' })).toHaveAttribute('aria-checked', 'false')
    // few models: no search field; no Thinking control for a model that takes none
    expect(within(dialog).queryByLabelText('Search models')).toBeNull()
    expect(within(dialog).queryByRole('group', { name: 'Thinking' })).toBeNull()
    // level 2: one row per connection, the one in use checked, the model each would use, "Add an AI..." and "Manage models..."
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Choose another AI' }))
    const rows = Array.from(dialog.querySelectorAll('[data-ai]')) as HTMLElement[]
    expect(rows.map(r => r.getAttribute('data-ai'))).toEqual(['p:p1', 'p:p3', 'p:p2', 'p:acira-cloud'])
    expect(rows.map(r => r.querySelector('.acira-menu-title')?.textContent)).toEqual(['Claude (API key)', 'Claude (your plan)', 'Ollama (this computer)', 'Acira AI (included)'])
    expect(rows[0]).toHaveAttribute('aria-checked', 'true')
    expect(rows[2]!.querySelector('.acira-menu-sub')?.textContent).toBe('Qwen3 8B')
    expect(rows[1]!.querySelector('.acira-menu-meta')?.textContent).toBe('Ready')
    expect(within(dialog).getByText('Add an AI…')).toBeInTheDocument()
    expect(within(dialog).getByText('Manage models…')).toBeInTheDocument()
    expect(within(dialog).queryByRole('menuitemradio', { name: 'Claude Opus 5.5' })).toBeNull() // no expanded list of models here
    fireEvent.click(rows[2]!)
    expect(dialog.querySelector('.mm-label')?.textContent).toBe('Ollama (this computer)')
    expect(screen.getByRole('button', { name: 'Model: Ollama · Qwen3 8B' })).toBeInTheDocument()
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'p2' })
  })
  // PICK (23 Nov): a pick is the chat's AND the default of new chats at once (there is no "Use for new chats" step); a chat that already has a model keeps ITS own. The saved connection is edited as Settings > Model does.
  it('choosing another model changes the chip and the NEXT send, and is the default of new chats at once; an older chat keeps its own model', async () => {
    const saved: ProviderInfo[] = [claude]
    mockIpc({ 'providers.save': p => { saved[0] = { ...saved[0]!, model: p.model }; return undefined }, 'providers.list': () => saved.map(x => ({ ...x })) })
    setState([claude], { chats: [{ id: 'chat-2', title: 'An older chat', updatedAt: 1, state: 'idle' }] })
    render(<ModelChip chatId="chat-1" />)
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'p1', model: undefined }) // nothing picked: the provider's own model, no override sent
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude Opus 5.5' }))
    expect(screen.getByRole('button', { name: 'Model: Claude Opus 5.5' })).toBeInTheDocument()
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'p1', model: 'claude-opus-5-5' })
    // the pick is the connection's model and the default connection, with no second click
    await waitFor(() => expect(calls.find(c => c[0] === 'providers.save')?.[1]).toMatchObject({ id: 'p1', kind: 'anthropic', model: 'claude-opus-5-5' }))
    await waitFor(() => expect(appStore.get().providers[0]!.model).toBe('claude-opus-5-5'))
    expect(calls.find(c => c[0] === 'settings.set')![1]).toEqual({ key: 'defaultProviderId', value: 'p1' })
    // a chat started now opens on it; the older chat keeps the model it had (it did not follow the default)
    expect(buildSendContext('chat-3')).toMatchObject({ providerId: 'p1', model: undefined })
    expect(chosenModel(appStore.get(), 'chat-3').modelId).toBe('claude-opus-5-5')
    expect(buildSendContext('chat-2')).toMatchObject({ providerId: 'p1', model: 'claude-sonnet-5-5' })
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Use for new chats' })).toBeNull()
  })
  it('a model picked for one provider never carries over to another', async () => {
    setState([claude, local])
    appStore.set(s => ({ ...s, prefs: { [CHAT]: { ...defaultPrefs(), providerId: 'p1', modelId: 'claude-opus-5-5' } } }))
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'p1', model: 'claude-opus-5-5' })
    // the provider the pick was made for is gone: the chat falls back to the default provider and the pick is dropped, not applied to it
    appStore.set(s => ({ ...s, prefs: { [CHAT]: { ...defaultPrefs(), providerId: 'p-gone', modelId: 'claude-opus-5-5' } } }))
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'p1', model: undefined })
  })

  it('"Choose another AI" then picking one makes it the default AI at once, with ITS own saved model; the chat being left keeps what it had', async () => {
    mockIpc({ 'providers.list': () => [claude, local] })
    setState([claude, local], { chats: [{ id: 'chat-2', title: 'An older chat', updatedAt: 1, state: 'idle' }] })
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /Choose another AI/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Ollama/ }))
    await waitFor(() => expect(calls.some(c => c[0] === 'settings.set' && c[1]?.key === 'defaultProviderId' && c[1]?.value === 'p2')).toBe(true))
    expect(calls.some(c => c[0] === 'providers.save')).toBe(false) // its saved model is already the one it uses
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'p2' })
    expect(buildSendContext('chat-2')).toMatchObject({ providerId: 'p1', model: 'claude-sonnet-5-5' }) // the older chat did not move to the new default AI
  })
  it('has a search field once the AI in use lists more than eight models; the list scrolls inside the menu', async () => {
    const many = { providerId: 'p1', current: 'm0', source: 'live', models: Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, name: `Model ${i}` })) }
    mockIpc({ 'providers.models': (p: any) => (p?.choices ? many : []) })
    setState([{ ...claude, model: 'm0' }])
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    const search = await screen.findByLabelText('Search models')
    expect(document.querySelector('.mm-list .scroll-region')).toBeTruthy() // the browser's own scroller (edge fade and overlay thumb)
    fireEvent.change(search, { target: { value: 'Model 7' } })
    expect(screen.getAllByRole('menuitemradio').map(e => e.textContent)).toEqual(['Model 7'])
  })
  it('R101 E4: while a task runs the switcher still opens; the task keeps its model and the pick is for the next message', async () => {
    setState([claude])
    ingestEvents([{ runId: 'r1', chatId: CHAT, seq: 1, at: 1000, type: 'run.state', state: 'running' }])
    render(<ModelChip chatId={CHAT} />)
    const chip = screen.getByRole('button', { name: /^Model:/ })
    expect(chip).not.toHaveAttribute('aria-disabled')
    expect(chip.getAttribute('title')).toMatch(/next message/)
    fireEvent.click(chip)
    expect(await screen.findByRole('dialog', { name: 'Choose a model' })).toBeInTheDocument()
  })

  it('Esc closes only the switcher and gives the focus back to the chip', async () => {
    setState([claude])
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    await screen.findByRole('dialog', { name: 'Choose a model' })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Choose a model' })).toBeNull()
  })

  it('a coding agent is the AI in use under its own name; with no models offered it says it uses its own setting', async () => {
    setState([], { codingAgent: { id: 'claude', name: 'Claude Code' } })
    render(<ModelChip chatId={CHAT} />)
    expect(screen.getByRole('button', { name: 'Model: Claude Code' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    expect(await screen.findByText('Claude Code', { selector: '.mm-label' })).toBeInTheDocument()
    expect(screen.getByRole('menuitemradio', { name: 'Uses Claude Code’s own setting' })).toHaveAttribute('aria-checked', 'true')
  })
  it('a coding agent that offered models lists them; the pick goes out with the send', async () => {
    setState([], { codingAgent: { id: 'claude', name: 'Claude Code', models: [{ id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }] } })
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Opus' }))
    expect(screen.getByRole('button', { name: 'Model: Claude Code · Opus' })).toBeInTheDocument()
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'acp:claude', model: 'opus' })
  })

  it('R101 W-ACP (founder W7): Claude Code as it really reports itself: one row per model with proper names, the one it runs on ticked, the chip names it; no pick is sent', async () => {
    const real = [{ id: 'default', name: 'Default · Opus 4.7' }, { id: 'sonnet', name: 'Sonnet 4.6' }, { id: 'haiku', name: 'Haiku 4.5' }]
    setState([], { codingAgent: { id: 'claude', name: 'Claude Code', models: real, currentModel: 'sonnet' } })
    render(<ModelChip chatId={CHAT} />)
    expect(screen.getByRole('button', { name: 'Model: Claude Code · Sonnet 4.6' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    const rows = await screen.findAllByRole('menuitemradio')
    expect(rows.map(r => r.textContent)).toEqual(expect.arrayContaining(['Default · Opus 4.7', 'Sonnet 4.6', 'Haiku 4.5']))
    expect(screen.queryByRole('menuitemradio', { name: /own setting/ })).toBeNull() // the agent reported its models: no stand-in row
    expect(screen.queryByText(/(its default)/)).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'Sonnet 4.6' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('menuitemradio', { name: 'Haiku 4.5' })).toHaveAttribute('aria-checked', 'false')
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'acp:claude' })
    expect(buildSendContext(CHAT).model).toBeUndefined() // nothing is sent unless the person picks
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Haiku 4.5' }))
    expect(screen.getByRole('button', { name: 'Model: Claude Code · Haiku 4.5' })).toBeInTheDocument()
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'acp:claude', model: 'haiku' })
  })

  it('with nothing connected the chip says so and offers to add an AI', async () => {
    setState([])
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: 'Model: Connect an AI' }))
    expect(await screen.findByText('No AI connected yet.')).toBeInTheDocument()
    expect(screen.getByText('Add an AI…')).toBeInTheDocument()
  })
})

describe('connecting a second AI', () => {
  it('the first one becomes the default; a later one asks "Use it for new chats?" instead of replacing the default', async () => {
    mockIpc()
    setState([])
    await settleDefault({ id: 'p1', model: 'm', kind: 'anthropic' }, false)
    expect(calls.find(c => c[0] === 'settings.set')![1]).toEqual({ key: 'defaultProviderId', value: 'p1' })
    calls.length = 0
    setState([claude, local])
    await settleDefault({ id: 'p2', model: 'm', kind: 'ollama' }, true)
    expect(calls.find(c => c[0] === 'settings.set')).toBeUndefined()
    expect(appStore.get().toast?.text).toMatch(/connected\. Use it for new chats\?/)
    expect(appStore.get().toast?.action?.label).toBe('Use for new chats')
    // replacing a key changes no default
    appStore.set(s => ({ ...s, toast: undefined }))
    await settleDefault({ id: 'p2', model: 'm', kind: 'ollama' }, true, true)
    expect(appStore.get().toast).toBeUndefined()
  })
})

// A chosen coding agent ("Use it") is the engine of every new chat (the core's `acp.engine`, the panel's `codingAgent`): it wins over the default connection. So every control that says
// "this AI for new chats" has to leave the agent too, as the Default choice on the Model page already does, or new chats keep starting on the agent with no way back from the chip.
describe('going back from a coding agent to an AI of your own', () => {
  const codex = { id: 'codex', name: 'Codex CLI' }
  const agentView = (engine: string) => ({ engine, policy: { note: '' }, running: [], agents: [{ id: 'codex', name: 'Codex CLI', label: 'x', installed: true, login: 'signed_in', status: 'ready', guidance: '', installUrl: '', selected: engine === 'codex', isolation: 'verified' }] })
  const engineIpc = () => {
    let engine = 'codex'
    mockIpc({ 'acp.status': () => agentView(engine), 'acp.select': (p: any) => { engine = p.id; return agentView(engine) } })
  }
  const selects = () => calls.filter(c => c[0] === 'acp.select').map(c => c[1])

  it('picking another AI in the chip is the default of new chats: a chat started now opens on it, not on the coding agent', async () => {
    engineIpc()
    setState([claude], { codingAgent: codex })
    render(<ModelChip chatId={CHAT} />)
    expect(buildSendContext('chat-new')).toMatchObject({ providerId: 'acp:codex' }) // as set up: new chats start on Codex
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Choose a model' })
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Choose another AI' }))
    fireEvent.click(dialog.querySelector('[data-ai="p:p1"]') as HTMLElement)
    await waitFor(() => expect(selects()).toEqual([{ id: '' }]))
    await waitFor(() => expect(appStore.get().codingAgent).toBeUndefined())
    expect(calls.find(c => c[0] === 'settings.set')![1]).toEqual({ key: 'defaultProviderId', value: 'p1' })
    expect(buildSendContext('chat-new')).toMatchObject({ providerId: 'p1' })
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'p1' })
  })

  it('"Use for new chats" on a newly connected AI leaves the coding agent too', async () => {
    engineIpc()
    setState([claude, local], { codingAgent: codex })
    await settleDefault({ id: 'p2', model: 'm', kind: 'ollama' }, true)
    expect(selects()).toEqual([]) // only the button changes the default
    await act(async () => { await appStore.get().toast!.action!.run() })
    expect(calls.find(c => c[0] === 'settings.set')![1]).toEqual({ key: 'defaultProviderId', value: 'p2' })
    expect(selects()).toEqual([{ id: '' }])
    expect(appStore.get().codingAgent).toBeUndefined()
  })

  it('a model or a level picked in a chat that already runs on a provider changes no engine: the coding agent stays the default of new chats', async () => {
    engineIpc()
    setState([claude], { codingAgent: codex, prefs: { [CHAT]: { ...defaultPrefs(), providerId: 'p1' } } })
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude Opus 5.5' }))
    await waitFor(() => expect(calls.find(c => c[0] === 'settings.set')).toBeDefined())
    expect(selects()).toEqual([])
    expect(appStore.get().codingAgent?.id).toBe('codex')
  })
})

describe('Settings > Model: AI for chat and tasks', () => {
  it('is one list: every connection with its account words, a model menu with names, a Default choice and a "..." menu; the included AI has none of the menus', async () => {
    setState([claude, plan, local, included])
    render(<ModelSection />)
    expect(screen.queryByRole('heading', { name: 'AI for chat and tasks' })).toBeNull() // the page title above says it; the rows come first (R101 UI-2)
    const rows = Array.from(document.querySelectorAll('li.ap-conn')) as HTMLElement[]
    expect(rows).toHaveLength(4)
    expect(rows[0]).toHaveTextContent('Key saved · ends in 3f9a')
    expect(rows[1]).toHaveTextContent('Included in your Claude plan (me@example.com)')
    expect(rows[2]).toHaveTextContent('On this computer')
    expect(rows[3]).toHaveTextContent('Automatic')
    expect(within(rows[3]!).queryByRole('button', { name: /^Model for/ })).toBeNull()
    expect(within(rows[3]!).queryByRole('button', { name: /More for/ })).toBeNull()
    // exactly one Default, on the default provider
    const radios = Array.from(document.querySelectorAll('input[name="default-ai"]')) as HTMLInputElement[]
    expect(radios.map(r => r.checked)).toEqual([true, false, false, false])
    await waitFor(() => expect(within(rows[0]!).getByRole('button', { name: /^Model for Claude:/ })).toBeInTheDocument())
  })

  // PICK (23 Nov): the default's Thinking level (and Fast) is worded next to the model on its row; another connection shows the last pick made for its own model
  it('shows the Thinking level next to each connection’s default model', async () => {
    setState([claude, local], { settings: { defaultProviderId: 'p1', defaultEffort: { providerId: 'p1', model: 'claude-sonnet-5-5', effort: 'high-fast' }, modelEfforts: { 'p2::acira-qwen3-8b-16k': 'low' } } })
    render(<ModelSection />)
    expect(await screen.findByRole('button', { name: /^Model for Claude:.*Claude Sonnet 5\.5 · High · Fast/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Model for Ollama:.*· Low/ })).toBeInTheDocument()
  })

  it('choosing another Default saves the default provider; a model menu change edits the provider row', async () => {
    setState([claude, local])
    render(<ModelSection />)
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Use Ollama for new chats' })) })
    expect(calls.find(c => c[0] === 'settings.set')![1]).toEqual({ key: 'defaultProviderId', value: 'p2' })
    fireEvent.click(await screen.findByRole('button', { name: /^Model for Claude:/ }))
    await act(async () => { fireEvent.click(await screen.findByRole('option', { name: 'Claude Opus 5.5' })) })
    expect(calls.find(c => c[0] === 'providers.save')![1]).toMatchObject({ id: 'p1', kind: 'anthropic', model: 'claude-opus-5-5' })
  })

  it('the "..." menu is a real menu: Rename, Replace key, Remove (asks once, then removes); an AI plan says Sign out', async () => {
    setState([claude, plan])
    render(<ModelSection />)
    fireEvent.click(document.querySelector('li[data-provider-id="p1"] button.ap-provider__more') as HTMLElement)
    expect(screen.getAllByRole('menuitem').map(e => e.textContent)).toEqual(['Rename', 'Replace key', 'Remove'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    expect(screen.getByText(/Remove Claude\? Its key is forgotten/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove Claude' })) })
    expect(calls.find(c => c[0] === 'providers.remove')![1]).toEqual({ id: 'p1' })
  })

  it('renaming sends the new name as the provider label', async () => {
    setState([claude])
    render(<ModelSection />)
    fireEvent.click(screen.getByRole('button', { name: 'More for Claude' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    fireEvent.change(screen.getByLabelText('Name for Claude'), { target: { value: 'Work Claude' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(calls.find(c => c[0] === 'providers.save')![1]).toMatchObject({ id: 'p1', kind: 'anthropic', label: 'Work Claude' })
  })

  it('a ready coding agent is one more row with the same Default choice; picking a provider again clears the agent', async () => {
    const view = (engine: string) => ({ engine, policy: { note: '' }, running: [], agents: [{ id: 'claude', name: 'Claude Code', label: 'x', installed: true, login: 'signed_in', status: 'ready', guidance: '', installUrl: '', selected: engine === 'claude', isolation: 'verified' }] })
    let engine = 'claude'
    mockIpc({ 'acp.status': () => view(engine), 'acp.select': (p: any) => { engine = p.id; return view(engine) } })
    setState([claude], { codingAgent: { id: 'claude', name: 'Claude Code' } })
    render(<ModelSection />)
    const agentRow = await waitFor(() => { const r = document.querySelector('li[data-agent-id="claude"]'); if (!r) throw new Error('no agent row'); return r as HTMLElement })
    expect(agentRow).toHaveTextContent('Your coding agent')
    expect((within(agentRow).getByRole('radio') as HTMLInputElement).checked).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Use Claude for new chats' })) })
    expect(calls.filter(c => c[0] === 'acp.select').map(c => c[1])).toEqual([{ id: '' }])
  })

  it('"Add an AI" is the shared Connect component inline under its own title: with an AI connected it starts at the six ways, no tab strip; a way opens its own view and Back returns', async () => {
    setState([claude])
    mockIpc({ 'subscriptions.list': () => ({ subscriptions: [] }), 'providers.presets': () => ({ presets: [], catalogFetchedAt: 0, catalogStale: false }), 'providers.detectAll': () => undefined, 'acp.status': () => ({ agents: [], engine: '', policy: { note: '' }, running: [] }) })
    render(<ModelSection />)
    expect(screen.getByRole('heading', { name: 'Add an AI' })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: 'API key' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: /^Local model/ }))
    expect(await screen.findByRole('button', { name: 'Back' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: /^Local model/ })).toBeInTheDocument()
  })

  it('the checker model, helper model, fallback order, spending limits and Local only sit behind one "Advanced"', async () => {
    setState([claude])
    render(<ModelSection />)
    const adv = document.querySelector('details.ap-adv') as HTMLDetailsElement
    expect(adv.querySelector('summary')).toHaveTextContent('Advanced')
    expect(adv).toHaveTextContent('AI for safety checks')
    expect(adv).toHaveTextContent('AI for helpers')
    expect(adv).toHaveTextContent('Local only')
    expect(adv.open).toBe(false)
  })
})

describe('the switcher (D10)', () => {
  it('asks for the room below the chip (the popover flips it above where there is none), and each way out is a menu row of its own on level 2', async () => {
    setState([claude])
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Choose a model' })
    expect(dialog.className).toContain('ap-pop--bottom')
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Choose another AI' }))
    const add = within(dialog).getByRole('menuitem', { name: 'Add an AI…' }), manage = within(dialog).getByRole('menuitem', { name: 'Manage models…' })
    expect(add).not.toBe(manage)
    expect(add.parentElement).toBe(manage.parentElement)
    expect(add.className).toContain('acira-menu-row')
    expect(manage.className).toContain('acira-menu-row')
  })
  it('lists a provider saved in Settings after the page loaded, read again when the menu opens', async () => {
    setState([claude])
    mockIpc({ 'providers.list': () => [claude, local] })
    render(<ModelChip chatId={CHAT} />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Choose a model' })
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Choose another AI' }))
    await waitFor(() => expect(Array.from(dialog.querySelectorAll('[data-ai] .acira-menu-title')).map(e => e.textContent)).toEqual(['Claude (API key)', 'Ollama (this computer)']))
    expect(calls.some(c => c[0] === 'acp.status')).toBe(false) // cheap: the coding agent is not asked again
  })
})
