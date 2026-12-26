// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (agent bug hunt, 17 Dec 2026): a token renewal that is on its way when the person signs out (or signs out and in with another account) must never be written or announced afterwards. It was: sign-out cleared the
// session in memory and on disk, then the renewal landed, wrote the new pair back and told every listener "signed in", so the person was signed in again with no action of theirs (and the old account's pair could overwrite a
// new account's). Fake provider with single-use renewal tokens, fake clock, in-memory "disk". No network, no token in any log.
import { describe, expect, it } from 'vitest'
import type { AuthClient } from '../../src/cloud/auth'
import { CloudError } from '../../src/cloud/errors'
import { createSessionManager } from '../../src/cloud/session'
import type { SessionStore, StoredSession } from '../../src/cloud/types'
import { createRotatingPair } from '../../src/auth/rotating-pair'
import { clock } from './helpers'

function world() {
  const now = clock()
  let n = 0
  const issue = (user = 'user-A'): StoredSession => { n++; return { accessToken: `A${n}.secret-access`, refreshToken: `RT${n}-0123456789abcdef`, expiresAt: now() + 3_600_000, userId: user } }
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  const asked: string[] = []
  const auth = {
    refresh: async (r: string): Promise<StoredSession> => { asked.push(r); await held; return issue('user-A') }, // the renewal is on its way until the test releases it
    signOut: async () => undefined,
  } as unknown as AuthClient
  const disk: { value: StoredSession | null } = { value: null }
  const store: SessionStore = { load: () => disk.value, save: (s) => { disk.value = s }, clear: () => { disk.value = null } }
  disk.value = issue('user-A')
  const m = createSessionManager({ store, auth, now })
  const seen: Array<string | null> = []
  m.onChange((s) => { seen.push(s ? s.userId ?? '?' : null) })
  return { now, m, disk, seen, asked, release, issue }
}
const tick = () => new Promise<void>((r) => setTimeout(r, 10))

describe('HUNT3: a renewal on its way never outlives the sign-out', () => {
  it('sign-out while the renewal is on its way: nothing is written back, nobody is told "signed in", the next ask is "not signed in"', async () => {
    const w = world()
    w.now.advance(3_600_000) // the access token is due: the next ask renews it
    const asking = w.m.getAccessToken().then((t) => ({ t }), (e: unknown) => ({ e }))
    await tick()
    expect(w.asked.length).toBe(1)
    await w.m.signOut()
    expect(w.disk.value).toBeNull()
    w.release()
    const out = await asking
    expect('t' in out, 'the caller got a token of a session that was signed out').toBe(false)
    expect((out as { e: unknown }).e).toMatchObject({ code: 'not_signed_in' })
    expect(w.disk.value, 'the session was written back to disk after the sign-out').toBeNull()
    expect(w.seen, 'listeners were told "signed in" after the sign-out').toEqual([null])
    expect(await w.m.current()).toBeNull()
    await expect(w.m.getAccessToken()).rejects.toMatchObject({ code: 'not_signed_in' })
  })

  it('sign-out, then sign-in with ANOTHER account, while the old renewal is on its way: the new account stays, the old pair is never stored', async () => {
    const w = world()
    w.now.advance(3_600_000)
    const asking = w.m.getAccessToken().then((t) => ({ t }), (e: unknown) => ({ e }))
    await tick()
    await w.m.signOut()
    const b: StoredSession = { accessToken: 'B1.secret-access', refreshToken: 'RTB-0123456789abcdef', expiresAt: w.now() + 3_600_000, userId: 'user-B' }
    await w.m.setSession(b)
    w.release()
    const out = await asking
    // PAY15 review 2 (A, 25 Dec): the request was started as user-A, so it ends without a token at all: never A's (REVIEW), and never B's either (a request is sent as the person who started it, or not at all)
    expect((out as { e?: { code?: string } }).e?.code, 'never the old account\'s token, nor the new one\'s').toBe('not_signed_in')
    expect(w.disk.value?.userId).toBe('user-B')
    expect((await w.m.current())?.userId).toBe('user-B')
    expect(await w.m.getAccessToken()).toBe('B1.secret-access')
    expect(w.seen).toEqual([null, 'user-B'])
  })

  it('a renewal with no sign-out in between is written and announced as before', async () => {
    const w = world()
    w.now.advance(3_600_000)
    const asking = w.m.getAccessToken()
    await tick()
    w.release()
    const t = await asking
    expect(t).toMatch(/^A2\./)
    expect(w.disk.value?.accessToken).toBe(t)
    expect(w.seen).toEqual(['user-A'])
  })

  it('a network failure of the renewal after a sign-out does not hand back the signed-out token', async () => {
    const now = clock()
    const disk: { value: StoredSession | null } = { value: { accessToken: 'A1.secret-access', refreshToken: 'RT1-0123456789abcdef', expiresAt: now() + 30_000, userId: 'user-A' } }
    let fail!: () => void
    const failing = new Promise<void>((r) => { fail = r })
    const auth = { refresh: async () => { await failing; throw new CloudError('network') }, signOut: async () => undefined } as unknown as AuthClient
    const m = createSessionManager({ store: { load: () => disk.value, save: (s) => { disk.value = s }, clear: () => { disk.value = null } }, auth, now })
    const asking = m.getAccessToken().then((t) => ({ t }), (e: unknown) => ({ e })) // due within the minute: renewed
    await tick()
    await m.signOut()
    fail()
    const out = await asking
    expect('t' in out).toBe(false)
    expect(disk.value).toBeNull()
  })
})

describe('HUNT3: the token pair itself (shared by the workspace sign-ins)', () => {
  it('clear() during a renewal: the renewed pair is neither kept, written nor announced', async () => {
    let t = 0
    const now = () => t
    const disk: { v: { a: string; r: string; e: number } | null } = { v: { a: 'a1', r: 'r1-xxxxxxxx', e: 10 } }
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const told: string[] = []
    const pair = createRotatingPair<{ a: string; r: string; e: number }>({
      read: () => disk.v, write: (p) => { disk.v = p }, renew: async () => { await held; return { a: 'a2', r: 'r2-xxxxxxxx', e: 999_999 } },
      isRefused: () => false, access: (p) => p.a, renewal: (p) => p.r, expiresAt: (p) => p.e, now, onChange: (p) => { told.push(p.a) },
    })
    await pair.load()
    const getting = pair.get().then(() => 'got', () => 'refused')
    await tick()
    pair.clear(); disk.v = null
    release()
    expect(await getting).toBe('refused')
    expect(pair.peek()).toBeNull()
    expect(disk.v).toBeNull()
    expect(told).toEqual([])
  })
})
