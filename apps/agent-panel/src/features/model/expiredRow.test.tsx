// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Design audit of 25 Dec, A3-03. On Settings > Your AI > Model an AI whose sign-in had expired looked and behaved like a connected one: its model menu, "Make default", its limit bars and
// "Refresh usage" were all there, so a dead AI could be made the default, and the only way back was to find the same plan again under "Add an AI". The row now says it in the caution ink
// and has ONE key, "Sign in", which starts that plan's own sign-in (the call the plan list makes); "Sign out" stays in its "..." menu. A connected row is exactly what it was.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadUsage, setUsageTransport } from '@browser/features/usage/usage'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { ModelSection } from './ModelSection'

const expired: ProviderInfo = { id: 'p3', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, subscription: { id: 'claude', name: 'Claude', planLabel: 'Claude plan', status: 'expired' } }
const connected: ProviderInfo = { id: 'p4', kind: 'openai', model: 'gpt-5', hasKey: true, subscription: { id: 'chatgpt-codex', name: 'ChatGPT', planLabel: 'ChatGPT plan', status: 'connected' } }
const planView = (status: string) => ({ id: 'claude', name: 'Claude', button: 'Claude', plans: 'Pro, Max', planLabel: 'Claude plan', recipient: 'Anthropic', method: 'browser', keyOnly: false, enabled: true, status, ...(status === 'pending' ? { pending: { authUrl: 'https://claude.ai/oauth/authorize' } } : {}) })
const NOW = Date.now()
const bars = (key: string) => ({ key, view: { state: 'ok', canRefresh: true, windows: [{ id: 'primary', label: { kind: 'hours', n: 5 }, scope: 'quota', unit: 'percent', usedFraction: 0.62, resetsAt: NOW + 3 * 3_600_000 }] } })

