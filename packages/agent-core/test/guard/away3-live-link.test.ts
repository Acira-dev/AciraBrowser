// SPDX-License-Identifier: AGPL-3.0-only
// AWAY3 (REAL39, tv06): on a LIVE link one failed call is not "the server is away". A call with no answer in time (delayed past the deadline, swallowed), or refused for a session that ran out, is asked once more as a NEW
// call, then once more after the connection was reopened; only then the away rules (about 18 s in all). A server slow on every call costs one honest line and recovers by itself. A bad signature is an answer: never
// retried into a yes. Stop ends the wait at once. The server here is a local stand-in with the five behaviours of the order: (a) one answer delayed past the deadline, (b) one swallowed, (c) "session unknown" once,
// (d) slow for 30 s on every call, (e) one bad signature. An action never runs twice: these are decisions, one result per call; the step runs once, after the one decision that answered it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAwayRoute } from '../../src/guard/away-wiring'
import { awayCall, AWAY_LIVE_QUIET_MS } from '../../src/guard/away-decision-client'
import { RemoteFailed } from '../../src/guard/remote-decision-client'
import type { GuardLinkEvent } from '../../src/guard/net/link'

const link = { state: () => 'online' as const, on: (_l: (e: GuardLinkEvent) => void) => () => undefined }
const AWAY = { decision: 'ask', by: 'away-client' }
const SERVER = { decision: 'allow', by: 'server' }
function rig() {
  const lines: string[] = []
  const reopens: number[] = []
  const away = createAwayRoute(link as never, { emit: (_r, ev) => lines.push(ev.tpl), stopRun: () => undefined, soleTask: () => 't1', awayShowMs: 0, reopenFor: () => { reopens.push(1) } })
  let awayAsked = 0
  const stub = new Proxy({}, { get: () => async () => { awayAsked++; return AWAY } }) as never
  const route = Object.assign(away.route, { client: stub, quiet: stub, liveRetries: true }) as typeof away.route & { stopSignal?: () => AbortSignal | undefined }
  return { route, lines, reopens, awayAsked: () => awayAsked }
}
const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const never = (): Promise<unknown> => new Promise(() => undefined)
const later = (ms: number, v: unknown): Promise<unknown> => new Promise((res) => setTimeout(() => res(v), ms))

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('AWAY3: one failed call on a live link is not an away card', () => {
  it('(a) one answer delayed past the deadline: the same step is asked again as a new call and the server answers; no away rules, no card; the late first answer is inert', async () => {
    const r = rig()
    let calls = 0
    const p = awayCall(r.route, 'step', { taskId: 't1' }, () => (++calls === 1 ? later(8000, { decision: 'allow', by: 'late-first' }) : Promise.resolve(SERVER)))
    await sleep(7000)
    expect(await p).toEqual(SERVER)
    await sleep(3000) // the first answer arrives now: nothing happens with it
    expect(calls).toBe(2)
    expect(r.awayAsked()).toBe(0)
    expect(r.lines).toEqual(['guard.checking']) // says it is checking; never "can't be reached"
    expect(r.reopens).toEqual([]) // the second try was enough: no reconnect
  })

  it('(b) one answer swallowed: asked again; the server answers the new call', async () => {
    const r = rig()
    let calls = 0
    const p = awayCall(r.route, 'step', { taskId: 't1' }, () => (++calls === 1 ? never() : Promise.resolve(SERVER)))
    await sleep(7000)
    expect(await p).toEqual(SERVER)
    expect(calls).toBe(2)
    expect(r.awayAsked()).toBe(0)
  })

  it('(b2) two swallowed in a row: the connection is reopened once, the third call is answered; about 12 s, no card', async () => {
    const r = rig()
    let calls = 0
    const p = awayCall(r.route, 'step', { taskId: 't1' }, () => (++calls <= 2 ? never() : Promise.resolve(SERVER)))
    await sleep(13_000)
    expect(await p).toEqual(SERVER)
    expect(calls).toBe(3)
    expect(r.reopens).toEqual([1]) // reopened exactly once, between the second and the third
    expect(r.awayAsked()).toBe(0)
  })

  it('(c) "session unknown" once: asked again with the same step, answered; the first refusal is not an answer', async () => {
    const r = rig()
    let calls = 0
    const out = await awayCall(r.route, 'step', { taskId: 't1' }, () => (++calls === 1 ? Promise.reject(new RemoteFailed('task_unknown')) : Promise.resolve(SERVER)))
    expect(out).toEqual(SERVER)
    expect(calls).toBe(2)
    expect(r.awayAsked()).toBe(0)
  })

  it('(d) slow for 30 s on every call: three tries (about 18 s), then the away rules with ONE line; the next step is not made to wait 18 s again; the server answering again ends it', async () => {
    const r = rig()
    let calls = 0
    const slow = (): Promise<unknown> => (calls++, later(30_000, SERVER))
    const t0 = Date.now()
    const p = awayCall(r.route, 'step', { taskId: 't1' }, slow)
    await sleep(19_000)
    expect(await p).toEqual(AWAY)
    expect(Date.now() - t0).toBeLessThanOrEqual(20_000) // the person waits about 20 s at the most
    expect(calls).toBe(3)
    expect(r.reopens).toEqual([1])
    expect(r.lines.filter((l) => l === 'guard.away')).toHaveLength(1) // one honest line
    // the next step, inside the quiet time: one try (6 s), not three
    const before = calls
    const p2 = awayCall(r.route, 'step', { taskId: 't1' }, slow)
    await sleep(7000)
    expect(await p2).toEqual(AWAY)
    expect(calls - before).toBe(1)
    // recovery by itself: the server answers fast again
    await sleep(AWAY_LIVE_QUIET_MS)
    const ok = await awayCall(r.route, 'step', { taskId: 't1' }, () => Promise.resolve(SERVER))
    expect(ok).toEqual(SERVER)
  })

  it('slow_down (the server asked for a pause): the one retry waits a back-off first, never at once', async () => {
    const r = rig()
    let calls = 0
    const p = awayCall(r.route, 'step', { taskId: 't1' }, () => (++calls === 1 ? Promise.reject(new RemoteFailed('slow_down')) : Promise.resolve(SERVER)))
    await sleep(500)
    expect(calls).toBe(1) // not at once
    await sleep(2000)
    expect(await p).toEqual(SERVER)
    expect(calls).toBe(2)
    expect(r.awayAsked()).toBe(0)
  })

  it('(e) one bad signature: never retried into a yes: the call fails as today (strict), once, and the away client is not asked', async () => {
    const r = rig()
    let calls = 0
    await expect(awayCall(r.route, 'step', { taskId: 't1' }, () => (calls++, Promise.reject(new RemoteFailed('bad_signature'))))).rejects.toMatchObject({ reason: 'bad_signature' })
    expect(calls).toBe(1)
    expect(r.awayAsked()).toBe(0)
    expect(r.lines).toEqual([]) // nothing says the server is away
  })

  it('Stop during the retries: the wait ends at once, no further call is sent, no line', async () => {
    const r = rig()
    const ac = new AbortController()
    r.route.stopSignal = () => ac.signal
    let calls = 0
    const p = awayCall(r.route, 'step', { taskId: 't1' }, () => (calls++, never()))
    await sleep(7000) // the first try timed out, the second is waiting
    ac.abort()
    await sleep(0)
    expect(await p).toEqual(AWAY) // the strict answer of a task that is over
    expect(calls).toBe(2)
    await sleep(15_000)
    expect(calls).toBe(2) // nothing sent after Stop
  })
})

describe('AWAY3: an away question that is open while the link is live is withdrawn when the server answers', () => {
  it('the first normal answer of the task after an away question withdraws the open away questions, once', async () => {
    let backs = 0
    const away = createAwayRoute(link as never, { emit: () => undefined, stopRun: () => undefined, soleTask: () => 't1', awayShowMs: 0, onBack: () => { backs++ } })
    await away.route.after!('step', { taskId: 't1' }, { decision: 'ask' }, () => Promise.resolve(SERVER)) // an away question was raised for the task
    expect(backs).toBe(0)
    away.route.normalOk!({ taskId: 't1' }) // the server answered a call of the task on the live link
    expect(backs).toBe(1)
    away.route.normalOk!({ taskId: 't1' })
    expect(backs).toBe(1) // once: nothing is open any more
  })
})
