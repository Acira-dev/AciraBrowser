// SPDX-License-Identifier: AGPL-3.0-only
// Optional CAPTCHA on sign-in: the config, the token round trip over the sign-in's own loopback listener, and what reaches Supabase Auth.
import { request } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { createAuthClient, type AuthClient } from '../../src/cloud/auth'
import { loadCaptchaConfig, loadCloudConfig } from '../../src/cloud/config'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CAPTCHA_PATH, captchaPageUrl, createSignIn } from '../../src/cloud/signin'
import { CONFIG, clock, session } from './helpers'

const CAPTCHA = { provider: 'turnstile' as const, siteKey: '0x4AAAAAAABkMYinukE8nzY', pageUrl: 'https://acira.example/captcha.html' }

const get = (url: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
  const u = new URL(url)
  const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers: { host: u.host } }, (res) => {
    let body = ''
    res.on('data', (c) => { body += c })
    res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
  })
  req.on('error', reject)
  req.end()
})

function fakeAuth(over: Partial<AuthClient> = {}): AuthClient {
  const real = createAuthClient({ config: CONFIG, fetch: (async () => new Response('{}')) as typeof fetch })
  return { authorizeUrl: real.authorizeUrl, passwordSignIn: real.passwordSignIn, signUp: real.signUp, recover: real.recover, resend: real.resend, hasSecondStep: async () => false, hasKeyRows: async () => false, updatePassword: real.updatePassword, sendMagicLink: async () => {}, verifyEmailCode: async () => session(0), exchangeCode: async () => session(0), refresh: async () => session(0), signOut: async () => {}, ...over }
}

describe('CAPTCHA configuration', () => {
  const env = { ACIRA_CLOUD_URL: 'https://abc.supabase.co', ACIRA_CLOUD_ANON_KEY: 'sb_publishable_x' }

  it('needs a valid provider, a site key and an https page: all three, or there is no CAPTCHA (never half of one)', () => {
    expect(loadCaptchaConfig({}, { captchaProvider: 'Turnstile', captchaSiteKey: CAPTCHA.siteKey, captchaPageUrl: CAPTCHA.pageUrl })).toEqual(CAPTCHA)
    expect(loadCaptchaConfig({ ACIRA_CAPTCHA_PROVIDER: 'hcaptcha', ACIRA_CAPTCHA_SITE_KEY: '10000000-ffff-ffff-ffff-000000000001', ACIRA_CAPTCHA_PAGE_URL: CAPTCHA.pageUrl })).toMatchObject({ provider: 'hcaptcha' })
    expect(loadCaptchaConfig({}, { captchaProvider: 'recaptcha', captchaSiteKey: CAPTCHA.siteKey, captchaPageUrl: CAPTCHA.pageUrl })).toBeUndefined()
    expect(loadCaptchaConfig({}, { captchaProvider: 'turnstile', captchaSiteKey: 'x', captchaPageUrl: CAPTCHA.pageUrl })).toBeUndefined()
    expect(loadCaptchaConfig({}, { captchaProvider: 'turnstile', captchaSiteKey: CAPTCHA.siteKey, captchaPageUrl: 'http://acira.example/captcha.html' })).toBeUndefined()
    expect(loadCaptchaConfig({}, { captchaProvider: 'turnstile', captchaSiteKey: CAPTCHA.siteKey })).toBeUndefined()
    expect(loadCaptchaConfig({}, null)).toBeUndefined()
  })

  it('rides along on the cloud config only when valid', () => {
    expect(loadCloudConfig(env, { captchaProvider: 'turnstile', captchaSiteKey: CAPTCHA.siteKey, captchaPageUrl: CAPTCHA.pageUrl })?.captcha).toEqual(CAPTCHA)
    expect(loadCloudConfig(env, null)).not.toHaveProperty('captcha')
  })

  it('the page URL carries the provider, the site key and the loopback address to return to', () => {
    const u = new URL(captchaPageUrl(CAPTCHA, 'http://127.0.0.1:5555/acira-auth/captcha'))
    expect(u.origin + u.pathname).toBe('https://acira.example/captcha.html')
    expect(Object.fromEntries(u.searchParams)).toEqual({ provider: 'turnstile', sitekey: CAPTCHA.siteKey, return: 'http://127.0.0.1:5555/acira-auth/captcha' })
  })
})

describe('what is sent to Supabase Auth', () => {
  const call = async (captchaToken?: string, status = 200, text = '{}') => {
    let sent: { url: string; body: Record<string, unknown> } | null = null
    const f = (async (url: string, init: RequestInit) => { sent = { url: String(url), body: JSON.parse(String(init.body)) }; return new Response(text, { status }) }) as unknown as typeof fetch
    const auth = createAuthClient({ config: CONFIG, fetch: f })
    const done = auth.sendMagicLink({ email: 'a@example.com', redirectTo: 'http://127.0.0.1:1/acira-auth/callback', challenge: 'c', ...(captchaToken ? { captchaToken } : {}) })
    return { done, sent: () => sent }
  }

  it('the token goes in gotrue_meta_security.captcha_token, and only when there is one', async () => {
    const withToken = await call('solved-token-123')
    await withToken.done
    expect(withToken.sent()?.body).toMatchObject({ email: 'a@example.com', gotrue_meta_security: { captcha_token: 'solved-token-123' } })
    const without = await call()
    await without.done
    expect(without.sent()?.body).not.toHaveProperty('gotrue_meta_security')
  })

  it('a refused CAPTCHA is told in plain words, not as a bad e-mail address', async () => {
    const c = await call('bad', 400, JSON.stringify({ msg: 'captcha verification process failed' }))
    await expect(c.done).rejects.toMatchObject({ code: 'auth_failed', message: expect.stringMatching(/security check/i) })
    const plain = await call(undefined, 400, JSON.stringify({ error_code: 'email_address_invalid', msg: 'Unable to validate email address' }) /* RULED 13 Dec 2026 (INS5): "not accepted" is only for the service's own invalid-address codes */)
    await expect(plain.done).rejects.toMatchObject({ message: expect.stringMatching(/email address was not accepted/i) })
  })
})

