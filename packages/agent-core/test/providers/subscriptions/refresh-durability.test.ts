// SPDX-License-Identifier: AGPL-3.0-only
// FIX17 (A): a renewed sign-in is never lost. The provider's refresh token is SINGLE USE (OpenAI answers 401 `refresh_token_reused` the second time), so
// the new pair must be on disk before anything uses it, one refresh at a time, a second process must not spend a token another one already spent, a
// "reused" answer re-reads the store once, and a write the disk refuses must not cost the running session its pair.
// No network: a fake provider (single-use refresh tokens), a fake clock, an in-memory "disk" shared by every "process" (service instance). Made-up token values only.
import { afterEach, describe, expect, it } from 'vitest'
import type { Store } from '../../../src/contracts'
import { createSubscriptionService, setSubscriptionRuntime } from '../../../src/providers/subscriptions'
import type { SubscriptionCredential } from '../../../src/providers/subscriptions/defs'
import type { FetchLike } from '../../../src/providers/subscriptions/oauth-util'
import { MemStore } from '../../runtime/helpers'
import { fakeSecretBox, memSettings } from './mock-servers'

const ID = 'chatgpt-codex' as const
const TOKEN_URL = 'https://auth.openai.com/oauth/token'
const T0 = 1_800_000_000_000

const services: Array<{ dispose(): void }> = []
afterEach(() => {
  for (const s of services.splice(0)) s.dispose()
  setSubscriptionRuntime(undefined)
})

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** The provider: every refresh token works ONCE; the second use is `401 refresh_token_reused`, exactly as the real one answers. */
function fakeProvider(firstRefresh: string) {
  let current = firstRefresh
  let n = 0
  const presented: string[] = []
  let beforeAnswer: (() => void) | undefined
  const fetch: FetchLike = async (input, init) => {
    if (String(input) !== TOKEN_URL) throw new Error(`unexpected request to ${String(input)}`)
    const form = new URLSearchParams(String(init?.body))
    presented.push(form.get('refresh_token') ?? '')
    beforeAnswer?.()
    if (form.get('refresh_token') !== current) return json(401, { error: { code: 'refresh_token_reused', message: 'Your refresh token has already been used to generate a new access token. Please try signing in again.' } })
    n++
    current = `refresh-${n}`
    return json(200, { access_token: `access-${n}`, refresh_token: current, expires_in: 3600 })
  }
  return {
    fetch,
    presented,
    /** Another process spends the current refresh token at the provider and gets the next pair (it writes it to the disk itself). */
    spendElsewhere: (): { access: string; refresh: string } => {
      n++
      current = `refresh-${n}`
      return { access: `access-${n}`, refresh: current }
    },
    onBeforeAnswer: (fn: (() => void) | undefined) => void (beforeAnswer = fn),
  }
}

function world(provider: ReturnType<typeof fakeProvider>) {
  const disk = new MemStore()
  const clock = { t: T0 }
  const box = fakeSecretBox()
  const counters = { decrypts: 0 }
  const secrets = { available: box.available, encrypt: box.encrypt, decrypt: (c: string) => (counters.decrypts++, box.decrypt(c)) }
  const writes = { fail: false, log: [] as string[] }
  const store: Store = Object.assign(Object.create(disk) as MemStore, {
    repo: (table: string) => {
      const inner = disk.repo<{ id: string }>(table)
      if (table !== 'subscriptions') return inner
      return {
        ...inner,
        put: (row: { id: string }) => {
          if (writes.fail) throw new Error('disk is full')
          inner.put(row)
          writes.log.push('written')
        },
      }
    },
  }) as Store
  const rows = disk.repo<{ id: string; cipher?: string; status?: string; connectedAt?: number; updatedAt?: number }>('subscriptions')
  const storedPair = (): SubscriptionCredential | undefined => {
    const c = rows.get(ID)?.cipher
    return c ? (JSON.parse(box.decrypt(c)) as SubscriptionCredential) : undefined
  }
  return {
    clock,
    counters,
    writes,
    storedPair,
    /** What the sign-in left on disk (also how "another process" writes its renewed pair). */
    seed: (cred: SubscriptionCredential) => rows.put({ id: ID, status: 'connected', connectedAt: T0, updatedAt: T0, cipher: box.encrypt(JSON.stringify(cred)) }),
    /** One "process": a fresh service on the same disk. */
    open: () => {
      const errors: string[] = []
      const svc = createSubscriptionService({ store, secrets, settings: memSettings(), env: {}, fetch: provider.fetch, now: () => clock.t, onError: (where, e) => errors.push(`${where}: ${e instanceof Error ? e.message : String(e)}`) })
      services.push(svc)
      return { svc, errors }
    },
  }
}

