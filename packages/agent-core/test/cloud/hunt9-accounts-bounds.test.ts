// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (O5, O7, ruled 17 Dec 2026 by the team): the accounts service, bounded.
//   O5: no deadline on the accounts-service calls: one stalled request (a renewal, the plan read) stalled every cloud call of that profile until the platform's own timeout. Now 15 s, with plain words. The model calls
//       through the Acira AI proxy are not bounded here (they have their own stall guard), and the deadline is only on the wait for the answer to START: a body that streams is never cut.
//   O7: entitlement numbers out of range (0, negative, fractional, Infinity) are the Free defaults; the wait for a paid plan backs off (3, 6, 12 ... at most 30 s, for 10 minutes); a second password submit while
//       one is on its way is ignored (it made a second session the first one never ended).
import { describe, expect, it } from 'vitest'
import { createAccountService, memorySnapshotCache } from '../../src/cloud/account'
import { createAuthClient, type AuthClient } from '../../src/cloud/auth'
import { createCloudFetch } from '../../src/cloud/fetch'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { createSignIn } from '../../src/cloud/signin'
import type { StoredSession } from '../../src/cloud/types'
import { CONFIG, clock, entitlementsBody, fakeFetch, json, session } from './helpers'

/** a fetch that never answers (but honours its signal, as a real one does) */
const stalled = (seen: string[] = []) => (async (input: RequestInfo | URL, init?: RequestInit) => {
  seen.push(String(input))
  const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' })
  if (init?.signal?.aborted) throw abortError() // as a real fetch does
  return await new Promise<Response>((_, reject) => { init?.signal?.addEventListener('abort', () => reject(abortError())) })
}) as typeof fetch

