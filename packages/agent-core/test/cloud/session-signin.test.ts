// SPDX-License-Identifier: AGPL-3.0-only
import { request } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { createAuthClient, type AuthClient } from '../../src/cloud/auth'
import { CloudError } from '../../src/cloud/errors'
import { pkceChallengeFor } from '../../src/cloud/pkce'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CALLBACK_PATH, createSignIn, startLoopback } from '../../src/cloud/signin'
import type { StoredSession } from '../../src/cloud/types'
import { CONFIG, clock, session } from './helpers'

function fakeAuth(over: Partial<AuthClient> = {}): AuthClient & { calls: string[] } {
  const calls: string[] = []
  const real = createAuthClient({ config: CONFIG, fetch: (async () => new Response('{}')) as typeof fetch })
  return Object.assign({
    authorizeUrl: real.authorizeUrl,
    passwordSignIn: real.passwordSignIn, signUp: real.signUp, recover: real.recover, resend: real.resend, hasSecondStep: async () => false, hasKeyRows: async () => false, updatePassword: real.updatePassword, // INS5: not used by these rows
    sendMagicLink: async () => { calls.push('magic') },
    verifyEmailCode: async () => session(0, { accessToken: 'from-email-code' }),
    exchangeCode: async () => session(0, { accessToken: 'from-code' }),
    refresh: async () => session(0),
    signOut: async () => { calls.push('signout') },
    ...over,
  }, { calls })
}

describe('session manager', () => {
  it('returns the stored token while it is valid and refreshes shortly before it expires', async () => {
    const now = clock()
    const store = memorySessionStore(session(now(), { expiresAt: now() + 3_600_000 }))
    const refresh = vi.fn(async () => session(now(), { accessToken: 'access-2', refreshToken: 'refresh-2', expiresAt: now() + 3_600_000 }))
    const mgr = createSessionManager({ store, auth: fakeAuth({ refresh }), now })
    expect(await mgr.getAccessToken()).toBe('access-1')
    expect(refresh).not.toHaveBeenCalled()
    now.advance(3_600_000 - 30_000) // inside the 60 s skew
    expect(await mgr.getAccessToken()).toBe('access-2')
    expect(refresh).toHaveBeenCalledWith('refresh-1')
    expect(store.value()?.refreshToken).toBe('refresh-2') // the rotated token is persisted
  })

  it('one refresh at a time: concurrent callers share it, so a rotating refresh token is spent once', async () => {
    const now = clock()
    const refresh = vi.fn(async () => { await new Promise(r => setTimeout(r, 10)); return session(now(), { accessToken: 'access-2' }) })
    const mgr = createSessionManager({ store: memorySessionStore(session(now(), { expiresAt: now() + 1000 })), auth: fakeAuth({ refresh }), now })
    const tokens = await Promise.all([mgr.getAccessToken(), mgr.getAccessToken(), mgr.getAccessToken()])
    expect(tokens).toEqual(['access-2', 'access-2', 'access-2'])
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('a refresh token the server rejects signs the person out (session_expired)', async () => {
    const now = clock()
    const store = memorySessionStore(session(now(), { expiresAt: now() - 1 }))
    const mgr = createSessionManager({ store, auth: fakeAuth({ refresh: async () => { throw new CloudError('auth_failed') } }), now })
    const seen: Array<StoredSession | null> = []
    mgr.onChange(s => seen.push(s))
    await expect(mgr.getAccessToken()).rejects.toMatchObject({ code: 'session_expired' })
    expect(store.value()).toBeNull()
    expect(seen).toEqual([null])
    await expect(mgr.getAccessToken()).rejects.toMatchObject({ code: 'not_signed_in' })
  })

  it('offline: keeps the session and still uses a not-yet-expired token', async () => {
    const now = clock()
    const store = memorySessionStore(session(now(), { expiresAt: now() + 30_000 }))
    const mgr = createSessionManager({ store, auth: fakeAuth({ refresh: async () => { throw new CloudError('network') } }), now })
    expect(await mgr.getAccessToken()).toBe('access-1')
    expect(store.value()).not.toBeNull()
    now.advance(60_000) // now truly expired and still offline
    await expect(mgr.getAccessToken()).rejects.toMatchObject({ code: 'network' })
    expect(store.value()).not.toBeNull()
  })

  it('sign out is local even when the server is unreachable, and notifies listeners', async () => {
    const now = clock()
    const store = memorySessionStore(session(now()))
    const auth = fakeAuth({ signOut: async () => { throw new Error('down') } })
    const mgr = createSessionManager({ store, auth, now })
    const cb = vi.fn()
    mgr.onChange(cb)
    await mgr.signOut().catch(() => undefined)
    expect(store.value()).toBeNull()
    expect(cb).toHaveBeenCalledWith(null)
  })

  it('setSession stores and announces', async () => {
    const store = memorySessionStore()
    const mgr = createSessionManager({ store, auth: fakeAuth() })
    const cb = vi.fn()
    mgr.onChange(cb)
    await mgr.setSession(session(0))
    expect(store.value()?.accessToken).toBe('access-1')
    expect(cb).toHaveBeenCalledOnce()
  })
})

const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const u = new URL(url)
    const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers }, res => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })

