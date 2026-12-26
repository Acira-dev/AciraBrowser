// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MODEL-MENU (founder, 22 Nov): the model menu has "Thinking" for every AI that has it: the levels the checked model takes (from main's list for Acira's own loop, from the agent's own list for a hosted
// coding agent), one shared segmented control, kept across models that take the level and dropped for those that do not, sent with the message; a control that would do nothing is not drawn.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { buildSendContext } from '../../chat/useAgentChat'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { forgetChoices } from './modelChoice'
import { ModelChip } from './ModelChip'

const CHAT = 'chat-1'
const openai: ProviderInfo = { id: 'o1', kind: 'openai', model: 'gpt-5.4', hasKey: true }
const noKey: ProviderInfo = { id: 'o2', kind: 'openrouter', model: 'openai/gpt-5.4', hasKey: false }
const expired: ProviderInfo = { id: 'o3', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, subscription: { id: 'claude', name: 'Claude', planLabel: 'Claude plan', status: 'expired' } }
const FIVE = ['none', 'low', 'medium', 'high', 'xhigh']
const choices = { providerId: 'o1', current: 'gpt-5.4', source: 'live', models: [
  { id: 'gpt-5.4', name: 'GPT-5.4', efforts: FIVE, defaultEffort: 'none' },
  { id: 'o3', name: 'o3', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'gpt-4o', name: 'GPT-4o' },
] }

// the ChatGPT plan: its own model list says per model which levels it takes (low..ultra) and that it has a Fast tier
const plan: ProviderInfo = { id: 'o4', kind: 'openai', model: 'gpt-6.1-sol', hasKey: true, subscription: { id: 'chatgpt-codex', name: 'ChatGPT (Codex)', planLabel: 'ChatGPT plan', status: 'connected' } }
const SIX = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const planChoices = { providerId: 'o4', current: 'gpt-6.1-sol', source: 'live', models: [
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', efforts: SIX, defaultEffort: 'low', fast: { name: 'Fast', note: '2x speed, increased usage' } },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', efforts: SIX.slice(0, 5), defaultEffort: 'medium', fast: { name: 'Fast', note: '1.5x speed' } },
] }

let calls: Array<[string, any]>
beforeEach(() => {
  setRegistryForTests(buildRegistry({})); resetRunsForTests(); forgetChoices(); calls = []
  setIpcForTests({ invoke: (async (name: string, payload?: any) => { calls.push([name, payload]); if (name === 'providers.models') return payload?.choices ? (payload.providerId === 'o4' ? planChoices : choices) : []; if (name === 'acp.status') return { agents: [], engine: '', policy: { note: '' }, running: [] }; return undefined }) as never })
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })
const setState = (providers: ProviderInfo[], extra: Record<string, unknown> = {}) => appStore.set(s => ({ ...s, chatId: CHAT, providers, providersLoaded: true, prefs: {}, settings: { defaultProviderId: providers[0]?.id }, codingAgent: undefined, ...extra }))
const openMenu = async () => { fireEvent.click(screen.getByRole('button', { name: /^Model:/ })); return screen.findByRole('dialog', { name: 'Choose a model' }) }

