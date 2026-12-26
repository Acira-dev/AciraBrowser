// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 INT-REAL: "Sign-in details" in the panel: an AI plan's row has it in its "..." menu, a FAILED sign-in (which has no row) has it as a quiet link under its buttons; both open the same
// text, which Copy puts on the clipboard exactly as shown.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { ModelSection } from './ModelSection'
import { SignInDetails, SignInDetailsLink } from './SignInDetails'

const TEXT = ['Acira on win32', 'Sign-in details for ChatGPT. Kept on this computer.', '', 'Attempt 1 (sign-in) on 2026-11-21 at 22:20:36: failed after 14.2 s', '  +14.2s   POST /api/accounts/oauth/token  [auth.openai.com]  HTTP 400  code=invalid_grant'].join('\n')
const plan: ProviderInfo = { id: 'p3', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, subscription: { id: 'claude', name: 'Claude', planLabel: 'Claude plan', status: 'connected' } }

let calls: Array<[string, unknown]>
let written: string[]
function mockIpc(handlers: Record<string, (p: unknown) => unknown> = {}) {
  calls = []
  setIpcForTests({
    invoke: (async (name: string, payload?: unknown) => {
      calls.push([name, payload])
      if (handlers[name]) return handlers[name]!(payload)
      if (name === 'subscriptions.details') return { id: 'claude', name: 'Claude', attempts: 1, text: TEXT }
      if (name === 'providers.models') return []
      if (name === 'acp.status') return { agents: [], engine: '', policy: { note: '' }, running: [] }
      return undefined
    }) as never,
  })
}

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  written = []
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async (t: string) => void written.push(t)) }, configurable: true })
  mockIpc()
})
afterEach(() => {
  setRegistryForTests(undefined)
  setIpcForTests(undefined)
})

describe('Sign-in details', () => {
  it('an AI plan row: "Sign-in details" is in its "..." menu, opens the text of its last attempts, and Copy copies it as shown', async () => {
    appStore.set(s => ({ ...s, providers: [plan], providersLoaded: true, prefs: {}, settings: { defaultProviderId: 'p3' } }))
    render(<ModelSection />)
    fireEvent.click(screen.getByRole('button', { name: 'More for Claude' }))
    expect(screen.getAllByRole('menuitem').map(e => e.textContent)).toEqual(['Sign-in details', 'Sign out'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign-in details' }))
    const region = await screen.findByRole('region', { name: /Sign-in details for Claude/ })
    await waitFor(() => expect(region).toHaveTextContent('code=invalid_grant'))
    expect(calls.find(c => c[0] === 'subscriptions.details')![1]).toEqual({ id: 'claude' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })) })
    expect(written).toEqual([TEXT])
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('region', { name: /Sign-in details/ })).toBeNull()
  })

  it('a key row has no such item (only an AI plan signs in)', () => {
    appStore.set(s => ({ ...s, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' }], providersLoaded: true, prefs: {}, settings: { defaultProviderId: 'p1' } }))
    render(<ModelSection />)
    fireEvent.click(screen.getByRole('button', { name: 'More for Claude' }))
    expect(screen.queryByRole('menuitem', { name: 'Sign-in details' })).toBeNull()
  })

  it('under a failed sign-in: a quiet link; it opens the same text (named by the service), and closing brings the link back', async () => {
    mockIpc({ 'subscriptions.details': () => ({ id: 'chatgpt-codex', name: 'ChatGPT (Codex)', attempts: 1, text: TEXT }) })
    render(<SignInDetailsLink id="chatgpt-codex" />)
    fireEvent.click(screen.getByTestId('signin-details-link'))
    const region = await screen.findByRole('region', { name: /Sign-in details for ChatGPT \(Codex\)/ })
    await waitFor(() => expect(region).toHaveTextContent('HTTP 400'))
    expect(calls.find(c => c[0] === 'subscriptions.details')![1]).toEqual({ id: 'chatgpt-codex' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByTestId('signin-details-link')).toBeInTheDocument()
  })

  it('when the details cannot be read it says so, and Copy stays off', async () => {
    mockIpc({ 'subscriptions.details': () => { throw new Error('boom') } })
    render(<SignInDetails id="claude" name="Claude" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be read')
    expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled()
  })
})