describe('loopback listener', () => {
  it('binds 127.0.0.1, serves the callback path, takes the first code and closes', async () => {
    const lb = await startLoopback()
    expect(lb.redirectUri).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:\\d+${CALLBACK_PATH}$`))
    const res = await get(`${lb.redirectUri}?code=abc123`)
    expect(res.status).toBe(200)
    expect(res.body).toContain('You are signed in')
    expect(await lb.result).toEqual({ code: 'abc123', error: undefined, errorDescription: undefined })
    lb.close()
  })

  it('ignores other paths, other hosts (DNS rebinding) and other methods', async () => {
    const lb = await startLoopback({ timeoutMs: 400 })
    const base = lb.redirectUri.replace(CALLBACK_PATH, '')
    expect((await get(`${base}/other?code=x`)).status).toBe(404)
    expect((await get(`${lb.redirectUri}?code=x`, { host: 'evil.example.com' })).status).toBe(404)
    expect((await get(`${lb.redirectUri}`)).status).toBe(400) // no code and no error: the attempt stays open
    expect((await lb.result).error).toBe('timeout') // nothing valid arrived
  })

  it('reports a provider error', async () => {
    const lb = await startLoopback()
    await get(`${lb.redirectUri}?error=access_denied&error_description=nope`)
    expect(await lb.result).toMatchObject({ error: 'access_denied', errorDescription: 'nope' })
    lb.close()
  })
})

describe('sign-in flow', () => {
  const setup = (over: { auth?: Partial<AuthClient>; redirect?: 'deeplink' | 'loopback'; timeoutMs?: number } = {}) => {
    const store = memorySessionStore()
    const auth = fakeAuth(over.auth)
    const sessionMgr = createSessionManager({ store, auth })
    const opened: string[] = []
    const ctl = createSignIn({ auth, session: sessionMgr, openExternal: u => { opened.push(u) }, redirect: over.redirect, timeoutMs: over.timeoutMs })
    return { ctl, store, opened, auth }
  }

  it('OAuth: opens the provider page in the system browser with a PKCE challenge, then exchanges the code with the matching verifier', async () => {
    const exchange = vi.fn(async (_i: { code: string; verifier: string }) => session(0, { accessToken: 'from-code' }))
    const { ctl, store, opened } = setup({ auth: { exchangeCode: exchange } })
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'google' })
    expect(ctl.pending()).toBe(true)
    const u = new URL(opened[0]!)
    expect(u.pathname).toBe('/auth/v1/authorize')
    expect(u.searchParams.get('provider')).toBe('google')
    expect(u.searchParams.get('code_challenge_method')).toBe('s256')
    const redirectTo = u.searchParams.get('redirect_to')!
    expect(redirectTo).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/acira-auth\/callback$/)

    await get(`${redirectTo}?code=the-code`)
    const s = await completion
    expect(s.accessToken).toBe('from-code')
    expect(store.value()?.accessToken).toBe('from-code')
    expect(exchange).toHaveBeenCalledOnce()
    const { code, verifier } = exchange.mock.calls[0]![0]
    expect(code).toBe('the-code')
    expect(await pkceChallengeFor(verifier)).toBe(u.searchParams.get('code_challenge')) // the verifier belongs to the challenge we sent
    expect(ctl.pending()).toBe(false)
  })

  it('e-mail: sends the link with the loopback redirect and waits for the click', async () => {
    const sendMagicLink = vi.fn(async () => undefined)
    const { ctl, store, opened } = setup({ auth: { sendMagicLink } })
    const { completion } = await ctl.begin({ kind: 'email', email: ' jordan@example.com ' })
    expect(opened).toEqual([]) // nothing is opened: the link arrives in the person's mail
    const arg = (sendMagicLink.mock.calls[0] as unknown as [{ email: string; redirectTo: string; challenge: string }])[0]
    expect(arg.email).toBe('jordan@example.com')
    await get(`${arg.redirectTo}?code=magic`)
    await completion
    expect(store.value()).not.toBeNull()
  })

  it('rejects a bad e-mail address or provider before touching the network', async () => {
    const { ctl, auth } = setup()
    await expect(ctl.begin({ kind: 'email', email: 'not an email' })).rejects.toMatchObject({ code: 'auth_failed' })
    await expect(ctl.begin({ kind: 'oauth', provider: 'myspace' as never })).rejects.toMatchObject({ code: 'auth_failed' })
    expect(auth.calls).toEqual([])
    expect(ctl.pending()).toBe(false)
  })

  it('a failed e-mail send ends the attempt and closes the listener', async () => {
    const { ctl } = setup({ auth: { sendMagicLink: async () => { throw new CloudError('rate_limited') } } })
    await expect(ctl.begin({ kind: 'email', email: 'a@b.co' })).rejects.toMatchObject({ code: 'rate_limited' })
    expect(ctl.pending()).toBe(false)
  })

  it('a provider "access_denied" is a cancel, not an error', async () => {
    const { ctl, opened } = setup()
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'github' })
    await get(`${new URL(opened[0]!).searchParams.get('redirect_to')}?error=access_denied`)
    await expect(completion).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('a code that cannot be exchanged (someone else\'s) fails and stores nothing', async () => {
    const { ctl, store, opened } = setup({ auth: { exchangeCode: async () => { throw new CloudError('auth_failed') } } })
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'google' })
    await get(`${new URL(opened[0]!).searchParams.get('redirect_to')}?code=forged`)
    await expect(completion).rejects.toMatchObject({ code: 'auth_failed' })
    expect(store.value()).toBeNull()
  })

  it('cancel and a second begin both end the earlier attempt', async () => {
    const { ctl } = setup()
    const first = await ctl.begin({ kind: 'oauth', provider: 'google' })
    const second = await ctl.begin({ kind: 'oauth', provider: 'google' })
    await expect(first.completion).rejects.toMatchObject({ code: 'cancelled' })
    ctl.cancel()
    await expect(second.completion).rejects.toMatchObject({ code: 'cancelled' })
    expect(ctl.pending()).toBe(false)
  })

  it('times out', async () => {
    const { ctl } = setup({ timeoutMs: 60 })
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'google' })
    await expect(completion).rejects.toMatchObject({ code: 'cancelled', message: expect.stringContaining('timed out') })
  })

  it('INS6: a provider sign-in left alone ends by itself after 10 minutes (listener stopped, state discarded)', async () => {
    vi.useFakeTimers()
    try {
      const { ctl } = setup()
      const { completion } = await ctl.begin({ kind: 'oauth', provider: 'google' })
      const settled = expect(completion).rejects.toMatchObject({ code: 'cancelled' })
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1000)
      expect(ctl.pending()).toBe(true)
      await vi.advanceTimersByTimeAsync(2000)
      await settled
      expect(ctl.pending()).toBe(false)
    } finally { vi.useRealTimers() }
  })

  it('deep link mode: the OS hands over acira://auth/callback, anything else is ignored', async () => {
    const exchange = vi.fn(async (_i: { code: string; verifier: string }) => session(0, { accessToken: 'via-link' }))
    const { ctl, opened } = setup({ redirect: 'deeplink', auth: { exchangeCode: exchange } })
    expect(ctl.handleDeepLink('acira://auth/callback?code=early')).toBe(false) // nothing pending
    const { completion } = await ctl.begin({ kind: 'oauth', provider: 'google' })
    expect(new URL(opened[0]!).searchParams.get('redirect_to')).toBe('acira://auth/callback')
    expect(ctl.handleDeepLink('https://evil.example/auth/callback?code=x')).toBe(false)
    expect(ctl.handleDeepLink('acira://other/callback?code=x')).toBe(false)
    expect(ctl.handleDeepLink('acira://auth/callback?code=real')).toBe(true)
    expect((await completion).accessToken).toBe('via-link')
    expect(exchange.mock.calls[0]![0].code).toBe('real')
  })

  it('INS3: the OAuth return with error_code=signup_disabled is no_account (not "cancelled"); access_denied alone stays cancelled', async () => {
    const a = setup({ redirect: 'deeplink' })
    const one = await a.ctl.begin({ kind: 'oauth', provider: 'google' })
    expect(a.ctl.handleDeepLink('acira://auth/callback?error=access_denied&error_code=signup_disabled&error_description=Signups+not+allowed')).toBe(true)
    await expect(one.completion).rejects.toMatchObject({ code: 'no_account' })
    const b = setup({ redirect: 'deeplink' })
    const two = await b.ctl.begin({ kind: 'oauth', provider: 'google' })
    expect(b.ctl.handleDeepLink('acira://auth/callback?error=access_denied')).toBe(true)
    await expect(two.completion).rejects.toMatchObject({ code: 'cancelled' })
  })
})
