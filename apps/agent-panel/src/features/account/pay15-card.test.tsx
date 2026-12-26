// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAY15, seen in the real app on a Free account that opened Stripe's payment page and closed it: the plan card offered "Invoices" though nothing was ever paid, and "Checkout closed. Nothing was charged." stayed
// after "Check again" had answered.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetCheckoutForTests } from './checkout'
import { resetGateForTests } from './gate'
import { PlanSection } from './PlanSection'

type Over = { plan?: string; status?: string; billing?: object; payment?: object }
/** The server's answer. `canManageBilling` is true as soon as Stripe knows the person: also when they only looked at the payment page. */
const server = (over: Over = {}): Record<string, unknown> => {
  const plan = over.plan ?? 'free'
  const status = over.status ?? (plan === 'free' ? 'none' : 'active')
  return {
    account: { signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan, status, creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false },
    entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true },
    billing: { status, subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: true, plansAvailable: ['plus', 'pro'], ...over.billing },
    ...(over.payment ? { payment: over.payment } : {}),
    fetchedAt: Date.now(), reachable: true, fromCache: false,
  }
}
const CLOSED = 'Checkout closed. Nothing was charged.'
const closedPayment = () => ({ plan: 'plus', since: Date.now() - 60_000, ended: 'closed' })

let state: Record<string, unknown>
let restore: () => unknown
beforeEach(() => {
  localStorage.clear()
  resetGateForTests()
  resetCheckoutForTests()
  appStore.set(s => ({ ...s, toast: undefined, surface: 'settings' }))
  state = server()
  restore = () => ({ ...state, fetchedAt: Date.now() })
  const invoke = vi.fn(async (name: string) => (name === 'account.restore' ? restore() : name === 'account.state' || name === 'account.refresh' ? { ...state, fetchedAt: Date.now() } : name === 'account.info' ? { legal: {}, authProviders: [] } : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { cleanup(); setIpcForTests(undefined); resetGateForTests(); resetCheckoutForTests(); appStore.set(s => ({ ...s, surface: 'side' })) })
const open = async () => { await act(async () => { render(<PlanSection />) }) }
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const focus = async () => { await act(async () => { window.dispatchEvent(new Event('focus')) }) }
const cardText = () => screen.getByTestId('plan-card').textContent ?? ''
const found = (outcome: string) => () => ({ ...state, fetchedAt: Date.now(), billing: { ...(state.billing as object), reconcile: { ran: outcome !== 'throttled', outcome } } })

describe('the "Invoices" row', () => {
  it('is not there for a Free account that never paid, also when Stripe already knows it', async () => {
    state = server({ payment: closedPayment() })
    await open()
    expect(screen.getByTestId('plan-card')).toBeInTheDocument()
    expect(screen.queryByTestId('plan-invoices')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull()
  })
  for (const [name, over] of [
    ['a paid plan', { plan: 'plus' }],
    ['a trial', { plan: 'plus', status: 'trialing' }],
    ['a plan that ended', { status: 'canceled', billing: { subscribedPlan: 'plus' } }],
    ['a plan that ended, from a server that no longer names it', { status: 'canceled' }],
    ['a payment that failed until the plan was gone', { status: 'past_due', billing: { subscribedPlan: 'plus' } }],
  ] as Array<[string, Over]>) {
    it(`is there with ${name}`, async () => {
      state = server(over)
      await open()
      expect(screen.getByTestId('plan-invoices')).toHaveTextContent('Invoices')
    })
  }
  it('is not there without a billing page to open', async () => {
    state = server({ plan: 'plus', billing: { canManageBilling: false } })
    await open()
    expect(screen.queryByTestId('plan-invoices')).toBeNull()
  })
})

describe('"Checkout closed. Nothing was charged."', () => {
  for (const [outcome, says] of [['none', 'No payment found for this account.'], ['throttled', 'Checked a moment ago.']] as const) {
    it(`goes when "Check again" has answered (${outcome}), and does not come back`, async () => {
      state = server({ payment: closedPayment() })
      await open()
      expect(cardText()).toContain(CLOSED)
      restore = found(outcome)
      await press('Check again')
      expect(screen.getByTestId('account-notice')).toHaveTextContent(says)
      expect(cardText()).not.toContain(CLOSED)
      await focus()
      expect(cardText()).not.toContain(CLOSED)
    })
  }
  it('stays while the check is under way', async () => {
    state = server({ payment: closedPayment() })
    await open()
    let answer: () => void = () => undefined
    restore = () => new Promise(r => { answer = () => r(found('none')()) })
    await press('Check again')
    expect(cardText()).toContain(CLOSED)
    await act(async () => { answer() })
    expect(cardText()).not.toContain(CLOSED)
  })
  it('stays when the check found nothing out: the payment service did not answer, or the call failed', async () => {
    state = server({ payment: closedPayment() })
    await open()
    restore = found('error')
    await press('Check again')
    expect(cardText()).toContain(CLOSED)
    restore = () => { throw new Error('BILLING_ERROR: no') }
    await press('Check again')
    expect(cardText()).toContain(CLOSED)
  })
  it('is there again when the server could not be reached for the check', async () => {
    state = server({ payment: closedPayment() })
    await open()
    restore = () => ({ ...state, fetchedAt: Date.now(), reachable: false, fromCache: true })
    await press('Check again')
    await focus()
    expect(cardText()).toContain(CLOSED)
  })
  it('a line about a payment that worked is not taken away by a check', async () => {
    const since = Date.now() - 60_000
    state = server({ plan: 'plus', payment: { plan: 'plus', since, ended: 'paid' } })
    await open()
    const said = screen.getByTestId('plan-result').textContent
    restore = found('none')
    await press('Check again')
    expect(screen.getByTestId('plan-result')).toHaveTextContent(said ?? 'nothing')
  })
  it('a second payment page closed after the check is said again', async () => {
    state = server({ payment: closedPayment() })
    await open()
    restore = found('none')
    await press('Check again')
    expect(cardText()).not.toContain(CLOSED)
    state = server({ payment: { plan: 'plus', since: Date.now(), ended: 'closed' } })
    await focus()
    expect(cardText()).toContain(CLOSED)
  })
})
