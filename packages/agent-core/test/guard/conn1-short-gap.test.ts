// SPDX-License-Identifier: AGPL-3.0-only
// CONN1 (14 Dec 2026, REAL6/REAL8): three gaps of 1.6 to 2.9 s in one day's real runs showed "the safety server can't be reached" and "Reconnected" with no expiry behind them. Two parts:
//  (a) a socket the server or the network closed while it sat idle is reopened once, quietly, and the same call goes again: the link never goes away, nothing is shown;
//  (b) the line is shown only when the server has been away AWAY_SHOW_MS (5 s) or when an away decision asks the person; a gap that heals by itself shows neither the away nor the back line.
// Fail-closed is untouched: the call is still awaited; a second drop, a failed connect or any other error is the outage it always was.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import { AWAY_SHOW_MS } from '../../src/guard/net/link'
import type { GuardLinkEvent, GuardResponse, GuardTransport } from '../../src/guard/net'
import { createAwayRoute } from '../../src/guard/away-wiring'

interface World { closedNext: number; connectFails: number; factories: number; attempts: Array<{ seq: unknown; rid: unknown }> }
function world() {
  const w: World = { closedNext: 0, connectFails: 0, factories: 0, attempts: [] }
  let n = 0
  const factory = (): GuardTransport => {
    w.factories++
    return {
      async connect() { if (w.connectFails > 0) { w.connectFails--; throw new Error('down') } },
      async nonce() { return `fresh-${++n}` },
      async send(env) {
        const e = env as Record<string, unknown>
        if (w.closedNext > 0) { w.closedNext--; throw new Error('closed') }
        w.attempts.push({ seq: e.seq, rid: e.rid })
        return { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: { echoed: e.seq }, next_nonce: `next-${++n}`, server_time: 1 } as GuardResponse
      },
      close() { /* nothing */ },
    }
  }
  return { w, factory }
}
const identity = () => {
  const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-conn1-')), keys: null }).ensure()
  if (r.state !== 'ready') throw new Error('key')
  return r.identity
}
const step = (no: number) => ({ step_no: no, phase: 'p1', site: 'example.com', flags: [] })
const mk = () => {
  const net = world()
  const link = createGuardLink()
  const events: GuardLinkEvent[] = []
  link.on((e) => events.push(e))
  const conn = createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: identity(), sessionRef: () => 'sess-1', taskId: 'task-1', link, transportFactory: net.factory })
  return { net, link, events, conn }
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-14T10:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

describe('CONN1 (a): a socket closed while idle is reopened quietly', () => {
  it('the next call finds the socket closed: one reopen, the same call goes again, the link never goes away', async () => {
    const { net, link, events, conn } = mk()
    expect(await conn.call('decide_step', step(1))).toMatchObject({ ok: true, seq: 1 })
    net.w.closedNext = 1 // the server or the network closed the idle socket
    const b = await conn.call('decide_step', step(2)) // no timer advanced: no pause, no schedule
    expect(b).toMatchObject({ ok: true, seq: 2 })
    expect(link.state()).toBe('online')
    expect(events.filter((e) => e.type === 'away' || e.type === 'back')).toEqual([])
    expect(net.w.factories).toBe(2)
    expect(conn.stats().socket_reopened).toBe(1)
    expect(net.w.attempts.map((a) => a.seq)).toEqual([1, 2]) // the call that went again is the same sequence number, never a new one, never twice
  })

  it('a second drop on the new socket is the outage it always was: away at once, the schedule, then back', async () => {
    const { net, link, events, conn } = mk()
    await conn.call('decide_step', step(1))
    net.w.closedNext = 2
    const p = conn.call('decide_step', step(2))
    await vi.advanceTimersByTimeAsync(10)
    expect(link.state()).toBe('away')
    await vi.advanceTimersByTimeAsync(1500) // first schedule step (1 s)
    expect(await p).toMatchObject({ ok: true, seq: 2 })
    expect(link.state()).toBe('online')
    expect(events.map((e) => e.type).filter((t) => t === 'away' || t === 'back')).toEqual(['away', 'back'])
  })

  it('a reopen that cannot connect is an outage; the call is still awaited, never answered by a guess', async () => {
    const { net, link, conn } = mk()
    await conn.call('decide_step', step(1))
    net.w.closedNext = 1
    net.w.connectFails = 1
    const p = conn.call('decide_step', step(2))
    await vi.advanceTimersByTimeAsync(10)
    expect(link.state()).toBe('away')
    let settled = false
    void p.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(10)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await p).toMatchObject({ ok: true, seq: 2 })
  })

  it('a first connect that fails (no socket ever opened) is an outage at once, as before', async () => {
    const { net, link, conn } = mk()
    net.w.connectFails = 1
    const p = conn.call('decide_step', step(1))
    await vi.advanceTimersByTimeAsync(10)
    expect(link.state()).toBe('away')
    await vi.advanceTimersByTimeAsync(3000)
    expect(await p).toMatchObject({ ok: true, seq: 1 })
    expect(conn.stats().socket_reopened).toBe(0)
  })
})

