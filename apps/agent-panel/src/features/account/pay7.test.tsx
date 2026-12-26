// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAY7: what the first real payment run found. A second Upgrade keeps its wait; an account's words and waits end with the account; a result is shown once, where the person is;
// the card follows the server by itself; no success words in a failed state; nothing stays "being confirmed" for ever.
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resultLineStore } from './payResult'
import { planCardView, rowKeyOf } from './billing'
import { checkoutStore, observeCheckout, resetCheckoutForTests, waitViewOf, startWatch } from './checkout'
import { resetGateForTests, setGateSnapshot } from './gate'
import { normalizeSnapshot, type AccountSnapshot } from './model'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { restoreMessage } from './useAccount'

const DAY = 86_400_000
const END = Date.UTC(2027, 0, 23, 9)
type Over = { userId?: string; signedIn?: boolean; plan?: string; status?: string; billing?: object; payment?: object; mail?: string }
const server = (over: Over = {}): Record<string, unknown> => {
  const plan = over.plan ?? 'free'
  const status = over.status ?? (plan === 'free' ? 'none' : 'active')
  return {
    account: { signedIn: over.signedIn ?? true, userId: over.signedIn === false ? undefined : over.userId ?? 'u1', emailMasked: over.mail ?? 'j***@example.com', plan, status, creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false },
    entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true },
    billing: { status, subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'], ...over.billing },
    ...(over.payment ? { payment: over.payment } : {}),
    fetchedAt: Date.now(), reachable: true, fromCache: false,
  }
}
const snap = (over: Over = {}): AccountSnapshot => normalizeSnapshot(server(over))
// RULED 2026-12-23: PAY9: the result of a payment is a line above the message box, never a floating message over the page: read there (and a floating one would still be seen)
const toast = () => resultLineStore.get()?.text ?? appStore.get().toast?.text
const CLOSED = 'Checkout closed. Nothing was charged.'

