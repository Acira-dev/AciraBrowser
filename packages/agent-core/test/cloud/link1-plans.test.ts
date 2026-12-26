// SPDX-License-Identifier: AGPL-3.0-only
// LINK1 (3d): the device side of the public plans answer. A signed-out device reads GET /entitlements/plans (no session, no account value) at most once per app start and once a day,
// never waits for it, and keeps the built-in numbers whenever the answer is not there or not sane. Nothing else goes to the account service while signed out.
import { describe, expect, it } from 'vitest'
import { createCloud, parsePublicPlans } from '../../src/cloud'
import { memorySessionStore } from '../../src/cloud/session'
import { CONFIG, clock, fakeFetch, json, type Call } from './helpers'

const ENV = { ACIRA_CLOUD_URL: CONFIG.supabaseUrl, ACIRA_CLOUD_ANON_KEY: CONFIG.anonKey }
const GOOD = { v: 1, unit: 'credits', period: 'month', perTask: 20, plans: { free: 400, plus: 10_000, pro: 40_000, insider: 10_000, team: 100_000 } }
const HOUR = 3_600_000
const DAY = 24 * HOUR
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)) }
const isPlans = (c: Call) => c.url.endsWith('/entitlements/plans')

function build(answer: (c: Call) => Response = () => json(GOOD)) {
  const now = clock()
  const f = fakeFetch(c => (isPlans(c) ? answer(c) : json({ config: { freeCreditsUsd: 0.5, trialDays: 0, trialCreditsUsd: 3, proCreditsUsd: 0 } })))
  const cloud = createCloud({ env: ENV, store: memorySessionStore(null), openExternal: () => undefined, fetch: f, now })
  return { cloud, f, now }
}

describe('LINK1: parsePublicPlans', () => {
  it('takes the documented shape with whole numbers from 1 to 10 million, and nothing else', () => {
    expect(parsePublicPlans(GOOD)).toEqual({ perTask: 20, plans: GOOD.plans })
    const bad: unknown[] = [null, 'x', [], {}, { ...GOOD, v: 2 }, { ...GOOD, unit: 'tasks' }, { ...GOOD, perTask: 0 }, { ...GOOD, perTask: 1.5 }, { ...GOOD, perTask: '20' },
      { ...GOOD, plans: { ...GOOD.plans, free: 0 } }, { ...GOOD, plans: { ...GOOD.plans, free: 400.5 } }, { ...GOOD, plans: { ...GOOD.plans, pro: 10_000_001 } }, { ...GOOD, plans: { ...GOOD.plans, team: -1 } },
      { ...GOOD, plans: { ...GOOD.plans, insider: null } }, { ...GOOD, plans: { free: 400 } }, { ...GOOD, plans: null }, { ...GOOD, plans: { ...GOOD.plans, free: Number.NaN } }]
    for (const b of bad) expect(parsePublicPlans(b), JSON.stringify(b)).toBeNull()
    expect(parsePublicPlans({ ...GOOD, plans: { ...GOOD.plans, team: 10_000_000, free: 1 } })).not.toBeNull() // the edges are inside
  })
})

describe('LINK1: publicPlans() never waits, reads once, and sends nothing of the person', () => {
  it('the first call returns null at once and starts ONE read: GET /entitlements/plans with only the public key; the next call returns the numbers', async () => {
    const { cloud, f } = build()
    expect(cloud.publicPlans()).toBeNull()
    expect(cloud.publicPlans()).toBeNull() // still in flight: no second read
    await flush()
    expect(cloud.publicPlans()).toEqual({ perTask: 20, plans: GOOD.plans })
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]).toMatchObject({ url: `${CONFIG.functionsUrl}/entitlements/plans`, method: 'GET' })
    expect(Object.keys(f.calls[0]!.headers).sort()).toEqual(['apikey'])
    expect(f.calls[0]!.body).toBeUndefined()
  })

  it('once per app start and once a day: no read in between; after a day one background read, the old numbers stay until the new ones arrive', async () => {
    let answer: unknown = GOOD
    const { cloud, f, now } = build(() => json(answer))
    cloud.publicPlans(); await flush()
    for (let i = 0; i < 5; i++) { now.advance(HOUR); cloud.publicPlans() }
    await flush()
    expect(f.calls.filter(isPlans)).toHaveLength(1)
    answer = { ...GOOD, plans: { ...GOOD.plans, free: 500 } }
    now.advance(DAY)
    expect(cloud.publicPlans()?.plans.free).toBe(400) // returns at once with what it knew
    await flush()
    expect(cloud.publicPlans()?.plans.free).toBe(500)
    expect(f.calls.filter(isPlans)).toHaveLength(2)
  })

  it('offline, an old server (404), a server error or a malformed body: null, the built-in numbers stay, and a failed read is not repeated for an hour', async () => {
    for (const make of [() => { throw new TypeError('fetch failed') }, () => json({ message: 'Function not found' }, 404), () => json({}, 500), () => new Response('<html>', { status: 200 }), () => json({ nope: 1 })]) {
      const { cloud, f, now } = build(make as () => Response)
      expect(cloud.publicPlans()).toBeNull(); await flush()
      expect(cloud.publicPlans()).toBeNull()
      now.advance(HOUR - 1000); cloud.publicPlans(); await flush()
      expect(f.calls.filter(isPlans)).toHaveLength(1)
      now.advance(2000); cloud.publicPlans(); await flush()
      expect(f.calls.filter(isPlans)).toHaveLength(2)
    }
  })

  it('numbers out of range are ignored, and a bad refresh never replaces numbers that were good', async () => {
    let answer: unknown = GOOD
    const { cloud, now } = build(() => json(answer))
    cloud.publicPlans(); await flush()
    answer = { ...GOOD, plans: { ...GOOD.plans, free: 0 } }
    now.advance(DAY); cloud.publicPlans(); await flush()
    expect(cloud.publicPlans()?.plans.free).toBe(400)
    const low = build(() => json({ ...GOOD, perTask: 0 }))
    low.cloud.publicPlans(); await flush()
    expect(low.cloud.publicPlans()).toBeNull()
  })

  it('a build with no account service reads nothing', async () => {
    const f = fakeFetch(() => json(GOOD))
    const cloud = createCloud({ env: {}, store: memorySessionStore(null), openExternal: () => undefined, fetch: f })
    expect(cloud.publicPlans()).toBeNull(); await flush()
    expect(f.calls).toHaveLength(0)
  })

  it('a signed-out device sends no account call but the two public reads: /health and /entitlements/plans, neither with a session', async () => {
    const { cloud, f } = build()
    await cloud.offer()
    cloud.publicPlans(); await flush()
    expect(f.calls.map(c => new URL(c.url).pathname.replace('/functions/v1', ''))).toEqual(['/health', '/entitlements/plans'])
    for (const c of f.calls) { expect(c.headers.authorization).toBeUndefined(); expect(Object.keys(c.headers)).toEqual(['apikey']) }
  })
})
