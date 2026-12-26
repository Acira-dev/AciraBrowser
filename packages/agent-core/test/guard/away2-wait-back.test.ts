// SPDX-License-Identifier: AGPL-3.0-only
// AWAY2 (REAL39, tv06): the safety server's socket drops while a step is being decided. A step that meets the lost connection WAITS for the reconnect (up to the connection's own 10 s bound), is then decided ONCE more by
// the normal checks on the new connection (a new call: nothing of the first answer is reused), and goes on without a question. Only a connection still away after 10 s is decided by the away rules, as before. A second
// loss after the retry is not waited for again (one retry, never a loop). The away client is never asked while the retry can still come.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAwayRoute } from '../../src/guard/away-wiring'
import { awayCall, AWAY_BACK_WAIT_MS } from '../../src/guard/away-decision-client'
import { RemoteFailed } from '../../src/guard/remote-decision-client'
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
  const backs: number[] = []
  const away = createAwayRoute(link, { emit: () => undefined, stopRun: () => undefined, soleTask: () => undefined, awayShowMs: 0, onBack: () => { backs.push(1) } })
  let awayAsked = 0
  away.route.backWaitMs = AWAY_BACK_WAIT_MS // the product's own bound (the test setup shortens the default for the older away tests)
  const stub = new Proxy({}, { get: () => async () => { awayAsked++; return AWAY } }) as never
  const route = { ...away.route, client: stub, quiet: stub }
  return { link, route, backs, awayAsked: () => awayAsked }
}
const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('AWAY2: a step waits for the reconnect and is decided again once', () => {
  for (const gapMs of [1000, 4000]) {
    it(`the socket drops mid-step for ${gapMs / 1000} s: the step is decided by the server on the new connection, no away answer, no question`, async () => {
      const r = rig('online')
      let calls = 0
      // the first call never gets a reply (the socket died with it); the second goes on the new connection and is answered
      const normal = (): Promise<unknown> => (++calls === 1 ? new Promise(() => undefined) : Promise.resolve({ decision: 'allow', by: 'server' }))
      const p = awayCall(r.route, 'egress', { taskId: 't1' }, normal)
      await sleep(50)
      r.link.set('away') // the link notices the loss: the call in flight is given up after the grace
      await sleep(gapMs)
      r.link.set('online')
      await sleep(0)
      expect(await p).toEqual({ decision: 'allow', by: 'server' })
      expect(calls).toBe(2) // the first (lost) call and exactly ONE new decision
      expect(r.awayAsked()).toBe(0) // the away rules were never asked: no question was raised
      expect(r.backs).toEqual([1])
    })
  }

  it('the link is already away when the step starts and is back after 1 s: one decision, by the server', async () => {
    const r = rig('away')
    let calls = 0
    const normal = (): Promise<unknown> => (calls++, Promise.resolve({ decision: 'allow', by: 'server' }))
    const p = awayCall(r.route, 'step', { taskId: 't1' }, normal)
    await sleep(1000)
    expect(calls).toBe(0) // nothing is sent while the link is away, and nothing is decided without the server
    r.link.set('online')
    await sleep(0)
    expect(await p).toEqual({ decision: 'allow', by: 'server' })
    expect(calls).toBe(1)
    expect(r.awayAsked()).toBe(0)
  })

  it('the server is away for 15 s: the step waits the 5 s bound, then the away rules decide it (a question), and the late return changes nothing already decided', async () => {
    const r = rig('online')
    let calls = 0
    const normal = (): Promise<unknown> => (++calls === 1 ? new Promise(() => undefined) : Promise.resolve({ decision: 'allow', by: 'server' }))
    let done: unknown
    const p = awayCall(r.route, 'step', { taskId: 't1' }, normal).then((v) => { done = v; return v })
    await sleep(50)
    r.link.set('away')
    await sleep(AWAY_BACK_WAIT_MS - 100)
    expect(done).toBeUndefined() // still waiting for the reconnect: not decided yet, not asked
    expect(r.awayAsked()).toBe(0)
    await sleep(500)
    expect(await p).toEqual(AWAY)
    expect(r.awayAsked()).toBe(1)
    expect(calls).toBe(1) // the lost call only: the away answer is not followed by a second server decision
    await sleep(5000)
    r.link.set('online')
    await sleep(0)
    expect(calls).toBe(1)
    expect(r.backs).toEqual([1]) // what the return does: the open away questions are withdrawn (runtime/run-manager.ts), see away2-withdraw
  })

  it('one retry only: a second loss right after the first retry is decided by the away rules, never waited for again', async () => {
    const r = rig('online')
    let calls = 0
    const normal = (): Promise<unknown> => (++calls, new Promise((_, reject) => { r.link.set('away'); setTimeout(() => reject(new RemoteFailed('closed')), 10) }))
    const p = awayCall(r.route, 'step', { taskId: 't1' }, normal)
    await sleep(50)
    r.link.set('online')
    await sleep(2000)
    r.link.set('online')
    await sleep(0)
    const out = await Promise.race([p, sleep(20_000).then(() => 'late')])
    expect(out).toEqual(AWAY)
    expect(calls).toBeLessThanOrEqual(2)
  })

  it('a call that is not waited for by a person (the tables refresh) is not held by this wait', async () => {
    const r = rig('away')
    let calls = 0
    const normal = (): Promise<unknown> => (calls++, new Promise(() => undefined))
    void awayCall(r.route, 'permit', {}, normal)
    await sleep(0)
    expect(r.awayAsked()).toBe(1) // as before: decided at once
  })
})

describe('AWAY2: Stop ends the wait at once and nothing is decided or sent afterwards', () => {
  it('Stop while the step waits for the reconnect: the wait ends now, no new decision is sent, the away client is not asked, no line to the person', async () => {
    const r = rig('online')
    const ac = new AbortController()
    ;(r.route as { stopSignal?: () => AbortSignal }).stopSignal = () => ac.signal
    let calls = 0
    const normal = (): Promise<unknown> => (++calls === 1 ? new Promise(() => undefined) : Promise.resolve({ decision: 'allow', by: 'server' }))
    const p = awayCall(r.route, 'step', { taskId: 't1' }, normal)
    await sleep(50)
    r.link.set('away')
    await sleep(2000) // waiting
    ac.abort() // Stop (or the task's end)
    await sleep(0)
    const out = await Promise.race([p, sleep(100).then(() => 'late')])
    expect(out).toEqual(AWAY) // the strict answer of the task that is over: no allow
    expect(calls).toBe(1) // no decision was sent after Stop
    r.link.set('online') // the server returns after Stop: still nothing is sent
    await sleep(0)
    expect(calls).toBe(1)
  })

  it('a task that is already over: no wait at all and no decision sent', async () => {
    const r = rig('away')
    ;(r.route as { stopSignal?: () => AbortSignal }).stopSignal = () => AbortSignal.abort()
    let calls = 0
    const out = await awayCall(r.route, 'step', { taskId: 't1' }, () => (calls++, Promise.resolve({ decision: 'allow' })))
    expect(out).toEqual(AWAY)
    expect(calls).toBe(0)
  })
})