let state: Record<string, unknown>
let calls: string[]
let answers: Record<string, () => unknown>
let visibility: DocumentVisibilityState
beforeEach(() => {
  localStorage.clear()
  resetGateForTests()
  resetCheckoutForTests()
  appStore.set(s => ({ ...s, toast: undefined, surface: 'side' }))
  state = server()
  calls = []
  answers = {}
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  const invoke = vi.fn(async (name: string) => {
    calls.push(name)
    if (answers[name]) return answers[name]!()
    if (name === 'account.state' || name === 'account.refresh') return { ...state, fetchedAt: Date.now() }
    if (name === 'account.info') return { legal: {}, authProviders: [] }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { cleanup(); vi.useRealTimers(); setIpcForTests(undefined); resetGateForTests(); resetCheckoutForTests() })

const settings = async () => { appStore.set(s => ({ ...s, surface: 'settings' })); let r!: ReturnType<typeof render>; await act(async () => { r = render(<><PlanSection /><PlansPage /></>) }); return r }
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const focus = async () => { await act(async () => { window.dispatchEvent(new Event('focus')) }) }
const cardText = () => screen.getByTestId('plan-card').textContent ?? ''

describe('a second Upgrade while "Checkout closed" is shown', () => {
  it('leaving the card never cancels a wait', async () => {
    state = server({ payment: { plan: 'plus', since: Date.now() - 60_000, ended: 'closed' } })
    const r = await settings()
    expect(cardText()).toContain(CLOSED)
    r.unmount()
    expect(calls).not.toContain('account.cancelCheckout')
  })
  it('the new wait is set before the page opens, and the old ended one does not mask it', async () => {
    state = server({ payment: { plan: 'plus', since: Date.now() - 60_000, ended: 'closed' } })
    let during: unknown
    answers['account.upgrade'] = () => { during = checkoutStore.get().watch; return { ok: true } }
    await settings()
    await press(/Upgrade to Plus/)
    await press('Continue to payment')
    expect(during).toMatchObject({ kind: 'checkout', plan: 'plus' })
    expect(cardText()).toContain('Finish paying in the open tab.')
    expect(cardText()).not.toContain(CLOSED)
  })
  it('a page that did not open leaves no wait', async () => {
    answers['account.upgrade'] = () => { throw new Error('no') }
    await settings()
    await press(/Upgrade to Plus/)
    await press('Continue to payment')
    expect(checkoutStore.get().watch).toBeNull()
  })
  it('an ended wait older than a new watch is ignored', () => {
    const old = snap({ payment: { plan: 'plus', since: Date.now() - 60_000, ended: 'closed' } })
    startWatch('checkout', old, 'pro')
    expect(waitViewOf(old, checkoutStore.get())).toBe('waiting')
    observeCheckout(old)
    expect(checkoutStore.get().watch).not.toBeNull()
  })
})

describe('nothing stays "being confirmed"', () => {
  it('bought, then ended at once elsewhere: a finished wait says nothing more', () => {
    const s = snap({ plan: 'free', status: 'canceled', payment: { plan: 'plus', since: Date.now() - 60_000, ended: 'paid' } })
    expect(waitViewOf(s, checkoutStore.get())).toBeNull()
  })
  it('a wait with no end from the shell is over after ten minutes', () => {
    const since = Date.now() - 11 * 60_000
    expect(waitViewOf(snap({ payment: { plan: 'plus', since, returnedAt: since + 5_000 } }), checkoutStore.get())).toBe('timed_out')
  })
})

describe('another account', () => {
  it('the "Check again" answer goes with the account', async () => {
    answers['account.restore'] = () => ({ ...state, billing: { ...(state.billing as object), reconcile: { ran: true, outcome: 'applied' } } })
    await settings()
    await press('Check again')
    expect(screen.getByTestId('account-notice').textContent).toContain('It has ended')
    state = server({ userId: 'u2', mail: 'n***@example.com' })
    await focus()
    expect(screen.queryByTestId('account-notice')).toBeNull()
  })
  it('the wait and the pay toast end with the account', () => {
    setGateSnapshot(snap(), true)
    startWatch('checkout', snap(), 'plus')
    setGateSnapshot(snap({ plan: 'plus' }))
    expect(toast()).toMatch(/Plus/)
    startWatch('checkout', snap({ plan: 'plus' }), 'pro')
    setGateSnapshot(snap({ userId: 'u2' }))
    expect(checkoutStore.get().watch).toBeNull()
    expect(toast() ?? '').not.toMatch(/Plus/)
  })
  it('a result that waited to be shown is never shown to the next account', () => {
    visibility = 'hidden'
    setGateSnapshot(snap(), true)
    startWatch('checkout', snap(), 'plus')
    setGateSnapshot(snap({ plan: 'plus' }))
    setGateSnapshot(snap({ signedIn: false }))
    setGateSnapshot(snap({ userId: 'u2' }))
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(toast() ?? '').not.toMatch(/Plus/)
  })
})

describe('a result is shown once, where the person is', () => {
  const paid = () => snap({ plan: 'plus', payment: { plan: 'plus', since: 1_000, ended: 'paid' } })
  it('hidden everywhere: kept until a view is shown, then said once', () => {
    visibility = 'hidden'
    observeCheckout(paid())
    expect(toast()).toBeUndefined()
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(toast()).toMatch(/Plus/)
    resultLineStore.set(null)
    resetCheckoutForTests()
    observeCheckout(paid())
    expect(toast()).toBeUndefined()
  })
  it('Settings open: on the plan card, not also as a toast', async () => {
    await settings()
    state = server({ plan: 'plus', payment: { plan: 'plus', since: 2_000, ended: 'paid' } })
    await focus()
    expect(screen.getByTestId('plan-result').textContent).toContain('Plus')
    expect(toast()).toBeUndefined()
  })
  it('the panel leaves it to a Settings card that is showing in another view', () => {
    localStorage.setItem('acira.pay.cardAt', String(Date.now()))
    observeCheckout(paid())
    expect(toast()).toBeUndefined()
  })
  it('"Checkout closed" said in the panel is not said again on the card', async () => {
    const closed = { plan: 'plus', since: 3_000, ended: 'closed' }
    observeCheckout(snap({ payment: closed }))
    expect(toast()).toBe(CLOSED)
    state = server({ payment: closed })
    await settings()
    expect(cardText()).not.toContain(CLOSED)
  })
})

describe('the card follows the server by itself', () => {
  it('a shown Settings asks the server on its regular interval, a hidden one does not', async () => {
    vi.useFakeTimers()
    await settings()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    state = server({ plan: 'plus', status: 'past_due', billing: { unpaidRenewal: true } })
    calls = []
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(calls).toContain('account.refresh')
    expect(cardText()).toContain('Payment failed')
    visibility = 'hidden'
    calls = []
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(calls).not.toContain('account.refresh')
  })
})

describe('the words of "Check again" follow the current state', () => {
  const applied = { reconcile: { ran: true, outcome: 'applied' } }
  it('past due never says it was found', () => {
    for (const plan of ['plus', 'free']) expect(restoreMessage(snap({ plan, status: 'past_due', billing: applied }))).toBe('Your payment failed.')
  })
  it('cancel scheduled says until when; ended says it ended; active says found', () => {
    expect(restoreMessage(snap({ plan: 'pro', billing: { ...applied, cancelAtPeriodEnd: true, endsAt: END } }))).toMatch(/^Pro ends on .*23/)
    expect(restoreMessage(snap({ status: 'canceled', billing: applied }))).toContain('It has ended')
    expect(restoreMessage(snap({ plan: 'plus', billing: applied }))).toContain('You are on Plus')
  })
  it('a success note does not stay once the payment has failed', async () => {
    state = server({ plan: 'plus' })
    answers['account.restore'] = () => ({ ...state, billing: { ...(state.billing as object), ...applied } })
    await settings()
    await press('Check again')
    state = server({ plan: 'plus', status: 'past_due' })
    await focus()
    expect(cardText()).not.toContain('Found your payment')
  })
})

describe('labels and keys', () => {
  it('"Plan not up to date?" for an account that never paid', async () => {
    await settings()
    expect(screen.getByTestId('plan-check').textContent).toContain('Plan not up to date?')
  })
  it('cancel scheduled: "Manage billing", with the way to keep the plan', async () => {
    state = server({ plan: 'pro', billing: { cancelAtPeriodEnd: true, endsAt: END } })
    await settings()
    expect(cardText()).toContain('You keep Pro until')
    // RULED 2026-12-23: PAY9: Stripe's page calls that button "Reactivate plan": our words name no button of theirs
    expect(cardText()).toContain('To keep it, reactivate it in billing.')
    expect(screen.queryByRole('button', { name: 'Keep Pro' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Manage billing' }).length).toBeGreaterThan(0)
  })
  it('the subscribed row says "Current plan" in every state with a subscription; no upsell while a payment is failed', () => {
    const states: Over[] = [
      { plan: 'plus', status: 'past_due' },
      { plan: 'free', status: 'past_due', billing: { subscribedPlan: 'plus', canManageBilling: true } },
      { plan: 'plus', billing: { cancelAtPeriodEnd: true, endsAt: END } },
      { plan: 'plus', billing: { pendingPlan: 'free', pendingAt: Date.now() + DAY } },
    ]
    for (const over of states) {
      expect(rowKeyOf('plus', snap(over)).kind, JSON.stringify(over)).toBe('current')
      expect(rowKeyOf('pro', snap(over)).kind, JSON.stringify(over)).toBe('none')
      expect(planCardView(snap(over)).state).not.toBe('free')
    }
  })
  it('offline: no "up to date" note beside "cannot be reached"', async () => {
    answers['account.restore'] = () => ({ ...state })
    await settings()
    await press('Check again')
    expect(screen.getByTestId('account-notice')).toBeTruthy()
    state = { ...server(), reachable: false, fromCache: true }
    await focus()
    expect(screen.queryByTestId('account-notice')).toBeNull()
  })
})
