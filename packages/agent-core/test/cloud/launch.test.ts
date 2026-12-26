// SPDX-License-Identifier: AGPL-3.0-only
// Builder P2 (launch readiness), cloud client: sign in with the e-mailed 6-digit code (Supabase verifyOtp type 'email'), terms consent recorded
// when the session exists, Restore purchase (reconcile with Stripe), delete account, data export, legal links, what the deployment offers.
import { describe, expect, it } from 'vitest'
import { createAccountService, memorySnapshotCache } from '../../src/cloud/account'
import { createAuthClient } from '../../src/cloud/auth'
import { createCloud } from '../../src/cloud'
import { CloudError } from '../../src/cloud/errors'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { createSignIn } from '../../src/cloud/signin'
import { CONFIG, clock, entitlementsBody, fakeFetch, gotrueSession, json, session, type Call } from './helpers'

const ENV = { ACIRA_CLOUD_URL: CONFIG.supabaseUrl, ACIRA_CLOUD_ANON_KEY: CONFIG.anonKey }

describe('auth client: the e-mailed code', () => {
  const make = (handler: (c: Call) => Response) => {
    const now = clock()
    const f = fakeFetch(handler)
    return { auth: createAuthClient({ config: CONFIG, fetch: f, now }), f, now }
  }

  it('POSTs {type:"email", email, token} to /verify and returns the session (no PKCE verifier needed)', async () => {
    const { auth, f, now } = make(() => json(gotrueSession(1, clock()())))
    const s = await auth.verifyEmailCode({ email: 'jordan@example.com', token: '123456' })
    expect(f.calls[0]).toMatchObject({ url: `${CONFIG.supabaseUrl}/auth/v1/verify`, method: 'POST' })
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({ type: 'email', email: 'jordan@example.com', token: '123456' })
    expect(f.calls[0]!.headers.apikey).toBe(CONFIG.anonKey)
    expect(s).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1', userId: 'user-1', email: 'jordan@example.com' })
    void now
  })

  it('a wrong or expired code is auth_failed with plain words; too many tries is rate_limited; an outage is service_unavailable', async () => {
    for (const status of [400, 401, 403, 422]) {
      const { auth } = make(() => json({ msg: 'Token has expired or is invalid' }, status))
      // RULED 13 Dec 2026 (INS7): the sentences are SIGNUP1's: wrong "That code isn't right...", and an expired code (the service's own otp_expired) "That code has expired..."
      await expect(auth.verifyEmailCode({ email: 'a@b.co', token: '000000' })).rejects.toMatchObject({ code: 'auth_failed', message: "That code isn't right. Check the latest email." })
    }
    await expect(make(() => json({ error_code: 'otp_expired' }, 403)).auth.verifyEmailCode({ email: 'a@b.co', token: '000000' })).rejects.toMatchObject({ code: 'auth_failed', message: 'That code has expired. We can send a new one.' })
    await expect(make(() => json({}, 429)).auth.verifyEmailCode({ email: 'a@b.co', token: '1' })).rejects.toMatchObject({ code: 'rate_limited' })
    await expect(make(() => json({}, 503)).auth.verifyEmailCode({ email: 'a@b.co', token: '1' })).rejects.toMatchObject({ code: 'service_unavailable' })
  })
})

