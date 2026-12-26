// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FIX-MENU (23 Nov, found on the founder's ChatGPT plan): the default of new chats is the WHOLE choice (AI, model, Thinking level, Fast): a pick (PICK, 23 Nov: no separate "Use for new chats") stores the level and the Fast switch too, at once, a new chat opens at it, and the last level of each model is remembered so another model and back restores it.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { buildSendContext } from '../../chat/useAgentChat'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { CONNECTIONS_CHANGED } from './connectionsEvent'
import { forgetChoices } from './modelChoice'
import { ModelChip } from './ModelChip'

const CHAT = 'chat-1', NEW_CHAT = 'chat-2'
const plan: ProviderInfo = { id: 'o4', kind: 'openai', model: 'gpt-6.1-sol', hasKey: true, subscription: { id: 'chatgpt-codex', name: 'ChatGPT (Codex)', planLabel: 'ChatGPT plan', status: 'connected' } }
const SIX = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const planChoices = { providerId: 'o4', current: 'gpt-6.1-sol', source: 'live', models: [
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', efforts: SIX, defaultEffort: 'low', fast: { name: 'Fast', note: '2x speed, increased usage' } },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', efforts: SIX.slice(0, 5), defaultEffort: 'medium', fast: { name: 'Fast', note: '1.5x speed' } },
] }

let calls: Array<[string, any]>
beforeEach(() => {
  setRegistryForTests(buildRegistry({})); resetRunsForTests(); forgetChoices(); calls = []
  setIpcForTests({ invoke: (async (name: string, payload?: any) => { calls.push([name, payload]); if (name === 'providers.models') return payload?.choices ? planChoices : []; if (name === 'providers.list') return appStore.get().providers; if (name === 'acp.status') return { agents: [], engine: '', policy: { note: '' }, running: [] }; return undefined }) as never })
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })
const setState = (settings: Record<string, unknown> = {}) => appStore.set(s => ({ ...s, chatId: CHAT, providers: [plan], providersLoaded: true, prefs: {}, settings: { defaultProviderId: 'o4', ...settings }, codingAgent: undefined }))
const openMenu = async () => { fireEvent.click(screen.getByRole('button', { name: /^Model:/ })); return screen.findByRole('dialog', { name: 'Choose a model' }) }
// THINKING-ROW (10 Dec): the levels are the menu's second level, opened from the one Thinking row; a pick goes back to level 1
const levels = async (dialog: HTMLElement) => { fireEvent.click(await within(dialog).findByRole('menuitem', { name: 'Thinking' })); return within(dialog).findByRole('group', { name: 'Thinking' }) }
const level = async (dialog: HTMLElement, name: string) => { fireEvent.click(within(await levels(dialog)).getByRole('menuitemradio', { name })) }
const saved = (key: string) => calls.filter(c => c[0] === 'settings.set' && c[1]?.key === key).map(c => c[1].value)

