// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U8 (FIX17's mechanism on OUR account sign-in): the rotating refresh token is never lost or double-spent. Fake provider with single-use refresh tokens, fake clock, in-memory "disk" shared by two managers (two processes).
// No network, no real store, no token in any log.
import { describe, expect, it } from 'vitest'
import type { AuthClient } from '../../src/cloud/auth'
import { CloudError } from '../../src/cloud/errors'
import { createSessionManager } from '../../src/cloud/session'
import type { SessionStore, StoredSession } from '../../src/cloud/types'
import { clock } from './helpers'

function world() {
  const now = clock()
  let n = 0
  let live = 'RT0-0123456789abcdef'
  const asked: string[] = []
  const issue = (): StoredSession => { n++; live = `RT${n}-0123456789abcdef`; return { accessToken: `A${n}.secret-access`, refreshToken: `RT${n}-0123456789abcdef`, expiresAt: now() + 3_600_000, userId: 'user-1' } }
  const auth = { refresh: async (r: string): Promise<StoredSession> => { asked.push(r); if (r !== live) throw new CloudError('auth_failed'); return issue() } } as unknown as AuthClient
  const disk: { value: StoredSession | null; failWrites: boolean; staleReads: number; old: StoredSession | null } = { value: null, failWrites: false, staleReads: 0, old: null }
  const store: SessionStore = {
    load: () => { if (disk.staleReads > 0) { disk.staleReads--; return disk.old } return disk.value },
    save: (s) => { if (disk.failWrites) throw new Error(`disk full while writing ${s.refreshToken} ${s.accessToken}`); disk.value = s },
    clear: () => { disk.value = null },
  }
  const first = issue() // the pair signed in with
  disk.value = first
  const logs: string[] = []
  const manager = () => createSessionManager({ store, auth, now, onError: (m) => void logs.push(m) })
  return { now, auth, asked, disk, store, first, logs, manager, issue }
}

