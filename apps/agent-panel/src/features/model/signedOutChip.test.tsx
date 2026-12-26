// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FIX19 (item 1): the AI the person chose has a sign-in that ran out ("expired" in Settings). The chip and the model menu used to look perfectly normal; a person only found out when a task failed.
// Now the menu says it in words with the way to Settings > Model (the same action as the chat's sign-in card), the chip carries the panel's one caution ink, and a connected AI looks exactly as before.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { forgetChoices } from './modelChoice'
import { ModelChip } from './ModelChip'

const CHAT = 'chat-1'
const sub = (status: 'connected' | 'expired') => ({ id: 'chatgpt-codex', name: 'ChatGPT (Codex)', planLabel: 'ChatGPT plan', status })
const connected: ProviderInfo = { id: 'o4', kind: 'openai', model: 'gpt-6.1-sol', hasKey: true, subscription: sub('connected') }
const expired: ProviderInfo = { ...connected, hasKey: false, subscription: sub('expired') }
const claudeKey: ProviderInfo = { id: 'k1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true }
const SIX = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const planChoices = { providerId: 'o4', current: 'gpt-6.1-sol', source: 'live', models: [
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', efforts: SIX, defaultEffort: 'low', fast: { name: 'Fast', note: '2x speed, increased usage' } },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', efforts: SIX.slice(0, 5), defaultEffort: 'medium', fast: { name: 'Fast', note: '1.5x speed' } },
] }

const calls: Array<[string, unknown]> = []
beforeEach(() => {
  setRegistryForTests(buildRegistry({})); resetRunsForTests(); forgetChoices(); calls.length = 0
  setIpcForTests({ invoke: (async (name: string, payload?: { choices?: boolean }) => { calls.push([name, payload]); if (name === 'providers.models') return payload?.choices ? planChoices : []; if (name === 'acp.status') return { agents: [], engine: '', policy: { note: '' }, running: [] }; return undefined }) as never })
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })
const setState = (providers: ProviderInfo[], chosen = 0) => appStore.set(s => ({ ...s, chatId: CHAT, providers, providersLoaded: true, prefs: {}, settings: { defaultProviderId: providers[chosen]?.id }, codingAgent: undefined, settingsSection: undefined }))
const chipOf = () => screen.getByRole('button', { name: /^Model:/ })
const openMenu = async () => { fireEvent.click(chipOf()); return screen.findByRole('dialog', { name: 'Choose a model' }) }
/** React's generated ids (`:r1:`) depend on how many trees the file rendered before: the snapshots name them all the same. */
const calm = (html: string): string => html.replace(/:r[0-9a-z]+:/g, ':id:')

describe('an AI that is signed in looks as it did', () => {
  it('connected: the chip and the menu are today\'s rendering (snapshot), with no state on the chip and no sign-in row', async () => {
    setState([connected])
    render(<ModelChip chatId={CHAT} />)
    expect(chipOf()).not.toHaveAttribute('data-state')
    expect(chipOf()).toHaveAccessibleName('Model: ChatGPT (Codex) · GPT-6.1 Sol')
    expect(calm(chipOf().outerHTML)).toMatchSnapshot('chip')
    const dialog = await openMenu()
    expect(within(dialog).queryByText(/sign-in expired/i)).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /Sign in again/ })).toBeNull()
    expect(calm(dialog.innerHTML)).toMatchSnapshot('menu')
  })
})

describe('an AI whose sign-in expired says so', () => {
  it('the chip: the caution state, said in its name and tooltip too', () => {
    setState([expired])
    render(<ModelChip chatId={CHAT} />)
    expect(chipOf()).toHaveAttribute('data-state', 'signedout')
    expect(chipOf()).toHaveAccessibleName('Model: ChatGPT (Codex) · GPT-6.1 Sol. Your ChatGPT sign-in expired.')
    expect(chipOf().getAttribute('title')).toContain('Your ChatGPT sign-in expired.')
  })

  it('the menu: the state in words and the action "Sign in again" on top; the rest of the menu is unchanged', async () => {
    setState([expired])
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    expect(within(dialog).getByText('Your ChatGPT sign-in expired.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /Sign in again/ })).toBeInTheDocument()
    // the models, the thinking row and "Choose another AI" are still there
    expect(await within(dialog).findByRole('menuitemradio', { name: 'GPT-6.1 Sol' })).toBeInTheDocument()
    expect(within(dialog).getByRole('menuitem', { name: 'Thinking' })).toBeInTheDocument()
    expect(within(dialog).getByRole('menuitem', { name: /Choose another AI/ })).toBeInTheDocument()
  })

  it('the action opens Settings > Model and closes the menu', async () => {
    setState([expired])
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    fireEvent.click(within(dialog).getByRole('button', { name: /Sign in again/ }))
    expect(appStore.get().settingsSection).toBe('model')
    expect(calls).toContainEqual(['shell.expand', expect.objectContaining({ openSettings: expect.any(String) })])
    expect(screen.queryByRole('dialog', { name: 'Choose a model' })).toBeNull()
  })

  it('only the chosen AI counts: another AI that is signed out shows its quiet "Signed out" in the list and nothing on the chip or on top of the menu', async () => {
    setState([claudeKey, expired], 0)
    render(<ModelChip chatId={CHAT} />)
    expect(chipOf()).not.toHaveAttribute('data-state')
    const dialog = await openMenu()
    expect(within(dialog).queryByRole('button', { name: /Sign in again/ })).toBeNull()
    fireEvent.click(within(dialog).getByRole('menuitem', { name: /Choose another AI/ }))
    expect(within(await screen.findByRole('menuitemradio', { name: /ChatGPT/ })).getByText('Signed out')).toBeInTheDocument()
  })

  it('signing in again (the connection is connected on the next read) takes the state away', async () => {
    setState([expired])
    render(<ModelChip chatId={CHAT} />)
    expect(chipOf()).toHaveAttribute('data-state', 'signedout')
    appStore.set(s => ({ ...s, providers: [connected] }))
    expect(await screen.findByRole('button', { name: 'Model: ChatGPT (Codex) · GPT-6.1 Sol' })).not.toHaveAttribute('data-state')
  })
})