// THINKING-ROW (founder, 10 Dec: the grid of levels "is kind of weird ... should be more like a drop down"): Thinking is ONE row of level 1 with the level in use as its value; it opens the levels as the
// menu's own second level (as "Choose another AI" does): a back row, one row per level the checked model takes, each with a one-line hint, the check on the level in use, "Default" on the model's own.
const thinkingRow = (dialog: HTMLElement) => within(dialog).queryByRole('menuitem', { name: 'Thinking' })
const inUse = (dialog: HTMLElement) => thinkingRow(dialog)?.querySelector('.acira-menu-value')?.textContent
const openLevels = async (dialog: HTMLElement) => { fireEvent.click(await within(dialog).findByRole('menuitem', { name: 'Thinking' })); return within(dialog).findByRole('group', { name: 'Thinking' }) }
const levelNames = (group: HTMLElement) => within(group).getAllByRole('menuitemradio').map(r => r.getAttribute('aria-label'))
const pick = async (dialog: HTMLElement, name: string) => { fireEvent.click(within(await openLevels(dialog)).getByRole('menuitemradio', { name })) }
// after a model pick the host saves the default and reads the list again (this file's stand-in answers nothing): the steps right after it run at once, as a click and its re-render do
const levelsNow = (dialog: HTMLElement) => { fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Thinking' })); return within(dialog).getByRole('group', { name: 'Thinking' }) }
const pickNow = (dialog: HTMLElement, name: string) => { fireEvent.click(within(levelsNow(dialog)).getByRole('menuitemradio', { name })) }

describe('Thinking in the model menu', () => {
  it('one row shows the level in use and opens the levels the checked model takes, with a hint each; a pick shows in the chip and goes out with the message; the model\'s own level sends nothing', async () => {
    setState([openai])
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    expect(within(dialog).queryByRole('radiogroup')).toBeNull() // no segmented grid any more
    expect(inUse(dialog)).toBe('Off')
    expect(thinkingRow(dialog)).toHaveAttribute('aria-haspopup', 'menu')
    const group = await openLevels(dialog)
    expect(within(dialog).queryByRole('menuitemradio', { name: 'GPT-5.4' })).toBeNull() // the second level replaces level 1
    expect(levelNames(group)).toEqual(['Off', 'Low', 'Medium', 'High', 'Extra high']) // the vendor's own words
    expect(within(group).getByRole('menuitemradio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true') // the model's own default is checked
    expect(within(group).getByRole('menuitemradio', { name: 'Off' })).toHaveAccessibleDescription('No thinking: the fastest answers Default')
    expect(within(group).getByRole('menuitemradio', { name: 'Low' })).toHaveAccessibleDescription('Quick answers for simple tasks')
    expect(group.querySelectorAll('.mm-level .mm-bars')).toHaveLength(5) // every row has its icon column: the level as rising bars
    fireEvent.click(within(group).getByRole('menuitemradio', { name: 'High' }))
    expect(inUse(dialog)).toBe('High') // back on level 1
    expect(screen.getByRole('button', { name: 'Model: GPT-5.4 · High' })).toBeInTheDocument()
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'o1', effort: 'high' })
    expect(buildSendContext(CHAT).model).toBeUndefined()
    await pick(dialog, 'Off')
    expect(buildSendContext(CHAT).effort).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Model: GPT-5.4' })).toBeInTheDocument()
  })

  it('keyboard: Right or Enter opens the levels on the one in use, Up / Down move, Enter picks and comes back to the Thinking row; Left and Esc go back without a pick', async () => {
    setState([openai])
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    const row = thinkingRow(dialog)!
    row.focus()
    fireEvent.keyDown(row, { key: 'ArrowRight' })
    const group = await within(dialog).findByRole('group', { name: 'Thinking' })
    await waitFor(() => expect(document.activeElement).toBe(within(group).getByRole('menuitemradio', { name: 'Off' })))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(within(group).getByRole('menuitemradio', { name: 'Low' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(thinkingRow(dialog)))
    expect(buildSendContext(CHAT).effort).toBeUndefined() // Esc picked nothing
    fireEvent.click(thinkingRow(dialog)!)
    const again = await within(dialog).findByRole('group', { name: 'Thinking' })
    fireEvent.keyDown(within(again).getByRole('menuitemradio', { name: 'Medium' }), { key: 'ArrowLeft' })
    await waitFor(() => expect(thinkingRow(dialog)).not.toBeNull())
    expect(screen.getByRole('dialog', { name: 'Choose a model' })).toBeInTheDocument() // Esc on the second level goes back, the menu stays
  })

  it('the ChatGPT plan: the Thinking row lists the plan’s own levels (low to ultra) and a Fast switch; the chip keeps the model and the tooltip names it all; both go out with the message', async () => {
    setState([plan])
    render(<ModelChip chatId={CHAT} />)
    const chip = screen.getByRole('button', { name: /^Model:/ })
    expect(chip.textContent).toContain('GPT-6.1 Sol')
    // HANDS-ON (23 Nov): "ChatGPT (Codex) · GPT-6.1 Sol" cannot show whole at the 180px chip, so the AI's name is left out (it was drawn as "C…"): the mark, the label and the tooltip name it
    expect(chip.querySelector('.ap-mdl-chip__ai')).toBeNull()
    expect(chip.getAttribute('aria-label')).toContain('ChatGPT (Codex)')
    expect(chip.getAttribute('title')).toContain('ChatGPT (Codex) (your plan) · GPT-6.1 Sol')
    const dialog = await openMenu()
    const group = await openLevels(dialog)
    expect(levelNames(group)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultra']) // six levels: a row has room for the vendor's own word
    expect(within(group).getByRole('menuitemradio', { name: 'Low' })).toHaveAttribute('aria-checked', 'true') // the plan's own default for this model
    fireEvent.click(within(group).getByRole('menuitemradio', { name: 'Ultra' }))
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'o4', effort: 'ultra' })
    const fast = within(dialog).getByRole('menuitemcheckbox', { name: /Fast mode/ })
    expect(fast.textContent).toContain('2x speed, increased usage') // the provider's own words
    fireEvent.click(fast)
    expect(buildSendContext(CHAT)).toMatchObject({ effort: 'ultra-fast' })
    expect(screen.getByRole('button', { name: /^Model:.*Ultra · Fast$/ })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: /GPT-6 Luna/ }))
    expect(buildSendContext(CHAT).effort).toBe('fast') // Luna has no Ultra: the level is dropped, Fast stays
  })

  it('a model that takes no level shows no Thinking row; the level follows a model that takes it and is dropped for one that does not', async () => {
    setState([openai])
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    await pick(dialog, 'High')
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: 'o3' })) // o3 takes Low / Medium / High: High stays
    expect(buildSendContext(CHAT)).toMatchObject({ model: 'o3', effort: 'high' })
    expect(inUse(dialog)).toBe('High')
    const levels = levelsNow(dialog)
    expect(levelNames(levels)).toEqual(['Low', 'Medium', 'High'])
    expect(within(levels).getByRole('menuitemradio', { name: 'High' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Back' }))
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: 'GPT-4o' })) // takes none: nothing to show, nothing to send
    expect(thinkingRow(dialog)).toBeNull()
    expect(buildSendContext(CHAT).effort).toBeUndefined()
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: 'GPT-5.4' }))
    // FIX-MENU: the last level of each model is remembered: GPT-5.4 was left on High, so it comes back on High
    expect(inUse(dialog)).toBe('High')
    pickNow(dialog, 'Off') // its own level, chosen on purpose, is remembered too
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: 'o3' }))
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: 'GPT-5.4' }))
    expect(inUse(dialog)).toBe('Off')
  })

  it('a hosted coding agent offers the levels it lists for the checked model, per model; the model and the level go out with the message', async () => {
    const codex = { id: 'codex', name: 'Codex', models: [{ id: 'gpt-6.1-sol', name: '6.1 Sol' }, { id: 'gpt-5.5', name: '5.5' }], currentModel: 'gpt-6.1-sol', efforts: ['low', 'medium', 'high', 'xhigh'], currentEffort: 'medium', effortsByModel: { 'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'ultra'], 'gpt-5.5': ['low', 'medium', 'high', 'xhigh'] } }
    setState([], { codingAgent: codex })
    render(<ModelChip chatId={CHAT} />)
    expect(screen.getByRole('button', { name: 'Model: Codex · 6.1 Sol' })).toBeInTheDocument()
    const dialog = await openMenu()
    expect(dialog.querySelector('.mm-label')?.textContent).toBe('Codex')
    expect(inUse(dialog)).toBe('Medium') // the agent's own current level
    const levels = await openLevels(dialog)
    expect(levelNames(levels)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Ultra'])
    expect(within(levels).getByRole('menuitemradio', { name: 'Medium' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(levels).getByRole('menuitemradio', { name: 'High' }))
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'acp:codex', effort: 'high' })
    expect(buildSendContext(CHAT).model).toBeUndefined() // only a pick is ever sent
    fireEvent.click(within(dialog).getByRole('menuitemradio', { name: '5.5' }))
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'acp:codex', model: 'gpt-5.5', effort: 'high' })
    expect(levelNames(levelsNow(dialog))).toEqual(['Low', 'Medium', 'High', 'Extra high'])
  })

  it('an agent that lists no levels shows no Thinking row (Claude Code before it reports any)', async () => {
    setState([], { codingAgent: { id: 'claude', name: 'Claude Code', models: [{ id: 'sonnet', name: 'Sonnet 4.6' }], currentModel: 'sonnet' } })
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    await within(dialog).findByRole('menuitemradio', { name: 'Sonnet 4.6' })
    expect(thinkingRow(dialog)).toBeNull()
    expect(within(dialog).queryByRole('group', { name: 'Thinking' })).toBeNull()
  })
})

