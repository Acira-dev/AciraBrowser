// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { createAuthClient, sessionFromGoTrue } from '../../src/cloud/auth'
import { assertNotBrowserMetricsProject, loadCloudConfig } from '../../src/cloud/config'
import { createCloud } from '../../src/cloud'
import { CloudError } from '../../src/cloud/errors'
import { createPkcePair, pkceChallengeFor } from '../../src/cloud/pkce'
import { memorySessionStore } from '../../src/cloud/session'
import { CONFIG, clock, fakeFetch, gotrueSession, json } from './helpers'

describe('cloud config', () => {
  it('is null (offline / BYO mode) until both the URL and the key are set', () => {
    expect(loadCloudConfig({})).toBeNull()
    expect(loadCloudConfig({ ACIRA_CLOUD_URL: 'http://127.0.0.1:54421' })).toBeNull()
    expect(loadCloudConfig({ ACIRA_CLOUD_ANON_KEY: 'k' })).toBeNull()
    expect(loadCloudConfig({ ACIRA_CLOUD_URL: '  ', ACIRA_CLOUD_ANON_KEY: 'k' })).toBeNull()
  })

  it('reads the environment, defaults the functions URL and trims slashes', () => {
    expect(loadCloudConfig({ ACIRA_CLOUD_URL: 'https://abc.supabase.co/', ACIRA_CLOUD_ANON_KEY: ' key ' })).toEqual({
      supabaseUrl: 'https://abc.supabase.co', anonKey: 'key', functionsUrl: 'https://abc.supabase.co/functions/v1', legal: {},
    })
    expect(loadCloudConfig({ ACIRA_CLOUD_URL: 'https://abc.supabase.co', ACIRA_CLOUD_ANON_KEY: 'k', ACIRA_CLOUD_FUNCTIONS_URL: 'https://api.acira.app/fn/' })?.functionsUrl).toBe('https://api.acira.app/fn')
  })

  it('reads the public legal and support fields from the app config (the same names F adds to the schema) or the environment; unsafe values are dropped', () => {
    const env = { ACIRA_CLOUD_URL: 'https://abc.supabase.co', ACIRA_CLOUD_ANON_KEY: 'k' }
    const file = { legalTermsUrl: 'https://acira.example/terms', legalPrivacyUrl: 'https://acira.example/privacy', legalRefundUrl: 'https://acira.example/refunds', supportEmail: 'help@acira.example', supportUrl: 'https://acira.example/help' }
    expect(loadCloudConfig(env, file)?.legal).toEqual({ termsUrl: 'https://acira.example/terms', privacyUrl: 'https://acira.example/privacy', refundUrl: 'https://acira.example/refunds', supportEmail: 'help@acira.example', supportUrl: 'https://acira.example/help' })
    expect(loadCloudConfig({ ...env, ACIRA_LEGAL_TERMS_URL: 'https://env.example/terms' }, file)?.legal?.termsUrl).toBe('https://env.example/terms') // the environment wins
    expect(loadCloudConfig(env, { legalTermsUrl: 'http://acira.example/terms', legalPrivacyUrl: 'javascript:alert(1)', supportEmail: 'not an email', supportUrl: 'ftp://x/y' })?.legal).toEqual({}) // only https (or loopback) pages, real e-mail addresses
    expect(loadCloudConfig({ ...env, ACIRA_LEGAL_TERMS_URL: 'http://127.0.0.1:8080/terms' })?.legal?.termsUrl).toBe('http://127.0.0.1:8080/terms')
  })

  it('falls back to the packaged config for values the environment lacks', () => {
    expect(loadCloudConfig({ ACIRA_CLOUD_ANON_KEY: 'env-key' }, { url: 'https://file.supabase.co', anonKey: 'file-key' })).toMatchObject({ supabaseUrl: 'https://file.supabase.co', anonKey: 'env-key' })
  })

  it('refuses plain http to anything but loopback', () => {
    expect(loadCloudConfig({ ACIRA_CLOUD_URL: 'http://evil.example.com', ACIRA_CLOUD_ANON_KEY: 'k' })).toBeNull()
    expect(loadCloudConfig({ ACIRA_CLOUD_URL: 'http://localhost:54421', ACIRA_CLOUD_ANON_KEY: 'k' })).not.toBeNull()
  })

  it('refuses to be pointed at the browser metrics project', () => {
    const cfg = loadCloudConfig({ ACIRA_CLOUD_URL: 'https://kqioquxkyprnaupqocnx.supabase.co', ACIRA_CLOUD_ANON_KEY: 'k' })!
    expect(() => assertNotBrowserMetricsProject(cfg)).toThrow(/metrics project/)
    expect(() => createCloud({ env: { ACIRA_CLOUD_URL: 'https://kqioquxkyprnaupqocnx.supabase.co', ACIRA_CLOUD_ANON_KEY: 'k' }, store: memorySessionStore(), openExternal: () => undefined })).toThrow(/metrics project/)
  })

  it('createCloud with no config is an inert offline cloud: nothing throws until something needs the network', async () => {
    const cloud = createCloud({ env: {}, store: memorySessionStore(), openExternal: () => undefined })
    expect(cloud.configured).toBe(false)
    expect(cloud.account.snapshot()).toMatchObject({ account: { signedIn: false, plan: 'free', offline: true }, entitlements: { includedAi: false, maxParallelWorkers: 1 } })
    expect(await cloud.account.refresh()).toMatchObject({ account: { offline: true } })
    await expect(cloud.signIn({ kind: 'email', email: 'a@b.co' })).rejects.toMatchObject({ code: 'offline_mode' })
    await expect(cloud.account.startCheckout()).rejects.toMatchObject({ code: 'offline_mode' })
    expect(() => cloud.aciraProvider()).toThrow(CloudError)
    expect(cloud.aciraAvailability()).toEqual({ available: false, reason: 'offline_mode' })
    await cloud.signOut()
  })
})