describe('the default of new chats is the whole choice', () => {
  // PICK (23 Nov): the "Use for new chats" step is gone. A pick of a level or Fast is the chat's AND the default of new chats at once; a chat that already exists keeps its own pick.
  it('a new chat opens at the stored level and Fast; a pick in a chat is its own AND the default of new chats at once; an older chat keeps its pick', async () => {
    setState({ defaultEffort: { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'high-fast' } })
    appStore.set(s => ({ ...s, chats: [{ id: 'older', title: 'Older', updatedAt: 1, state: 'idle' }] }))
    render(<ModelChip chatId={CHAT} />)
    expect(screen.getByRole('button', { name: 'Model: ChatGPT (Codex) · GPT-6.1 Sol · High · Fast' })).toBeInTheDocument()
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'o4', effort: 'high-fast' })
    const dialog = await openMenu()
    expect(within(dialog).queryByRole('menuitemcheckbox', { name: 'Use for new chats' })).toBeNull() // nothing to click twice
    await level(dialog, 'Medium')
    expect(screen.getByRole('button', { name: 'Model: ChatGPT (Codex) · GPT-6.1 Sol · Medium · Fast' })).toBeInTheDocument() // applies to THIS chat at once
    expect(buildSendContext(CHAT)).toMatchObject({ effort: 'medium-fast' })
    // ... and is what every new chat starts with, with no second step (the connection's saved model did not change)
    await waitFor(() => expect(saved('defaultEffort').pop()).toEqual({ providerId: 'o4', model: 'gpt-6.1-sol', effort: 'medium-fast' }))
    expect(saved('defaultProviderId').pop()).toBe('o4')
    expect(calls.some(c => c[0] === 'providers.save')).toBe(false)
    expect(buildSendContext(NEW_CHAT)).toMatchObject({ providerId: 'o4', effort: 'medium-fast' })
    // an older chat kept the level it had (High, Fast): the default moved, it did not
    expect(buildSendContext('older')).toMatchObject({ providerId: 'o4', effort: 'high-fast' })
    // the model's own level, chosen on purpose, is a choice against a stored level (not "nothing picked")
    await level(dialog, 'Low')
    expect(buildSendContext(CHAT).effort).toBe('fast')
    await waitFor(() => expect(saved('defaultEffort').pop()).toEqual({ providerId: 'o4', model: 'gpt-6.1-sol', effort: 'fast' }))
  })

  it('a level and Fast picked in the menu are stored with the model at once, and survive a restart (the stored settings are all a new panel reads)', async () => {
    setState()
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    await level(dialog, 'High')
    await waitFor(() => expect(saved('defaultEffort')).toEqual([{ providerId: 'o4', model: 'gpt-6.1-sol', effort: 'high' }]))
    expect(buildSendContext(NEW_CHAT)).toMatchObject({ providerId: 'o4', effort: 'high' })
    fireEvent.click(within(dialog).getByRole('menuitemcheckbox', { name: /Fast mode/ }))
    await waitFor(() => expect(saved('defaultEffort').pop()).toEqual({ providerId: 'o4', model: 'gpt-6.1-sol', effort: 'high-fast' }))
    // a restart: only the stored settings come back, the chat prefs are gone; a chat opens at what was last picked
    const stored = { defaultProviderId: saved('defaultProviderId').pop(), defaultEffort: saved('defaultEffort').pop(), modelEfforts: appStore.get().settings.modelEfforts }
    setState(stored)
    expect(buildSendContext(NEW_CHAT)).toMatchObject({ providerId: 'o4', effort: 'high-fast' })
  })

  it('an AI keeps its own level: the default of another AI does not replace it, and going back to it restores what it was left on', async () => {
    const other: ProviderInfo = { id: 'k1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true }
    setState({ modelEfforts: { 'o4::gpt-6.1-sol': 'xhigh' } })
    appStore.set(s => ({ ...s, providers: [plan, other] }))
    // the plan is the default and its stored default is for another model: its own last pick applies; the other AI has none
    expect(buildSendContext(NEW_CHAT)).toMatchObject({ providerId: 'o4', effort: 'xhigh' })
    appStore.set(s => ({ ...s, settings: { ...s.settings, defaultProviderId: 'k1' } }))
    expect(buildSendContext(NEW_CHAT)).toMatchObject({ providerId: 'k1' })
    expect(buildSendContext(NEW_CHAT).effort).toBeUndefined()
    appStore.set(s => ({ ...s, settings: { ...s.settings, defaultProviderId: 'o4' } }))
    expect(buildSendContext(NEW_CHAT)).toMatchObject({ providerId: 'o4', effort: 'xhigh' })
  })

  it('the last level of each model is remembered: another model and back restores it', async () => {
    setState({ defaultEffort: { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'high' } })
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    await level(dialog, 'Max')
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: 'GPT-6 Luna' }))
    expect(screen.getByRole('button', { name: /GPT-6 Luna · Max$/ })).toBeInTheDocument() // nothing remembered for Luna: the level this chat had, as it takes it
    await level(dialog, 'Low')
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: 'GPT-6.1 Sol' }))
    expect(screen.getByRole('button', { name: /GPT-6\.1 Sol · Max$/ })).toBeInTheDocument() // Sol: the Max it had
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: 'GPT-6 Luna' }))
    expect(screen.getByRole('button', { name: /GPT-6 Luna · Low$/ })).toBeInTheDocument() // Luna: its own Low, not the carried Max
    expect(appStore.get().settings.modelEfforts).toMatchObject({ 'o4::gpt-6.1-sol': 'max', 'o4::gpt-6-luna': 'low' })
  })

  it('a stored level the model no longer offers falls back to the model\'s own with no error; the other places read the same stored default', async () => {
    setState({ defaultProviderId: 'o4', defaultEffort: { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'ultra' } })
    appStore.set(s => ({ ...s, providers: [{ ...plan, model: 'gpt-6-luna' }], settings: { ...s.settings, defaultEffort: { providerId: 'o4', model: 'gpt-6-luna', effort: 'ultra' } } }))
    render(<ModelChip chatId={CHAT} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /^Model: ChatGPT \(Codex\) · GPT-6 Luna · Max$/ })).toBeInTheDocument()) // LEVELS: Ultra is not a level of Luna: it becomes the nearest lower one Luna has, Max
    const dialog = await openMenu()
    expect(within(await levels(dialog)).getByRole('menuitemradio', { name: 'Max' })).toHaveAttribute('aria-checked', 'true')
    // a default stored for the OLD model does not apply to a model Settings changed it to
    appStore.set(s => ({ ...s, settings: { ...s.settings, defaultEffort: { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'high' } } }))
    expect(buildSendContext(NEW_CHAT).effort).toBeUndefined()
  })
})

