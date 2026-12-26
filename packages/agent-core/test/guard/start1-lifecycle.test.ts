// SPDX-License-Identifier: AGPL-3.0-only
// START1 on the CONN2 harness. (CONN2 note follows) CONN2 (RULED 14 Dec 2026 by the team; live29, 17:08 to 17:22 UTC): at the first launch the app said "the safety server can't be reached, the task did not start" for about five minutes and worked at once after a
// relaunch. Nothing looked for the server again while the link was away and NO TASK was open (a refused start leaves no task; the look at the server stopped when no task was open), a start did not join a look in flight,
// the clean-up of what an earlier run left open ran IN FRONT of the permit, and the log said only "deadline". These tests: the app comes back without a relaunch, a Send while away makes a look, a start waits for the look
// in flight, the clean-up never delays a start, and every failure is logged as a content-free code (phase + cause).
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundleOf, makeRoot } from './key-chain-helper'
import { createGuardNet } from '../../src/guard/net'
import { failureCause } from '../../src/guard/net/cause'
import { canonicalize } from '../../src/guard/net/envelope'
import { PERMIT_DOMAIN } from '../../src/guard/net/signed'
import type { GuardTransport } from '../../src/guard/net'
import { createTaskLifecycle } from '../../src/guard/task-lifecycle'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const RAW = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
const ROOT = makeRoot()
const CHAIN = bundleOf(ROOT, [{ kid: 'k1', public_key: RAW }], { notAfter: Date.now() + 80 * 86_400_000 })
const signDoc = (domain: string, doc: unknown): string => sign(null, Buffer.from(domain + canonicalize(doc)), privateKey).toString('base64url')

interface World { hangConnects?: number; reach: 'none' | 'full'; connects: number; nonces: number; permits: number; connectMs: number; connectErr?: () => Error; hangEndTask?: boolean }

function transportOf(w: World, taskId?: string): GuardTransport {
  return {
    async connect() { w.connects++; if (taskId && (w.hangConnects ?? 0) > 0) { w.hangConnects!--; await new Promise(() => undefined) }; if (w.connectMs > 0) await new Promise((x) => setTimeout(x, w.connectMs)); if (w.reach === 'none') throw (w.connectErr?.() ?? new Error('connect')) },
    async nonce() { w.nonces++; if (w.reach === 'none') throw new Error('nonce'); return 'n-1' },
    async nonceInfo() { w.nonces++; if (w.reach === 'none') throw new Error('nonce'); return { nonce: 'n-1', powDifficulty: 0 } },
    async send(env: { call: string; task_id?: string; install_id?: string }) {
      const now = Date.now()
      if (w.reach !== 'full') throw new Error('POST /v1/call blocked')
      if (env.call === 'register_install') return { ok: true, call: 'register_install', seq: 0, body: { keys: [{ kid: 'k1', public_key: RAW }] }, chain: CHAIN, next_nonce: 'n-2', server_time: now }
      if (env.call === 'permit') {
        w.permits++
        const permit = { permit_id: `pm-${env.task_id}`, run_id: env.task_id, install_id: env.install_id, issued_at: now - 1000, expires_at: now + 600_000, max_steps: 100, max_server_decisions: 50, rules_version: 'dev-1' }
        return { ok: true, call: 'permit', seq: 1, body: { permit, kid: 'k1', sig: signDoc(PERMIT_DOMAIN, permit) }, chain: CHAIN, next_nonce: 'n-3', server_time: now }
      }
      if (env.call === 'end_task' && w.hangEndTask) await new Promise((x) => setTimeout(x, 4000))
      return { ok: true, call: env.call, seq: 1, body: {}, next_nonce: 'n-5', server_time: now }
    },
    close() { /* */ },
  } as unknown as GuardTransport
}

function launch(w: World, log: string[], own: { dir?: string; reconnect?: readonly number[]; probeMs?: number; startProbeMs?: number } = {}) {
  const dir = own.dir ?? mkdtempSync(join(tmpdir(), 'conn2-'))
  const net = createGuardNet({ roots: [ROOT.pin], endpoint: 'http://127.0.0.1:1', dir, keys: null, transportFactory: (_e: unknown, o?: { taskId?: string | null }) => transportOf(w, o?.taskId ?? undefined), now: () => Date.now(), monotonic: () => performance.now(), settings: { callTimeoutMs: 800, firstConnectMs: 150, reconnectSchedule: [0.01] }, log: (l) => { log.push(l) } })
  const tasks = createTaskLifecycle({
    net, mode: () => 'enforce', account: { signedIn: () => true, sessionRef: () => 'sess-1', refresh: async () => undefined },
    emit: () => undefined, stopRun: () => undefined, platform: 'win', appVersion: '1.0.0', now: () => Date.now(), monotonic: () => performance.now(),
    probeMs: own.probeMs ?? 300, ...(own.startProbeMs ? { startProbeMs: own.startProbeMs } : {}), runExists: () => true, reconnectSchedule: own.reconnect ?? [0.05], log: (l: string) => { log.push(l) },
  } as never)
  return { net, tasks, dir }
}
const input = (runId: string) => ({ runId, principal: 'user', posture: 'ask_first', homeProfileId: 'p1' })
const until = async (cond: () => boolean, ms = 4000): Promise<void> => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await new Promise((x) => setTimeout(x, 15)) }
const world = (over: Partial<World> = {}): World => ({ reach: 'none', connects: 0, nonces: 0, permits: 0, connectMs: 0, ...over })


describe('START1: the first start after the app opened', () => {
  it('the first connection hangs, its replacement answers: the task starts ONCE with its permit (no refusal, no second permit)', async () => {
    const w = world({ reach: 'full', hangConnects: 1 }); const log: string[] = []
    const { tasks } = launch(w, log)
    await tasks.begin(input('a') as never)
    expect(w.permits).toBe(1)
  })
  it('the permit never reached the wire twice over (first connection and its replacement hang): the start is asked once more on a fresh connection and then runs, one permit', async () => {
    const w = world({ reach: 'full', hangConnects: 2 }); const log: string[] = []
    const { tasks } = launch(w, log)
    await tasks.begin(input('a') as never)
    expect(w.permits).toBe(1)
  })
  it('the server really away (everything hangs): the honest refusal, no permit, nothing started', async () => {
    const w = world({ reach: 'full', hangConnects: 99 }); const log: string[] = []
    const { tasks } = launch(w, log)
    await expect(tasks.begin(input('a') as never)).rejects.toBeTruthy()
    expect(w.permits).toBe(0)
  })
  it('Stop while the start waits: the start ends at once, no permit is ever asked for', async () => {
    const w = world({ reach: 'full', hangConnects: 99 }); const log: string[] = []
    const { tasks } = launch(w, log)
    const p = tasks.begin(input('a') as never)
    await new Promise((x) => setTimeout(x, 100))
    tasks.cancel?.('a')
    await expect(p).rejects.toBeTruthy()
    expect(w.permits).toBe(0)
  })
})
