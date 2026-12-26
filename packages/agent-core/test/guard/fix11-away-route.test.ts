// SPDX-License-Identifier: AGPL-3.0-only
// FIX11 (the team, wire test "the server killed mid-task = away ...; restarted = back, the task goes on with the next sequence"): the away route's three rules about a call and the link.
//   1. a call made after the link is back goes to the server (the away client is not asked);
//   2. a call in flight when the server stops is decided by the away rules (once), when it is still silent a short grace after the link reported `away`;
//   3. a call in flight when the server RETURNS is not answered twice: the server's answer is the answer, the away client is not consulted, and an answer that comes after the away answer is dropped.
// The first version of the in-flight race answered at the very instant of the `away` report: the call that CAUSED the report was still being settled by the connection, and the next decision after the restart was
// answered by the away rules again (wire-integration.test.ts line 99). The grace gives the connection its own failure first.
import { describe, expect, it } from 'vitest'
import { AWAY_GRACE_MS, type AwayRoute, awayCall } from '../../src/guard/away-decision-client'
import type { DecisionClient } from '../../src/guard/decision-client'
import { RemoteFailed } from '../../src/guard/remote-decision-client'

function rig(opts: { graceMs?: number; inflightMs?: number } = {}) {
  let active = false
  const away = new Set<() => void>()
  const back = new Set<() => void>()
  const asked: string[] = []
  const client = new Proxy({}, { get: (_t, k) => async () => { asked.push(String(k)); return 'AWAY' } }) as unknown as DecisionClient
  const route: AwayRoute = {
    client,
    active: () => active,
    onAway: (cb) => { away.add(cb); return () => { away.delete(cb) } },
    onBack: (cb) => { back.add(cb); return () => { back.delete(cb) } },
    graceMs: opts.graceMs ?? 120,
    ...(opts.inflightMs !== undefined ? { inflightMs: opts.inflightMs } : {}),
  }
  return {
    route, asked, listeners: () => away.size + back.size,
    setActive: (v: boolean) => { active = v },
    goAway: () => { active = true; for (const f of [...away]) f() },
    goBack: () => { active = false; for (const f of [...back]) f() },
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('FIX11 away route: a call and the link', () => {
  it('1. a call made after the link is back goes to the server; the away client is not asked', async () => {
    const r = rig()
    r.goAway()
    r.goBack()
    expect(await awayCall(r.route, 'step', {}, async () => 'SERVER')).toBe('SERVER')
    expect(r.asked).toEqual([])
    expect(r.listeners()).toBe(0) // nothing is left listening after the call
  })

  it('2. in flight when the server stops, still silent after the grace: the away rules decide, once; a late server answer is dropped', async () => {
    const r = rig({ graceMs: 100 })
    let late!: (v: string) => void
    const p = awayCall(r.route, 'step', {}, () => new Promise<string>((res) => { late = res }))
    r.goAway()
    await sleep(40)
    expect(r.asked).toEqual([]) // inside the grace the connection still has its own say
    expect(await p).toBe('AWAY')
    expect(r.asked).toEqual(['step'])
    late('SERVER') // the abandoned call ends later: not a second answer
    await sleep(20)
    expect(r.asked).toEqual(['step'])
    expect(r.listeners()).toBe(0)
  })

  it('2b. the call that caused the report fails with its own no-server reason: the away rules decide, once', async () => {
    const r = rig({ graceMs: 100 })
    const p = awayCall(r.route, 'step', {}, async () => { r.goAway(); throw new RemoteFailed('away') })
    expect(await p).toBe('AWAY')
    expect(r.asked).toEqual(['step'])
  })

  it('3. in flight when the server RETURNS inside the grace: the server answers, the away client is not consulted (not answered twice)', async () => {
    const r = rig({ graceMs: 100 })
    let done!: (v: string) => void
    const p = awayCall(r.route, 'step', {}, () => new Promise<string>((res) => { done = res }))
    r.goAway()
    await sleep(30)
    r.goBack()
    await sleep(150) // past the grace: the cancelled grace must not fire
    done('SERVER')
    expect(await p).toBe('SERVER')
    expect(r.asked).toEqual([])
    expect(r.listeners()).toBe(0)
  })

  it('3b. a call that is not waited for (the tables refresh) is never decided by the away rules while in flight: it waits for the server', async () => {
    const r = rig({ graceMs: 20 })
    let done!: (v: string) => void
    const p = awayCall(r.route, 'tables', {}, () => new Promise<string>((res) => { done = res }))
    r.goAway()
    await sleep(80)
    expect(r.asked).toEqual([])
    r.goBack()
    done('SERVER')
    expect(await p).toBe('SERVER')
  })

  it('the default grace is short and under the in-flight window', () => {
    expect(AWAY_GRACE_MS).toBeGreaterThan(0)
    expect(AWAY_GRACE_MS).toBeLessThan(1000)
  })
})
