// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LEVELS (23 Nov, founder on his Claude plan): the model menu shows exactly the levels the model takes, in the vendor's own words and order ("Low, Medium, High, Extra high, Max"; no "Off" where thinking cannot be
// turned off), marks the vendor's default, and the usage block shows a real progress bar per window worded the way the provider's own app words it ("94% left" in ChatGPT, "6% used" in Claude).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadUsage, setUsageTransport } from '@browser/features/usage/usage'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { buildSendContext } from '../../chat/useAgentChat'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { resetRunsForTests } from '../../state/runs'
import { forgetChoices } from './modelChoice'
import { ModelChip } from './ModelChip'
import { UsageBars } from './UsageBars'

const CHAT = 'chat-1'
const claude: ProviderInfo = { id: 'c1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, subscription: { id: 'claude', name: 'Claude', planLabel: 'Claude plan', status: 'connected' } }
const FIVE = ['low', 'medium', 'high', 'xhigh', 'max']
const claudeChoices = { providerId: 'c1', current: 'claude-sonnet-5-5', source: 'live', models: [
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: FIVE, defaultEffort: 'high' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: FIVE, defaultEffort: 'medium' },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', efforts: FIVE, defaultEffort: 'high' },
  { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high' },
] }

beforeEach(() => {
  setRegistryForTests(buildRegistry({})); resetRunsForTests(); forgetChoices()
  setIpcForTests({ invoke: (async (name: string, payload?: any) => { if (name === 'providers.models') return payload?.choices ? claudeChoices : []; if (name === 'acp.status') return { agents: [], engine: '', policy: { note: '' }, running: [] }; return undefined }) as never })
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined); setUsageTransport(undefined) })
const setState = (extra: Record<string, unknown> = {}) => appStore.set(s => ({ ...s, chatId: CHAT, providers: [claude], providersLoaded: true, prefs: {}, settings: { defaultProviderId: 'c1' }, codingAgent: undefined, ...extra }))
const openMenu = async () => { fireEvent.click(screen.getByRole('button', { name: /^Model:/ })); return screen.findByRole('dialog', { name: 'Choose a model' }) }
// THINKING-ROW (founder, 10 Dec): Thinking is one row of level 1 showing the level in use; it opens the levels as the menu's second level (one row each, a one-line hint, "Default" on the vendor's own)
const thinkingRow = (dialog: HTMLElement) => within(dialog).findByRole('menuitem', { name: 'Thinking' })
const trackOf = async (dialog: HTMLElement) => { fireEvent.click(await thinkingRow(dialog)); return within(dialog).findByRole('group', { name: 'Thinking' }) }
const names = (track: HTMLElement) => within(track).getAllByRole('menuitemradio').map(r => r.getAttribute('aria-label'))

