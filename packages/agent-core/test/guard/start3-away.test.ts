// SPDX-License-Identifier: AGPL-3.0-only
// START3: the person with the server really away. A start whose first connection is REFUSED at once (refused, no network) is answered at once; a silence waits the one deadline, not twice; other calls keep the schedule.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport } from '../../src/guard/net'

type Mode = 'refuse' | 'silent' | 'up'
function mk(mode: Mode) {
  const w = { factories: 0, sends: 0 }
  const factory = (): GuardTransport => {
    w.factories++
    return {
      async connect() { if (mode === 'refuse') throw new Error('ECONNREFUSED'); if (mode === 'silent') return new Promise<void>(() => undefined) },
      async nonce() { return 'n' },
      async send(env) { const e = env as Record<string, unknown>; w.sends++; return { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: {}, next_nonce: 'x', server_time: 1 } as GuardResponse },
      close() { /* */ },
    }
  }
  const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-start3-')), keys: null }).ensure()
  if (r.state !== 'ready') throw new Error('key')
  const link = createGuardLink()
  return { w, link, conn: createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: r.identity, sessionRef: () => 's', taskId: 't', link, transportFactory: factory }) }
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-15T13:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

describe('START3', () => {
  it('a start whose first connection is refused at once is answered at once (nothing sent, the link is away)', async () => {
    const { w, link, conn } = mk('refuse')
    const p = conn.call('permit', {})
    await vi.advanceTimersByTimeAsync(50)
    const r = await p
    expect(r.ok).toBe(false)
    expect(w.sends).toBe(0)
    expect(link.state()).toBe('away')
    expect(conn.reachedWire()).toBe(false)
  })
  it('a silent server: the start fails at the one deadline (10 s), not at twice that', async () => {
    const { w, conn } = mk('silent')
    const p = conn.call('permit', {})
    let at = -1
    void p.then(() => { at = Date.now() })
    const t0 = Date.now()
    await vi.advanceTimersByTimeAsync(10_200)
    expect((await p).ok).toBe(false)
    expect(at - t0).toBeLessThanOrEqual(10_100)
    expect(w.sends).toBe(0)
  })
  it('another call (a decision) with a refused connection keeps the schedule: it is not answered at once', async () => {
    const { conn } = mk('refuse')
    let done = false
    void conn.call('decide_step', { step_no: 1, phase: 'p1', site: 'example.com', flags: [] }).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(50)
    expect(done).toBe(false)
    conn.close()
  })
})
