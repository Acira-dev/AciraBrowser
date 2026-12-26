// SPDX-License-Identifier: AGPL-3.0-only
// TELEM8 (item 1): the time Acira's checks took is the UNION of the spans calls waited, never their sum: three calls waiting at the same time on a slow link count once (the real connection, a scripted transport).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport } from '../../src/guard/net'

const identity = () => { const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-t8-')), keys: null }).ensure(); if (r.state !== 'ready') throw new Error('key'); return r.identity }
const step = (no: number) => ({ step_no: no, phase: 'p1', site: 'example.com', flags: [] })

describe('TELEM8: wait_ms is the union of the waits', () => {
  it('three calls sent at once, each answered after 200 ms on one line: the sum would be about 1200 ms, the time the task really waited about 600 ms', async () => {
    let nonces = 0
    const factory = (): GuardTransport => ({
      async connect() { /* open */ },
      async nonce() { return `n-${++nonces}` },
      async send(env) { await new Promise((x) => setTimeout(x, 200)); const e = env as Record<string, unknown>; return { ok: true, call: e.call as never, seq: e.seq as number, rid: e.rid as string, body: { verdict: 'ask' }, next_nonce: 'n-next', server_time: Date.now() } as GuardResponse },
      close() { /* nothing */ },
    })
    const conn = createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: identity(), sessionRef: () => 's', taskId: 'task-1', link: createGuardLink(), transportFactory: factory, settings: { reconnectSchedule: [10] } } as never)
    const t0 = Date.now()
    await Promise.all([conn.call('decide_step', step(1)), conn.call('decide_step', step(2)), conn.call('decide_step', step(3))])
    const real = Date.now() - t0
    const w = (conn.stats() as unknown as { wait_ms: number }).wait_ms
    expect(w).toBeGreaterThan(real * 0.7)
    expect(w).toBeLessThanOrEqual(real + 30) // never more than the time that really passed
  })
})