describe('CONN1 (b): the line waits for a gap that is not a blip', () => {
  const setup = () => {
    const link = createGuardLink()
    const shown: Array<{ runId: string; tpl: string }> = []
    const route = createAwayRoute(link, { stopRun: () => undefined, emit: (runId, ev) => { shown.push({ runId, tpl: ev.tpl }) } })
    // what the lifecycle does with the link's events (task-lifecycle.ts offLink): the away line, then the back line, for the open task
    link.on((e) => {
      if (e.type === 'away' && e.messageId) route.emit('run-1', { type: 'notice', level: 'warn', tpl: 'guard.away' })
      if (e.type === 'back' && e.messageId) route.emit('run-1', { type: 'notice', level: 'info', tpl: 'guard.back' })
    })
    return { link, shown, route }
  }

  it('the gaps of the real runs (1.6, 2.4, 2.9 s) show nothing at all, and use up no throttle', async () => {
    const { link, shown } = setup()
    for (const gap of [1600, 2400, 2900]) {
      link.noteFailure()
      await vi.advanceTimersByTimeAsync(gap)
      link.noteSuccess()
      await vi.advanceTimersByTimeAsync(20_000)
    }
    expect(shown).toEqual([])
  })

  it('a gap that lasts AWAY_SHOW_MS shows the away line once, and "back" when it heals', async () => {
    const { link, shown } = setup()
    expect(AWAY_SHOW_MS).toBe(5000)
    link.noteFailure()
    await vi.advanceTimersByTimeAsync(AWAY_SHOW_MS - 100)
    expect(shown).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    expect(shown).toEqual([{ runId: 'run-1', tpl: 'guard.away' }])
    await vi.advanceTimersByTimeAsync(30_000)
    link.noteSuccess()
    expect(shown.map((s) => s.tpl)).toEqual(['guard.away', 'guard.back'])
  })

  it('a blip right before a real outage does not cost the real outage its line (the one-a-minute throttle is not spent)', async () => {
    const { link, shown } = setup()
    link.noteFailure()
    await vi.advanceTimersByTimeAsync(2000)
    link.noteSuccess()
    await vi.advanceTimersByTimeAsync(20_000) // inside the link's own minute
    link.noteFailure()
    await vi.advanceTimersByTimeAsync(6000)
    expect(shown).toEqual([{ runId: 'run-1', tpl: 'guard.away' }])
    link.noteSuccess()
    expect(shown.map((s) => s.tpl)).toEqual(['guard.away', 'guard.back'])
  })

  it('a person is asked because the server is away: the line comes at once, whatever the gap so far', async () => {
    const link = createGuardLink()
    const shown: string[] = []
    const route = createAwayRoute(link, { stopRun: () => undefined, emit: (_r, ev) => { shown.push(ev.tpl) } })
    link.noteFailure()
    const out = await route.route.after!('ask', { taskId: 'run-1' }, { decision: 'ask' }, async () => ({ decision: 'ask' }))
    expect(out).toEqual({ decision: 'ask' })
    expect(shown).toEqual(['guard.away'])
    link.noteSuccess()
    route.emit('run-1', { type: 'notice', level: 'info', tpl: 'guard.back' })
    expect(shown).toEqual(['guard.away', 'guard.back'])
  })

  it('a task that starts without the checks (now) says so at once', async () => {
    const link = createGuardLink()
    const shown: string[] = []
    const route = createAwayRoute(link, { stopRun: () => undefined, emit: (_r, ev) => { shown.push(ev.tpl) } })
    link.noteFailure()
    route.emit('run-2', { type: 'notice', level: 'warn', tpl: 'guard.away' }, { now: true })
    expect(shown).toEqual(['guard.away'])
  })

  it('a run that ends while its line is waiting is told nothing later', async () => {
    const { link, shown, route } = setup()
    link.noteFailure()
    await vi.advanceTimersByTimeAsync(1000)
    route.awayOf('run-1') // the run ended
    await vi.advanceTimersByTimeAsync(10_000)
    expect(shown).toEqual([])
  })

  it('the task that starts after a blip nobody was told about is not told "back"; after a gap that was told, it is', async () => {
    const { link, shown, route } = setup()
    link.noteFailure()
    await vi.advanceTimersByTimeAsync(1500)
    link.noteSuccess()
    route.emit('run-3', { type: 'notice', level: 'info', tpl: 'guard.back' }, { first: true })
    expect(shown).toEqual([])
    link.noteFailure()
    await vi.advanceTimersByTimeAsync(6000)
    link.noteSuccess()
    route.emit('run-4', { type: 'notice', level: 'info', tpl: 'guard.back' }, { first: true })
    expect(shown.map((x) => x.runId + ':' + x.tpl)).toEqual(['run-1:guard.away', 'run-1:guard.back', 'run-4:guard.back'])
  })

  it('awayShowMs 0 restores the old behaviour (the line at once)', async () => {
    const link = createGuardLink()
    const shown: string[] = []
    const route = createAwayRoute(link, { stopRun: () => undefined, emit: (_r, ev) => { shown.push(ev.tpl) }, awayShowMs: 0 })
    link.noteFailure()
    route.emit('run-1', { type: 'notice', level: 'warn', tpl: 'guard.away' })
    expect(shown).toEqual(['guard.away'])
  })
})