describe('level 2: the other AIs', () => {
  it('names the quiet state of each connection and goes back to level 1 with the arrow row or Esc', async () => {
    setState([openai, noKey, expired])
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Choose another AI' }))
    await waitFor(() => expect(dialog.querySelectorAll('[data-ai]')).toHaveLength(3))
    const states = Array.from(dialog.querySelectorAll('[data-ai]')).map(r => r.querySelector('.acira-menu-meta')?.textContent ?? 'in use')
    expect(states).toEqual(['in use', 'Needs setup', 'Signed out'])
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Back' }))
    expect(dialog.querySelector('.mm-label')?.textContent).toBe('OpenAI (API key)')
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Choose another AI' }))
    fireEvent.keyDown(dialog.querySelector('.mm') as HTMLElement, { key: 'Escape' })
    expect(dialog.querySelector('.mm-label')?.textContent).toBe('OpenAI (API key)')
    expect(screen.getByRole('dialog', { name: 'Choose a model' })).toBeInTheDocument() // Esc on level 2 went back; the menu is still open
  })

  it('the keyboard moves through the rows and opens level 2 with the right arrow', async () => {
    setState([openai])
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    const menu = dialog.querySelector('.mm') as HTMLElement
    const radios = within(dialog).getAllByRole('menuitemradio')
    radios[0]!.focus()
    fireEvent.keyDown(radios[0]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(radios[1])
    const another = within(dialog).getByRole('menuitem', { name: 'Choose another AI' })
    another.focus()
    fireEvent.keyDown(another, { key: 'ArrowRight' })
    expect(menu.querySelector('[data-view="others"]')).toBeTruthy()
  })

  it('no row of the shared menu opens with a blank icon slot (the browser\'s menu row anatomy)', async () => {
    setState([openai])
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    for (const row of Array.from(dialog.querySelectorAll('.acira-menu-row'))) expect(row.firstElementChild?.tagName === 'SPAN' && !row.firstElementChild.className && !row.firstElementChild.children.length && !row.firstElementChild.textContent, row.outerHTML.slice(0, 120)).toBe(false)
  })
})
