// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (agent bug hunt, 17 Dec 2026): answers that land after the person moved on, and clocks.
//   1. Cancel after the provider's code had arrived was ignored (the exchange went on and signed the person in), and a code exchange that finished after another sign-in overwrote it;
//   2. a password sign-in waiting for the security check could not be cancelled (up to 3 minutes);
//   3. the account's answer that landed after sign-out showed the person signed in again and cached their plan;
//   4. a renewal of the same account's token was taken for a new sign-in: one extra read and one Stripe reconcile an hour per profile;
//   5. a renewal the server answered 5xx / 429 / garbled threw away an access token that was still valid;
//   6. a local clock that runs fast made every call renew the token (the expiry was taken from the server's clock);
//   7. the terms tick of a link sign-in that was cancelled was recorded for a later code sign-in without the tick.
import { describe, expect, it } from 'vitest'
import { createAccountService, memorySnapshotCache } from '../../src/cloud/account'
import { createAuthClient, sessionFromGoTrue, type AuthClient } from '../../src/cloud/auth'
import { createCloud } from '../../src/cloud'
import { CloudError } from '../../src/cloud/errors'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { createSignIn } from '../../src/cloud/signin'
import type { StoredSession } from '../../src/cloud/types'
import { CONFIG, clock, entitlementsBody, fakeFetch, gotrueSession, json, session, type Call } from './helpers'

const tick = (ms = 10) => new Promise<void>((r) => setTimeout(r, ms))
function held<T>() { let release!: (v: T) => void; const p = new Promise<T>((r) => { release = r }); return { p, release } }
function fakeAuth(over: Partial<AuthClient> = {}): AuthClient & { calls: string[] } {
  const calls: string[] = []
  const real = createAuthClient({ config: CONFIG, fetch: (async () => new Response('{}')) as typeof fetch })
  return Object.assign({
    authorizeUrl: real.authorizeUrl, passwordSignIn: real.passwordSignIn, signUp: real.signUp, recover: real.recover, resend: real.resend, hasSecondStep: async () => false, hasKeyRows: async () => false, updatePassword: real.updatePassword,
    sendMagicLink: async () => { calls.push('magic') },
    verifyEmailCode: async () => session(0, { accessToken: 'from-email-code', userId: 'user-B' }),
    exchangeCode: async () => session(0, { accessToken: 'from-code' }),
    refresh: async () => session(0),
    signOut: async (t: string) => { calls.push(`signout:${t}`) },
    ...over,
  }, { calls }) as AuthClient & { calls: string[] }
}

describe('HUNT5 (1): an older sign-in that finishes late', () => {
  const setup = (exchange: Promise<StoredSession>) => {
    const store = memorySessionStore()
    const auth = fakeAuth({ exchangeCode: () => exchange })
    const mgr = createSessionManager({ store, auth })
    const ctl = createSignIn({ auth, session: mgr, openExternal: () => undefined, redirect: 'deeplink' })
    return { store, auth, mgr, ctl }
  }
  it('Cancel after the code arrived: nothing is stored, the attempt ends "cancelled", the session the exchange made is ended on the server', async () => {
    const x = held<StoredSession>()
    const { store, auth, ctl } = setup(x.p)
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'google' })
    expect(ctl.handleDeepLink('acira://auth/callback?code=code-A')).toBe(true)
    await tick()
    ctl.cancel()
    x.release(session(0, { accessToken: 'late-A', userId: 'user-A' }))
    await expect(completion).rejects.toMatchObject({ code: 'cancelled' })
    expect(store.value(), 'signed in although the person pressed Cancel').toBeNull()
    expect(auth.calls).toContain('signout:late-A')
  })
  it('the person signed in with the e-mailed code meanwhile: the late exchange never replaces that sign-in', async () => {
    const x = held<StoredSession>()
    const { store, ctl } = setup(x.p)
    const { completion } = await ctl.begin({ kind: 'email', email: 'jordan@example.com' })
    ctl.handleDeepLink('acira://auth/callback?code=code-A')
    await tick()
    await ctl.verifyCode('jordan@example.com', '123456')
    expect(store.value()?.userId).toBe('user-B')
    x.release(session(0, { accessToken: 'late-A', userId: 'user-A' }))
    await completion.catch(() => undefined)
    expect(store.value()?.userId, 'the older exchange overwrote the newer sign-in').toBe('user-B')
  })
  it('a new attempt began meanwhile: the older exchange is dropped', async () => {
    const x = held<StoredSession>()
    const { store, ctl } = setup(x.p)
    await ctl.begin({ kind: 'oauth', provider: 'google' })
    ctl.handleDeepLink('acira://auth/callback?code=code-A')
    await tick()
    await ctl.begin({ kind: 'oauth', provider: 'github' })
    x.release(session(0, { accessToken: 'late-A', userId: 'user-A' }))
    await tick()
    expect(store.value()).toBeNull()
  })
  it('the ordinary case is unchanged: the code arrives, the exchange answers, the person is signed in', async () => {
    const { store, ctl } = setup(Promise.resolve(session(0, { accessToken: 'from-code' })))
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'google' })
    ctl.handleDeepLink('acira://auth/callback?code=c')
    await completion
    expect(store.value()?.accessToken).toBe('from-code')
  })
})

