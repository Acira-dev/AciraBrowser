// SPDX-License-Identifier: AGPL-3.0-only
// PAY9: the server is gone (a connection that never answers). Every account call ends within about eight seconds with the "cannot be reached" code, whatever it had to wait for first; signing out never hangs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAccountService } from '../../src/cloud/account'
import { createAuthClient } from '../../src/cloud/auth'
import { createSessionManager, memorySessionStore } from '../../src/cloud/session'
import { CONFIG, entitlementsBody, json, session } from './helpers'

const LIMIT = 8_500
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** Answers until `gone`, then never again (also ignores the abort signal when `deaf`, as some networks stacks do). */
function world(opts: { expired?: boolean; deaf?: boolean } = {}) {
  let gone = false
  const urls: string[] = []
  const f = ((input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input))
    if (!gone) return Promise.resolve(json(entitlementsBody()))
    return new Promise<Response>((_, reject) => { if (!opts.deaf) init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))) })
  }) as typeof fetch
  const store = memorySessionStore(session(Date.now()))
  const mgr = createSessionManager({ store, auth: createAuthClient({ config: CONFIG, fetch: f }) })
  const account = createAccountService({ config: CONFIG, session: mgr, fetch: f, minIntervalMs: 0 })
  return { account, mgr, store, urls, away: () => { gone = true; urls.length = 0 } }
}
/** What a promise has become after `ms` of (fake) time. */
async function after<T>(p: Promise<T>, ms: number): Promise<{ value?: T; code?: string; pending?: true }> {
  let out: { value?: T; code?: string; pending?: true } = { pending: true }
  p.then((value) => { out = { value } }, (e: { code?: string }) => { out = { code: e.code ?? 'no code' } })
  await vi.advanceTimersByTimeAsync(ms)
  return out
}

describe('the server does not answer', () => {
  for (const deaf of [false, true]) {
    it(`"Check again" ends within eight seconds and the last known plan is kept (${deaf ? 'the connection ignores the abort' : 'the connection is dropped'})`, async () => {
      const w = world({ deaf })
      await w.account.refresh({ force: true })
      w.away()
      const r = await after(w.account.restorePurchase(), LIMIT)
      expect(r.pending).toBeUndefined()
      expect(r.value).toMatchObject({ reachable: false, fromCache: true, account: { plan: 'pro' } })
    })
  }
  it('a press while a background read is still waiting does not wait twice', async () => {
    const w = world()
    await w.account.refresh({ force: true })
    w.away()
    void w.account.refresh({ force: true })
    const forced = after(w.account.refresh({ force: true }), 0)
    await forced
    const check = w.account.restorePurchase()
    const r = await after(check, LIMIT)
    expect(r.value).toMatchObject({ reachable: false })
    expect(w.urls).toHaveLength(1)
  })
  for (const [name, call] of [
    ['Upgrade', (w: ReturnType<typeof world>) => w.account.startCheckout('plus')],
    ['Manage billing', (w: ReturnType<typeof world>) => w.account.openPortal()],
    ['Accept the terms', (w: ReturnType<typeof world>) => w.account.acceptTerms()],
  ] as const) {
    it(`${name} fails as "network" within eight seconds, and the account is shown as not reachable`, async () => {
      const w = world()
      await w.account.refresh({ force: true })
      w.away()
      expect(await after(call(w) as Promise<unknown>, LIMIT)).toEqual({ code: 'network' })
      expect(w.account.snapshot()).toMatchObject({ reachable: false, fromCache: true, account: { signedIn: true, plan: 'pro' } })
    })
  }
  it('deleting the account and the export get longer (the server works with Stripe first), but they end too', async () => {
    const w = world()
    await w.account.refresh({ force: true })
    w.away()
    const gone = w.account.deleteAccount()
    expect((await after(gone, LIMIT)).pending).toBe(true)
    expect(await after(gone, 30_000)).toEqual({ code: 'network' })
    expect(w.store.value()).not.toBeNull()
  })
  it('signing out is done within three seconds', async () => {
    const w = world({ deaf: true })
    w.away()
    expect((await after(w.mgr.signOut(), 3_000)).pending).toBeUndefined()
    expect(w.store.value()).toBeNull()
  })
  it('a sign-in that gets no answer ends within eight seconds', async () => {
    const w = world({ deaf: true })
    w.away()
    const auth = createAuthClient({ config: CONFIG, fetch: (() => new Promise(() => undefined)) as typeof fetch })
    expect(await after(auth.verifyEmailCode({ email: 'a@example.com', token: '123456', type: 'signup' }), LIMIT)).toEqual({ code: 'network' })
    // the renewal of a sign-in is waited for longer: its answer must not be lost
    const renewal = auth.refresh('r1')
    expect((await after(renewal, LIMIT)).pending).toBe(true)
    expect(await after(renewal, 30_000)).toEqual({ code: 'network' })
  })
  it('an answer in time is used, and leaves no timer behind', async () => {
    const w = world()
    await w.account.refresh({ force: true })
    expect(vi.getTimerCount()).toBe(0)
  })
})
