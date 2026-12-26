// SPDX-License-Identifier: AGPL-3.0-only
// PAY7: a new payment page starts its own wait BEFORE the page opens, and a wait belongs to one account.
import { describe, expect, it, vi } from 'vitest'
import { createCloud } from '../../src'
import { createAccountService } from '../../src/cloud/account'
import { createAuthClient } from '../../src/cloud/auth'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CONFIG, clock, entitlementsBody, fakeFetch, json, session } from './helpers'

const free = () => entitlementsBody({ account: { ...entitlementsBody().account, plan: 'free', status: 'none' }, billing: { subscribedPlan: 'free', cancelAtPeriodEnd: false, canManageBilling: false, plansAvailable: ['plus', 'pro'] } })

function cloudWith(openExternal: (c: ReturnType<typeof createCloud>) => void) {
  const now = clock()
  const f = fakeFetch((c) => (/stripe-(checkout|portal)/.test(c.url) ? json({ url: 'https://checkout.stripe.com/c/pay/cs_1' }) : json(free())))
  let cloud!: ReturnType<typeof createCloud>
  cloud = createCloud({ env: { ACIRA_CLOUD_URL: CONFIG.supabaseUrl, ACIRA_CLOUD_ANON_KEY: CONFIG.anonKey }, store: memorySessionStore(session(now())), openExternal: () => openExternal(cloud), fetch: f, now })
  return { cloud, now }
}

describe('the wait and the page', () => {
  it('a second Upgrade: the new wait is set before the page opens and replaces the ended one', async () => {
    const seen: unknown[] = []
    const t = cloudWith((c) => seen.push(c.account.snapshot().payment))
    await t.cloud.account.refresh({ force: true })
    await t.cloud.upgrade('plus')
    t.now.advance(60_000)
    await t.cloud.upgrade('pro')
    expect(seen[0]).toMatchObject({ plan: 'plus' })
    expect(seen[1]).toMatchObject({ plan: 'pro' })
    expect((seen[1] as { ended?: string }).ended).toBeUndefined()
    t.cloud.dispose()
  })
  it('the billing page: the wait is set before the page opens', async () => {
    const seen: unknown[] = []
    const t = cloudWith((c) => seen.push(c.account.snapshot().payment))
    await t.cloud.account.refresh({ force: true })
    await t.cloud.manageBilling()
    expect(seen[0]).toMatchObject({ kind: 'portal' })
    t.cloud.dispose()
  })
  it('a page that did not open leaves no wait', async () => {
    const t = cloudWith(() => { throw new Error('no window') })
    await t.cloud.account.refresh({ force: true })
    await expect(t.cloud.upgrade('plus')).rejects.toThrow('no window')
    expect(t.cloud.account.snapshot().payment).toBeUndefined()
    t.cloud.dispose()
  })
  it('the wait does not follow to another account', async () => {
    const now = clock()
    let userId = 'user-1'
    const f = fakeFetch(() => json({ ...free(), account: { ...free().account, userId } }))
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, minIntervalMs: 0, sleep: vi.fn(async () => undefined) })
    await account.refresh({ force: true })
    account.beginPayment('checkout', 'plus')
    userId = 'user-2'
    await account.refresh({ force: true })
    expect(account.snapshot().payment).toBeUndefined()
  })
})
