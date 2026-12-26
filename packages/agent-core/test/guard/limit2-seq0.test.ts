// SPDX-License-Identifier: AGPL-3.0-only
// LIMIT2 / SEC-R28 record (RULED 15 Dec 2026 by the team): when a step decision is put ahead of held page requests, only the calls that belong to the task are renumbered. A call with no task (seq 0: tables,
// explain_site, report_telemetry ...) that waits behind them keeps seq 0; before, it was given a task sequence number it must never carry.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport, InstallIdentity } from '../../src/guard/net'

const identity = (): InstallIdentity => {
  const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-limit2-')), keys: null }).ensure()
  if (r.state !== 'ready') throw new Error('key')
  return r.identity
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const heldBody = { v: 1, point: 'held', late: false, clickHeld: false, facts: { pageInit: false, bodyless: true, clean: false, data: false } }
const step = (no: number) => ({ step_no: no, phase: 'p1', site: 'example.com', flags: [] })

describe('LIMIT2: the order change renumbers only the calls of the task', () => {
  it('a call with no task (seq 0) queued behind unsent held requests keeps seq 0 when a step decision goes ahead of them', async () => {
    const sent: Array<{ call: string; seq: number }> = []
    let nonces = 0
    const t: GuardTransport = {
      async connect() { /* open */ },
      async nonce() { return `n-${++nonces}` },
      async send(env) {
        const e = env as unknown as Record<string, unknown>
        sent.push({ call: e.call as string, seq: e.seq as number })
        await sleep(20)
        return { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: { verdict: 'ask', tables: {} }, next_nonce: 'n-next', server_time: Date.now() } as unknown as GuardResponse
      },
      close() { /* nothing */ },
    }
    const conn = createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: identity(), sessionRef: () => 's', taskId: 'task-1', link: createGuardLink(), transportFactory: () => t, settings: { reconnectScheduleMs: [1] } as never })
    const h1 = conn.call('decide_request', heldBody) // on the wire at once
    const h2 = conn.call('decide_request', heldBody) // waits, not yet sent
    const other = conn.call('report_telemetry', { v: 1 } as never) // no task: seq 0, behind h2
    const own = conn.call('decide_step', step(1)) // goes ahead of h2
    await Promise.allSettled([h1, h2, other, own])
    const seqOf = (c: string) => sent.filter((s) => s.call === c).map((s) => s.seq)
    expect(seqOf('report_telemetry')).toEqual([0])
    const task = sent.filter((s) => s.call !== 'report_telemetry').map((s) => s.seq)
    expect(task).toEqual([1, 2, 3]) // the task's numbers are whole: 1, 2, 3, no gap
  })
})