describe('PICK: a default picked in another place is read when a chat opens', () => {
  it('a new chat starts at the default that the New Tab box saved meanwhile (the panel had read the old one)', async () => {
    setState({ defaultEffort: { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'high' } })
    setIpcForTests({ invoke: (async (name: string, payload?: any) => { calls.push([name, payload]); if (name === 'settings.get' && payload?.key === 'defaultEffort') return { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'xhigh' }; if (name === 'providers.models') return payload?.choices ? planChoices : []; if (name === 'providers.list') return [plan]; return undefined }) as never })
    const { rerender } = render(<ModelChip chatId={CHAT} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Model: ChatGPT (Codex) · GPT-6.1 Sol · Extra high' })).toBeInTheDocument())
    rerender(<ModelChip chatId={NEW_CHAT} />)
    expect(buildSendContext(NEW_CHAT)).toMatchObject({ effort: 'xhigh' })
  })
})

describe('PICK: coming back to the panel reads the saved defaults', () => {
  it('a new chat that was already on screen starts at the default the New Tab box saved, once the panel is focused again', async () => {
    setState({ defaultEffort: { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'high' } })
    let stored: unknown = { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'high' }
    setIpcForTests({ invoke: (async (name: string, payload?: any) => { calls.push([name, payload]); if (name === 'settings.get' && payload?.key === 'defaultEffort') return stored; if (name === 'providers.models') return payload?.choices ? planChoices : []; if (name === 'providers.list') return [plan]; return undefined }) as never })
    render(<ModelChip chatId={NEW_CHAT} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Model: ChatGPT (Codex) · GPT-6.1 Sol · High' })).toBeInTheDocument())
    stored = { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'max' } // saved by the New Tab box meanwhile
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Model: ChatGPT (Codex) · GPT-6.1 Sol · Max' })).toBeInTheDocument())
    // the same when main says a default was saved (the New Tab box: its last write is followed by a `connections` push)
    stored = { providerId: 'o4', model: 'gpt-6.1-sol', effort: 'ultra' }
    await act(async () => { window.dispatchEvent(new Event(CONNECTIONS_CHANGED)) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Model: ChatGPT (Codex) · GPT-6.1 Sol · Ultra' })).toBeInTheDocument())
  })
})