describe('INS3: sign-up closed on the service', () => {
  const make = (handler: (c: Call) => Response) => ({ auth: createAuthClient({ config: CONFIG, fetch: fakeFetch(handler), now: clock() }) })
  const send = (a: ReturnType<typeof make>['auth']) => a.sendMagicLink({ email: 'a@b.co', redirectTo: 'http://127.0.0.1:1/cb', challenge: 'c' })
  it('422 with error_code signup_disabled (or code) is no_account in plain words; the prose alone is not enough', async () => {
    for (const body of [{ error_code: 'signup_disabled', msg: 'x' }, { code: 'signup_disabled' }]) {
      await expect(send(make(() => json(body, 422)).auth)).rejects.toMatchObject({ code: 'no_account', message: expect.stringMatching(/no Acira account with this email.*Settings.*Account/s) })
    }
    // RULED 13 Dec 2026 (INS5): an unknown 422 is the generic sentence; "not accepted" is only for the service's own invalid-address codes
    await expect(send(make(() => json({ msg: 'Signups not allowed for this instance' }, 422)).auth)).rejects.toMatchObject({ code: 'auth_failed', message: expect.stringMatching(/Try again in a minute/) })
  })
  it('other 422 / 400 answers and the captcha answer are unchanged', async () => {
    await expect(send(make(() => json({ error_code: 'validation_failed', msg: 'Unable to validate email address' }, 422)).auth)).rejects.toMatchObject({ code: 'auth_failed', message: expect.stringMatching(/not accepted/) })
    await expect(send(make(() => json({ error_code: 'signup_disabled' }, 400)).auth)).rejects.toMatchObject({ code: 'auth_failed', message: expect.stringMatching(/Try again in a minute/) }) // RULED 13 Dec 2026 (INS5)
    await expect(send(make(() => json({ msg: 'captcha verification process failed' }, 422)).auth)).rejects.toMatchObject({ code: 'auth_failed', message: expect.stringMatching(/security check/) })
  })
})

describe('sign-in controller: verifyCode', () => {
  function setup() {
    const now = clock()
    const f = fakeFetch(() => json(gotrueSession(7, now())))
    const store = memorySessionStore(null)
    const auth = createAuthClient({ config: CONFIG, fetch: f, now })
    const mgr = createSessionManager({ store, auth, now })
    const ctl = createSignIn({ auth, session: mgr, openExternal: () => undefined, startLoopback: async () => ({ redirectUri: 'http://127.0.0.1:1/acira-auth/callback', result: new Promise(() => {}), close: () => undefined }) })
    return { ctl, store, f }
  }

  it('stores the session, tolerates spaces and dashes in what was typed, and ends a pending link attempt', async () => {
    const { ctl, store, f } = setup()
    await ctl.begin({ kind: 'email', email: 'jordan@example.com' })
    expect(ctl.pending()).toBe(true)
    const s = await ctl.verifyCode(' jordan@example.com ', '123 456')
    expect(s.accessToken).toBe('access-7')
    expect(store.value()?.userId).toBe('user-1')
    expect(JSON.parse(f.calls.at(-1)!.body!)).toMatchObject({ email: 'jordan@example.com', token: '123456' })
    expect(ctl.pending()).toBe(false)
  })

  it('works with no pending link attempt at all (the code alone is enough)', async () => {
    const { ctl, store } = setup()
    await ctl.verifyCode('jordan@example.com', '654321')
    expect(store.value()).not.toBeNull()
  })

  it('refuses a malformed address or code before any network call', async () => {
    const { ctl, f } = setup()
    await expect(ctl.verifyCode('not-an-email', '123456')).rejects.toBeInstanceOf(CloudError)
    await expect(ctl.verifyCode('a@b.co', '12ab')).rejects.toMatchObject({ code: 'auth_failed', message: expect.stringMatching(/6 digits/) })
    await expect(ctl.verifyCode('a@b.co', '')).rejects.toBeInstanceOf(CloudError)
    await expect(ctl.verifyCode('a@b.co', '1234567890123')).rejects.toBeInstanceOf(CloudError)
    expect(f.calls).toHaveLength(0)
  })
})

