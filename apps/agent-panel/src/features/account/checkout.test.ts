// SPDX-License-Identifier: AGPL-3.0-only
// PAY2 spec 3.2, 3.4, 3.5: what a payment answers, said once, and only when a payment or the billing page was opened from here.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appStore } from '../../state/app'
import { resultLineStore } from './payResult'
import { CHECKOUT_MAX_MS, cancelWatch, checkoutStore, observeCheckout, resetCheckoutForTests, startWatch, tickCheckout, waitViewOf } from './checkout'
import { initialSnapshot, normalizeSnapshot, type AccountSnapshot } from './model'
import { paymentNoteOf } from './TaskGateCards'

const T0 = Date.UTC(2027, 0, 5, 9), END = Date.UTC(2027, 0, 12, 9), MIN = 60_000, DAY = 86_400_000
const snap = (plan: string, status: string, billing: object = {}, top: object = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return normalizeSnapshot({ ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan, status }, billing: { subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'], ...billing }, guardCredits: { limit: plan === 'free' ? 400 : 10_000, used: 0, held: 0, left: 400, factor: 20, periodStart: 0, periodEnd: END }, ...top })
}
const free = (top: object = {}) => snap('free', 'none', {}, top)
const plus = (billing: object = {}) => snap('plus', 'active', billing)
// RULED 2026-12-23: PAY9: the result of a payment is a line above the message box, never a floating message over the page: read there (and a floating one would still be seen)
const toast = () => resultLineStore.get()?.text ?? appStore.get().toast?.text
const clearToast = () => { appStore.set(s => ({ ...s, toast: undefined })); resultLineStore.set(null) }
beforeEach(() => { resetCheckoutForTests(); clearToast() })
afterEach(() => { resetCheckoutForTests(); clearToast() })

describe('the result of a payment', () => {
  it('Plus arrives: one message with the plan and the credits, and never a second time', () => {
    startWatch('checkout', free(), 'plus', T0)
    expect(waitViewOf(free(), checkoutStore.get())).toBe('waiting')
    observeCheckout(free(), T0 + 1000)
    expect(toast()).toBeUndefined()
    observeCheckout(plus(), T0 + 2000)
    expect(toast()).toMatch(/Plus.*10,000/)
    expect(waitViewOf(plus(), checkoutStore.get())).toBeNull()
    clearToast()
    observeCheckout(plus(), T0 + 3000)
    expect(toast()).toBeUndefined()
  })
  it('a plan that changes without a payment opened here says nothing', () => {
    observeCheckout(free(), T0); observeCheckout(plus(), T0 + 1000)
    expect(toast()).toBeUndefined()
  })
  it('ten minutes: "timed out" once, no message; a payment that arrives later still counts', () => {
    startWatch('checkout', free(), 'plus', T0)
    tickCheckout(T0 + CHECKOUT_MAX_MS)
    expect(waitViewOf(free(), checkoutStore.get())).toBe('waiting')
    tickCheckout(T0 + CHECKOUT_MAX_MS + 1)
    expect(waitViewOf(free(), checkoutStore.get())).toBe('timed_out')
    expect(toast()).toBeUndefined()
    observeCheckout(plus(), T0 + 20 * MIN)
    expect(toast()).toMatch(/Plus/)
  })
  it('cancelled, signed out, or another account: the wait ends without a message', () => {
    startWatch('checkout', free(), 'plus', T0); cancelWatch(free())
    expect(waitViewOf(free(), checkoutStore.get())).toBeNull()
    startWatch('checkout', free(), 'plus', T0)
    const other = plus(); other.account.userId = 'u2'
    observeCheckout(other, T0 + 1000)
    expect(checkoutStore.get().watch).toBeNull()
    expect(toast()).toBeUndefined()
  })
  it('an unreachable server is not an answer: the wait goes on', () => {
    startWatch('checkout', free(), 'plus', T0)
    observeCheckout({ ...free(), reachable: false }, T0 + 1000)
    expect(checkoutStore.get().watch).not.toBeNull()
  })
})

describe('back from the billing page', () => {
  it('cancelled: the last day; changed: from which day; card updated: active again; and no waiting line for it', () => {
    startWatch('portal', plus(), undefined, T0)
    expect(waitViewOf(plus(), checkoutStore.get())).toBeNull()
    observeCheckout(plus({ cancelAtPeriodEnd: true, endsAt: END }), T0 + 1000)
    expect(toast()).toMatch(/Plus.*Jan 12/)
    clearToast()
    startWatch('portal', snap('pro', 'active'), undefined, T0)
    observeCheckout(snap('pro', 'active', { pendingPlan: 'plus', pendingAt: END }), T0 + 1000)
    expect(toast()).toMatch(/Plus.*Jan 12/)
    clearToast()
    startWatch('portal', snap('plus', 'past_due', { graceEndsAt: END }), undefined, T0)
    observeCheckout(plus(), T0 + 1000)
    expect(toast()).toMatch(/Plus/)
  })
})

describe('the shell\'s own waiting state', () => {
  it('is shown when the server or shell sends it; closed says closed; a broken one is ignored', () => {
    expect(waitViewOf(free({ waitingForPayment: { plan: 'plus', since: T0 } }), checkoutStore.get())).toBe('waiting')
    expect(waitViewOf(free({ waitingForPayment: { plan: 'plus', since: T0, ended: 'closed' } }), checkoutStore.get())).toBe('closed')
    expect(waitViewOf(free({ waitingForPayment: { plan: 'plus', since: T0, ended: 'paid' } }), checkoutStore.get())).toBeNull() // RULED 2026-12-23: a finished wait says nothing more (it kept saying "confirming" after the plan had ended)
    for (const bad of ['x', 7, {}, { plan: 'gold' }]) expect(() => waitViewOf(free({ waitingForPayment: bad }), checkoutStore.get())).not.toThrow()
    expect(waitViewOf(free({ waitingForPayment: {} }), checkoutStore.get())).toBeNull()
  })
})

describe('payment failed: the line above the message box', () => {
  const failed = snap('plus', 'past_due', { graceEndsAt: END })
  it('names the plan and the day; closed it stays away, and comes back once three days before the end', () => {
    const first = paymentNoteOf(failed, [], END - 6 * DAY)!
    expect(first.text).toMatch(/Plus.*Jan 12/)
    expect(paymentNoteOf(failed, [first.key], END - 5 * DAY)).toBeNull()
    const last = paymentNoteOf(failed, [first.key], END - 3 * DAY)!
    expect(last.key).not.toBe(first.key)
    expect(paymentNoteOf(failed, [first.key, last.key], END - DAY)).toBeNull()
  })
  it('nothing for a paid, a free or a signed-out person', () => {
    for (const s of [plus(), free(), initialSnapshot(), null]) expect(paymentNoteOf(s, [], T0)).toBeNull()
  })
})
