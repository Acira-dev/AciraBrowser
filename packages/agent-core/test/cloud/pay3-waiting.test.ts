// SPDX-License-Identifier: AGPL-3.0-only
// PAY3: the one "waiting for payment" state of the main process, what ends it, and which addresses may be opened.
import { describe, expect, it, vi } from 'vitest'
import { createCloud } from '../../src'
import { createAccountService, safeBillingUrl } from '../../src/cloud/account'
import { createAuthClient } from '../../src/cloud/auth'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { sensitiveCategoryOfUrl } from '../../src/policy/sensitive-sites'
import { CONFIG, clock, entitlementsBody, fakeFetch, json, session } from './helpers'

const free = () => entitlementsBody({ account: { ...entitlementsBody().account, plan: 'free', status: 'none' }, billing: { subscribedPlan: 'free', cancelAtPeriodEnd: false, canManageBilling: false, plansAvailable: ['plus', 'pro'] } })
const paid = (billing: Record<string, unknown> = {}) => entitlementsBody({ billing: { ...entitlementsBody().billing, ...billing } })

function setup(body: () => unknown, onSleep: (n: number) => void = () => undefined) {
  const now = clock()
  let sleeps = 0
  const sleep = vi.fn(async () => { now.advance(3_000); onSleep(++sleeps) })
  const f = fakeFetch(() => json(body()))
  const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
  const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, minIntervalMs: 0, sleep })
  return { account, sleep, now, f }
}

describe('billing addresses that may be opened', () => {
  it('only Stripe\'s checkout and billing hosts over https (and a local mock)', () => {
    for (const ok of ['https://checkout.stripe.com/c/pay/cs_1#x', 'https://billing.stripe.com/p/session/x']) expect(safeBillingUrl(ok, CONFIG)).toBe(ok)
    const hosted = { ...CONFIG, supabaseUrl: 'https://abc.supabase.co' }
    for (const bad of ['https://evil.example/c', 'https://checkout.stripe.com.evil.example/c', 'https://stripe.com/c', 'https://checkout.stripe.com@evil.example/c', 'http://checkout.stripe.com/c', 'https://checkout.stripe.com:8443/c', 'https://127.0.0.1/x']) {
      expect(() => safeBillingUrl(bad, hosted), bad).toThrow()
    }
  })

  it('the payment pages are payment sites for the agent\'s guard', () => {
    for (const host of ['checkout.stripe.com', 'billing.stripe.com']) expect(JSON.stringify(sensitiveCategoryOfUrl(`https://${host}/c/pay`))).toContain('payments')
  })
})

