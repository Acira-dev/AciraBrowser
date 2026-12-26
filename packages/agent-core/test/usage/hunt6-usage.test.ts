// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (agent bug hunt, 17 Dec 2026): the usage numbers.
//   1. a read of the provider's endpoint that was on its way when the connection was signed out / cleared put the old account's numbers back (and the next account's numbers merged into them);
//   2. one `null` entry in a list of the answer threw away every window of it;
//   3. a clock set back held the on-demand read off until the clock caught up, and a reading dated in the future was never stale.
import { describe, expect, it } from 'vitest'
import { createUsageService, USAGE_STALE_MS, USAGE_THROTTLE_MS, type UsageReading } from '../../src/usage/service'
import { parseGeminiQuota, parseWhamUsage } from '../../src/usage/parsers'
import type { UsageWindow } from '../../src/usage/types'

const W = (id: string, at: number, used = 0.5): UsageWindow => ({ id, label: { kind: 'hours', n: 5 }, scope: 'quota', unit: 'percent', usedFraction: used, show: 'left', source: 'endpoint', updatedAt: at })
const tick = () => new Promise<void>((r) => setTimeout(r, 5))

describe('HUNT6 (1): a read on its way when the connection is cleared', () => {
  it('the old account\'s answer never comes back after the sign-out, and the next account starts fresh', async () => {
    let t = 1_000_000
    let release!: (r: UsageReading) => void
    const pending = new Promise<UsageReading>((r) => { release = r })
    let calls = 0
    const usage = createUsageService({ now: () => t, refresher: () => async () => { calls++; return calls === 1 ? pending : { windows: [W('five_hour', t)] } } })
    const reading = usage.refresh('conn-1')
    await tick()
    usage.clear('conn-1') // signed out of that connection
    release({ windows: [W('five_hour', t), W('seven_day_opus', t)] })
    await reading
    expect(usage.get('conn-1')?.windows ?? [], 'the signed-out account\'s numbers are back').toEqual([])
    usage.note('conn-1', { windows: [W('five_hour', t, 0.1)] }, { account: 'fp-B' }) // the next account's headers
    expect(usage.get('conn-1')!.windows.map((w) => w.id)).toEqual(['five_hour'])
    t += 1
    const again = await usage.refresh('conn-1', { force: true }) // a new read is its own, never the old one joined
    expect(again?.windows.map((w) => w.id)).toEqual(['five_hour'])
  })
  it('clearAll does the same for every connection', async () => {
    let release!: (r: UsageReading) => void
    const pending = new Promise<UsageReading>((r) => { release = r })
    const usage = createUsageService({ now: () => 10_000_000, refresher: () => async () => pending })
    const reading = usage.refresh('conn-2')
    await tick()
    usage.clearAll()
    release({ windows: [W('five_hour', 10_000_000)] })
    await reading
    expect(usage.keys()).toEqual([])
  })
})

describe('HUNT6 (2): one bad entry in a list', () => {
  it('wham/usage: a null additional limit is skipped, the rest is read', () => {
    const r = parseWhamUsage({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18000, reset_at: 1795000000 } }, additional_rate_limits: [null, 7, 'x', { limit_name: 'GPT-5.3-Codex-Spark', rate_limit: { primary_window: { used_percent: 4, limit_window_seconds: 18000 } } }] }, 1_794_000_000_000)
    expect(r.windows.map((w) => w.id)).toEqual(['primary', 'gpt-5.3-codex-spark.primary'])
  })
  it('the Gemini quota: a null bucket is skipped, the rest is read', () => {
    const out = parseGeminiQuota({ buckets: [null, 3, { modelId: 'gemini-2.5-pro', tokenType: 'REQUESTS', remainingFraction: 0.25 }] }, 1_794_000_000_000)
    expect(out.map((w) => w.id)).toEqual(['bucket.gemini-2.5-pro.requests'])
  })
})

describe('HUNT6 (3): the clock set back', () => {
  it('an on-demand read is not held off for the hour the clock went back', async () => {
    let t = 10_000_000
    let calls = 0
    const usage = createUsageService({ now: () => t, refresher: () => async () => { calls++; return { windows: [W('five_hour', t)] } } })
    await usage.refresh('conn-1')
    t -= 3_600_000 // the clock was set back an hour
    t += USAGE_THROTTLE_MS + 1
    await usage.refresh('conn-1')
    expect(calls, 'the read was refused until the clock caught up').toBe(2)
  })
  it('the throttle still holds within a minute', async () => {
    let t = 10_000_000
    let calls = 0
    const usage = createUsageService({ now: () => t, refresher: () => async () => { calls++; return { windows: [W('five_hour', t)] } } })
    await usage.refresh('conn-1')
    t += 1_000
    await usage.refresh('conn-1')
    expect(calls).toBe(1)
  })
  it('a reading dated far in the future (the clock went back after it) is stale, a fresh one is not', () => {
    const t = 10_000_000
    const usage = createUsageService({ now: () => t })
    usage.note('a', { windows: [W('five_hour', t + 3_600_000)] })
    expect(usage.get('a')?.state).toBe('stale')
    usage.note('b', { windows: [W('five_hour', t - 1_000)] })
    expect(usage.get('b')?.state).toBe('ok')
    usage.note('c', { windows: [W('five_hour', t - USAGE_STALE_MS - 1)] })
    expect(usage.get('c')?.state).toBe('stale')
  })
})
