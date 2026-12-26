// SPDX-License-Identifier: AGPL-3.0-only
// START2: a person on a weak line (every phase 1.5 to 2 s, or one slow connect) still starts; the extra attempts are only extra chances: a slow first attempt is never stopped, nothing is sent twice.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport } from '../../src/guard/net'

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
function world(ms: { connect: number[]; nonce: number; send: number }) {
  const w = { factories: 0, sends: 0, closed: [] as number[] }
  let n = 0
  const factory = (): GuardTransport => {
    const id = w.factories++
    const connectMs = ms.connect[Math.min(id, ms.connect.length - 1)]!
    return {
      async connect() { await wait(connectMs) },
      async nonce() { await wait(ms.nonce); return `n-${++n}` },
      async send(env) {
        const e = env as Record<string, unknown>
        await wait(ms.send); w.sends++
        return { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: { ok: 1 }, next_nonce: `x-${++n}`, server_time: 1 } as GuardResponse
      },
      close() { w.closed.push(id) },
    }
  }
  return { w, factory }
}
const identity = () => {
  const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-start2-')), keys: null }).ensure()
  if (r.state !== 'ready') throw new Error('key')
  return r.identity
}
const mk = (ms: { connect: number[]; nonce: number; send: number }) => {
  const net = world(ms)
  return { net, conn: createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: identity(), sessionRef: () => 's', taskId: 'task-1', link: createGuardLink(), transportFactory: net.factory }) }
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-15T13:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

describe('START2: a slow line starts, as it did before', () => {
  it('every phase takes 2 s (connect, token, send = 6 s): the task starts, once', async () => {
    const { net, conn } = mk({ connect: [2000], nonce: 2000, send: 2000 })
    const p = conn.call('permit', {})
    await vi.advanceTimersByTimeAsync(7_000)
    expect((await p).ok).toBe(true)
    expect(net.w.sends).toBe(1)
  })
  it('one slow connect (4 s on every attempt): the first attempt is not stopped and wins; the others are closed', async () => {
    const { net, conn } = mk({ connect: [4000], nonce: 200, send: 200 })
    const p = conn.call('permit', {})
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await p).ok).toBe(true)
    expect(net.w.sends).toBe(1)
    expect(net.w.closed.length).toBe(net.w.factories - 1)
  })
  it('a connect that needs 8 s on every attempt still starts (as it did with the whole 10 s)', async () => {
    const { net, conn } = mk({ connect: [8000], nonce: 300, send: 300 })
    const p = conn.call('permit', {})
    await vi.advanceTimersByTimeAsync(9_500)
    expect((await p).ok).toBe(true)
    expect(net.w.sends).toBe(1)
  })
  it('the first attempt hangs, the second is fast: it wins at about 3 s', async () => {
    const { net, conn } = mk({ connect: [60_000, 100], nonce: 100, send: 100 })
    const p = conn.call('permit', {})
    await vi.advanceTimersByTimeAsync(3_600)
    expect((await p).ok).toBe(true)
    expect(net.w.sends).toBe(1)
  })
})