let calls: Array<[string, unknown]>
let planStatus: string
let hold: Array<() => void>
function mockIpc(handlers: Record<string, (p: unknown) => unknown> = {}) {
  calls = []
  setIpcForTests({
    invoke: (async (name: string, payload?: unknown) => {
      calls.push([name, payload])
      if (handlers[name]) return handlers[name]!(payload)
      if (name === 'subscriptions.signIn') { planStatus = 'pending'; return planView('pending') }
      if (name === 'subscriptions.list') return { subscriptions: [planView(planStatus)] }
      if (name === 'providers.detectAll') return { servers: [], agents: [], keys: [] }
      if (name === 'providers.models') return []
      if (name === 'acp.status') return { agents: [], engine: '', policy: { note: '' }, running: [] }
      return undefined
    }) as never,
  })
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-provider-id="${id}"]`)!
const keysOf = (el: HTMLElement) => within(el).getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent)

beforeEach(async () => {
  setRegistryForTests(buildRegistry({}))
  planStatus = 'expired'
  hold = []
  mockIpc()
  // both AIs have limits to show: only the one that can be used shows them
  setUsageTransport(async () => ({ reports: [bars('p3'), bars('p4')] }))
  await act(async () => { await loadUsage({ force: true, refresh: true }) })
  appStore.set(s => ({ ...s, providers: [expired, connected], providersLoaded: true, prefs: {}, settings: { defaultProviderId: 'p4' } }))
})
afterEach(() => {
  for (const go of hold) go()
  setUsageTransport(undefined)
  setRegistryForTests(undefined)
  setIpcForTests(undefined)
})

describe('Settings > Your AI > Model: an AI whose sign-in expired (A3-03)', () => {
  it('says so, and has one key, "Sign in": no model menu, no "Make default", no limits', async () => {
    render(<ModelSection />)
    await waitFor(() => expect(row('p4').querySelector('[data-testid="usage-bars"]')).not.toBeNull())
    const r = row('p3')
    expect(r).toHaveAttribute('data-expired')
    expect(within(r).getByText('Sign-in expired. Sign in again.')).toBeInTheDocument()
    expect(within(r).queryByText(/under Add an AI/)).toBeNull() // the key is here now: nothing sends the person down the page
    expect(keysOf(r)).toEqual(['Sign in', 'More for Claude'])
    expect(r.querySelector('.ap-menusel__btn')).toBeNull()
    expect(r.querySelector('.ap-conn__default')).toBeNull()
    expect(within(r).queryByRole('radio')).toBeNull() // a dead AI cannot be made the default
    expect(r.querySelector('[data-testid="usage-bars"], [data-testid="usage-note"]')).toBeNull()
    expect(within(r).queryByRole('button', { name: 'Refresh usage' })).toBeNull()
  })

  it('"Sign out" and "Sign-in details" stay in its "..." menu', () => {
    render(<ModelSection />)
    fireEvent.click(screen.getByRole('button', { name: 'More for Claude' }))
    expect(screen.getAllByRole('menuitem').map(e => e.textContent)).toEqual(['Sign-in details', 'Sign out'])
  })

  it('"Sign in" starts that plan\'s own sign-in, once, and the Connect place below shows it waiting', async () => {
    render(<ModelSection />)
    const key = within(row('p3')).getByRole('button', { name: 'Sign in' })
    await act(async () => { fireEvent.click(key) })
    expect(calls.filter(c => c[0] === 'subscriptions.signIn').map(c => c[1])).toEqual([{ id: 'claude' }])
    await waitFor(() => expect(document.querySelector('.ap-model__connect [data-cai-view="signin"]')).not.toBeNull())
    expect(document.querySelector('.ap-model__connect')!.textContent).toContain('Waiting for you to sign in to Claude')
    expect(calls.filter(c => c[0] === 'subscriptions.signIn')).toHaveLength(1) // the waiting view re-attached to this sign-in, it did not start another
  })

  it('the key cannot start a second sign-in while the first is being started', async () => {
    let answer: (v: unknown) => void = () => undefined
    mockIpc({ 'subscriptions.signIn': () => new Promise(done => { answer = done; hold.push(() => done(planView('pending'))) }) })
    render(<ModelSection />)
    const key = within(row('p3')).getByRole('button', { name: 'Sign in' })
    await act(async () => { fireEvent.click(key) })
    expect(key).toBeDisabled()
    await act(async () => { fireEvent.click(key) })
    expect(calls.filter(c => c[0] === 'subscriptions.signIn')).toHaveLength(1)
    planStatus = 'pending'
    await act(async () => { answer(planView('pending')) })
    await waitFor(() => expect(within(row('p3')).getByRole('button', { name: 'Sign in' })).toBeEnabled())
  })

  it('a sign-in that cannot start says why and leaves the row as it was', async () => {
    mockIpc({ 'subscriptions.signIn': () => { throw new Error("Error invoking remote method 'acira-agent:invoke': Error: The sign-in page could not be opened.") } })
    render(<ModelSection />)
    await act(async () => { fireEvent.click(within(row('p3')).getByRole('button', { name: 'Sign in' })) })
    await waitFor(() => expect(appStore.get().toast?.text).toBe('The sign-in page could not be opened.'))
    expect(keysOf(row('p3'))).toEqual(['Sign in', 'More for Claude'])
    expect(document.querySelector('[data-cai-view="signin"]')).toBeNull()
  })

  it('a connected AI is what it was: its model menu, its default choice, its limits, no "Sign in"', async () => {
    render(<ModelSection />)
    const r = row('p4')
    await waitFor(() => expect(r.querySelector('[data-testid="usage-bars"]')).not.toBeNull())
    expect(r).not.toHaveAttribute('data-expired')
    expect(r.querySelector('.ap-menusel__btn')).not.toBeNull()
    expect(r.querySelector('.ap-conn__default')).not.toBeNull()
    expect(within(r).queryByRole('button', { name: 'Sign in' })).toBeNull()
    expect(within(r).getByText(/^Included in your ChatGPT plan/)).toBeInTheDocument()
  })

  it('the words are drawn in the caution ink, over the second line\'s own grey', () => {
    const css = readFileSync(join(__dirname, 'modelpage.css'), 'utf8')
    const rule = css.split('\n').find(l => l.includes('.ap-provider__head > .ap-muted[data-expired]'))
    expect(rule, 'a rule for the expired second line').toBeTruthy()
    expect(rule).toMatch(/color:\s*var\(--acira-caution-ink/)
    // it must outweigh the rule that greys every second line (same selector, one attribute more)
    expect(rule).toContain('.app .ap-settings__page .ap-conn .ap-provider__head > .ap-muted[data-expired]')
  })
})