const pairOf = (refresh: string, access: string, expiresIn = -1): SubscriptionCredential => ({ access, refresh, accountId: 'acct-1', expires: T0 + expiresIn })

describe('FIX17 A: a renewed sign-in is never lost', () => {
  it('1: the new pair is on disk before the caller resumes; after a crash the next start finds it and spends nothing', async () => {
    const provider = fakeProvider('refresh-0')
    const w = world(provider)
    w.seed(pairOf('refresh-0', 'access-0'))
    const a = w.open()
    const order: string[] = []
    const pair = await a.svc.credential(ID).then((c) => (order.push(`caller resumed with ${w.writes.log.length} write(s) behind it`), c))
    expect(order).toEqual(['caller resumed with 1 write(s) behind it'])
    expect(w.storedPair()).toMatchObject({ access: pair.access, refresh: 'refresh-1' })
    // the app is killed here (its memory is gone); the next start opens the same disk
    const b = w.open()
    const again = await b.svc.credential(ID)
    expect(again.refresh).toBe('refresh-1')
    expect(provider.presented).toEqual(['refresh-0']) // the provider was asked exactly once, ever
  })

  it('2: concurrent callers share ONE provider call; a forced refresh for a token that was already replaced spends nothing', async () => {
    const provider = fakeProvider('refresh-0')
    const w = world(provider)
    w.seed(pairOf('refresh-0', 'access-0'))
    const { svc } = w.open()
    const [a, b, c] = await Promise.all([svc.credential(ID), svc.credential(ID), svc.credential(ID)])
    expect(provider.presented).toEqual(['refresh-0'])
    expect(b).toBe(a)
    expect(c.refresh).toBe('refresh-1')
    // a request that was sent with the OLD access token is refused (401) after the refresh already happened: it must get the new token, not trigger a second spend
    const late = await svc.credential(ID, { force: true, stale: 'access-0' })
    expect(late.access).toBe(a.access)
    expect(provider.presented).toEqual(['refresh-0'])
    // the CURRENT token refused is a real reason to refresh again
    const next = await svc.credential(ID, { force: true, stale: a.access })
    expect(next.refresh).toBe('refresh-2')
    expect(provider.presented).toEqual(['refresh-0', 'refresh-1'])
  })

  it('2b: a second process that already holds an older pair re-reads the store first and uses the newer pair instead of spending the old refresh token', async () => {
    const provider = fakeProvider('refresh-0')
    const w = world(provider)
    w.seed(pairOf('refresh-0', 'access-0', 3_000)) // valid for a while: both processes load it
    const first = w.open()
    const second = w.open()
    await first.svc.credential(ID)
    await second.svc.credential(ID)
    w.clock.t += 10_000 // expired for both
    const renewed = await first.svc.credential(ID) // the first process refreshes and writes
    expect(renewed.refresh).toBe('refresh-1')
    const viaSecond = await second.svc.credential(ID) // the second still holds refresh-0 in memory
    expect(viaSecond.refresh).toBe('refresh-1')
    expect(provider.presented).toEqual(['refresh-0']) // refresh-0 was spent once, by the first
    expect(second.svc.view(ID).status).toBe('connected')
    expect(second.errors).toEqual([])
  })

  it('3: refresh_token_reused while the store holds a different, newer pair: that pair is used, silently, no loop', async () => {
    const provider = fakeProvider('refresh-0')
    const w = world(provider)
    w.seed(pairOf('refresh-0', 'access-0'))
    const { svc, errors } = w.open()
    // while our call is in flight, another process spends refresh-0 and writes its pair; our call is then answered "reused"
    provider.onBeforeAnswer(() => {
      const theirs = provider.spendElsewhere()
      w.seed({ access: theirs.access, refresh: theirs.refresh, accountId: 'acct-1', expires: T0 + 3_600_000 })
    })
    const got = await svc.credential(ID)
    expect(got.refresh).toBe('refresh-1')
    expect(provider.presented).toEqual(['refresh-0']) // one call, never a retry loop
    expect(svc.view(ID).status).toBe('connected')
    expect(errors).toEqual([])
    expect(w.storedPair()?.refresh).toBe('refresh-1') // theirs is still what is on disk
  })

  it('3b: refresh_token_reused and nothing newer on disk: exactly one re-read, then the connection asks for sign-in; nothing is spent twice', async () => {
    const provider = fakeProvider('refresh-0')
    const w = world(provider)
    w.seed(pairOf('refresh-0', 'access-0'))
    const { svc, errors } = w.open()
    provider.spendElsewhere() // the provider already considers refresh-0 spent (the pair that spent it never reached the disk)
    let decryptsAtRefusal = -1
    provider.onBeforeAnswer(() => void (decryptsAtRefusal = w.counters.decrypts))
    await expect(svc.credential(ID)).rejects.toMatchObject({ code: 'signed_out' })
    expect(provider.presented).toEqual(['refresh-0'])
    expect(w.counters.decrypts - decryptsAtRefusal).toBe(1) // ONE re-read of the stored pair after the refusal
    expect(svc.view(ID).status).toBe('expired')
    await expect(svc.credential(ID)).rejects.toMatchObject({ code: 'signed_out' })
    expect(provider.presented).toEqual(['refresh-0']) // asking again does not call the provider
    expect(errors.join('\n')).not.toMatch(/access-\d|refresh-\d/)
  })

  it('4: a write the disk refuses keeps the session working, is logged without a token, and is retried at the next use', async () => {
    const provider = fakeProvider('refresh-0')
    const w = world(provider)
    w.seed(pairOf('refresh-0', 'access-0'))
    const { svc, errors } = w.open()
    w.writes.fail = true
    const got = await svc.credential(ID) // the provider answered: the caller still gets the pair
    expect(got.refresh).toBe('refresh-1')
    expect(w.storedPair()?.refresh).toBe('refresh-0') // the disk still holds the spent pair
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/^subscriptions\.persist/)
    expect(errors[0]).not.toMatch(/access-\d|refresh-\d/)
    expect(svc.view(ID).status).toBe('connected')
    // still failing at the next use: the session works from memory, the provider is not asked again, the log does not repeat
    const second = await svc.credential(ID)
    expect(second.refresh).toBe('refresh-1')
    expect(provider.presented).toEqual(['refresh-0'])
    expect(errors).toHaveLength(1)
    // the disk recovers: the next use writes the pair
    w.writes.fail = false
    await svc.credential(ID)
    expect(w.storedPair()?.refresh).toBe('refresh-1')
    // and the pair kept in memory is the one the next refresh spends (the single-use provider would refuse refresh-0)
    w.clock.t += 2 * 3_600_000
    const later = await svc.credential(ID)
    expect(later.refresh).toBe('refresh-2')
    expect(provider.presented).toEqual(['refresh-0', 'refresh-1'])
    expect(errors).toHaveLength(1)
  })

  it('4b: a pair that could not be written is not overwritten by an older write when another process has stored a newer one meanwhile', async () => {
    const provider = fakeProvider('refresh-0')
    const w = world(provider)
    w.seed(pairOf('refresh-0', 'access-0'))
    const { svc } = w.open()
    w.writes.fail = true
    await svc.credential(ID) // refresh-1 in memory only
    w.writes.fail = false
    const theirs = provider.spendElsewhere() // refresh-2, written by another process
    w.seed({ access: theirs.access, refresh: theirs.refresh, accountId: 'acct-1', expires: T0 + 2 * 3_600_000 })
    const used = await svc.credential(ID)
    expect(used.refresh).toBe('refresh-2')
    expect(w.storedPair()?.refresh).toBe('refresh-2')
  })
})
