// SPDX-License-Identifier: AGPL-3.0-only
// AWAY4: ONE patient wait per outage, not one per decision. After a full wait found no link, the later decisions of the same outage are answered by the strict away rules at once; a connection that flaps (back for a few
// seconds, away again) is only probed; decisions at the same time share ONE wait; a later, separate outage (the link was up for a while) gets its own patient wait. The answers stay exactly as strict.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAwayRoute } from '../../src/guard/away-wiring'
import { awayCall, AWAY_BACK_WAIT_MS } from '../../src/guard/away-decision-client'
import type { GuardLinkEvent } from '../../src/guard/net/link'

function fakeLink(start: 'away' | 'online') {
  let s: 'away' | 'online' = start
  const ls = new Set<(e: GuardLinkEvent) => void>()
  return {
    state: () => s,
    on: (l: (e: GuardLinkEvent) => void) => { ls.add(l); return () => { ls.delete(l) } },
    set(x: 'away' | 'online') { if (x === s) return; s = x; for (const l of [...ls]) l(x === 'away' ? { type: 'away', at: Date.now(), since: Date.now() } : { type: 'back', at: Date.now(), awayMs: 1 }) },
  }
}
const AWAY = { decision: 'ask', by: 'away-client' }
function rig(start: 'away' | 'online') {
  const link = fakeLink(start)
  const away = createAwayRoute(link, { emit: () => undefined, stopRun: () => undefined, soleTask: () => undefined, awayShowMs: 0 })
  away.route.backWaitMs = AWAY_BACK_WAIT_MS
  let asked = 0
  const stub = new Proxy({}, { get: () => async () => { asked++; return AWAY } }) as never
  return { link, route: { ...away.route, client: stub, quiet: stub }, asked: () => asked }
}
const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const server = (): Promise<unknown> => Promise.resolve({ decision: 'allow', by: 'server' })
/** how long a call took on the fake clock, and what it returned */
async function timed(p: Promise<unknown>, step = 100, max = 30_000): Promise<{ ms: number; out: unknown }> {
  let out: unknown; let done = false
  void p.then((v) => { out = v; done = true })
  let ms = 0
  while (!done && ms < max) { await sleep(step); ms += step }
  return { ms: done ? ms : Infinity, out }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('AWAY4: one patient wait per outage', () => {
  it('10 decisions in one outage: the first waits the whole bound, the other nine are answered at once', async () => {
    const r = rig('away')
    const first = await timed(awayCall(r.route, 'step', { taskId: 't1' }, server))
    expect(first.ms).toBeGreaterThanOrEqual(AWAY_BACK_WAIT_MS - 100)
    expect(first.out).toEqual(AWAY)
    for (let i = 0; i < 9; i++) {
      const n = await timed(awayCall(r.route, 'step', { taskId: 't1' }, server), 10)
      expect(n.ms).toBeLessThanOrEqual(10)
      expect(n.out).toEqual(AWAY) // exactly as strict
    }
    expect(r.asked()).toBe(10)
  })

  it('the link comes back in the middle of the wait: the waiting decision goes to the server, and the next outage waits again', async () => {
    const r = rig('away')
    const p = timed(awayCall(r.route, 'step', { taskId: 't1' }, server))
    await sleep(3000)
    r.link.set('online')
    const a = await p
    expect(a.out).toEqual({ decision: 'allow', by: 'server' })
    expect(a.ms).toBeLessThan(AWAY_BACK_WAIT_MS)
    expect(r.asked()).toBe(0)
  })

  it('two helpers decide at the same time: they share ONE wait (both end with the gap\'s bound, not one after the other)', async () => {
    const r = rig('away')
    const a = timed(awayCall(r.route, 'step', { taskId: 't1' }, server))
    await sleep(4000)
    const b = timed(awayCall(r.route, 'step', { taskId: 't2' }, server))
    const [ra, rb] = await Promise.all([a, b])
    expect(ra.ms + 4000).toBeLessThanOrEqual(AWAY_BACK_WAIT_MS + 200)
    expect(rb.ms).toBeLessThanOrEqual(AWAY_BACK_WAIT_MS - 4000 + 200) // the second one only waits what is left
    expect(ra.out).toEqual(AWAY)
    expect(rb.out).toEqual(AWAY)
  })

  it('a link that flaps (back 3 s, away again) is only probed for a second or two, never given the whole wait again', async () => {
    const r = rig('away')
    await timed(awayCall(r.route, 'step', { taskId: 't1' }, server)) // the patient wait: nothing
    r.link.set('online')
    await sleep(3000)
    r.link.set('away')
    const n = await timed(awayCall(r.route, 'step', { taskId: 't1' }, server), 100)
    expect(n.ms).toBeLessThanOrEqual(2000)
    expect(n.out).toEqual(AWAY)
    // and a flap that serves again is a normal decision
    r.link.set('online'); await sleep(0)
    expect((await timed(awayCall(r.route, 'step', { taskId: 't1' }, server))).out).toEqual({ decision: 'allow', by: 'server' })
  })

  it('a later, separate outage (the link was up for a long time) gets its own patient wait', async () => {
    const r = rig('away')
    await timed(awayCall(r.route, 'step', { taskId: 't1' }, server))
    r.link.set('online')
    await sleep(120_000)
    r.link.set('away')
    const n = await timed(awayCall(r.route, 'step', { taskId: 't1' }, server))
    expect(n.ms).toBeGreaterThanOrEqual(AWAY_BACK_WAIT_MS - 100)
    expect(n.out).toEqual(AWAY)
  })

  it('another task of the same app in the same outage is answered at once (the wait is the app\'s, not the task\'s)', async () => {
    const r = rig('away')
    await timed(awayCall(r.route, 'step', { taskId: 't1' }, server))
    const n = await timed(awayCall(r.route, 'step', { taskId: 't2' }, server), 10)
    expect(n.ms).toBeLessThanOrEqual(10)
    expect(n.out).toEqual(AWAY)
  })

  it('a task that STARTED while the link was away (its permit was the away rules\') never waits for the server: its steps are answered at once, a task that started online still waits', async () => {
    const link = fakeLink('away')
    const away = createAwayRoute(link, { emit: () => undefined, stopRun: () => undefined, soleTask: () => undefined, awayShowMs: 0 })
    away.route.backWaitMs = AWAY_BACK_WAIT_MS
    await away.route.client.permit({ taskId: 'off1', runId: 'off1' } as never) // the start made without the server
    let asked = 0
    const stub = new Proxy({}, { get: () => async () => { asked++; return AWAY } }) as never
    const route = { ...away.route, client: stub, quiet: stub }
    const a = await timed(awayCall(route, 'step', { taskId: 'off1' }, server), 10)
    expect(a.ms).toBeLessThanOrEqual(10)
    expect(a.out).toEqual(AWAY)
    const b = await timed(awayCall(route, 'step', { taskId: 'on1' }, server))
    expect(b.ms).toBeGreaterThanOrEqual(AWAY_BACK_WAIT_MS - 100) // a task that began online waits for the reconnect
  })

  it('a link that comes back for a few milliseconds and drops again is no server: the waiting step goes on waiting and is never decided on that blip', async () => {
    const r = rig('online')
    r.link.set('away')
    let calls = 0
    const p = timed(awayCall(r.route, 'step', { taskId: 't1' }, () => { calls++; return server() }))
    await sleep(2)
    r.link.set('online'); await sleep(3); r.link.set('away')
    await sleep(2000)
    expect(calls).toBe(0)
    const out = await p
    expect(out.out).toEqual(AWAY)
    expect(out.ms + 2000).toBeGreaterThanOrEqual(AWAY_BACK_WAIT_MS - 100) // (2 s were already waited) the blip did not restart or end the wait
    expect(calls).toBe(0)
  })
})