describe('HUNT5 (2): a password sign-in waiting for the security check', () => {
  it('is pending while it waits, and Cancel ends it at once', async () => {
    const store = memorySessionStore()
    const auth = fakeAuth({ passwordSignIn: async () => session(0) })
    const ctl = createSignIn({
      auth, session: createSessionManager({ store, auth }), openExternal: () => undefined,
      captcha: { provider: 'turnstile', siteKey: 'site-key', pageUrl: 'https://acira.test/captcha.html' },
      startLoopback: (async () => ({ redirectUri: 'http://127.0.0.1:1/acira-auth/callback', result: new Promise(() => undefined), captchaUri: 'http://127.0.0.1:1/acira-auth/captcha', captcha: new Promise<string>(() => undefined), close: () => undefined })) as never,
    })
    const started = ctl.begin({ kind: 'password', email: 'jordan@example.com', authKey: 'k'.repeat(64) } as never).then(() => 'signed in', (e: unknown) => (e as { code?: string }).code)
    await tick()
    expect(ctl.pending(), 'the panel cannot tell a sign-in is waiting').toBe(true)
    ctl.cancel()
    const out = await Promise.race([started, tick(300).then(() => 'still waiting')])
    expect(out).toBe('cancelled')
    expect(store.value()).toBeNull()
    expect(ctl.pending()).toBe(false)
  })
})

describe('HUNT5 (3, 4): the account read', () => {
  const setup = (handler: (c: Call) => Response | Promise<Response>, s: StoredSession | null) => {
    const now = clock()
    const store = memorySessionStore(s ?? null)
    const f = fakeFetch(handler)
    const auth = createAuthClient({ config: CONFIG, fetch: f, now })
    const mgr = createSessionManager({ store, auth, now })
    const cache = memorySnapshotCache()
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache, minIntervalMs: 0 })
    return { account, f, now, store, mgr, cache }
  }
  it('an answer that lands after sign-out: still signed out, nothing cached', async () => {
    const answer = held<Response>()
    const w = setup((c) => (/\/entitlements/.test(c.url) ? answer.p : /\/logout/.test(c.url) ? new Response(null, { status: 204 }) : json({})), session(clock()()))
    const reading = w.account.refresh({ force: true })
    await tick()
    await w.mgr.signOut()
    expect(w.account.snapshot().account.signedIn).toBe(false)
    answer.release(json(entitlementsBody()))
    await reading
    expect(w.account.snapshot().account.signedIn, 'shown signed in again after the sign-out').toBe(false)
    expect(w.cache.load(), 'the signed-out account was cached').toBeNull()
  })
  it('an answer for the same account after a token renewal is kept', async () => {
    const w = setup((c) => (/\/entitlements/.test(c.url) ? json(entitlementsBody()) : json({})), session(clock()()))
    await w.account.refresh({ force: true })
    expect(w.account.snapshot().account.signedIn).toBe(true)
    expect(w.account.snapshot().account.plan).toBe('pro')
  })
  it('a renewal of the same account\'s token is not a sign-in: no extra read, no Stripe reconcile', async () => {
    let n = 1
    const w = setup((c) => (/\/token/.test(c.url) ? json(gotrueSession(++n, Date.now())) : /\/entitlements/.test(c.url) ? json(entitlementsBody()) : json({})), null)
    await w.mgr.setSession(session(w.now(), { expiresAt: w.now() + 3_600_000 })) // a sign-in: ONE reconciling read (as before)
    await tick(30)
    const afterSignIn = w.f.calls.filter((c) => /reconcile=1/.test(c.url)).length
    expect(afterSignIn).toBe(1)
    w.now.advance(3_570_000)
    await w.mgr.getAccessToken() // due within the minute: renewed, same account
    await tick(30)
    expect(w.f.calls.some((c) => /\/token/.test(c.url))).toBe(true)
    expect(w.f.calls.filter((c) => /reconcile=1/.test(c.url)).length, 'a token renewal asked Stripe again').toBe(afterSignIn)
  })
})

describe('HUNT5 (5): a renewal that fails without a verdict', () => {
  for (const code of ['service_unavailable', 'rate_limited', 'invalid_response'] as const) {
    it(`${code}: the access token that is still valid is used`, async () => {
      const now = clock()
      const store = memorySessionStore(session(now(), { accessToken: 'still-good', expiresAt: now() + 30_000 }))
      const mgr = createSessionManager({ store, auth: fakeAuth({ refresh: async () => { throw new CloudError(code) } }), now })
      expect(await mgr.getAccessToken()).toBe('still-good')
      expect(store.value()?.accessToken).toBe('still-good')
    })
  }
  it('a token that has run out is not handed back, and a refused renewal still signs out', async () => {
    const now = clock()
    const store = memorySessionStore(session(now(), { expiresAt: now() - 1 }))
    const mgr = createSessionManager({ store, auth: fakeAuth({ refresh: async () => { throw new CloudError('service_unavailable') } }), now })
    await expect(mgr.getAccessToken()).rejects.toMatchObject({ code: 'service_unavailable' })
    const store2 = memorySessionStore(session(now(), { expiresAt: now() + 30_000 }))
    const mgr2 = createSessionManager({ store: store2, auth: fakeAuth({ refresh: async () => { throw new CloudError('auth_failed') } }), now })
    await expect(mgr2.getAccessToken()).rejects.toMatchObject({ code: 'session_expired' })
    expect(store2.value()).toBeNull()
  })
})