describe('the Claude plan menu: the vendor\'s own levels', () => {
  it('Sonnet 5.5: Low, Medium, High, Extra high, Max in that order, no Off, the vendor\'s default (High) checked and named', async () => {
    setState()
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    expect(await thinkingRow(dialog)).toHaveAccessibleDescription('High') // the row says the level in use
    const track = await trackOf(dialog)
    expect(names(track)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max'])
    expect(within(track).queryByRole('menuitemradio', { name: 'Off' })).toBeNull()
    expect(within(track).getByRole('menuitemradio', { name: 'High' })).toHaveAttribute('aria-checked', 'true')
    expect(within(track).getByRole('menuitemradio', { name: 'High' })).toHaveAccessibleDescription('Thinks longer for harder tasks Default')
    expect(within(track).getAllByText('Default')).toHaveLength(1) // the vendor's own, once
  })
  it('Fable 5.2 is in the list the plan offers', async () => {
    setState()
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    expect(await within(dialog).findByRole('menuitemradio', { name: 'Claude Fable 5.2' })).toBeInTheDocument()
    expect(within(dialog).getByRole('menuitemradio', { name: 'Claude Opus 5.5' })).toBeInTheDocument()
  })
  it('Opus 5.5 runs on Medium by default (the vendor own), says so, and Max goes out with the message', async () => {
    setState()
    appStore.set(s => ({ ...s, providers: [{ ...claude, model: 'claude-opus-5-5' }] }))
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    const track = await trackOf(dialog)
    expect(within(track).getByRole('menuitemradio', { name: 'Medium' })).toHaveAttribute('aria-checked', 'true')
    expect(within(track).getByRole('menuitemradio', { name: 'Medium' })).toHaveAccessibleDescription('A balance of speed and depth Default')
    fireEvent.click(within(track).getByRole('menuitemradio', { name: 'Max' }))
    expect(buildSendContext(CHAT)).toMatchObject({ providerId: 'c1', effort: 'max' })
    expect(await thinkingRow(dialog)).toHaveAccessibleDescription('Max') // back on level 1, the row says the pick
  })
  it('a model without Extra high (Opus 4.6) shows four levels; a stored Extra high becomes the nearest lower one, High, never an error', async () => {
    setState({ settings: { defaultProviderId: 'c1', defaultEffort: { providerId: 'c1', model: 'claude-opus-4-6', effort: 'xhigh' } } })
    appStore.set(s => ({ ...s, providers: [{ ...claude, model: 'claude-opus-4-6' }] }))
    render(<ModelChip chatId={CHAT} />)
    const dialog = await openMenu()
    const track = await trackOf(dialog)
    expect(names(track)).toEqual(['Low', 'Medium', 'High', 'Max'])
    expect(within(track).getByRole('menuitemradio', { name: 'High' })).toHaveAttribute('aria-checked', 'true')
  })
})

describe('the usage block: a real progress bar per window, the same meaning everywhere', () => {
  const NOW = Date.now()
  const win = (o: Record<string, unknown>) => ({ id: 'five_hour', label: { kind: 'hours', n: 5 }, scope: 'quota', unit: 'percent', usedFraction: 0.06, resetsAt: NOW + (2 * 60 + 10) * 60_000 + 30_000, ...o })
  async function feed(reports: unknown[]) { setUsageTransport(async () => ({ reports })); await act(async () => { await loadUsage({ force: true, refresh: true }) }) }

  it('Claude: "6% used" fills 6 %; both windows and the model\'s weekly one are shown, each with "Resets in ..."', async () => {
    await feed([{ key: 'c1', view: { state: 'ok', canRefresh: true, windows: [win({}), win({ id: 'seven_day', label: { kind: 'weekly' }, usedFraction: 0.38 }), win({ id: 'seven_day_sonnet', label: { kind: 'weekly', name: 'Sonnet' }, usedFraction: 0.12 })] } }])
    render(<UsageBars providerId="c1" />)
    const bars = screen.getAllByRole('progressbar')
    expect(bars.map(b => b.getAttribute('aria-valuenow'))).toEqual(['38', '12', '6']) // the most constrained first; fuller = closer to the limit
    expect(screen.getByText('6% used')).toBeTruthy()
    expect(screen.getByText('38% used')).toBeTruthy()
    expect(screen.getByText('5-hour limit')).toBeTruthy()
    expect(screen.getByText('Weekly limit · Sonnet')).toBeTruthy()
    expect(screen.getAllByText(/^Resets in 2 h 10 min$/).length).toBeGreaterThan(0)
    const fill = document.querySelectorAll<HTMLElement>('.us-bar__fill')
    expect([...fill].map(f => f.style.inlineSize)).toEqual(['38%', '12%', '6%'])
  })
  it('ChatGPT: the same 6 % used reads "94% left" (its own app counts down) and the bar still fills 6 %; a nearly used-up window reads "6% left" with a nearly full bar', async () => {
    await feed([{ key: 'g1', view: { state: 'ok', canRefresh: true, windows: [win({ show: 'left' }), win({ id: 'secondary', label: { kind: 'weekly' }, usedFraction: 0.94, show: 'left' })] } }])
    render(<UsageBars providerId="g1" />)
    expect(screen.getByText('94% left')).toBeTruthy()
    expect(screen.getByText('6% left')).toBeTruthy()
    const bars = screen.getAllByRole('progressbar')
    expect(bars.map(b => b.getAttribute('aria-valuenow'))).toEqual(['94', '6'])
    expect(document.querySelector('.us-bar[data-tone="caution"] .us-bar__num')?.textContent).toBe('6% left')
  })
  it('at 100 % the error tone and "0% left" / "100% used"', async () => {
    await feed([{ key: 'g2', view: { state: 'ok', canRefresh: false, limitReached: true, windows: [win({ usedFraction: 1, show: 'left' })] } }, { key: 'c2', view: { state: 'ok', canRefresh: false, limitReached: true, windows: [win({ usedFraction: 1 })] } }])
    const a = render(<UsageBars providerId="g2" />)
    expect(a.getByText('0% left')).toBeTruthy()
    expect(a.container.querySelector('.us-bar[data-tone="limit"]')).toBeTruthy()
    a.unmount()
    const b = render(<UsageBars providerId="c2" />)
    expect(b.getByText('100% used')).toBeTruthy()
  })
})
