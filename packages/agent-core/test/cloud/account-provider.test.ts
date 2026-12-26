// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest'
import { FREE_ENTITLEMENTS, createAccountService, memorySnapshotCache, safeBillingUrl } from '../../src/cloud/account'
import { CloudError } from '../../src/cloud/errors'
import { createCloudFetch } from '../../src/cloud/fetch'
import { ACIRA_AUTO_MODEL, ACIRA_KEY_PLACEHOLDER, aciraAvailability, aciraBinding, aciraProviderConfig, aciraProviderInfo } from '../../src/cloud/provider'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { createAuthClient } from '../../src/cloud/auth'
import { CONFIG, clock, entitlementsBody, fakeFetch, json, session } from './helpers'

function setup(opts: { signedIn?: boolean; handler?: Parameters<typeof fakeFetch>[0]; offlineGraceMs?: number } = {}) {
  const now = clock()
  const store = memorySessionStore(opts.signedIn === false ? null : session(now()))
  const f = fakeFetch(opts.handler ?? (call => (/\/entitlements(\?|$)/.test(call.url) ? json(entitlementsBody()) : json({}))))
  const auth = createAuthClient({ config: CONFIG, fetch: f, now })
  const mgr = createSessionManager({ store, auth, now })
  const cache = memorySnapshotCache()
  const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache, minIntervalMs: 0, ...(opts.offlineGraceMs !== undefined ? { offlineGraceMs: opts.offlineGraceMs } : {}) })
  return { account, f, now, store, mgr, cache }
}

