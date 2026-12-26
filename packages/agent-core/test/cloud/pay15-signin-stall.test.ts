// SPDX-License-Identifier: AGPL-3.0-only
// PAY15 review, second round: a sign-in service that starts its answer and never ends it has given no answer. Every call to it ends at its usual limit, and a renewal that got stuck this way does not hold the calls after it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAuthClient } from '../../src/cloud/auth'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CONFIG, gotrueSession, json, session } from './helpers'

const LIMIT = 8_500
const RENEWAL_LIMIT = 30_500
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The status and the first bytes are there, the rest never comes (and the connection ignores the abort). */
const stuck = (status = 200) => new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"access_token":')) } }), { status, headers: { 'content-type': 'application/json' } })
const client = (answer: (url: string) => Response) => createAuthClient({ config: CONFIG, fetch: (async (input: RequestInfo | URL) => answer(String(input))) as typeof fetch })
async function after<T>(p: Promise<T>, ms: number): Promise<{ value?: T; code?: string; pending?: true }> {
  let out: { value?: T; code?: string; pending?: true } = { pending: true }
  p.then((value) => { out = { value } }, (e: { code?: string }) => { out = { code: e.code ?? 'no code' } })
  await vi.advanceTimersByTimeAsync(ms)
  return out
}
const who = { email: 'jordan@example.com' }

describe('PAY15: an answer that starts and never ends', () => {
  for (const status of [200, 422]) {
    it(`every call of a sign-in ends within eight seconds (${status})`, async () => {
      const auth = client(() => stuck(status))
      expect(await after(auth.passwordSignIn({ ...who, authKey: 'k' }), LIMIT), 'password').toEqual({ code: 'network' })
      expect(await after(auth.verifyEmailCode({ ...who, token: '123456', type: 'signup' }), LIMIT), 'mailed code').toEqual({ code: 'network' })
      expect(await after(auth.exchangeCode({ code: 'c', verifier: 'v' }), LIMIT), 'provider').toEqual({ code: 'network' })
      expect(await after(auth.hasSecondStep('t'), LIMIT), 'second step').toEqual({ code: 'network' })
      expect(await after(auth.hasKeyRows('t'), LIMIT), 'key rows').toEqual({ code: 'network' })
    })
  }
  it('also when only the second-step check after a good password gets stuck', async () => {
    const auth = client((url) => (url.includes('/token') ? json(gotrueSession(1, Date.now())) : url.includes('/logout') ? new Response(null, { status: 204 }) : stuck()))
    expect(await after(auth.passwordSignIn({ ...who, authKey: 'k' }), LIMIT)).toEqual({ code: 'network' })
  })
  it('the key rows: also when no answer comes at all', async () => {
    const auth = createAuthClient({ config: CONFIG, fetch: (() => new Promise(() => undefined)) as typeof fetch })
    expect(await after(auth.hasKeyRows('t'), LIMIT)).toEqual({ code: 'network' })
  })
  it('a renewal that got stuck ends at its own limit, and the next call renews again and works', async () => {
    let asked = 0
    const auth = client((url) => { if (!url.includes('refresh_token')) return json({}); return ++asked === 1 ? stuck() : json(gotrueSession(2, Date.now())) })
    const store = memorySessionStore(session(Date.now(), { expiresAt: Date.now() - 1 }))
    const mgr = createSessionManager({ store, auth })
    const first = mgr.getAccessToken()
    expect((await after(first, LIMIT)).pending).toBe(true) // waited for longer than other calls: its answer must not be lost
    const second = mgr.getAccessToken() // shares the renewal under way
    expect(await Promise.all([after(first, RENEWAL_LIMIT), after(second, RENEWAL_LIMIT)])).toEqual([{ code: 'network' }, { code: 'network' }])
    expect(asked).toBe(1)
    expect(await after(mgr.getAccessToken(), 0)).toEqual({ value: 'access-2' })
    expect(store.value()?.accessToken).toBe('access-2')
  })
  it('an answer in time is read whole, an empty one too, and no timer is left behind', async () => {
    const auth = client((url) => (url.includes('/logout') ? new Response(null, { status: 204 }) : json(gotrueSession(1, Date.now()))))
    expect((await auth.exchangeCode({ code: 'c', verifier: 'v' })).accessToken).toBe('access-1')
    await auth.signOut('t')
    expect(vi.getTimerCount()).toBe(0)
  })
})