describe('waiting for payment', () => {
  it('starts with checkout, is pushed to listeners, survives a re-read, ends "paid"', async () => {
    let body = free()
    const t = setup(() => body, (n) => { if (n === 3) body = paid() })
    await t.account.refresh({ force: true })
    const seen: unknown[] = []
    t.account.onChange((s) => seen.push(s.payment))
    t.account.beginPayment('checkout', 'pro')
    const since = t.now()
    expect(t.account.snapshot().payment).toEqual({ plan: 'pro', since })
    await t.account.refresh({ force: true })
    expect(t.account.snapshot().payment).toEqual({ plan: 'pro', since })
    await t.account.waitForPlanChange({ intervalMs: 1 })
    expect(t.account.snapshot().payment).toEqual({ plan: 'pro', since, ended: 'paid' })
    expect(seen.at(-1)).toMatchObject({ ended: 'paid' })
  })

  it('ends "timed_out" after the limit', async () => {
    const t = setup(() => free())
    await t.account.refresh({ force: true })
    t.account.beginPayment('checkout', 'plus')
    await t.account.waitForPlanChange({ intervalMs: 1, timeoutMs: 9_000 })
    expect(t.account.snapshot().payment).toMatchObject({ plan: 'plus', ended: 'timed_out' })
    expect(t.sleep.mock.calls.length).toBeLessThanOrEqual(3)
  })

  it('the cancel return address: two checks with Stripe, then "closed"; polling stops', async () => {
    const t = setup(() => free())
    await t.account.refresh({ force: true })
    t.account.beginPayment('checkout', 'plus')
    await t.account.settlePayment('cancelled')
    expect(t.account.snapshot().payment).toMatchObject({ ended: 'closed' })
    expect(t.f.calls.filter((c) => c.url.includes('reconcile=1')).length).toBe(2)
    t.sleep.mockClear()
    await t.account.waitForPlanChange({ intervalMs: 1 })
    expect(t.sleep).not.toHaveBeenCalled()
  })

  it('paid after the wait had timed out: the return asks again and ends "paid"', async () => {
    let body = free()
    const t = setup(() => body)
    await t.account.refresh({ force: true })
    t.account.beginPayment('checkout', 'plus')
    await t.account.waitForPlanChange({ intervalMs: 1, timeoutMs: 9_000 })
    body = paid()
    await t.account.settlePayment('success')
    expect(t.account.snapshot().payment).toMatchObject({ ended: 'paid' })
  })

  it('after a timeout, a tab closed without paying does not turn into "closed"', async () => {
    const t = setup(() => free())
    await t.account.refresh({ force: true })
    t.account.beginPayment('checkout', 'plus')
    await t.account.waitForPlanChange({ intervalMs: 1, timeoutMs: 9_000 })
    await t.account.settlePayment('tab')
    expect(t.account.snapshot().payment).toMatchObject({ ended: 'timed_out' })
  })

  it('the second look comes after the server\'s 20 s window, so it really asks Stripe', async () => {
    const now = clock()
    let asked = 0
    let last = -Infinity
    let body = free()
    // the server: one forced check with Stripe per 20 s window; the payment is only learnt from such a check
    const f = fakeFetch((c) => {
      if (String(c.url).includes('reconcile=1') && now() - last >= 20_000) { last = now(); if (++asked === 2) body = paid() }
      return json(body)
    })
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, minIntervalMs: 0, sleep: async (ms: number) => { now.advance(ms) } })
    await account.refresh({ force: true })
    account.beginPayment('checkout', 'pro')
    await account.settlePayment('tab')
    expect(account.snapshot().payment).toMatchObject({ ended: 'paid' })
  })

  it('a tab closed just after paying ends "paid", not "closed"', async () => {
    let body = free()
    const t = setup(() => body, () => { body = paid() })
    await t.account.refresh({ force: true })
    t.account.beginPayment('checkout', 'pro')
    await t.account.settlePayment('tab')
    expect(t.account.snapshot().payment).toMatchObject({ ended: 'paid' })
  })

  it('the success address does not end the wait before the plan shows', async () => {
    const t = setup(() => free())
    await t.account.refresh({ force: true })
    t.account.beginPayment('checkout', 'pro')
    await t.account.settlePayment('success')
    expect(t.account.snapshot().payment?.ended).toBeUndefined()
  })

  it('a change made in the portal (cancel scheduled) ends the wait', async () => {
    let body = paid()
    const t = setup(() => body, (n) => { if (n === 2) body = paid({ cancelAtPeriodEnd: true, endsAt: 1 }) })
    await t.account.refresh({ force: true })
    t.account.beginPayment('portal', 'pro')
    await t.account.waitForPlanChange({ intervalMs: 1 })
    expect(t.account.snapshot().payment).toMatchObject({ plan: 'pro', ended: 'closed' })
  })

  it('keeps the plan limits the server sends', async () => {
    const plans = { plus: { limits: { credits: 10000, devices: 3, helpers: 2, schedules: null } } }
    const t = setup(() => ({ ...free(), plans }))
    expect((await t.account.refresh({ force: true })).plans).toEqual(plans)
  })
})

describe('the cloud facade', () => {
  it('upgrade starts the wait once the page is open; the return address is recognised only on our own functions host', async () => {
    const now = clock()
    const f = fakeFetch((c) => (/stripe-checkout/.test(c.url) ? json({ url: 'https://checkout.stripe.com/c/pay/cs_1' }) : json(free())))
    const opened: string[] = []
    const cloud = createCloud({ env: { ACIRA_CLOUD_URL: CONFIG.supabaseUrl, ACIRA_CLOUD_ANON_KEY: CONFIG.anonKey }, store: memorySessionStore(session(now())), openExternal: (u) => { opened.push(u) }, fetch: f, now })
    await cloud.account.refresh({ force: true })
    await cloud.upgrade('plus')
    expect(opened).toEqual(['https://checkout.stripe.com/c/pay/cs_1'])
    expect(cloud.account.snapshot().payment).toMatchObject({ plan: 'plus' })
    expect(cloud.isBillingReturn('https://checkout.stripe.com/billing-return?status=success')).toBeNull()
    expect(cloud.isBillingReturn(`${cloud.config!.functionsUrl}/billing-return?status=cancelled`)).toBe('cancelled')
    expect(cloud.isBillingReturn(`${cloud.config!.functionsUrl}/entitlements`)).toBeNull()
    cloud.dispose()
  })
})
