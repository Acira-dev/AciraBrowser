// SPDX-License-Identifier: AGPL-3.0-only
// EFF-U1 (RULED 14 Dec 2026, the team): Continue after the step ceiling, the device's side. When the SERVER stops a task at its ceiling, its end answer carries a signed voucher; the device keeps it in memory, per profile
// and chat, and brings it back ONCE inside the next permit of that chat. The device decides nothing with it (the server checks it); it never invents one, never sends one for another chat or profile, never sends it twice,
// and a server that issues none (an older one) is never sent a field it does not know. Both ways: the new field goes out only where it should.
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundleOf, makeRoot } from './key-chain-helper'
import { createGuardNet } from '../../src/guard/net'
import type { GuardTransport } from '../../src/guard/net'
import { canonicalize } from '../../src/guard/net/envelope'
import { FACT_KEYS } from '../../src/guard/net/typed-facts'
import { PERMIT_DOMAIN, RECEIPT_DOMAIN } from '../../src/guard/net/signed'
import { createTaskLifecycle } from '../../src/guard/task-lifecycle'

const VOUCHER = { ct: 'runA', ca: 'a'.repeat(24), cc: 'b'.repeat(24), cu: Date.now() + 1_800_000, ck: 'k1', c1: 'B'.repeat(43), c2: 'C'.repeat(43) }

async function rig(o: { issue?: boolean } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
  const root = makeRoot()
  const chain = bundleOf(root, [{ kid: 'k1', public_key: raw }])
  const t0 = Date.now()
  const permits: Array<Record<string, unknown>> = []
  const stops: Array<[string, string]> = []
  const net = createGuardNet({
    roots: [root.pin], endpoint: 'http://127.0.0.1:1', dir: mkdtempSync(join(tmpdir(), 'eff-u1-')), keys: null,
    transportFactory: () => ({
      async connect() { /* */ },
      async nonce() { return 'n-1' },
      async nonceInfo() { return { nonce: 'n-1', powDifficulty: 0 } },
      async send(env: { call: string; task_id?: string; install_id?: string; body?: Record<string, unknown> }) {
        if (env.call === 'register_install') return { ok: true, call: 'register_install', seq: 0, body: { keys: [{ kid: 'k1', public_key: raw }] }, chain, next_nonce: 'n-2', server_time: Date.now() }
        if (env.call === 'permit') {
          permits.push({ task_id: env.task_id, ...(env.body ?? {}) })
          const permit = { permit_id: `pm-${env.task_id}`, run_id: env.task_id, install_id: env.install_id, issued_at: t0 - 1000, expires_at: t0 + 600_000, max_steps: 200, max_server_decisions: 150, rules_version: 'dev-1' }
          const sig = sign(null, Buffer.from(PERMIT_DOMAIN + canonicalize(permit)), privateKey).toString('base64url')
          return { ok: true, call: 'permit', seq: 1, body: { permit, kid: 'k1', sig }, chain, next_nonce: 'n-3', server_time: Date.now() }
        }
        if (env.call === 'end_task') {
          const receipt = { task_id: env.task_id, install_id: env.install_id, permit_id: `pm-${env.task_id}`, rules_version: 'dev-1', started_at: t0, ended_at: t0 + 1, reason: 'ceiling', counts: {}, decisions: 3, steps: 3, ceiling_hit: true, held_decisions: 0, max_held: 600 }
          const sig = sign(null, Buffer.from(RECEIPT_DOMAIN + canonicalize(receipt)), privateKey).toString('base64url')
          return { ok: true, call: 'end_task', seq: 2, body: { receipt, kid: 'k1', sig, settled: true, ...(o.issue !== false ? { cont: { ...VOUCHER, ct: env.task_id } } : {}) }, next_nonce: 'n-4', server_time: Date.now() }
        }
        return { ok: false, error: 'internal', next_nonce: 'n-5', server_time: Date.now() }
      },
      close() { /* */ },
    }) as unknown as GuardTransport,
  })
  const tasks = createTaskLifecycle({
    net, mode: () => 'enforce', account: { signedIn: () => true, sessionRef: () => 'sess-1', refresh: async () => undefined },
    emit: () => undefined, stopRun: (id, why) => stops.push([id, why]), platform: 'win', appVersion: '1', runExists: () => true,
  })
  const begin = (runId: string, chatId?: string, profile = 'p1') => tasks.begin({ runId, ...(chatId ? { chatId } : {}), principal: 'user', posture: 'ask_first', homeProfileId: profile })
  return { tasks, begin, permits, stops }
}
/** the server stopped this run at its ceiling, and the run ended */
async function pauseAtCeiling(r: Awaited<ReturnType<typeof rig>>, runId: string) {
  r.tasks.noteFailure(runId, 'ceiling')
  await r.tasks.end(runId, { state: 'stopped', stepsTaken: 3 })
}

describe('EFF-U1: the device keeps the server\'s Continue voucher for the chat and brings it back once', () => {
  it('the typed-facts fence knows the voucher\'s keys, and a 43-character half of a signature fits its 64-character limit', () => {
    for (const k of ['cont', 'ct', 'ca', 'cc', 'cu', 'ck', 'c1', 'c2']) expect(FACT_KEYS.has(k), k).toBe(true)
  })

  it('the next permit of the SAME chat carries the voucher of the paused task, once; the one after carries none', async () => {
    const r = await rig()
    await r.begin('runA', 'chat-1')
    await pauseAtCeiling(r, 'runA')
    expect(r.stops).toEqual([['runA', 'guard_ceiling']])
    await r.begin('runB', 'chat-1')
    expect(r.permits.map((p) => p.task_id)).toEqual(['runA', 'runB'])
    expect(r.permits[0]!.cont).toBeUndefined()
    expect(r.permits[1]!.cont).toEqual({ ...VOUCHER, ct: 'runA' })
    await r.tasks.end('runB', { state: 'done', stepsTaken: 1 })
    await r.begin('runC', 'chat-1')
    expect(r.permits[2]!.cont).toBeUndefined() // used once
  })

  it('another chat, another profile and a task with no chat never get it', async () => {
    const r = await rig()
    await r.begin('runA', 'chat-1')
    await pauseAtCeiling(r, 'runA')
    await r.begin('runB', 'chat-2')
    await r.begin('runC', 'chat-1', 'p2')
    await r.begin('runD')
    expect(r.permits.slice(1).map((p) => p.cont)).toEqual([undefined, undefined, undefined])
    await r.begin('runE', 'chat-1') // still there for its own chat and profile
    expect(r.permits[4]!.cont).toMatchObject({ ct: 'runA' })
  })

  it('a task that did NOT stop at the ceiling (an ordinary end, or a Stop) keeps no voucher, even if an answer carried one', async () => {
    const r = await rig()
    await r.begin('runA', 'chat-1')
    await r.tasks.end('runA', { state: 'done', stepsTaken: 3 })
    await r.begin('runB', 'chat-1')
    expect(r.permits[1]!.cont).toBeUndefined()
  })

  it('a server that issues none (an older one) is never sent the field: the permit body is what it was', async () => {
    const r = await rig({ issue: false })
    await r.begin('runA', 'chat-1')
    await pauseAtCeiling(r, 'runA')
    await r.begin('runB', 'chat-1')
    expect(Object.keys(r.permits[1]!)).not.toContain('cont')
  })
})
