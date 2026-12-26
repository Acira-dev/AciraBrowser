// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U8: the sign-in token is bound to OUR accounts service on the device too. A token whose issuer / audience are not this service's is never stored (sign-in, code exchange and refresh all refuse it), and the session is
// sent only to the configured functions address (a look-alike host gets nothing). No network: fetch is injected.
import { describe, expect, it } from 'vitest'
import { createAuthClient, jwtClaims, tokenIsOurs } from '../../src/cloud/auth'
import { createCloudFetch } from '../../src/cloud/fetch'
import { CONFIG, clock, json } from './helpers'

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (claims: Record<string, unknown>) => `${b64u({ alg: 'ES256', typ: 'JWT' })}.${b64u(claims)}.c2ln`
const ISS = `${CONFIG.supabaseUrl}/auth/v1`
const OURS = { iss: ISS, aud: 'authenticated', sub: 'user-1' }
const body = (access: string) => ({ access_token: access, refresh_token: 'refresh-2', expires_in: 3600, user: { id: 'user-1', email: 'jordan@example.com' } })

describe('a token of another issuer or audience is never kept', () => {
  const client = (access: string) => createAuthClient({ config: CONFIG, now: clock(), fetch: (async () => json(body(access))) as typeof fetch })

  it('our own token is kept, by the refresh, the code exchange and the e-mail code alike', async () => {
    const c = client(jwt(OURS))
    for (const s of [await c.refresh('r'), await c.exchangeCode({ code: 'c', verifier: 'v' }), await c.verifyEmailCode({ email: 'jordan@example.com', token: '123456' })]) expect(s.accessToken).toBe(jwt(OURS))
  })

  it('another issuer: refused as an invalid answer, on every path, and no token is in the error', async () => {
    for (const iss of ['https://evil.test/auth/v1', `${ISS}.evil.test`, `${ISS}/`, undefined]) {
      const token = jwt({ ...OURS, iss })
      const c = client(token)
      for (const call of [() => c.refresh('r'), () => c.exchangeCode({ code: 'c', verifier: 'v' }), () => c.verifyEmailCode({ email: 'jordan@example.com', token: '123456' })]) {
        const e = await call().then(() => null, (x: unknown) => x as { code?: string; message?: string })
        expect(e?.code, String(iss)).toBe('invalid_response')
        expect(JSON.stringify(e)).not.toContain(token)
      }
    }
  })

  it('another audience: refused; an audience list that includes ours is fine', async () => {
    const e = await client(jwt({ ...OURS, aud: 'another-service' })).refresh('r').then(() => null, (x: unknown) => x as { code?: string })
    expect(e?.code).toBe('invalid_response')
    expect((await client(jwt({ ...OURS, aud: ['x', 'authenticated'] })).refresh('r')).accessToken).toBeTruthy()
  })

  it('claims are read, never trusted; a token that is not a JWT has none to check (the services accept only JWTs)', () => {
    expect(jwtClaims('access-1')).toBeNull()
    expect(jwtClaims('a.%%%.c')).toBeNull()
    expect(jwtClaims(jwt(OURS))?.sub).toBe('user-1')
    expect(tokenIsOurs('access-1', { issuer: ISS, audience: 'authenticated' })).toBe(true)
    expect(tokenIsOurs(jwt({ ...OURS, iss: 'x' }), { issuer: ISS, audience: 'authenticated' })).toBe(false)
  })
})

describe('the session goes only to the configured functions address', () => {
  it('a look-alike host, another origin and another scheme get no Authorization header; the real address does', async () => {
    const seen: Array<{ url: string; auth: string | null }> = []
    const base = (async (input: RequestInfo | URL, init?: RequestInit) => { seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') }); return json({ ok: true }) }) as typeof fetch
    const f = createCloudFetch({ functionsUrl: CONFIG.functionsUrl, session: { getAccessToken: async () => 'secret-access-token' }, fetch: base, randomId: () => 'id-1' })
    await f(`${CONFIG.functionsUrl}/entitlements`)
    for (const other of ['http://127.0.0.1:54422/functions/v1/entitlements', 'http://127.0.0.1.evil.test:54421/functions/v1/entitlements', 'https://127.0.0.1:54421/functions/v1/entitlements', 'https://evil.test/?u=http://127.0.0.1:54421/functions/v1/', 'http://127.0.0.1:54421@evil.test/functions/v1/entitlements']) await f(other)
    expect(seen[0]).toEqual({ url: `${CONFIG.functionsUrl}/entitlements`, auth: 'Bearer secret-access-token' })
    for (const s of seen.slice(1)) expect(s.auth, s.url).toBeNull()
  })
})
