// SPDX-License-Identifier: AGPL-3.0-only
// AWAY2 (REAL39, tv06) reproduction at the connection: the socket drops once for 1 s in the middle of a task, then ten more steps run over 60 s. Result on the unchanged connection (cand52): every step is answered
// by the server on the new connection, the link stays online, the sequence has no gap: the connection layer is NOT what left cards behind after the reconnect (see the reason codes below for the part that is).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardLinkEvent, GuardResponse, GuardTransport } from '../../src/guard/net'
import { guardCall } from '../../src/guard/call'
import { runInTask } from '../../src/guard/task-context'
import { takeFailReasons } from '../../src/guard/fail-reasons'
import { createAwayRoute } from '../../src/guard/away-wiring'
import { RemoteFailed } from '../../src/guard/remote-decision-client'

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


beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-14T10:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

describe('AWAY2: a socket dropped once, then ten steps over 60 s', () => {
  it('every step after the reconnect is answered by the server on the new connection: no away, no gap in the sequence', async () => {
    const { net, link, events, conn } = mk()
    await conn.call('decide_step', step(1))
    net.w.closedNext = 2 // the drop: the reopen finds it closed again, the outage schedule (1 s) takes over
    const p = conn.call('decide_step', step(2))
    await vi.advanceTimersByTimeAsync(10)
    expect(link.state()).toBe('away')
    await vi.advanceTimersByTimeAsync(1500)
    expect(await p).toMatchObject({ ok: true, seq: 2 })
    expect(link.state()).toBe('online')
    for (let i = 3; i <= 12; i++) {
      await vi.advanceTimersByTimeAsync(6000)
      const r = await conn.call('decide_step', step(i))
      expect(r).toMatchObject({ ok: true, seq: i })
      expect(link.state()).toBe('online')
    }
    expect(events.filter((e) => e.type === 'away').length).toBe(1) // only the one gap
    expect(net.w.attempts.map((a) => a.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })
})

describe('AWAY2: a decision that fails closed on a live connection names its cause (content-free) in the run record', () => {
  it('a typed failure, a timeout and an unnamed error are counted by code for the task, nothing else', async () => {
    const fc = (v: string): string => v
    await runInTask('task-x', async () => {
      await guardCall(() => Promise.reject(new RemoteFailed('bad_signature')), 50, (why) => fc(why))
      await guardCall(() => Promise.reject(new RemoteFailed('queue_full')), 50, (why) => fc(why))
      await guardCall(() => Promise.reject(new RemoteFailed('queue_full')), 50, (why) => fc(why))
      await guardCall(() => Promise.reject(new Error('secret message with https://x.example/path')), 50, (why) => fc(why))
      const slow = guardCall(() => new Promise<string>(() => undefined), 50, (why) => fc(why))
      await vi.advanceTimersByTimeAsync(60)
      await slow
    })
    expect(takeFailReasons('task-x')).toEqual({ bad_signature: 1, queue_full: 2, error: 1, timeout: 1 })
    expect(takeFailReasons('task-x')).toBeUndefined() // read once
  })

  it('the run record carries them as fc:<code> next to the away decisions (away:<why>)', async () => {
    const link = createGuardLink()
    const away = createAwayRoute(link, { emit: () => undefined, stopRun: () => undefined, soleTask: () => undefined })
    await runInTask('task-y', async () => { await guardCall(() => Promise.reject(new RemoteFailed('deadline')), 50, (why) => why) })
    expect(away.awayOf('task-y')).toEqual({ steps: 0, questions: 0, paused: 0, why: { 'fc:deadline': 1 } })
  })
})