describe('PKCE', () => {
  it('matches the RFC 7636 appendix B test vector', async () => {
    expect(await pkceChallengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  it('makes a fresh url-safe verifier of at least 43 characters each time', async () => {
    const a = await createPkcePair()
    const b = await createPkcePair()
    expect(a.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/)
    expect(a.verifier).not.toBe(b.verifier)
    expect(a.challenge).toBe(await pkceChallengeFor(a.verifier))
    expect(a.method).toBe('s256')
  })
})

describe('Supabase Auth client', () => {
  const now = clock()

  it('builds the authorize URL for the system browser with the PKCE challenge', () => {
    const auth = createAuthClient({ config: CONFIG })
    const u = new URL(auth.authorizeUrl({ provider: 'google', redirectTo: 'http://127.0.0.1:5555/acira-auth/callback', challenge: 'CHAL' }))
    expect(u.origin + u.pathname).toBe('http://127.0.0.1:54421/auth/v1/authorize')
    expect(Object.fromEntries(u.searchParams)).toEqual({ provider: 'google', redirect_to: 'http://127.0.0.1:5555/acira-auth/callback', code_challenge: 'CHAL', code_challenge_method: 's256' })
  })

  it('sends a magic link with the PKCE challenge and the loopback redirect', async () => {
    const f = fakeFetch(() => json({}))
    await createAuthClient({ config: CONFIG, fetch: f }).sendMagicLink({ email: 'a@b.co', redirectTo: 'http://127.0.0.1:5555/acira-auth/callback', challenge: 'CHAL' })
    expect(f.calls[0]!.url).toBe('http://127.0.0.1:54421/auth/v1/otp?redirect_to=http%3A%2F%2F127.0.0.1%3A5555%2Facira-auth%2Fcallback')
    expect(f.calls[0]!.headers.apikey).toBe('anon-key-fixture')
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({ email: 'a@b.co', create_user: true, code_challenge: 'CHAL', code_challenge_method: 's256' })
  })

  it('exchanges a code with the verifier and returns a stored session', async () => {
    const f = fakeFetch(() => json(gotrueSession(1, now())))
    const s = await createAuthClient({ config: CONFIG, fetch: f, now }).exchangeCode({ code: 'CODE', verifier: 'VERIFIER' })
    expect(f.calls[0]!.url).toBe('http://127.0.0.1:54421/auth/v1/token?grant_type=pkce')
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({ auth_code: 'CODE', code_verifier: 'VERIFIER' })
    expect(s).toEqual({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Math.floor(now() / 1000) * 1000 + 3_600_000, userId: 'user-1', email: 'jordan@example.com' })
  })

  it('maps failures to typed errors: bad code, rate limit, outage, unreachable', async () => {
    const mk = (res: () => Response | never) => createAuthClient({ config: CONFIG, fetch: fakeFetch(res) })
    await expect(mk(() => json({ error: 'bad' }, 400)).exchangeCode({ code: 'x', verifier: 'y' })).rejects.toMatchObject({ code: 'auth_failed' })
    await expect(mk(() => json({}, 500)).refresh('r')).rejects.toMatchObject({ code: 'service_unavailable' })
    await expect(mk(() => json({}, 429)).sendMagicLink({ email: 'a@b.co', redirectTo: 'x', challenge: 'c' })).rejects.toMatchObject({ code: 'rate_limited' })
    await expect(mk(() => { throw new TypeError('fetch failed') }).refresh('r')).rejects.toMatchObject({ code: 'network' })
    await expect(mk(() => json({ nope: true })).refresh('r')).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('refreshes and signs out (best effort)', async () => {
    const f = fakeFetch(() => json(gotrueSession(2, now())))
    const auth = createAuthClient({ config: CONFIG, fetch: f, now })
    expect((await auth.refresh('old')).accessToken).toBe('access-2')
    expect(f.calls[0]!.url).toContain('grant_type=refresh_token')
    await auth.signOut('tok')
    expect(f.calls[1]!.url).toContain('/auth/v1/logout?scope=local')
    expect(f.calls[1]!.headers.authorization).toBe('Bearer tok')
    await expect(createAuthClient({ config: CONFIG, fetch: fakeFetch(() => { throw new Error('down') }) }).signOut('tok')).resolves.toBeUndefined()
  })

  it('sessionFromGoTrue falls back to expires_in when expires_at is absent', () => {
    expect(sessionFromGoTrue({ access_token: 'a', refresh_token: 'r', expires_in: 100, user: { id: 'u' } }, 1000).expiresAt).toBe(101_000)
  })
})