describe('sign-in with a CAPTCHA (loopback)', () => {
  function setup(over: Partial<Parameters<typeof createSignIn>[0]> = {}, authOver: Partial<AuthClient> = {}) {
    const store = memorySessionStore()
    const auth = fakeAuth(authOver)
    const opened: string[] = []
    const ctl = createSignIn({ auth, session: createSessionManager({ store, auth, now: clock() }), openExternal: (u) => { opened.push(u) }, captcha: CAPTCHA, ...over })
    return { ctl, opened }
  }

  it('opens the hosted page in the system browser, waits for the token on the loopback, THEN sends the e-mail with it', async () => {
    const sent: Array<{ captchaToken?: string }> = []
    const { ctl, opened } = setup({}, { sendMagicLink: async (i) => { sent.push({ captchaToken: i.captchaToken }) } })
    const began = ctl.begin({ kind: 'email', email: 'a@example.com' })
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    expect(sent).toHaveLength(0) // nothing is e-mailed before the check is solved
    const page = new URL(opened[0]!)
    expect(page.origin + page.pathname).toBe(CAPTCHA.pageUrl)
    const back = new URL(page.searchParams.get('return')!)
    expect(back.hostname).toBe('127.0.0.1')
    expect(back.pathname).toBe(CAPTCHA_PATH)
    const res = await get(`${back.origin}${back.pathname}?token=${encodeURIComponent('tok-from-the-widget')}`)
    expect(res.status).toBe(200)
    expect(res.body).toMatch(/Security check done/)
    await began
    expect(sent).toEqual([{ captchaToken: 'tok-from-the-widget' }])
    ctl.cancel()
  })

  it('only the first token counts, a request without one is refused, and a wrong Host header is not served', async () => {
    const sent: Array<string | undefined> = []
    const { ctl, opened } = setup({}, { sendMagicLink: async (i) => { sent.push(i.captchaToken) } })
    const began = ctl.begin({ kind: 'email', email: 'a@example.com' })
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    const back = new URL(new URL(opened[0]!).searchParams.get('return')!)
    expect((await get(`${back.origin}${back.pathname}`)).status).toBe(400) // no token
    const forged = await new Promise<number>((resolve, reject) => {
      const req = request({ host: back.hostname, port: back.port, path: `${back.pathname}?token=evil`, method: 'GET', headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode ?? 0) })
      req.on('error', reject)
      req.end()
    })
    expect(forged).toBe(404) // DNS rebinding: not our address
    expect((await get(`${back.origin}${back.pathname}?token=first`)).status).toBe(200)
    expect((await get(`${back.origin}${back.pathname}?token=second`)).body).toMatch(/Already done/)
    await began
    expect(sent).toEqual(['first'])
    ctl.cancel()
  })

  it('cancelling while the check is open ends the attempt without e-mailing anyone; so does running out of time', async () => {
    const sendMagicLink = vi.fn(async () => {})
    const a = setup({}, { sendMagicLink })
    const began = a.ctl.begin({ kind: 'email', email: 'a@example.com' })
    await vi.waitFor(() => expect(a.opened).toHaveLength(1))
    a.ctl.cancel()
    await expect(began).rejects.toMatchObject({ code: 'cancelled' })
    const b = setup({ captchaTimeoutMs: 30 }, { sendMagicLink })
    await expect(b.ctl.begin({ kind: 'email', email: 'a@example.com' })).rejects.toMatchObject({ code: 'cancelled', message: expect.stringMatching(/not completed in time/) })
    expect(sendMagicLink).not.toHaveBeenCalled()
  })

  it('without a CAPTCHA nothing changes (no extra browser tab, no token); OAuth sign-in is never gated by it', async () => {
    const sent: Array<string | undefined> = []
    const plain = setup({ captcha: undefined }, { sendMagicLink: async (i) => { sent.push(i.captchaToken) } })
    await plain.ctl.begin({ kind: 'email', email: 'a@example.com' })
    expect(plain.opened).toHaveLength(0)
    expect(sent).toEqual([undefined])
    plain.ctl.cancel()
    const oauth = setup()
    await oauth.ctl.begin({ kind: 'oauth', provider: 'google' })
    expect(oauth.opened).toHaveLength(1)
    expect(new URL(oauth.opened[0]!).pathname).toBe('/auth/v1/authorize') // the provider page, not the CAPTCHA page
    oauth.ctl.cancel()
  })
})
