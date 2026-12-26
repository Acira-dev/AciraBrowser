// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAY5: the panel against the REAL shapes: the `account.state` answer as services/acira-cloud (_shared/account.mjs accountResponse + entitlements/handler.mjs planLimits) sends it and as the core
// passes it on (cloud/account.ts: `payment` beside the snapshot).
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpcError, setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resultLineStore } from './payResult'
import { planCardView, planFacts, rowKeyOf } from './billing'
import { observeCheckout, resetCheckoutForTests, checkoutStore, waitViewOf } from './checkout'
import { resetGateForTests } from './gate'
import { normalizeSnapshot, type AccountSnapshot } from './model'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'

const T0 = Date.now() - 5 * 60_000
const END = Date.UTC(2027, 0, 12, 9)
const limits = {
  free: { limits: { credits: 400, devices: 2, helpers: 1, schedules: 3 } },
  plus: { limits: { credits: 10000, devices: 3, helpers: 2, schedules: null } },
  pro: { limits: { credits: 40000, devices: 5, helpers: 3, schedules: null } },
  insider: { limits: { credits: 10000, devices: 3, helpers: 1, schedules: 3 } },
}
const server = (over: { plan?: string; status?: string; insider?: boolean; billing?: object; payment?: object } = {}): Record<string, unknown> => {
  const plan = over.plan ?? 'free'
  return {
    account: { signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan, status: over.status ?? (plan === 'free' ? 'none' : 'active'), creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false, ...(over.insider ? { insider: true } : {}) },
    entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true },
    billing: { status: over.status ?? (plan === 'free' ? 'none' : 'active'), subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'], trial: { days: 0, eligible: false, active: false }, ...over.billing },
    plans: limits,
    ...(over.payment ? { payment: over.payment } : {}),
    fetchedAt: Date.now(), reachable: true, fromCache: false,
  }
}
const snap = (over: Parameters<typeof server>[0] = {}): AccountSnapshot => normalizeSnapshot(server(over))
// RULED 2026-12-23: PAY9: the result of a payment is a line above the message box, never a floating message over the page: read there (and a floating one would still be seen)
const toast = () => resultLineStore.get()?.text ?? appStore.get().toast?.text

let state: Record<string, unknown>
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  localStorage.clear()
  resetCheckoutForTests()
  appStore.set(s => ({ ...s, toast: undefined }))
  state = server()
  invoke = vi.fn(async (name: string) => (name === 'account.state' || name === 'account.refresh' ? state : name === 'account.info' ? { legal: {}, authProviders: [] } : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { cleanup(); setIpcForTests(undefined); resetGateForTests(); resetCheckoutForTests() })

describe('the real answer', () => {
  it('per-plan limits are read from plans.<id>.limits', () => {
    expect(planFacts('plus', snap())).toMatchObject({ credits: 10000, devices: 3, helpers: 2, schedules: null })
  })
  it('a running plan has no end date: endsAt only when a cancel is scheduled', () => {
    expect(planCardView(snap({ plan: 'plus', billing: { renewsAt: END, amount: 500, currency: 'usd' } })).state).toBe('active')
    expect(planCardView(snap({ plan: 'plus', billing: { cancelAtPeriodEnd: true, endsAt: END } })).state).toBe('cancel')
  })
  it('the shared `payment` state drives the waiting line', () => {
    const c = checkoutStore.get()
    expect(waitViewOf(snap({ payment: { plan: 'plus', since: T0, kind: 'checkout' } }), c)).toBe('waiting')
    expect(waitViewOf(snap({ payment: { plan: 'plus', since: T0, kind: 'checkout', ended: 'closed' } }), c)).toBe('closed')
    expect(waitViewOf(snap({ payment: { plan: 'plus', since: T0, kind: 'checkout', ended: 'timed_out' } }), c)).toBe('timed_out')
  })
  it('paid and returned, but not confirmed after 60 s: "being confirmed"', () => {
    const p = { plan: 'plus', since: T0, kind: 'checkout' }
    const c = checkoutStore.get()
    expect(waitViewOf(snap({ payment: { ...p, returnedAt: Date.now() - 10_000 } }), c)).toBe('waiting')
    expect(waitViewOf(snap({ payment: { ...p, returnedAt: Date.now() - 61_000 } }), c)).toBe('confirming')
  })
  it('a visit to the billing page is never "Checkout closed. Nothing was charged."', () => {
    expect(waitViewOf(snap({ plan: 'plus', payment: { plan: 'plus', since: T0, kind: 'portal', ended: 'closed' } }), checkoutStore.get())).toBeNull()
  })
  it('paid while Settings was closed: "You are on Plus" once, also after opening it again', () => {
    const paid = snap({ plan: 'plus', payment: { plan: 'plus', since: T0, kind: 'checkout', ended: 'paid' } })
    observeCheckout(paid)
    expect(toast()).toMatch(/Plus/)
    resultLineStore.set(null)
    resetCheckoutForTests()
    observeCheckout(paid)
    expect(toast()).toBeUndefined()
  })
  it('an unpaid renewal says the allowance is Free, with Update card', () => {
    const view = planCardView(snap({ plan: 'plus', status: 'past_due', billing: { unpaidRenewal: true, graceEndsAt: END } }))
    expect(view.sentence).toBe('Your renewal payment did not go through. You have the Free allowance until it is paid.')
    expect(view.key).toBe('card')
  })
  it('an Insider has no "Current plan" on the Free row', () => {
    expect(rowKeyOf('free', snap({ insider: true })).kind).toBe('none')
    expect(rowKeyOf('free', snap({ insider: true, status: 'canceled' })).kind).toBe('none')
    expect(rowKeyOf('free', snap()).kind).toBe('current')
  })
})

describe('the shell refuses, with its upper-case code', () => {
  const draw = async () => { await act(async () => { render(<><PlanSection /><PlansPage /></>) }) }
  const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
  const refuse = (code: string) => invoke.mockImplementation(async (name: string) => {
    if (name === 'account.state' || name === 'account.refresh') return state
    if (name === 'account.info') return { legal: {}, authProviders: [] }
    if (name === 'account.upgrade') throw new IpcError('x', code)
    return { ok: false }
  })
  it('CHECKOUT_IN_PROGRESS is said under the pressed row', async () => {
    refuse('CHECKOUT_IN_PROGRESS')
    await draw()
    await press(/Upgrade to Plus/)
    await press('Continue to payment')
    expect(screen.getByRole('alert').textContent).toBe('A payment page is already being opened. Try again in a few seconds.')
  })
  it('ALREADY_SUBSCRIBED shows "You already have a plan."', async () => {
    refuse('ALREADY_SUBSCRIBED')
    await draw()
    await press(/Upgrade to Plus/)
    await press('Continue to payment')
    expect(screen.getByRole('alert').textContent).toBe('You already have a plan.')
  })
  it('"Open the tab" with no tab left shows the refusal in the plan card', async () => {
    state = server({ payment: { plan: 'plus', since: T0, kind: 'checkout' } })
    refuse('CHECKOUT_IN_PROGRESS')
    await draw()
    await press('Open the tab')
    expect(screen.getByTestId('plan-sentence').textContent).toContain('A payment page is already being opened.')
  })
})