describe('our account sign-in never loses or double-spends its renewal', () => {
  it('1. the renewed pair is on disk before the caller has it; a new process finds it and asks nothing', async () => {
    const w = world()
    const m = w.manager()
    w.now.advance(3_600_000)
    const token = await m.getAccessToken()
    expect(w.disk.value?.accessToken).toBe(token) // written (and read back) before it was returned
    expect(w.disk.value?.refreshToken).toBe('RT2-0123456789abcdef')
    expect(w.asked).toEqual(['RT1-0123456789abcdef'])
    const again = w.manager() // a restart / another process on the same disk
    expect(await again.getAccessToken()).toBe(token)
    expect(w.asked).toEqual(['RT1-0123456789abcdef'])
  })

  it('2. three callers at once spend the token once; a forced refresh that names an already replaced token spends nothing; naming the current one does', async () => {
    const w = world()
    const m = w.manager()
    w.now.advance(3_600_000)
    const [a, b, c] = await Promise.all([m.getAccessToken(), m.getAccessToken(), m.getAccessToken()])
    expect(new Set([a, b, c]).size).toBe(1)
    expect(w.asked).toEqual(['RT1-0123456789abcdef'])
    // the service refused the OLD access token after another request had already renewed: nothing more is spent
    expect(await m.getAccessToken({ forceRefresh: true, stale: w.first.accessToken })).toBe(a)
    expect(w.asked).toEqual(['RT1-0123456789abcdef'])
    // it refused the CURRENT one: that does renew, once
    const next = await m.getAccessToken({ forceRefresh: true, stale: a })
    expect(next).not.toBe(a)
    expect(w.asked).toEqual(['RT1-0123456789abcdef', 'RT2-0123456789abcdef'])
  })

  it('3. a second process that holds the older pair re-reads the store first and spends nothing', async () => {
    const w = world()
    const a = w.manager()
    const b = w.manager()
    expect((await a.current())?.refreshToken).toBe('RT1-0123456789abcdef') // both loaded the first pair
    expect((await b.current())?.refreshToken).toBe('RT1-0123456789abcdef')
    w.now.advance(3_600_000)
    const renewedByB = await b.getAccessToken()
    expect(w.asked).toEqual(['RT1-0123456789abcdef'])
    expect(await a.getAccessToken()).toBe(renewedByB) // A would have spent RT1-0123456789abcdef again (refused): it used B's pair instead
    expect(w.asked).toEqual(['RT1-0123456789abcdef'])
  })

  it('4. "already used": ONE re-read; a newer pair is used silently, otherwise the person is asked to sign in, never a loop, no token in the log', async () => {
    // (a) the store holds a newer pair that the first reads did not show (a second process renewed while we asked)
    const a = world()
    const old = a.disk.value as StoredSession
    const m = a.manager()
    a.now.advance(3_600_000)
    const newer = a.issue() // the provider now accepts only the newer pair's token; RT1-0123456789abcdef is spent
    a.disk.old = old
    a.disk.value = newer
    a.disk.staleReads = 2 // load, and the re-read before spending, still show the old pair
    expect(await m.getAccessToken()).toBe(newer.accessToken)
    expect(a.asked).toEqual(['RT1-0123456789abcdef']) // one refused call, no second renewal
    expect(a.disk.value).toBe(newer)
    expect(a.logs).toEqual([])
    // (b) nothing newer: the sign-in is over, once
    const b = world()
    const m2 = b.manager()
    b.now.advance(3_600_000)
    b.issue() // RT1-0123456789abcdef is spent and nobody stored the replacement
    const e = await m2.getAccessToken().then(() => null, (x: unknown) => x as CloudError)
    expect(e).toBeInstanceOf(CloudError)
    expect((e as CloudError).code).toBe('session_expired')
    expect(b.asked).toEqual(['RT1-0123456789abcdef'])
    expect(b.disk.value).toBeNull()
    const again = await m2.getAccessToken().then(() => null, (x: unknown) => x as CloudError)
    expect((again as CloudError).code).toBe('not_signed_in')
    expect(b.asked).toEqual(['RT1-0123456789abcdef'])
    expect(JSON.stringify([b.logs, String(e)])).not.toMatch(/RT1-0123456789abcdef|secret-access/)
  })

  it('5. a write the store refuses keeps the new pair in memory, logs once without a token, retries at the next use, and never writes over a newer pair', async () => {
    const w = world()
    const m = w.manager()
    w.disk.failWrites = true
    w.now.advance(3_600_000)
    const token = await m.getAccessToken() // the session keeps working
    expect(token).toContain('secret-access')
    expect(w.disk.value?.refreshToken).toBe('RT1-0123456789abcdef') // the store still holds the spent token
    expect(await m.getAccessToken()).toBe(token)
    expect(await m.getAccessToken()).toBe(token)
    expect(w.asked).toEqual(['RT1-0123456789abcdef']) // never spent again
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).not.toMatch(/RT1-0123456789abcdef|RT2-0123456789abcdef|A2|secret-access/)
    w.disk.failWrites = false
    expect(await m.getAccessToken()).toBe(token) // the retry writes it
    expect(w.disk.value?.refreshToken).toBe('RT2-0123456789abcdef')
    expect(w.asked).toEqual(['RT1-0123456789abcdef'])
    // and when another process stored a NEWER pair while ours was unwritten, ours is dropped, not written over it
    const x = world()
    const mx = x.manager()
    x.disk.failWrites = true
    x.now.advance(3_600_000)
    const ours = await mx.getAccessToken()
    x.now.advance(1000)
    const theirs: StoredSession = { accessToken: 'Z.secret-access', refreshToken: 'RZ', expiresAt: x.now() + 3_600_000 * 2, userId: 'user-1' }
    x.disk.failWrites = false
    x.disk.value = theirs
    expect(await mx.getAccessToken()).toBe(theirs.accessToken)
    expect(x.disk.value).toBe(theirs)
    expect(ours).not.toBe(theirs.accessToken)
  })
})