describe('HUNT5 (6): the expiry is measured on this computer\'s clock', () => {
  it('a local clock two hours fast: the session lasts its hour here, and the next calls renew nothing', async () => {
    const local = clock(Date.UTC(2026, 11, 17, 14, 0, 0)) // the server says 12:00
    const server = Date.UTC(2026, 11, 17, 12, 0, 0)
    const s = sessionFromGoTrue(gotrueSession(1, server) as never, local())
    expect(s.expiresAt).toBe(local() + 3_600_000)
    let renewals = 0
    const mgr = createSessionManager({ store: memorySessionStore(s), auth: fakeAuth({ refresh: async () => { renewals++; return sessionFromGoTrue(gotrueSession(2, server) as never, local()) } }), now: local })
    for (let i = 0; i < 3; i++) await mgr.getAccessToken()
    expect(renewals).toBe(0)
  })
  it('an answer with only an absolute expiry is still read', () => {
    const body = { ...gotrueSession(1, Date.UTC(2026, 11, 17, 12, 0, 0)) } as Record<string, unknown>
    delete body.expires_in
    expect(sessionFromGoTrue(body as never, 0).expiresAt).toBe((body.expires_at as number) * 1000)
  })
})

describe('HUNT5 (7): the terms tick of a cancelled attempt', () => {
  const ENV = { ACIRA_CLOUD_URL: CONFIG.supabaseUrl, ACIRA_CLOUD_ANON_KEY: CONFIG.anonKey }
  it('a link sign-in ticked then cancelled, then a code sign-in without the tick: nothing is recorded', async () => {
    const now = clock()
    const f = fakeFetch((c) => (/\/entitlements(\?|$)/.test(c.url) ? json(entitlementsBody()) : /\/verify/.test(c.url) ? json(gotrueSession(3, now())) : json({})))
    const cloud = createCloud({ env: ENV, fileConfig: null, store: memorySessionStore(null), openExternal: () => undefined, fetch: f, now, redirect: 'deeplink' })
    await cloud.signIn({ kind: 'email', email: 'jordan@example.com', consent: true })
    cloud.cancelSignIn()
    await tick(30)
    await cloud.verifyCode('jordan@example.com', '123456')
    await tick(30)
    expect(f.calls.some((c) => c.url.endsWith('/consent')), 'the tick of the cancelled attempt was recorded').toBe(false)
  })
  it('the tick given with the link request still counts when the person types the code from that e-mail instead', async () => {
    const now = clock()
    const f = fakeFetch((c) => (/\/entitlements(\?|$)/.test(c.url) ? json(entitlementsBody()) : /\/verify/.test(c.url) ? json(gotrueSession(3, now())) : json({})))
    const cloud = createCloud({ env: ENV, fileConfig: null, store: memorySessionStore(null), openExternal: () => undefined, fetch: f, now, redirect: 'deeplink' })
    await cloud.signIn({ kind: 'email', email: 'jordan@example.com', consent: true })
    await cloud.verifyCode('jordan@example.com', '123456')
    await tick(30)
    expect(f.calls.some((c) => c.url.endsWith('/consent'))).toBe(true)
  })
})

describe('HUNT5 (5b): a token the server refused is never handed back', () => {
  it('a forced renewal (the server answered 401) that fails without a verdict does not return the refused token', async () => {
    const now = clock()
    const store = memorySessionStore(session(now(), { accessToken: 'refused-token', expiresAt: now() + 3_600_000 }))
    const mgr = createSessionManager({ store, auth: fakeAuth({ refresh: async () => { throw new CloudError('service_unavailable') } }), now })
    await expect(mgr.getAccessToken({ forceRefresh: true, stale: 'refused-token' })).rejects.toMatchObject({ code: 'service_unavailable' })
    await expect(mgr.getAccessToken({ forceRefresh: true })).rejects.toMatchObject({ code: 'service_unavailable' })
    expect(await mgr.getAccessToken(), 'an ordinary ask still gets the held token').toBe('refused-token')
  })
  it('the plan read answered 401 while the renewal service is down: still signed in (Acira Cloud unreachable), never signed out', async () => {
    const now = clock()
    const f = fakeFetch((c) => (/\/entitlements/.test(c.url) ? json({ error: 'no' }, 401) : /\/token/.test(c.url) ? json({}, 503) : json({})))
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache: memorySnapshotCache(), minIntervalMs: 0 })
    const snap = await account.refresh({ force: true })
    expect(snap.account.signedIn, 'a renewal service that is down signed the person out').toBe(true)
    expect(snap.reachable).toBe(false)
  })
})
