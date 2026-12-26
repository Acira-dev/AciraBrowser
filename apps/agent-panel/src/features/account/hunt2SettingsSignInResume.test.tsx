// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW 18s (25 Dec 2026, an earlier pass' row on trial 39): Google pressed in Settings › Your AI. The provider's tab comes to the front, so the panel's view leaves the Settings surface and the form is
// unmounted (App.tsx draws another tree); when the person comes back to Settings the form is built anew. It showed the plain form while the account was still on its way: no "working", no Cancel,
// and later no "did not finish". Now a form built anew that finds the sign-in still on its way waits for it again, exactly as the form that was pressed would have.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { resetGateForTests } from './gate'
import { initialSnapshot, type AccountSnapshot } from './model'
import { PlanSection } from './PlanSection'

const WAITING = 'Finish signing in in the tab we opened.'
const FAILED = 'Google didn’t finish signing you in. Try again or use another way.'
const CANCELLED = 'Sign-in was canceled.'
const signedIn = (): AccountSnapshot => ({ ...initialSnapshot(), reachable: true, fetchedAt: Date.now(), account: { ...initialSnapshot().account, signedIn: true, offline: false, userId: 'user-1', plan: 'free' } })

let state: AccountSnapshot
let info: Record<string, unknown>
let cancels = 0
const setup = (): void => {
  state = { ...initialSnapshot() }
  info = { configured: true, authProviders: ['google'], signInPending: true, signInEnd: null, signInTab: true, insiderCertificate: false, captcha: false }
  cancels = 0
  setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => { if (name === 'account.cancelSignIn') { cancels++; info = { ...info, signInPending: false, signInEnd: 'cancelled' } } return name === 'account.info' ? { ...info } : name === 'account.state' || name === 'account.refresh' ? state : { ok: true } }) as unknown as IpcClient['invoke'] })
}
const pass = async (ms: number) => { for (let left = ms; left >= 0; left -= 250) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)) }) }
beforeEach(() => { try { window.localStorage.clear() } catch { /* none */ } resetGateForTests(); vi.useFakeTimers() })
afterEach(() => { cleanup(); setIpcForTests(undefined); vi.useRealTimers() })

/** Google pressed in Settings; then the provider's tab in front unmounts the form, and the person comes back to Settings: the form is built anew. */
const pressThenComeBack = async () => {
  const first = render(<PlanSection />)
  await pass(0)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' })) })
  await pass(0)
  expect(screen.getByText(WAITING)).toBeInTheDocument()
  first.unmount()
  await pass(1500)
  render(<PlanSection />)
  await pass(500)
}

describe('Settings › Your AI: the form built anew while a Google sign-in is still on its way', () => {
  it('waits again, with Cancel within reach, and the plan takes its place once the account is there', async () => {
    setup()
    await pressThenComeBack()
    expect(screen.getByText(WAITING)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    info = { ...info, signInPending: false, signInTab: false } // the provider answered; the account is still on its way
    await pass(3000)
    expect(document.querySelector('.ap-acc-code')).not.toBeNull()
    state = signedIn()
    await pass(3000)
    expect(screen.getByTestId('plan-card')).toBeInTheDocument()
  })

  it('an account that never comes is said as a sign-in that did not finish, as on the form that was pressed', async () => {
    setup()
    await pressThenComeBack()
    info = { ...info, signInPending: false, signInTab: false }
    await pass(20_000)
    expect(screen.getByRole('alert')).toHaveTextContent(FAILED)
    expect(screen.queryByText(CANCELLED)).toBeNull()
  })

  it('Cancel on the form built anew ends it and the waiting does not come back', async () => {
    setup()
    await pressThenComeBack()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
    await pass(3000)
    expect(cancels).toBe(1)
    expect(screen.queryByText(WAITING)).toBeNull()
    expect(screen.getByText(CANCELLED)).toBeInTheDocument()
  })

  it('nothing on its way, or no provider tried on this computer: the plain form (nothing is guessed)', async () => {
    setup()
    info = { ...info, signInPending: false, signInTab: false }
    render(<PlanSection />)
    await pass(1500)
    expect(screen.queryByText(WAITING)).toBeNull()
    cleanup()
    setup() // a sign-in on its way, but no provider remembered here (another surface started it in a private window, or the memory is older than 15 min)
    render(<PlanSection />)
    await pass(1500)
    expect(screen.queryByText(WAITING)).toBeNull()
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument()
  })
})
