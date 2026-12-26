// SPDX-License-Identifier: AGPL-3.0-only
// Beta 15: a code sign-in to an address with no confirmed account makes the account through the service's own /otp, which gives it a stand-in password of its own. A project whose shortest
// password is longer than that stand-in (ours: 43) answers weak_password; the client then asks once more as a sign-up with a value nobody knows, so the code sign-up works at any minimum.
import { describe, expect, it } from 'vitest'
import { createAuthClient } from '../../src/cloud/auth'
import { CloudError } from '../../src/cloud/errors'
import { CONFIG } from './helpers'

type Seen = { path: string; body: Record<string, unknown> }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function client(answers: Record<string, Response | (() => Response)>) {
  const seen: Seen[] = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace('/auth/v1', '')
    seen.push({ path, body: init?.body ? JSON.parse(String(init.body)) : {} })
    const a = answers[path]
    return typeof a === 'function' ? a() : (a ?? json(200, {}))
  }) as typeof fetch
  return { auth: createAuthClient({ config: CONFIG, fetch: fetchImpl }), seen }
}
const ASK = { email: 'new.person@example.com', redirectTo: 'http://127.0.0.1:1/acira-auth/callback', challenge: 'pkce-challenge' }
const WEAK = () => json(422, { code: 422, error_code: 'weak_password', msg: 'Password should be at least 43 characters.' })

describe('a code sign-in when the service refuses its own stand-in password (Beta 15)', () => {
  it('asks once more as a sign-up for the same address, with the same PKCE challenge and a 64-character value nobody knows', async () => {
    const { auth, seen } = client({ '/otp': WEAK, '/signup': json(200, { id: 'u1' }) })
    await expect(auth.sendMagicLink(ASK)).resolves.toBeUndefined()
    expect(seen.map((s) => s.path)).toEqual(['/otp', '/signup'])
    const up = seen[1]!.body
    expect(up.email).toBe(ASK.email)
    expect(up.code_challenge).toBe('pkce-challenge')
    expect(up.code_challenge_method).toBe('s256')
    expect(String(up.password)).toMatch(/^[0-9a-f]{64}$/)
  })
  it('the value is new every time', async () => {
    const a = client({ '/otp': WEAK }), b = client({ '/otp': WEAK })
    await a.auth.sendMagicLink(ASK); await b.auth.sendMagicLink(ASK)
    expect(a.seen[1]!.body.password).not.toBe(b.seen[1]!.body.password)
  })
  it('carries the solved security check to the sign-up too', async () => {
    const { auth, seen } = client({ '/otp': WEAK })
    await auth.sendMagicLink({ ...ASK, captchaToken: 'solved' })
    expect(seen[1]!.body.gotrue_meta_security).toEqual({ captcha_token: 'solved' })
  })
  it('an ordinary answer asks nothing more', async () => {
    const { auth, seen } = client({ '/otp': json(200, {}) })
    await auth.sendMagicLink(ASK)
    expect(seen.map((s) => s.path)).toEqual(['/otp'])
  })
  it('any other refusal asks nothing more and is told as before', async () => {
    const { auth, seen } = client({ '/otp': json(422, { error_code: 'email_address_invalid' }) })
    await expect(auth.sendMagicLink(ASK)).rejects.toMatchObject({ code: 'auth_failed', message: 'That email address was not accepted.' })
    expect(seen.map((s) => s.path)).toEqual(['/otp'])
  })
  it('a refused sign-up is told like a refused code sign-in: too many, closed, or failed', async () => {
    const busy = client({ '/otp': WEAK, '/signup': json(429, {}) })
    await expect(busy.auth.sendMagicLink(ASK)).rejects.toMatchObject({ code: 'rate_limited' })
    const closed = client({ '/otp': WEAK, '/signup': json(422, { error_code: 'signup_disabled' }) })
    await expect(closed.auth.sendMagicLink(ASK)).rejects.toMatchObject({ code: 'no_account' })
    const failed = client({ '/otp': WEAK, '/signup': json(422, { error_code: 'weak_password' }) })
    const err = await failed.auth.sendMagicLink(ASK).catch((e) => e)
    expect(err).toBeInstanceOf(CloudError)
    expect(err.code).toBe('auth_failed')
    expect(failed.seen.map((s) => s.path)).toEqual(['/otp', '/signup'])
  })
})
