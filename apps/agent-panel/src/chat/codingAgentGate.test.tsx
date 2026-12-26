// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ACP-1: a person who only has Claude Code (no provider connected) can start a task. A coding agent that was chosen in Settings > Model and is READY counts as a model for the composer,
// the first-run flow and the model chip, and the task is sent to it; one that is chosen but not ready (or none) does not. A provider picked in the chip still wins for that chat.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { App } from '../app/App'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, readyCodingAgent } from '../state/app'
import { guideStore, resetGuideForTests } from '../state/guide'
import { resetRunsForTests } from '../state/runs'

let bridge: MockBridge
const sends = () => bridge.calls.filter(c => c.channel === 'acira-agent:send').map(c => c.payload as Record<string, unknown>)

type AcpReply = unknown | Error
const claude = (status: string) => ({ engine: 'claude', agents: [{ id: 'claude', name: 'Claude Code', status }, { id: 'codex', name: 'Codex CLI', status: 'not_installed' }] })

async function boot(opts: { providers?: boolean; acp?: AcpReply; done?: boolean }) {
  localStorage.clear()
  bridge = createMockBridge({ speed: 25, providers: opts.providers ? [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] : [] })
  const inner = bridge.invoke.bind(bridge)
  // the core's answer to the quick question ("which coding agent can run a task?"); everything else is the scripted mock
  window.aciraAgent = Object.assign(Object.create(bridge), {
    invoke: async (channel: string, payload?: unknown) => {
      if (channel === 'acira-agent:acp.status') {
        bridge.calls.push({ channel, payload })
        if (opts.acp instanceof Error) throw opts.acp
        return opts.acp ?? { engine: '', agents: [] }
      }
      return inner(channel, payload)
    },
  })
  setIpcForTests(undefined)
  resetRunsForTests()
  resetGuideForTests(!!opts.done)
  setRegistryForTests(buildRegistry({}))
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, providers: [], providersLoaded: false, codingAgent: undefined, settingsLoaded: false, localFound: [], settings: {} }))
  return render(<App />)
}

afterEach(async () => { await bridge.invoke('acira-agent:stopAll'); setRegistryForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })
beforeEach(() => { guideStore.set({ done: false, seen: [] }) })

const composer = () => screen.getByLabelText('Message to Acira') as HTMLTextAreaElement

describe('ACP-1: a ready coding agent is a model', () => {
  it('only Claude Code (no provider): the first run is skipped, the composer is enabled and the task is sent to Claude Code', async () => {
    await boot({ acp: claude('ready') })
    expect(await screen.findByText(/What should I take care of\?/)).toBeInTheDocument() // the empty chat with its starters, not the welcome / "Connect AI to start" first run
    expect(screen.queryByRole('region', { name: 'Welcome to Acira' })).toBeNull()
    expect(screen.queryByText('Connect your AI to start')).toBeNull()
    await waitFor(() => expect(composer()).not.toBeDisabled())
    expect(composer().placeholder).not.toBe('Connect a model to start')
    expect(screen.getByRole('button', { name: /^Model: Claude Code$/ })).toBeInTheDocument() // the model chip names the engine, not "Connect an AI"
    expect(bridge.calls.find(c => c.channel === 'acira-agent:acp.status')!.payload).toEqual({ quick: true })

    fireEvent.change(composer(), { target: { value: 'List the prices on the shop page' } })
    await act(async () => { fireEvent.keyDown(composer(), { key: 'Enter' }) })
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).toMatchObject({ text: 'List the prices on the shop page', providerId: 'acp:claude' })
    expect(sends()[0]!.model).toBeUndefined()
  })

  it('a coding agent that is chosen but not ready (sign-in needed) is not a model: the composer stays disabled', async () => {
    await boot({ acp: claude('needs_login') })
    await screen.findByText('Connect your AI to start') // still the first run: no AI, no composer (R101 D2)
    expect(screen.queryByLabelText('Message to Acira')).toBeNull()
  })

  it('none chosen, or the core cannot answer: nothing changes (disabled composer, first-run flow)', async () => {
    await boot({ acp: { engine: '', agents: [] } })
    await screen.findByText('Connect your AI to start')
    expect(screen.queryByLabelText('Message to Acira')).toBeNull()
    await act(async () => { await Promise.resolve() })
    expect(sends()).toHaveLength(0)
  })

  it('the core cannot answer: the panel still opens and behaves as without a coding agent', async () => {
    await boot({ acp: new Error('not_available: acp.status is not available') })
    await screen.findByText('Connect your AI to start')
    expect(screen.queryByLabelText('Message to Acira')).toBeNull()
  })

  it('a provider AND a ready coding agent: new tasks go to the coding agent; picking a provider in the model chip sends that chat to the provider', async () => {
    await boot({ providers: true, acp: claude('ready'), done: true })
    await waitFor(() => expect(composer()).not.toBeDisabled())
    await waitFor(() => expect(screen.getByRole('button', { name: /^Model: Claude Code$/ })).toBeInTheDocument())

    fireEvent.change(composer(), { target: { value: 'first task' } })
    await act(async () => { fireEvent.keyDown(composer(), { key: 'Enter' }) })
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]!.providerId).toBe('acp:claude')

    // the chip lists the coding agent first and the provider after it; choosing the provider switches this chat
    // the model of a running task cannot change (audit 99 MDL-1): the chip opens once the task is over
    await waitFor(() => expect(screen.getByRole('button', { name: /^Model: Claude Code$/ })).not.toHaveAttribute('aria-disabled'), { timeout: 8000 })
    fireEvent.click(screen.getByRole('button', { name: /^Model: Claude Code$/ }))
    // the design of 21 Dec: "Your AI" opens in the box with every connection side by side (the provider, then the coding agent), the one in use checked
    const ring = await screen.findByRole('radiogroup', { name: 'Choose an AI' })
    const rows = within(ring).getAllByRole('radio')
    const titles = rows.map(r => r.getAttribute('aria-label'))
    expect(titles).toEqual(['Claude (API key)', 'Claude Code'])
    expect(rows.map(r => r.getAttribute('aria-checked'))).toEqual(['false', 'true'])
    fireEvent.click(rows[0]!)
    expect(appStore.get().prefs[appStore.get().chatId]!.providerId).toBe('p1')
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Model: Claude Code$/ })).toBeNull())
  })

  it('readyCodingAgent reads only the CHOSEN agent and only when it is ready; anything unreadable is "none"', () => {
    expect(readyCodingAgent(claude('ready'))).toEqual({ id: 'claude', name: 'Claude Code' })
    expect(readyCodingAgent({ engine: 'codex', agents: claude('ready').agents })).toBeUndefined() // chosen, not installed
    expect(readyCodingAgent({ engine: '', agents: claude('ready').agents })).toBeUndefined() // ready, not chosen
    for (const bad of [undefined, null, 'x', {}, { engine: 'claude' }, { engine: 'claude', agents: 'no' }, { ok: true, mock: true }]) expect(readyCodingAgent(bad)).toBeUndefined()
  })
})
