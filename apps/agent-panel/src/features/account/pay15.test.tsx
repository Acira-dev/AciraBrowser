// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAY15: the sign-in form never says "Sign-in was cancelled." after a sign-in that worked: not while the account is still arriving, and not from a look at the facts that was already under way when it arrived.
// A cancel by the person (the button, or the closed tab) still says cancelled, and an account that never comes is a failed sign-in, not a cancelled one.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { resetGateForTests } from './gate'
import { initialSnapshot, type AccountSnapshot } from './model'
import { PlanSection } from './PlanSection'
import { SignInForm } from './SignInForm'
import type { UseAccount } from './useAccount'

const CANCELLED = 'Sign-in was canceled.' // the Beta 15 catalogue: plain American English (it was 'cancelled' on the payments line)
const WAITING = 'Finish signing in in the tab we opened.'
const signedIn = (): AccountSnapshot => ({ ...initialSnapshot(), reachable: true, fetchedAt: Date.now(), account: { ...initialSnapshot().account, signedIn: true, offline: false, userId: 'user-1', plan: 'free' } })

let state: AccountSnapshot
let info: Record<string, unknown>
const setup = (): void => {
  state = { ...initialSnapshot() }
  info = { configured: true, authProviders: ['google'], signInPending: true, signInEnd: null, signInTab: true, insiderCertificate: false, captcha: false }
  setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => (name === 'account.info' ? { ...info } : name === 'account.state' || name === 'account.refresh' ? state : { ok: true })) as unknown as IpcClient['invoke'] })
}
/** In short steps: inside one act() nothing is drawn, and the form reads the facts as last drawn. */
const pass = async (ms: number) => { for (let left = ms; left >= 0; left -= 250) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)) }) }
/** Every text the page showed, also for one frame. */
const watchText = () => {
  const seen: string[] = []
  const o = new MutationObserver(() => seen.push(document.body.textContent ?? ''))
  o.observe(document.body, { childList: true, subtree: true, characterData: true })
  return { said: (t: string) => seen.some(x => x.includes(t)) || (document.body.textContent ?? '').includes(t), stop: () => o.disconnect() }
}
beforeEach(() => { try { window.localStorage.clear() } catch { /* none */ } resetGateForTests(); vi.useFakeTimers() })
afterEach(() => { cleanup(); setIpcForTests(undefined); vi.useRealTimers() })
const start = async () => {
  render(<PlanSection />)
  await pass(0)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' })) })
  await pass(0)
  expect(screen.getByText(WAITING)).toBeInTheDocument()
}

describe('PAY15: after a provider sign-in that worked', () => {
  it('the attempt is over and the account is still on its way: the form keeps waiting, then the plan takes its place; "cancelled" is never said', async () => {
    setup()
    await start()
    const text = watchText()
    await pass(2100)
    info = { ...info, signInPending: false, signInTab: false } // the provider answered, no end was reported, the account is not there yet
    await pass(4000)
    expect(text.said(CANCELLED)).toBe(false)
    expect(document.querySelector('.ap-acc-code')).not.toBeNull() // still the waiting state
    state = signedIn()
    await pass(3000)
    text.stop()
    expect(text.said(CANCELLED)).toBe(false)
    expect(screen.getByTestId('plan-card')).toBeInTheDocument()
  })

  it('a look at the facts that was under way when the account arrived changes nothing', async () => {
    let release: () => void = () => undefined
    let arrive: () => void = () => undefined
    let facts: Record<string, unknown> = { configured: true, authProviders: ['google'], signInPending: true, signInEnd: null, signInTab: true, legal: {} }
    let hold = false
    function Host() {
      const [signed, setSigned] = useState(false)
      const [seen, setSeen] = useState(facts)
      arrive = () => setSigned(true)
      const base = initialSnapshot()
      const account = {
        busy: null, error: null, errorCode: null, snapshot: { ...base, authProviders: ['google'], account: { ...base.account, signedIn: signed } }, info: seen,
        signIn: async () => true, dismissError: () => undefined, cancelSignIn: async () => undefined, focusSignInTab: async () => undefined, verifyCode: async () => true, refresh: async () => undefined,
        refreshInfo: async () => { if (hold) await new Promise<void>(r => { release = r }); setSeen(facts) },
      } as unknown as UseAccount
      return <SignInForm account={account} />
    }
    render(<Host />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' })) })
    await pass(2100)
    facts = { ...facts, signInPending: false, signInTab: false }
    await pass(1000) // the form has now read "over", and the next look starts and hangs
    hold = true
    await pass(1000)
    const text = watchText()
    await act(async () => { arrive() }) // signed in; the chat replaces the form a moment later
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(1500) })
    text.stop()
    expect(text.said(CANCELLED)).toBe(false)
  })

  it('an account that never arrives is a sign-in that did not finish: said after a while, and not as cancelled', async () => {
    setup()
    await start()
    const text = watchText()
    await pass(2100)
    info = { ...info, signInPending: false, signInTab: false }
    await pass(20_000)
    text.stop()
    expect(text.said(CANCELLED)).toBe(false)
    expect(screen.getByRole('alert')).toHaveTextContent('Google didn’t finish signing you in. Try again or use another way.') // the catalogue's typographic apostrophe
  })
})

describe('PAY15: a real cancel still says cancelled', () => {
  it('the closed tab', async () => {
    setup()
    await start()
    await pass(2100)
    info = { ...info, signInPending: false, signInTab: false, signInEnd: 'cancelled' }
    await pass(2100)
    expect(screen.getByText(CANCELLED)).toHaveClass('ap-acc-note')
  })
  it('the Cancel button; and the line does not come back after a later sign-in that worked', async () => {
    let arrive: (v: boolean) => void = () => undefined
    function Host() {
      const [signed, setSigned] = useState(false)
      arrive = setSigned
      const base = initialSnapshot()
      const account = {
        busy: null, error: null, errorCode: null, snapshot: { ...base, authProviders: ['google'], account: { ...base.account, signedIn: signed } }, info: { configured: true, authProviders: ['google'], signInPending: true, signInEnd: null, signInTab: true, legal: {} },
        signIn: async () => true, dismissError: () => undefined, cancelSignIn: async () => undefined, focusSignInTab: async () => undefined, verifyCode: async () => true, refresh: async () => undefined, refreshInfo: async () => undefined,
      } as unknown as UseAccount
      return <SignInForm account={account} />
    }
    render(<Host />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
    expect(screen.getByText(CANCELLED)).toBeInTheDocument()
    await act(async () => { arrive(true) })
    expect(screen.queryByText(CANCELLED)).toBeNull()
    await act(async () => { arrive(false) })
    expect(screen.queryByText(CANCELLED)).toBeNull()
  })
})
