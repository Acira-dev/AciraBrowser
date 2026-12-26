// SPDX-License-Identifier: AGPL-3.0-only
// ACCT3 (Beta 15 payments pick-up): a sign-in answers only once the account shows it. The account learns of a new session from the session itself and reads the server in
// the background; the sign-in used to answer before that read came back, so a task started in that instant was refused "Sign in to Acira first" (test/integration
// acct3-profiles: B's first task after B signed in). Now signIn and verifyCode wait for that read, and when it has not come back within the call limit the account says
// "signed in" from the session itself (the plan follows with the read).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCloud } from '../../src/cloud'
import { memorySessionStore } from '../../src/cloud/session'
import { CALL_LIMIT_MS } from '../../src/cloud/limit'
import { entitlementsBody, fakeFetch, gotrueSession, json } from './helpers'

const ENV = { ACIRA_CLOUD_URL: 'http://127.0.0.1:54421', ACIRA_CLOUD_ANON_KEY: 'anon-fixture' }
const PASSWORD = { kind: 'password', email: 'jordan@example.com', authKey: 'k'.repeat(64) } as never // the panel derives the key from the password (cloud-auth prepareSignIn)
const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' })

function cloudWith(entitlements: (signal?: AbortSignal | null) => Promise<Response>) {
  let n = 0
  const f = fakeFetch(async (call) => {
    if (call.url.includes('grant_type=password')) return json({ ...gotrueSession(++n, Date.now()), user: { id: 'user-1', email: 'jordan@example.com' } })
    if (call.url.includes('/auth/v1/user')) return json({ id: 'user-1', email: 'jordan@example.com', factors: [] })
    if (call.url.includes('/rest/v1/account_keys')) return json([])
    if (call.url.includes('/entitlements')) return json({}) // recorded only: the answer comes from `entitlements` below, with the call's signal
    return json({}, 404)
  })
  // the stalled read needs the call's signal, which fakeFetch does not hand on: wrap it
  const withSignal = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/entitlements')) { await f(input, init); return entitlements(init?.signal) }
    return f(input, init)
  }) as typeof fetch
  return createCloud({ env: ENV, fileConfig: null, store: memorySessionStore(null), openExternal: () => undefined, fetch: withSignal })
}

afterEach(() => { vi.useRealTimers() })

describe('ACCT3: a sign-in answers only once the account shows it', () => {
  it('a slow read: when signIn returns, the account is signed in with its plan', async () => {
    const cloud = cloudWith(async () => { await new Promise((r) => setTimeout(r, 150)); return json(entitlementsBody()) })
    await cloud.signIn(PASSWORD)
    expect(cloud.account.snapshot().account.signedIn).toBe(true)
    expect(cloud.account.snapshot().account.plan).toBe('pro')
  })

  it('a read that never answers: after the call limit the account says signed in from the session (unreachable), and signIn answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const cloud = cloudWith((signal) => new Promise<Response>((_, reject) => { if (signal?.aborted) reject(aborted()); signal?.addEventListener('abort', () => reject(aborted())) }))
    let done = false
    const p = cloud.signIn(PASSWORD).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(CALL_LIMIT_MS - 100)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await p
    expect(done).toBe(true)
    expect(cloud.account.snapshot().account.signedIn).toBe(true)
    expect(cloud.account.snapshot().account.userId).toBe('user-1')
  })
})
