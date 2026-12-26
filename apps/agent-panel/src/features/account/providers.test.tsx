// @vitest-environment jsdom
// RULED 13 Dec 2026 (CREDITUI1, founder): the allowance is counted in credits; the signed-out allowance line says credits and the about-N-tasks figure
// SPDX-License-Identifier: AGPL-3.0-only
// INS6: the provider buttons (official marks, only the providers this build enables, Google first), the foreground-tab waiting state (Back to that tab, Cancel, Use my other browser instead),
// how an attempt ends (cancelled = a quiet note, failed = the provider sentence), the allowance line and the success line with the server's own number.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { resultLineStore } from './payResult'
import { PlanSection } from './PlanSection'
import { accountGateStore, resetGateForTests, setGateSnapshot } from './gate'
import { initialSnapshot, type AccountSnapshot } from './model'

let state: AccountSnapshot
let info: Record<string, unknown>
let invoke: ReturnType<typeof vi.fn>
const setup = (providers: string[] = ['github', 'microsoft', 'google'], more: Record<string, unknown> = {}) => {
  state = { ...initialSnapshot() }
  info = { configured: true, authProviders: providers, signInPending: false, signInEnd: null, signInTab: false, insiderCertificate: false, captcha: false, ...more }
  invoke = vi.fn(async (name: string) => (name === 'account.info' ? info : name === 'account.state' || name === 'account.refresh' ? state : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
}
beforeEach(() => { try { window.localStorage.clear() } catch { /* none */ } resetGateForTests() })
afterEach(() => { setIpcForTests(undefined); vi.useRealTimers() })
const names = () => screen.getAllByRole('button').map(b => b.textContent ?? '').filter(t => /Continue with/.test(t))

describe('INS6: provider buttons', () => {
  it('only the providers the build enables; order Google, Microsoft, GitHub whatever the build lists; each with its own mark', async () => {
    setup(['github', 'microsoft', 'google'])
    render(<PlanSection />)
    await screen.findByText('Continue with Google')
    expect(names()).toEqual(['Continue with Google', 'Continue with Microsoft', 'Continue with GitHub'])
    const marks = [...document.querySelectorAll('.ap-prov .ap-pmark svg')]
    expect(marks).toHaveLength(3)
    expect(document.querySelector('.ap-prov--google svg')?.innerHTML).toContain('#4285F4')
    expect(document.querySelector('.ap-prov[data-provider="microsoft"] svg')?.innerHTML).toContain('#F25022')
    expect(document.querySelector('.ap-prov[data-provider="github"] svg')?.innerHTML).toContain('currentColor')
  })

  it('a build with only Google shows only Google; with none, no provider button and no "or"', async () => {
    setup(['google'])
    const { unmount } = render(<PlanSection />)
    await screen.findByText('Continue with Google')
    expect(names()).toEqual(['Continue with Google'])
    unmount()
    setup([])
    render(<PlanSection />)
    await screen.findByLabelText('Email')
    expect(names()).toEqual([])
    expect(screen.queryByRole('separator')).toBeNull()
  })

  it('titles, the one allowance line (Insider half only with an insider certificate) and the divider', async () => {
    setup(['google'])
    const { unmount } = render(<PlanSection />)
    await screen.findByText('Continue with Google')
    expect(screen.getByText("Sign in to Acira")).toBeInTheDocument()
    expect(screen.getByText('Free includes 400 credits a month, about 20 ordinary tasks.')).toBeInTheDocument()
    expect(screen.getByRole('separator')).toHaveTextContent('or')
    unmount()
    setup(['google'], { insiderCertificate: true })
    render(<PlanSection />)
    expect(await screen.findByText('Free includes 400 credits a month, about 20 ordinary tasks. Insiders get 10,000 after signing in.')).toBeInTheDocument()
  })

  it('Microsoft carries its helper only as title / description', async () => {
    setup(['microsoft'])
    render(<PlanSection />)
    const b = await screen.findByRole('button', { name: 'Continue with Microsoft' })
    expect(b).toHaveAttribute('title', 'Works with personal, work or school Microsoft accounts')
    expect(document.body.textContent).not.toContain('Works with personal')
  })
})

describe('INS6: the provider waiting state', () => {
  it('opens the provider, then says to finish in the tab; Back to that tab focuses it; Cancel cancels with a quiet note', async () => {
    setup(['google'], { signInTab: true, signInPending: true })
    render(<PlanSection />)
    const b = await screen.findByRole('button', { name: 'Continue with Google' })
    await act(async () => { fireEvent.click(b) })
    expect(invoke).toHaveBeenCalledWith('account.signIn', expect.objectContaining({ kind: 'oauth', provider: 'google' }))
    expect(await screen.findByText('Finish signing in in the tab we opened.')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to that tab' })) })
    expect(invoke.mock.calls.some(c => c[0] === 'account.focusSignInTab')).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
    expect(invoke.mock.calls.some(c => c[0] === 'account.cancelSignIn')).toBe(true)
    const note = await screen.findByText('Sign-in was canceled.')
    expect(note).toHaveClass('ap-acc-note')
    expect(note).not.toHaveAttribute('role', 'alert')
  })

  it('Use my other browser instead restarts the same provider in the system browser', async () => {
    setup(['github'], { signInTab: true, signInPending: true })
    render(<PlanSection />)
    const b = await screen.findByRole('button', { name: 'Continue with GitHub' })
    await act(async () => { fireEvent.click(b) })
    const other = await screen.findByRole('button', { name: 'Use my other browser instead' })
    await act(async () => { fireEvent.click(other) })
    expect(invoke).toHaveBeenCalledWith('account.signIn', expect.objectContaining({ kind: 'oauth', provider: 'github', via: 'system' }))
  })

  it('when the sign-in tab is closed (pending turns false, ended cancelled) the form says it was cancelled; a provider failure says which provider', async () => {
    setup(['microsoft'], { signInTab: true, signInPending: true })
    render(<PlanSection />)
    const b = await screen.findByRole('button', { name: 'Continue with Microsoft' })
    await act(async () => { fireEvent.click(b) })
    await screen.findByText('Finish signing in in the tab we opened.')
    info.signInTab = false; info.signInPending = false; info.signInEnd = 'failed'
    await act(async () => { await new Promise(r => setTimeout(r, 2400)) })
    expect(await screen.findByRole('alert')).toHaveTextContent("Microsoft didn’t finish signing you in. Try again or use another way.")
  })
})

describe('INS6: the success line uses the server\'s number', () => {
  // RULED 2026-12-23: PAY10: the line above the message box (resultLineStore), not a floating message
  it('signed out -> signed in shows "You’re in. N tasks this month." with the allowance the server states, once', async () => {
    const toasts: string[] = []
    const unsub = resultLineStore.subscribe(() => { const t = resultLineStore.get(); if (t?.text && toasts[toasts.length - 1] !== t.text) toasts.push(t.text) })
    setGateSnapshot(initialSnapshot(), true)
    const inSnap = (limit: number, insider: boolean): AccountSnapshot => ({ ...initialSnapshot(), account: { ...initialSnapshot().account, signedIn: true, ...(insider ? { insider: true } : {}) }, tasks: { limit, used: 0, running: 0, remaining: limit, periodStart: 0, periodEnd: 0 } })
    setGateSnapshot(inSnap(500, true), true)
    setGateSnapshot(inSnap(500, true), true)
    unsub()
    expect(toasts).toEqual(["You’re in. 500 insider tasks this month."])
    toasts.length = 0
    resetGateForTests()
    const unsub2 = resultLineStore.subscribe(() => { const t = resultLineStore.get(); if (t?.text && toasts[toasts.length - 1] !== t.text) toasts.push(t.text) })
    setGateSnapshot(initialSnapshot(), true)
    setGateSnapshot(inSnap(20, false), true)
    unsub2()
    expect(toasts).toEqual(["You’re in. 20 tasks this month."])
    expect(accountGateStore.get().snapshot?.tasks?.limit).toBe(20)
  })
})
