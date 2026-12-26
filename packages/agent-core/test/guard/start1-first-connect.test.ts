// SPDX-License-Identifier: AGPL-3.0-only
// START1 (15 Dec 2026, live42): the first task right after the app opened waited 10 s on a first connection that hung, then "the task did not start" while the server answered in 0.4 s.
// The first connection of a task is tried with a short bound and a hung attempt is replaced by a fresh one; nothing has been sent by then, so nothing can be decided twice.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport } from '../../src/guard/net'

const hang = <T>(): Promise<T> => new Promise<T>(() => undefined)
function world(hangs: { connect: number; nonce: number }) {
  const w = { factories: 0, sends: 0, closes: 0, rids: [] as unknown[] }
  let n = 0
  const factory = (): GuardTransport => {
    w.factories++
    return {
      async connect() { if (hangs.connect > 0) { hangs.connect--; return hang<void>() } },
      async nonce() { if (hangs.nonce > 0) { hangs.nonce--; return hang<string>() } return `n-${++n}` },
      async send(env) {
        const e = env as Record<string, unknown>
        w.sends++; w.rids.push(e.rid)
        return { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: { ok: 1 }, next_nonce: `next-${++n}`, server_time: 1 } as GuardResponse
      },
      close() { w.closes++ },
    }
  }
  return { w, factory }
}
const identity = () => {
  const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-start1-')), keys: null }).ensure()
  if (r.state !== 'ready') throw new Error('key')
  return r.identity
}
const mk = (hangs: { connect: number; nonce: number }) => {
  const net = world(hangs)
  const conn = createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: identity(), sessionRef: () => 's', taskId: 'task-1', link: createGuardLink(), transportFactory: net.factory })
  return { net, conn }
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-15T13:00:00Z')) })
afterEach(() => { vi.useRealTimers() })
const permit = { intent_kind: 'unknown' }

describe('START1: a hung first connection is replaced, nothing is sent twice', () => {
  it('first connect hangs, the second answers: the permit goes once, after about 3 s, not after 10 s', async () => {
    const { net, conn } = mk({ connect: 1, nonce: 0 })
    const p = conn.call('permit', permit)
    await vi.advanceTimersByTimeAsync(3_100)
    const r = await p
    expect(r.ok).toBe(true)
    expect(net.w.factories).toBe(2)
    expect(net.w.sends).toBe(1)
    expect(net.w.closes).toBeGreaterThanOrEqual(1) // the hung attempt was closed
    expect(conn.reachedWire()).toBe(true)
  })
  it('the first one-time token hangs: replaced the same way, one send', async () => {
    const { net, conn } = mk({ connect: 0, nonce: 1 })
    const p = conn.call('permit', permit)
    await vi.advanceTimersByTimeAsync(3_100)
    expect((await p).ok).toBe(true)
    expect(net.w.sends).toBe(1)
  })
  it('the server really away (every attempt hangs): an honest failure, nothing was sent, reachedWire stays false', async () => {
    const { net, conn } = mk({ connect: 99, nonce: 0 })
    const p = conn.call('permit', permit)
    await vi.advanceTimersByTimeAsync(10_100)
    const r = await p
    expect(r.ok).toBe(false)
    expect(net.w.sends).toBe(0)
    expect(conn.reachedWire()).toBe(false)
  })
  it('a healthy first connection is untouched: one factory, one send, no wait', async () => {
    const { net, conn } = mk({ connect: 0, nonce: 0 })
    expect((await conn.call('permit', permit)).ok).toBe(true)
    expect(net.w.factories).toBe(1)
    expect(net.w.sends).toBe(1)
  })
  it('Stop while waiting: closing the connection answers the waiting call at once and sends nothing', async () => {
    const { net, conn } = mk({ connect: 99, nonce: 0 })
    const p = conn.call('permit', permit)
    await vi.advanceTimersByTimeAsync(1_000)
    conn.close()
    const r = await p
    expect(r.ok).toBe(false)
    expect(net.w.sends).toBe(0)
  })
})