describe('HUNT9 (O5): a deadline on the accounts-service calls', () => {
  it('the sign-in service: a call that never answers fails after the deadline with plain words', async () => {
    const auth = createAuthClient({ config: CONFIG, fetch: stalled(), deadlineMs: 80 } as never)
    const t0 = Date.now()
    await expect(auth.refresh('refresh-1')).rejects.toMatchObject({ code: 'network', message: expect.stringMatching(/didn't answer in time/) })
    expect(Date.now() - t0).toBeLessThan(2_000)
  })
  it('a renewal that stalls no longer stalls the session: a token that is still valid is used', async () => {
    const now = clock()
    const store = memorySessionStore(session(now(), { accessToken: 'still-good', expiresAt: now() + 30_000 }))
    const mgr = createSessionManager({ store, auth: createAuthClient({ config: CONFIG, fetch: stalled(), now, deadlineMs: 80 } as never), now })
    expect(await mgr.getAccessToken()).toBe('still-good')
  })
  it('the cloud fetch: an accounts call that never answers fails after the deadline; the caller\'s own Stop is still its own', async () => {
    const f = createCloudFetch({ functionsUrl: CONFIG.functionsUrl, session: { getAccessToken: async () => 'tok' }, fetch: stalled(), deadlineMs: 80 } as never)
    await expect(f(`${CONFIG.functionsUrl}/entitlements`)).rejects.toMatchObject({ code: 'network', message: expect.stringMatching(/didn't answer in time/) })
    const ac = new AbortController()
    const p = f(`${CONFIG.functionsUrl}/entitlements`, { signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('the model calls through the AI proxy are not bounded here, and a slow answer inside the deadline is fine', async () => {
    let n = 0
    const slow = (async () => { n++; await new Promise((r) => setTimeout(r, 150)); return json({ ok: true }) }) as typeof fetch
    const f = createCloudFetch({ functionsUrl: CONFIG.functionsUrl, session: { getAccessToken: async () => 'tok' }, fetch: slow, deadlineMs: 80 } as never)
    expect((await f(`${CONFIG.functionsUrl}/ai-proxy/v1/chat/completions`, { method: 'POST', body: '{}' })).status).toBe(200)
    const g = createCloudFetch({ functionsUrl: CONFIG.functionsUrl, session: { getAccessToken: async () => 'tok' }, fetch: slow, deadlineMs: 1_000 } as never)
    expect((await g(`${CONFIG.functionsUrl}/entitlements`)).status).toBe(200)
    expect(n).toBe(2)
  })
  it('the deadline is on the start of the answer only: a body read after the headers is never cut', async () => {
    const streamed = (async () => new Response(new ReadableStream({ async start(c) { c.enqueue(new TextEncoder().encode('{"a":')); await new Promise((r) => setTimeout(r, 200)); c.enqueue(new TextEncoder().encode('1}')); c.close() } }), { status: 200 })) as typeof fetch
    const f = createCloudFetch({ functionsUrl: CONFIG.functionsUrl, session: { getAccessToken: async () => 'tok' }, fetch: streamed, deadlineMs: 80 } as never)
    const res = await f(`${CONFIG.functionsUrl}/entitlements`)
    expect(await res.json()).toEqual({ a: 1 })
  })
})

describe('HUNT9 (O7): entitlement numbers out of range', () => {
  const read = async (over: Record<string, unknown>) => {
    const now = clock()
    const f = fakeFetch((c) => (/\/entitlements/.test(c.url) ? json(entitlementsBody({ entitlements: { ...entitlementsBody().entitlements, ...over } })) : json({})))
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache: memorySnapshotCache(), minIntervalMs: 0 })
    return (await account.refresh({ force: true })).entitlements
  }
  it('silly parallel-worker and schedule numbers are the Free defaults', async () => {
    for (const bad of [0, -2, 1.5, Number.POSITIVE_INFINITY, 1e9]) expect((await read({ maxParallelWorkers: bad })).maxParallelWorkers, String(bad)).toBe(1)
    for (const bad of [-2, 1.5, 1e9]) expect((await read({ maxSchedules: bad })).maxSchedules, String(bad)).toBe(3)
    expect((await read({ maxSchedules: 0 })).maxSchedules, 'no schedules at all is a plan').toBe(0)
  })
  it('a number JSON reads as Infinity (1e309) is a Free default too', async () => {
    const now = clock()
    const text = JSON.stringify(entitlementsBody()).replace('"maxParallelWorkers":3', '"maxParallelWorkers":1e309,"maxSchedules":1e309')
    const f = fakeFetch((c) => (/\/entitlements/.test(c.url) ? new Response(text, { status: 200, headers: { 'content-type': 'application/json' } }) : json({})))
    const mgr = createSessionManager({ store: memorySessionStore(session(now())), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const e = (await createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache: memorySnapshotCache(), minIntervalMs: 0 }).refresh({ force: true })).entitlements
    expect(e.maxParallelWorkers).toBe(1)
    expect(e.maxSchedules).toBe(3)
  })
  it('sound numbers are kept, and no schedule cap stays no cap', async () => {
    const e = await read({ maxParallelWorkers: 3, maxSchedules: 25 })
    expect(e.maxParallelWorkers).toBe(3)
    expect(e.maxSchedules).toBe(25)
    const u = await read({ maxParallelWorkers: 5 })
    expect(u.maxSchedules).toBeUndefined()
  })
})

describe('HUNT9 (O7): the wait for a paid plan backs off', () => {
  it('3, 6, 12, 24, then every 30 s, for 10 minutes', async () => {
    const now = clock()
    const waits: number[] = []
    const f = fakeFetch((c) => (/\/entitlements/.test(c.url) ? json(entitlementsBody({ account: { ...entitlementsBody().account, plan: 'free' } })) : json({})))
    const mgr = createSessionManager({ store: memorySessionStore(session(now(), { expiresAt: now() + 86_400_000 })), auth: createAuthClient({ config: CONFIG, fetch: f, now }), now })
    const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, now, cache: memorySnapshotCache(), minIntervalMs: 0, sleep: async (ms: number) => { waits.push(ms); now.advance(ms) } })
    await account.refresh({ force: true })
    const before = f.calls.length
    await account.waitForPlanChange()
    expect(waits.slice(0, 6)).toEqual([3_000, 6_000, 12_000, 24_000, 30_000, 30_000])
    expect(Math.max(...waits)).toBe(30_000)
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(10 * 60_000 + 30_000)
    const reconciles = f.calls.slice(before).filter((c) => /reconcile=1/.test(c.url)).length
    expect(reconciles, 'Stripe asked every 3 s for ten minutes').toBeLessThan(30)
  })
})

describe('HUNT9 (O7): a second password submit while one is on its way', () => {
  it('is ignored: one call to the service, one session, both submits get it', async () => {
    let release!: (s: StoredSession) => void
    let calls = 0
    const auth = { passwordSignIn: async () => { calls++; return await new Promise<StoredSession>((r) => { release = r }) }, signOut: async () => undefined } as unknown as AuthClient
    const store = memorySessionStore()
    const ctl = createSignIn({ auth, session: createSessionManager({ store, auth }), openExternal: () => undefined })
    const m = { kind: 'password', email: 'jordan@example.com', authKey: 'k'.repeat(64) } as const
    const a = ctl.begin(m as never)
    await new Promise((r) => setTimeout(r, 5))
    const b = ctl.begin(m as never)
    await new Promise((r) => setTimeout(r, 5))
    release(session(0, { accessToken: 'one' }))
    const [ra, rb] = await Promise.all([a, b])
    expect(calls).toBe(1)
    expect(await ra.completion).toMatchObject({ accessToken: 'one' })
    expect(await rb.completion).toMatchObject({ accessToken: 'one' })
    expect(store.value()?.accessToken).toBe('one')
  })
  it('a submit after the first one finished is a new sign-in', async () => {
    let calls = 0
    const auth = { passwordSignIn: async () => { calls++; return session(0, { accessToken: `s${calls}` }) }, signOut: async () => undefined } as unknown as AuthClient
    const store = memorySessionStore()
    const ctl = createSignIn({ auth, session: createSessionManager({ store, auth }), openExternal: () => undefined })
    const m = { kind: 'password', email: 'jordan@example.com', authKey: 'k'.repeat(64) } as const
    await ctl.begin(m as never)
    await ctl.begin(m as never)
    expect(calls).toBe(2)
    expect(store.value()?.accessToken).toBe('s2')
  })
})
