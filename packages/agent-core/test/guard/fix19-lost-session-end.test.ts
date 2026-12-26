// SPDX-License-Identifier: AGPL-3.0-only
// FIX19 (item 3b), RULED 10 Dec 2026 by the team: when a running task learns `task_unknown` (the guard server lost its session: FIX15) the device sets the connection aside and goes on under the away rules.
// It used to send nothing more for that task, so the accounts kept it "running" until a 120-minute sweep and the next start was refused ("Three tasks are already running"). Now the device sends ONE end_task for it when the
// task ends: best effort, in the background (it never holds the person's task up), never repeated. The server (services/acira-guard) settles it as `session_lost` for the install and account that started it.
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundleOf, makeRoot } from './key-chain-helper'
import { createGuardNet } from '../../src/guard/net'
import type { GuardTransport } from '../../src/guard/net'
import { canonicalize } from '../../src/guard/net/envelope'
import { PERMIT_DOMAIN } from '../../src/guard/net/signed'
import { createTaskLifecycle } from '../../src/guard/task-lifecycle'

type Sent = { call: string; task_id?: string; body?: unknown }

async function rig(opts: { endAnswer?: (env: Sent) => Record<string, unknown> | Promise<Record<string, unknown>> } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
  const root = makeRoot()
  const chain = bundleOf(root, [{ kid: 'k1', public_key: raw }])
  const t0 = Date.now()
  const sent: Sent[] = []
  const closed: number[] = []
  const net = createGuardNet({
    roots: [root.pin], endpoint: 'http://127.0.0.1:1', dir: mkdtempSync(join(tmpdir(), 'fix19-lost-')), keys: null,
    transportFactory: () => ({
      async connect() { /* */ },
      async nonce() { return 'n-1' },
      async nonceInfo() { return { nonce: 'n-1', powDifficulty: 0 } },
      async send(env: { call: string; task_id?: string; install_id?: string; body?: unknown }) {
        sent.push({ call: env.call, ...(env.task_id ? { task_id: env.task_id } : {}), body: env.body })
        if (env.call === 'register_install') return { ok: true, call: 'register_install', seq: 0, body: { keys: [{ kid: 'k1', public_key: raw }] }, chain, next_nonce: 'n-2', server_time: Date.now() }
        if (env.call === 'permit') {
          const permit = { permit_id: `pm-${env.task_id}`, run_id: env.task_id, install_id: env.install_id, issued_at: t0 - 1000, expires_at: t0 + 600_000, max_steps: 100, max_server_decisions: 50, rules_version: 'dev-1' }
          const sig = sign(null, Buffer.from(PERMIT_DOMAIN + canonicalize(permit)), privateKey).toString('base64url')
          return { ok: true, call: 'permit', seq: 1, body: { permit, kid: 'k1', sig }, chain, next_nonce: 'n-3', server_time: Date.now() }
        }
        if (env.call === 'end_task' && opts.endAnswer) return opts.endAnswer({ call: env.call, ...(env.task_id ? { task_id: env.task_id } : {}), body: env.body })
        if (env.call === 'end_task') return { ok: false, error: 'task_unknown', next_nonce: 'n-5', server_time: Date.now() }
        return { ok: false, error: 'internal', next_nonce: 'n-4', server_time: Date.now() }
      },
      close() { closed.push(Date.now()) },
    }) as unknown as GuardTransport,
  })
  const stops: Array<[string, string]> = []
  const tasks = createTaskLifecycle({
    net, mode: () => 'enforce', account: { signedIn: () => true, sessionRef: () => 'sess-1', refresh: async () => undefined },
    emit: () => undefined, stopRun: (id, why) => stops.push([id, why]), platform: 'win', appVersion: '1', runExists: () => true,
  })
  for (const id of ['runA', 'runB']) await tasks.begin({ runId: id, principal: 'user', posture: 'ask_first', homeProfileId: 'p1' })
  const ends = (id: string) => sent.filter((s) => s.call === 'end_task' && s.task_id === id)
  const settle = () => new Promise<void>((r) => setTimeout(r, 30)) // the one-shot runs in the background
  return { tasks, sent, ends, stops, settle }
}

describe('a task whose server session was lost', () => {
  it('learns task_unknown, goes on, and sends ONE end_task for itself when it ends; the other task is untouched', async () => {
    const r = await rig()
    r.tasks.noteFailure('runA', 'task_unknown')
    expect(r.ends('runA')).toHaveLength(0) // nothing yet: the task is still running (under the away rules)
    r.tasks.noteFailure('runA', 'task_unknown') // told again: still one task, still nothing sent
    await r.tasks.end('runA', { state: 'done', stepsTaken: 3 })
    await r.settle()
    expect(r.ends('runA')).toHaveLength(1)
    expect(r.ends('runA')[0]!.body).toMatchObject({ steps_taken: 3 })
    expect(r.ends('runB')).toHaveLength(0)
    expect(r.stops).toEqual([])
  })

  it('a task that never lost its session ends exactly as before: one end_task, on its own connection', async () => {
    const r = await rig()
    await r.tasks.end('runB', { state: 'done', stepsTaken: 1 })
    await r.settle()
    expect(r.ends('runB')).toHaveLength(1)
  })

  it('never blocks the person: a server that never answers does not hold the end up, and nothing is sent twice', async () => {
    const never = new Promise<Record<string, unknown>>(() => undefined)
    const r = await rig({ endAnswer: () => never })
    r.tasks.noteFailure('runA', 'task_unknown')
    const t0 = Date.now()
    await r.tasks.end('runA', { state: 'done', stepsTaken: 0 })
    expect(Date.now() - t0).toBeLessThan(1500)
    await r.tasks.end('runA', { state: 'done', stepsTaken: 0 }) // a second end of the same task
    await r.settle()
    expect(r.ends('runA')).toHaveLength(1)
  })

  it('a refused or failed answer is not retried in a loop', async () => {
    const r = await rig({ endAnswer: () => ({ ok: false, error: 'task_unknown', next_nonce: 'n-9', server_time: Date.now() }) })
    r.tasks.noteFailure('runA', 'task_unknown')
    await r.tasks.end('runA', { state: 'error', stepsTaken: 2 })
    await r.settle()
    await new Promise((res) => setTimeout(res, 150))
    expect(r.ends('runA')).toHaveLength(1)
  })
})