describe('account service: restore, terms, delete, export', () => {
  function setup(handler: (c: Call) => Response, signedIn = true) {
    const now = clock()
    const store = memorySessionStore(signedIn ? session(now()) : null)
    const f = fakeFetch(handler)
    const auth = createAuthClient({ config: CONFIG, fetch: f, now })
    const mgr = createSessionManager({ store, auth, now })
    const cache = memorySnapshotCache()
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache, minIntervalMs: 0 })
    return { account, f, store, cache, mgr, now }
  }
  const route = (over: Record<string, (c: Call) => Response> = {}) => (c: Call) => {
    for (const [k, fn] of Object.entries(over)) if (c.url.includes(k)) return fn(c)
    return /\/entitlements(\?|$)/.test(c.url) ? json(entitlementsBody()) : json({})
  }

  it('restorePurchase asks for ?reconcile=1 even inside the minimum interval, and keeps what the server found', async () => {
    const body = entitlementsBody({ billing: { subscribedPlan: 'pro', cancelAtPeriodEnd: false, canManageBilling: true, plansAvailable: ['pro'], reconcile: { ran: true, outcome: 'applied', forced: true } } })
    const { account, f } = setup(route({ '/entitlements': () => json(body) }))
    await account.refresh({ force: true })
    const snap = await account.restorePurchase()
    const urls = f.calls.map(c => c.url)
    expect(urls.filter(u => u.endsWith('/entitlements'))).toHaveLength(1)
    expect(urls.filter(u => u.endsWith('/entitlements?reconcile=1'))).toHaveLength(1)
    expect(snap.billing?.reconcile).toMatchObject({ ran: true, outcome: 'applied' })
  })

  it('a reconcile request that arrives while a plain refresh is running waits for it, then asks Stripe (it is never swallowed)', async () => {
    const { account, f } = setup(c => (/\/entitlements(\?|$)/.test(c.url) ? json(entitlementsBody()) : json({})))
    const first = account.refresh({ force: true })
    const second = account.refresh({ force: true, reconcile: true })
    await Promise.all([first, second])
    const urls = f.calls.map(c => c.url.replace(CONFIG.functionsUrl, ''))
    expect(urls).toEqual(['/entitlements', '/entitlements?reconcile=1']) // one plain read, then the Stripe check: the second request was not swallowed by the first
  })

  it('signing in re-reads the account WITH the Stripe check, so someone who paid elsewhere is Pro at once', async () => {
    const now = clock()
    const store = memorySessionStore(null)
    const f = fakeFetch(route())
    const auth = createAuthClient({ config: CONFIG, fetch: f, now })
    const mgr = createSessionManager({ store, auth, now })
    createAccountService({ config: CONFIG, session: mgr, fetch: f, now, minIntervalMs: 0 })
    await mgr.setSession(session(now()))
    await new Promise(r => setTimeout(r, 20))
    expect(f.calls.some(c => c.url.endsWith('/entitlements?reconcile=1'))).toBe(true)
  })

  it('acceptTerms POSTs {accept:true} to /consent, then refreshes', async () => {
    const { account, f } = setup(route({ '/consent': () => json({ upToDate: true }) }))
    await account.acceptTerms()
    expect(f.calls[0]).toMatchObject({ url: `${CONFIG.functionsUrl}/consent`, method: 'POST' })
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({ accept: true })
    expect(f.calls.some(c => /\/entitlements/.test(c.url))).toBe(true)
  })

  it('checkout can carry the "I agree" tick; the server\'s consent_required answer arrives as a typed, plain-words error', async () => {
    const { account, f } = setup(route({ '/stripe-checkout': c => (JSON.parse(c.body ?? '{}').acceptTerms === true ? json({ url: 'https://checkout.stripe.com/c/x' }) : json({ error: { code: 'consent_required', message: 'Accept the Terms and Privacy Policy to continue.' } }, 428)) }))
    await expect(account.startCheckout('pro')).rejects.toMatchObject({ code: 'consent_required', message: 'Accept the Terms and Privacy Policy to continue.' })
    expect(await account.startCheckout('pro', { acceptTerms: true })).toEqual({ url: 'https://checkout.stripe.com/c/x' })
    expect(JSON.parse(f.calls.at(-1)!.body!)).toEqual({ plan: 'pro', acceptTerms: true })
  })

  it('deleteAccount confirms to the server, then wipes the local sign-in and every cached plan', async () => {
    const { account, f, store, cache } = setup(route({ '/delete-account': () => json({ deleted: true, canceledSubscriptions: 1 }) }))
    await account.refresh({ force: true })
    expect(cache.load()).not.toBeNull()
    await account.deleteAccount()
    const del = f.calls.find(c => c.url.endsWith('/delete-account'))!
    expect(del.method).toBe('POST')
    expect(JSON.parse(del.body!)).toEqual({ confirm: true })
    expect(store.value()).toBeNull()
    expect(cache.load()).toBeNull()
    expect(account.snapshot().account).toMatchObject({ signedIn: false, plan: 'free' })
  })

  it('a refused deletion (Stripe could not cancel) leaves the account and the local sign-in untouched', async () => {
    const { account, store } = setup(route({ '/delete-account': () => json({ error: { code: 'billing_error', message: 'Your subscription could not be cancelled, so your account was not deleted.' } }, 502) }))
    await expect(account.deleteAccount()).rejects.toMatchObject({ code: 'billing_error' })
    expect(store.value()).not.toBeNull()
  })

  it('exportData returns a dated .json file with the server\'s answer, pretty printed', async () => {
    const { account } = setup(route({ '/export-data': () => json({ format: 'acira-cloud-export-1', account: { userId: 'user-1' } }) }))
    const out = await account.exportData()
    expect(out).toMatchObject({ fileName: 'acira-cloud-export-2026-11-16.json', mediaType: 'application/json' })
    expect(JSON.parse(out.content)).toMatchObject({ format: 'acira-cloud-export-1' })
    expect(out.content).toContain('\n  ')
  })

  it('delete and export need a session (a plain not_signed_in, no network)', async () => {
    const { account, f } = setup(route(), false)
    await expect(account.deleteAccount()).rejects.toBeInstanceOf(CloudError)
    await expect(account.exportData()).rejects.toBeInstanceOf(CloudError)
    expect(f.calls).toHaveLength(0)
  })

  it('keeps the legal state the server sends in the snapshot', async () => {
    const legal = { version: 'v1', consentRequired: true, upToDate: false, termsUrl: 'https://acira.example/terms' }
    const { account } = setup(route({ '/entitlements': () => json(entitlementsBody({ legal })) }))
    expect((await account.refresh({ force: true })).legal).toEqual(legal)
  })
})

