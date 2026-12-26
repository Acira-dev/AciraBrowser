// SPDX-License-Identifier: AGPL-3.0-only
// PAY11: "Update card" reaches the server as a wish for the card form. It was dropped on the way, so the billing page opened on its overview.
import { describe, expect, it } from 'vitest'
import { createCloud } from '../../src'
import { createAccountService } from '../../src/cloud/account'
import { createAuthClient } from '../../src/cloud/auth'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CONFIG, clock, entitlementsBody, fakeFetch, json, session } from './helpers'

function rig() {
  const now = clock()
  const f = fakeFetch((c) => (c.url.endsWith('/stripe-portal') ? json({ url: 'https://billing.stripe.com/p/x' }) : json(entitlementsBody())))
  const cloud = createCloud({ env: { ACIRA_CLOUD_URL: CONFIG.supabaseUrl, ACIRA_CLOUD_ANON_KEY: CONFIG.anonKey }, store: memorySessionStore(session(now())), openExternal: () => undefined, fetch: f, now })
  return { cloud, bodies: () => f.calls.filter((c) => c.url.endsWith('/stripe-portal')).map((c) => c.body ?? null) }
}

describe('the billing page and the step it opens on', () => {
  it('"Update card" asks for the card form', async () => {
    const t = rig()
    await t.cloud.manageBilling('update_card')
    expect(t.bodies()).toEqual([JSON.stringify({ flow: 'update_card' })])
    t.cloud.dispose()
  })
  it('"Manage billing" asks for nothing: the first page', async () => {
    const t = rig()
    await t.cloud.manageBilling()
    expect(t.bodies()).toEqual([null])
    t.cloud.dispose()
  })
})

// Seen with real Stripe: the plan was active again about two seconds before the server had noted that the card on file is still the one that failed. The wait was over with the first answer, and nothing asked again.
describe('an overdue renewal that has just been paid', () => {
  const body = (status: string, more: object = {}) => entitlementsBody({ account: { ...entitlementsBody().account, plan: 'plus', status }, billing: { ...entitlementsBody().billing, subscribedPlan: 'plus', canManageBilling: true, ...more } })
  function account(answers: Array<ReturnType<typeof body>>) {
    const now = clock()
    let reads = 0
    const f = fakeFetch(() => json(answers[Math.min(reads++, answers.length - 1)]))
    const slept: number[] = []
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const a = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, minIntervalMs: 0, sleep: async (ms) => { slept.push(ms); now.advance(ms) } })
    return { a, slept, reads: () => reads }
  }
  const settled = () => new Promise((r) => setTimeout(r, 30))

  it('is asked about once more, so the card that still needs updating is known', async () => {
    const t = account([body('past_due'), body('active'), body('active', { cardNeedsUpdate: true })])
    await t.a.refresh({ force: true })
    t.a.beginPayment('portal', 'free')
    await t.a.waitForPlanChange()
    expect(t.a.snapshot().payment).toMatchObject({ ended: 'paid' })
    await settled()
    expect(t.a.snapshot().billing).toMatchObject({ cardNeedsUpdate: true })
    expect(t.reads()).toBe(3) // known: nothing more is asked
  })
  it('at most twice when nothing is wrong with the card', async () => {
    const t = account([body('past_due'), body('active')])
    await t.a.refresh({ force: true })
    t.a.beginPayment('portal', 'free')
    await t.a.waitForPlanChange()
    await settled()
    expect(t.reads()).toBe(4)
  })
  it('any other change ends as before, with no more questions', async () => {
    const t = account([entitlementsBody({ account: { ...entitlementsBody().account, plan: 'free', status: 'none' } }), body('active')])
    await t.a.refresh({ force: true })
    t.a.beginPayment('checkout', 'plus')
    await t.a.waitForPlanChange()
    await settled()
    expect(t.reads()).toBe(2)
  })
})