describe('account service', () => {
  it('signed out: Free, not offline, with a Sign in path; no network call', async () => {
    const { account, f } = setup({ signedIn: false })
    const snap = await account.refresh({ force: true })
    expect(snap.account).toMatchObject({ signedIn: false, plan: 'free', offline: false })
    expect(snap.entitlements).toEqual(FREE_ENTITLEMENTS)
    expect(f.calls).toHaveLength(0)
  })

  it('signed in: reads plan, entitlements, credits and sends the session token', async () => {
    const { account, f } = setup()
    const snap = await account.refresh({ force: true })
    expect(snap.account).toMatchObject({ signedIn: true, plan: 'pro', status: 'active', offline: false })
    expect(snap.entitlements).toMatchObject({ includedAi: true, maxParallelWorkers: 3 })
    expect(snap.credits?.remainingMicro).toBe(14_000_000)
    expect(snap.reachable).toBe(true)
    expect(f.calls[0]).toMatchObject({ url: 'http://127.0.0.1:54421/functions/v1/entitlements', method: 'GET' })
    expect(f.calls[0]!.headers.authorization).toBe('Bearer access-1')
    expect(account.entitlements().maxParallelWorkers).toBe(3)
  })

  it('does not hit the server more than once per interval unless forced, and shares an in-flight refresh', async () => {
    const now = clock()
    const f = fakeFetch(() => json(entitlementsBody()))
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, minIntervalMs: 5000 })
    await Promise.all([account.refresh(), account.refresh()])
    expect(f.calls).toHaveLength(1)
    await account.refresh()
    expect(f.calls).toHaveLength(1)
    now.advance(6000)
    await account.refresh()
    expect(f.calls).toHaveLength(2)
    await account.refresh({ force: true })
    expect(f.calls).toHaveLength(3)
  })

  it('cloud unreachable: keeps the cached plan for the grace period, then falls back to Free', async () => {
    let down = false
    const { account, now } = setup({ handler: () => { if (down) throw new TypeError('fetch failed'); return json(entitlementsBody()) } })
    await account.refresh({ force: true })
    down = true
    const cached = await account.refresh({ force: true })
    expect(cached).toMatchObject({ reachable: false, fromCache: true, account: { plan: 'pro', signedIn: true }, entitlements: { schedules: true, maxParallelWorkers: 3 } })
    now.advance(8 * 86_400_000) // past the 7 day grace
    const stale = await account.refresh({ force: true })
    expect(stale).toMatchObject({ reachable: false, fromCache: false, account: { plan: 'free', signedIn: true }, entitlements: { includedAi: false, maxParallelWorkers: 1, maxSchedules: 3 } })
  })

  it('a different user never inherits a cached plan', async () => {
    const now = clock()
    const cache = memorySnapshotCache()
    const f1 = fakeFetch(() => json(entitlementsBody()))
    const mgr1 = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f1, now }), now })
    await createAccountService({ config: CONFIG, session: mgr1, fetch: f1, now, cache, minIntervalMs: 0 }).refresh({ force: true })
    const down = fakeFetch(() => { throw new TypeError('offline') })
    const mgr2 = createSessionManager({ store: memorySessionStore(session(now(), { userId: 'someone-else' })), auth: createAuthClient({ config: CONFIG, fetch: down, now }), now })
    const snap = await createAccountService({ config: CONFIG, session: mgr2, fetch: down, now, cache, minIntervalMs: 0 }).refresh({ force: true })
    expect(snap.account.plan).toBe('free')
  })

  it('an expired session drops to signed-out Free and clears the cache', async () => {
    // the sign-in service's own "this session is over" answer on a renewal (17 Dec 2026: any other refusal no longer ends the sign-in, see signout-link.test.mjs)
    const { account, store } = setup({ handler: call => (call.url.includes('/auth/v1/token') ? json({ code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' }, 400) : json({ error: { code: 'not_signed_in', message: 'x' } }, 401)) })
    store.save(session(0, { expiresAt: 0 }))
    const snap = await account.refresh({ force: true })
    expect(snap.account).toMatchObject({ signedIn: false, plan: 'free' })
  })

  it('a renewal refused without the service saying the session is over keeps the person signed in', async () => {
    const { account, store } = setup({ handler: call => (call.url.includes('/auth/v1/token') ? json({ error: 'invalid' }, 400) : json({ error: { code: 'not_signed_in', message: 'x' } }, 401)) })
    store.save(session(0, { expiresAt: 0 }))
    await account.refresh({ force: true }).catch(() => undefined)
    expect(store.value()).not.toBeNull()
  })

  it('refuses an answer it does not understand instead of granting anything', async () => {
    const { account } = setup({ handler: () => json({ account: { plan: 'enterprise' }, entitlements: { includedAi: true } }) })
    const snap = await account.refresh({ force: true })
    expect(snap.account.plan).toBe('free')
    expect(snap.entitlements.includedAi).toBe(false)
  })

  it('offline mode (no config): never touches the network', async () => {
    const f = fakeFetch(() => json({}))
    const account = createAccountService({ config: null, session: null, fetch: f })
    expect(account.configured).toBe(false)
    expect((await account.refresh({ force: true })).account.offline).toBe(true)
    await expect(account.fetch('http://127.0.0.1:54421/functions/v1/ai-proxy/v1/models')).rejects.toMatchObject({ code: 'offline_mode' })
    expect(f.calls).toHaveLength(0)
  })

  it('startCheckout and openPortal POST to the functions and return only safe URLs', async () => {
    const { account, f } = setup({ handler: call => (call.url.endsWith('/stripe-checkout') ? json({ url: 'https://checkout.stripe.com/c/pay/cs_1', id: 'cs_1' }) : call.url.endsWith('/stripe-portal') ? json({ url: 'https://billing.stripe.com/p/x' }) : json(entitlementsBody())) })
    expect(await account.startCheckout('pro')).toEqual({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({ plan: 'pro' })
    expect(f.calls[0]!.headers['idempotency-key']).toBeTruthy()
    expect(await account.openPortal()).toEqual({ url: 'https://billing.stripe.com/p/x' })
  })

  it('billing errors keep the server\'s plain message and code', async () => {
    const { account } = setup({ handler: () => json({ error: { code: 'already_subscribed', message: 'You already have a paid plan.' } }, 409) })
    await expect(account.startCheckout()).rejects.toMatchObject({ code: 'already_subscribed', message: 'You already have a paid plan.' })
  })

  it('refuses a billing URL that is not https (or loopback http for a local stripe-mock)', () => {
    expect(safeBillingUrl('https://checkout.stripe.com/x', CONFIG)).toBe('https://checkout.stripe.com/x')
    expect(safeBillingUrl('http://127.0.0.1:12111/x', CONFIG)).toBe('http://127.0.0.1:12111/x')
    for (const bad of ['http://evil.example.com/x', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url', undefined, 42]) {
      expect(() => safeBillingUrl(bad, CONFIG), String(bad)).toThrow(CloudError)
    }
    expect(() => safeBillingUrl('http://127.0.0.1:12111/x', { ...CONFIG, supabaseUrl: 'https://abc.supabase.co' })).toThrow(CloudError)
  })

  it('waitForPlanChange polls until the plan changes', async () => {
    let plan = 'free'
    let polls = 0
    const sleep = vi.fn(async () => { if (++polls === 3) plan = 'pro' })
    const now = clock()
    const f = fakeFetch(() => json(plan === 'free' ? entitlementsBody({ account: { ...entitlementsBody().account, plan: 'free', status: 'none' } }) : entitlementsBody()))
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, minIntervalMs: 0, sleep })
    await account.refresh({ force: true })
    expect(account.snapshot().account.plan).toBe('free')
    const result = await account.waitForPlanChange({ intervalMs: 1 })
    expect(result.account.plan).toBe('pro')
    expect(sleep).toHaveBeenCalledTimes(3)
  })

  it('signing in or out re-reads the account at once', async () => {
    const { account, mgr, now } = setup({ signedIn: false })
    expect(account.snapshot().account.signedIn).toBe(false)
    const changed = new Promise<void>(resolve => { const off = account.onChange(s => { if (s.account.signedIn) { off(); resolve() } }) })
    await mgr.setSession(session(now()))
    await changed
    expect(account.snapshot().account.plan).toBe('pro')
    await mgr.signOut()
    expect(account.snapshot().account).toMatchObject({ signedIn: false, plan: 'free' })
  })
})

describe('cloud fetch', () => {
  const now = clock()
  const make = (handler: Parameters<typeof fakeFetch>[0], over: { token?: () => Promise<string>; onError?: (e: CloudError) => void } = {}) => {
    const f = fakeFetch(handler)
    const getAccessToken = vi.fn(over.token ?? (async () => 'tok-1'))
    const cf = createCloudFetch({ functionsUrl: CONFIG.functionsUrl, session: { getAccessToken }, fetch: f, onError: over.onError, randomId: (() => { let n = 0; return () => `id-${++n}` })() })
    return { cf, f, getAccessToken }
  }

  it('signs requests to Acira Cloud with the current token and a fresh Idempotency-Key per POST', async () => {
    const { cf, f } = make(() => json({ ok: true }))
    await cf(`${CONFIG.functionsUrl}/ai-proxy/v1/chat/completions`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', authorization: 'Bearer placeholder' } })
    await cf(`${CONFIG.functionsUrl}/ai-proxy/v1/chat/completions`, { method: 'POST', body: '{}' })
    expect(f.calls[0]!.headers.authorization).toBe('Bearer tok-1') // the placeholder apiKey is replaced
    expect(f.calls.map(c => c.headers['idempotency-key'])).toEqual(['id-1', 'id-2'])
  })

  it('never sends the session to any other address', async () => {
    const { cf, f, getAccessToken } = make(() => json({}))
    await cf('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}', headers: { authorization: 'Bearer sk-user-own-key' } })
    await cf('http://127.0.0.1:54421/functions/v1-evil/x')
    expect(f.calls[0]!.headers.authorization).toBe('Bearer sk-user-own-key')
    expect(f.calls[1]!.headers.authorization).toBeUndefined()
    expect(getAccessToken).not.toHaveBeenCalled()
  })

  it('a 401 forces one refresh and one retry', async () => {
    let n = 0
    const tokens = ['stale', 'fresh']
    const { cf, f, getAccessToken } = make(call => (call.headers.authorization === 'Bearer fresh' ? json({ ok: true }) : json({ error: { code: 'not_signed_in' } }, 401)), { token: async () => tokens[Math.min(n++, 1)]! })
    const res = await cf(`${CONFIG.functionsUrl}/entitlements`)
    expect(res.status).toBe(200)
    expect(f.calls).toHaveLength(2)
    expect(getAccessToken).toHaveBeenLastCalledWith({ forceRefresh: true, stale: 'stale' }) // GUARD U8: the forced refresh names the token the service refused
  })

  it('returns non-OK answers unchanged for the AI SDK and reports them typed', async () => {
    const seen: CloudError[] = []
    const { cf } = make(() => json({ error: { code: 'credits_exhausted', message: 'You have used all of your included AI credits.', resetsAt: 5 } }, 402), { onError: e => seen.push(e) })
    const res = await cf(`${CONFIG.functionsUrl}/ai-proxy/v1/chat/completions`, { method: 'POST', body: '{}' })
    expect(res.status).toBe(402)
    expect((await res.json()).error.code).toBe('credits_exhausted') // body still readable
    expect(seen[0]).toMatchObject({ code: 'credits_exhausted', extra: { resetsAt: 5 } })
  })

  it('credits_exhausted flips the meter to empty without waiting for a refresh', async () => {
    const { account } = setup({ handler: call => (call.url.includes('/ai-proxy/') ? json({ error: { code: 'credits_exhausted', message: 'x' } }, 402) : json(entitlementsBody())) })
    await account.refresh({ force: true })
    await account.fetch(`${CONFIG.functionsUrl}/ai-proxy/v1/chat/completions`, { method: 'POST', body: '{}' })
    expect(account.snapshot().credits?.remainingMicro).toBe(0)
    expect(aciraAvailability(account)).toEqual({ available: false, reason: 'credits_exhausted' })
  })

  it('a successful AI call schedules one debounced credit-meter refresh', async () => {
    const now = clock()
    const f = fakeFetch(call => (call.url.includes('/ai-proxy/') ? json({ ok: true }) : json(entitlementsBody())))
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const timers: Array<() => void> = []
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, minIntervalMs: 0, setTimer: fn => { timers.push(fn); return timers.length }, clearTimer: () => undefined })
    const entitlementCalls = () => f.calls.filter(c => /\/entitlements(\?|$)/.test(c.url)).length
    await account.refresh({ force: true })
    expect(entitlementCalls()).toBe(1)
    await account.fetch(`${CONFIG.functionsUrl}/ai-proxy/v1/chat/completions`, { method: 'POST', body: '{}' })
    await account.fetch(`${CONFIG.functionsUrl}/ai-proxy/v1/chat/completions`, { method: 'POST', body: '{}' })
    expect(timers).toHaveLength(1)
    expect(entitlementCalls()).toBe(1) // nothing yet: the refresh is debounced
    timers[0]!()
    await new Promise(r => setTimeout(r, 0))
    expect(entitlementCalls()).toBe(2)
  })
})

describe('acira provider', () => {
  it('config points at the proxy and keeps the real token out of the provider', async () => {
    const { account } = setup()
    await account.refresh({ force: true })
    const binding = aciraBinding(account, CONFIG)
    expect(binding.provider).toMatchObject({ id: 'acira-cloud', kind: 'acira', model: ACIRA_AUTO_MODEL, baseUrl: 'http://127.0.0.1:54421/functions/v1/ai-proxy/v1', apiKey: ACIRA_KEY_PLACEHOLDER })
    expect(JSON.stringify(binding.provider)).not.toContain('access-1')
    expect(aciraProviderConfig(CONFIG, 'anthropic/claude-sonnet-4.5').model).toBe('anthropic/claude-sonnet-4.5')
  })

  it('says why it cannot be used: offline, signed out, Free, credits out', async () => {
    expect(() => aciraBinding(createAccountService({ config: null, session: null }), null)).toThrow(expect.objectContaining({ code: 'offline_mode' }))
    const signedOut = setup({ signedIn: false })
    await signedOut.account.refresh({ force: true })
    expect(() => aciraBinding(signedOut.account, CONFIG)).toThrow(expect.objectContaining({ code: 'not_signed_in' }))
    const freeAcc = setup({ handler: () => json(entitlementsBody({ account: { ...entitlementsBody().account, plan: 'free', status: 'none' }, entitlements: FREE_ENTITLEMENTS, credits: { ...entitlementsBody().credits, totalMicro: 0, remainingMicro: 0 } })) })
    await freeAcc.account.refresh({ force: true })
    expect(() => aciraBinding(freeAcc.account, CONFIG)).toThrow(expect.objectContaining({ code: 'plan_required' }))
    const broke = setup({ handler: () => json(entitlementsBody({ credits: { ...entitlementsBody().credits, remainingMicro: 0 } })) })
    await broke.account.refresh({ force: true })
    expect(() => aciraBinding(broke.account, CONFIG)).toThrow(expect.objectContaining({ code: 'credits_exhausted' }))
  })

  it('providers.list entry exists only while included AI is usable', async () => {
    const ok = setup()
    expect(aciraProviderInfo(ok.account, CONFIG)).toBeNull() // before the first answer
    await ok.account.refresh({ force: true })
    expect(aciraProviderInfo(ok.account, CONFIG)).toEqual({ id: 'acira-cloud', kind: 'acira', model: ACIRA_AUTO_MODEL, label: 'Acira (included AI)', baseUrl: 'http://127.0.0.1:54421/functions/v1/ai-proxy/v1', hasKey: true, local: false })
    expect(aciraProviderInfo(ok.account, null)).toBeNull()
    const signedOut = setup({ signedIn: false })
    await signedOut.account.refresh({ force: true })
    expect(aciraProviderInfo(signedOut.account, CONFIG)).toBeNull()
  })
})