describe('Cloud facade', () => {
  function build(over: { handler?: (c: Call) => Response; env?: Record<string, string>; file?: Record<string, string> } = {}) {
    const now = clock()
    const f = fakeFetch(over.handler ?? ((c: Call) => (/\/entitlements(\?|$)/.test(c.url) ? json(entitlementsBody()) : /\/verify/.test(c.url) ? json(gotrueSession(3, now())) : json({}))))
    const store = memorySessionStore(null)
    const opened: string[] = []
    const cloud = createCloud({ env: { ...ENV, ...(over.env ?? {}) }, fileConfig: over.file ?? null, store, openExternal: u => { opened.push(u) }, fetch: f, now, redirect: 'deeplink' })
    return { cloud, f, store, opened, now }
  }

  it('verifyCode signs in with the code and, when the person ticked the agreement, records it on the server', async () => {
    const { cloud, f, store } = build()
    await cloud.verifyCode('jordan@example.com', '123456', { consent: true })
    expect(store.value()?.accessToken).toBe('access-3')
    await new Promise(r => setTimeout(r, 30))
    const consent = f.calls.find(c => c.url.endsWith('/consent'))
    expect(consent).toBeTruthy()
    expect(JSON.parse(consent!.body!)).toEqual({ accept: true })
    expect(consent!.headers.authorization).toBe('Bearer access-3')
  })

  it('without the tick nothing is recorded; a wrong code records nothing and forgets the tick', async () => {
    const a = build()
    await a.cloud.verifyCode('jordan@example.com', '123456')
    await new Promise(r => setTimeout(r, 30))
    expect(a.f.calls.some(c => c.url.endsWith('/consent'))).toBe(false)
    const b = build({ handler: c => (/\/verify/.test(c.url) ? json({ msg: 'invalid' }, 403) : json(entitlementsBody())) })
    await expect(b.cloud.verifyCode('jordan@example.com', '000000', { consent: true })).rejects.toMatchObject({ code: 'auth_failed' })
    await b.cloud.session!.setSession(session(b.now())) // a later sign-in by another route must not inherit the failed attempt's tick
    await new Promise(r => setTimeout(r, 30))
    expect(b.f.calls.some(c => c.url.endsWith('/consent'))).toBe(false)
  })

  it('a link or provider sign-in carries the tick too (signIn({consent:true}))', async () => {
    const { cloud, f } = build()
    await cloud.signIn({ kind: 'email', email: 'jordan@example.com', consent: true })
    await cloud.session!.setSession(session(clock()()), { signIn: true }) // the link's session, stored as signin.ts stores it at the end of that attempt (security review SP-5: only such a session takes the tick)
    await new Promise(r => setTimeout(r, 30))
    expect(f.calls.some(c => c.url.endsWith('/consent'))).toBe(true)
    cloud.cancelSignIn()
  })

  it('exposes the legal links from the app config, and the feedback endpoint of THIS project only', () => {
    const { cloud } = build({ file: { legalTermsUrl: 'https://acira.example/terms', supportEmail: 'help@acira.example' } })
    expect(cloud.legalLinks()).toEqual({ termsUrl: 'https://acira.example/terms', supportEmail: 'help@acira.example' })
    expect(cloud.reportEndpoint()).toEqual({ url: `${CONFIG.functionsUrl}/report`, anonKey: CONFIG.anonKey })
    const offline = createCloud({ env: {}, store: memorySessionStore(null), openExternal: () => undefined })
    expect(offline.reportEndpoint()).toBeNull()
    expect(offline.legalLinks()).toEqual({})
  })

  it('offer() reads the public /health numbers once per ten minutes; unreachable or malformed means null (never a crash)', async () => {
    let hits = 0
    const { cloud, now } = build({ handler: c => { if (c.url.endsWith('/health')) { hits++; return json({ config: { freeCreditsUsd: 0.5, trialDays: 7, trialCreditsUsd: 3, proCreditsUsd: 15, legalTermsUrl: true } }) } return json({}) } })
    expect(await cloud.offer()).toEqual({ freeCreditsUsd: 0.5, trialDays: 7, trialCreditsUsd: 3, proCreditsUsd: 15 })
    await cloud.offer()
    expect(hits).toBe(1)
    void now
    const bad = build({ handler: () => json({ nope: true }) })
    expect(await bad.cloud.offer()).toBeNull()
    const down = build({ handler: () => { throw new TypeError('fetch failed') } })
    expect(await down.cloud.offer()).toBeNull()
    expect(await createCloud({ env: {}, store: memorySessionStore(null), openExternal: () => undefined }).offer()).toBeNull()
  })

  it('upgrade forwards the tick to Checkout', async () => {
    const { cloud, f, opened } = build({ handler: c => (c.url.endsWith('/stripe-checkout') ? json({ url: 'https://checkout.stripe.com/c/x' }) : /\/entitlements/.test(c.url) ? json(entitlementsBody({ account: { ...entitlementsBody().account, plan: 'free', status: 'none' } })) : json({})) })
    await cloud.session!.setSession(session(clock()()))
    await cloud.upgrade('pro', { acceptTerms: true })
    expect(JSON.parse(f.calls.find(c => c.url.endsWith('/stripe-checkout'))!.body!)).toEqual({ plan: 'pro', acceptTerms: true })
    expect(opened).toEqual(['https://checkout.stripe.com/c/x'])
    cloud.dispose()
  })
})
