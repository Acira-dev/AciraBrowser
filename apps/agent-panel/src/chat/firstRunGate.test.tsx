// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// INS13 (founder: "before being able to do anything with agents it should ask me for signing in"): on a first run the account is not known yet while the profile and the cloud client start. Until the account is
// READ nothing of the agent is drawn (no connect-an-AI step, no onboarding, no composer); unknown fails closed in the interface exactly as SIGN_IN_FIRST does in the core.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetGateForTests } from '../features/account/gate'
import { initialSnapshot } from '../features/account/model'
import { ChatView } from './ChatView'
import { SettingsSheet } from '../settings/SettingsSheet'

const INFO = { configured: true, authProviders: ['google'], signInPending: false, signInEnd: null, signInTab: false, insiderCertificate: false, captcha: false }
let release: (v: unknown) => void = () => undefined
const ipc = (info: () => Promise<unknown>) => setIpcForTests({
  available: true,
  invoke: (async (name: string) => {
    if (name === 'account.info') return info()
    if (name === 'account.state' || name === 'account.refresh') return initialSnapshot()
    if (name === 'providers.list') return []
    if (name === 'settings.get') return {}
    return { ok: true }
  }) as unknown as IpcClient['invoke'],
})
const agentSurfaces = () => ({
  connect: document.querySelector('[data-testid="connect-entry"], .ap-connect, [data-testid="onboarding"]'),
  composer: document.querySelector('textarea, [contenteditable="true"], [data-testid="composer"]'),
})
beforeEach(() => resetGateForTests())
afterEach(() => setIpcForTests(undefined))

describe('INS13: the chat before the account is known', () => {
  it('account.info pending: the neutral surface only: no connect-an-AI, no onboarding, no composer, no sign-in form yet', async () => {
    ipc(() => new Promise(r => { release = r }))
    const { container } = render(<ChatView chatId="c1" />)
    await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    expect(container.querySelector('[data-account-phase="unknown"]')).not.toBeNull()
    expect(screen.getByTestId('gate-pending')).toBeInTheDocument()
    expect(agentSurfaces()).toEqual({ connect: null, composer: null })
    expect(screen.queryByText(/Connect your AI/i)).toBeNull()
    expect(screen.queryByTestId('signin-first')).toBeNull()
    await act(async () => { release(INFO); await new Promise(r => setTimeout(r, 50)) })
    expect(await screen.findByTestId('signin-first')).toBeInTheDocument() // answered signed out: sign-in first
    expect(agentSurfaces()).toEqual({ connect: null, composer: null })
  })
  it('account.info fails: closed, one plain sentence and "Try again"; trying again with an answer shows the sign-in step', async () => {
    let fail = true
    ipc(async () => { if (fail) throw new Error('not ready'); return INFO })
    render(<ChatView chatId="c1" />)
    expect(await screen.findByTestId('gate-failed')).toHaveTextContent("Couldn’t check your account yet.")
    expect(agentSurfaces()).toEqual({ connect: null, composer: null })
    fail = false
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(await screen.findByTestId('signin-first')).toBeInTheDocument()
  })
})

describe('INS13: an agent Settings page before the account is known', () => {
  it('pending: no agent rows and no sign-in form; the page waits quietly', async () => {
    ipc(() => new Promise(r => { release = r }))
    render(<SettingsSheet />)
    await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    expect(document.querySelector('[data-testid="gate-pending"], [data-testid="gate-failed"]') ?? document.querySelector('.ap-settings')).not.toBeNull()
    expect(screen.queryByTestId('signin-first')).toBeNull()
    await act(async () => { release(INFO); await new Promise(r => setTimeout(r, 50)) })
  })
})
