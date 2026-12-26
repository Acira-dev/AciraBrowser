// SPDX-License-Identifier: AGPL-3.0-only
// PAY12: a step down from Pro is a change of the running subscription: nothing is paid, so its page is a visit to the billing page (no "Finish paying" line), and the plan that waits ends the visit.
import { describe, expect, it } from 'vitest'
import { createCloud } from '../../src'
import { memorySessionStore } from '../../src/cloud/session'
import { CONFIG, clock, entitlementsBody, fakeFetch, json, session } from './helpers'

function rig(plan: 'free' | 'plus' | 'pro', billing: object = {}) {
  const now = clock()
  const opened: string[] = []
  let more = billing
  const f = fakeFetch((c) => (c.url.endsWith('/stripe-checkout')
    ? json({ url: 'https://billing.stripe.com/p/change' })
    : json(entitlementsBody({ account: { ...entitlementsBody().account, plan, status: plan === 'free' ? 'none' : 'active' }, billing: { ...entitlementsBody().billing, subscribedPlan: plan, ...more } }))))
  const cloud = createCloud({ env: { ACIRA_CLOUD_URL: CONFIG.supabaseUrl, ACIRA_CLOUD_ANON_KEY: CONFIG.anonKey }, store: memorySessionStore(session(now())), openExternal: (url) => { opened.push(url) }, fetch: f, now })
  return { cloud, opened, set: (b: object) => { more = b }, sent: () => f.calls.filter((c) => c.url.endsWith('/stripe-checkout')).map((c) => JSON.parse(String(c.body))) }
}

describe('the page of a plan change', () => {
  it('Pro -> Plus: the server is asked for Plus, and the wait is a visit to the billing page', async () => {
    const t = rig('pro')
    await t.cloud.account.refresh({ force: true })
    await t.cloud.upgrade('plus')
    expect(t.sent()).toEqual([{ plan: 'plus' }])
    expect(t.opened).toEqual(['https://billing.stripe.com/p/change'])
    expect(t.cloud.account.snapshot().payment).toMatchObject({ kind: 'portal' })
    t.set({ pendingPlan: 'plus', pendingAt: 2_000_000_000_000 })
    await t.cloud.paymentReturned('portal')
    expect(t.cloud.account.snapshot().payment).toMatchObject({ kind: 'portal', ended: 'closed' })
    expect(t.cloud.account.snapshot().billing).toMatchObject({ pendingPlan: 'plus' })
    t.cloud.dispose()
  })

  for (const [from, to] of [['free', 'plus'], ['free', 'pro'], ['plus', 'pro']] as const) {
    it(`${from} -> ${to} is still a payment that is awaited`, async () => {
      const t = rig(from)
      await t.cloud.account.refresh({ force: true })
      await t.cloud.upgrade(to)
      expect(t.cloud.account.snapshot().payment).toMatchObject({ plan: to })
      expect(t.cloud.account.snapshot().payment?.kind).toBeUndefined()
      t.cloud.dispose()
    })
  }

  it('"new purchases are paused" reaches the panel', async () => {
    const t = rig('free', { newPurchases: 'temporarily_unavailable' })
    await t.cloud.account.refresh({ force: true })
    expect(t.cloud.account.snapshot().billing).toMatchObject({ newPurchases: 'temporarily_unavailable' })
    t.cloud.dispose()
  })
})
