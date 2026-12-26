// SPDX-License-Identifier: AGPL-3.0-only
// CONN2 (RULED 14 Dec 2026 by the team; live29, 17:08 to 17:22 UTC): at the first launch the app said "the safety server can't be reached, the task did not start" for about five minutes and worked at once after a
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

interface World { reach: 'none' | 'full'; connects: number; nonces: number; permits: number; connectMs: number; connectErr?: () => Error; hangEndTask?: boolean }

function transportOf(w: World): GuardTransport {
  return {
    async connect() { w.connects++; if (w.connectMs > 0) await new Promise((x) => setTimeout(x, w.connectMs)); if (w.reach === 'none') throw (w.connectErr?.() ?? new Error('connect')) },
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
  const net = createGuardNet({ roots: [ROOT.pin], endpoint: 'http://127.0.0.1:1', dir, keys: null, transportFactory: () => transportOf(w), now: () => Date.now(), monotonic: () => performance.now(), settings: { callTimeoutMs: 400, reconnectSchedule: [0.01] }, log: (l) => { log.push(l) } })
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

describe('CONN2: the app finds the server again by itself', () => {
  it('CONN2-01: the first start finds no server and is refused; the server then answers: the link is back with NO task open and NO relaunch, and the next Send starts online', async () => {
    const w = world(); const log: string[] = []
    const { net, tasks } = launch(w, log)
    await expect(tasks.begin(input('a') as never)).rejects.toBeTruthy() // "the safety server isn't ready, so the task did not start"
    expect(net.link.state()).toBe('away')
    w.reach = 'full'
    await until(() => net.link.state() !== 'away', 3000)
    expect(net.link.state()).not.toBe('away') // before CONN2: still away (nothing looked while no task was open)
    const before = w.permits
    await tasks.begin(input('b') as never)
    expect(w.permits).toBe(before + 1) // started with its permit, not as one of the few offline starts
  })

  it('CONN2-02: a Send while away makes a look at once (the schedule is out of the way) and starts online when the server answers', async () => {
    const w = world(); const log: string[] = []
    const { net, tasks } = launch(w, log, { reconnect: [3600] })
    await expect(tasks.begin(input('a') as never)).rejects.toBeTruthy()
    expect(net.link.state()).toBe('away')
    w.reach = 'full'
    const nonces = w.nonces
    await tasks.begin(input('b') as never)
    expect(w.nonces).toBeGreaterThan(nonces) // the Send looked
    expect(w.permits).toBe(1)
  })

  it('CONN2-03: a Send is not held off by the 1.5 s gap between two looks, and a start waits for a look that is in flight (joins it) instead of refusing', async () => {
    const w = world({ connectMs: 250 }); const log: string[] = []
    const { net, tasks } = launch(w, log, { reconnect: [3600], probeMs: 1500 })
    await expect(tasks.begin(input('a') as never)).rejects.toBeTruthy()
    expect(net.link.state()).toBe('away')
    w.reach = 'full'
    // two Sends in quick succession: the second used to find "a look less than 1.5 s ago" and give up at once
    const first = tasks.begin(input('b') as never)
    await new Promise((x) => setTimeout(x, 40))
    const second = tasks.begin(input('c') as never)
    await Promise.all([first, second])
    expect(w.permits).toBe(2) // both started with a permit
  })

  it('CONN2-04: the clean-up of left-over tasks never delays a start (it runs beside it, bounded)', async () => {
    const w = world({ reach: 'full', hangEndTask: true }); const log: string[] = []
    const first = launch(w, log)
    first.net.openTasks!.put({ id: 'left-over', p: 'p1', s: 0, at: Date.now() })
    const { net, tasks } = launch(w, log, { dir: first.dir })
    expect(net.openTasks!.list().map((e) => e.id)).toEqual(['left-over'])
    const t0 = Date.now()
    await tasks.begin(input('new') as never)
    const took = Date.now() - t0
    expect(w.permits).toBe(1)
    expect(took).toBeLessThan(300) // before CONN2: the start waited for the clean-up first (its end_task call hangs here until the call deadline, 400 ms)
  })
})

describe('CONN2: every failure is logged as a content-free code', () => {
  it('CONN2-05: a failed look logs its phase and cause (dns here), never the message or the address', async () => {
    const w = world({ connectErr: () => Object.assign(new Error('getaddrinfo ENOTFOUND secret-host.example'), { code: 'ENOTFOUND' }) }); const log: string[] = []
    const { tasks } = launch(w, log, { reconnect: [3600] })
    await expect(tasks.begin(input('a') as never)).rejects.toBeTruthy()
    await expect(tasks.begin(input('b') as never)).rejects.toBeTruthy() // the Send's own look
    const lines = log.filter((l) => l.startsWith('guard.net'))
    expect(lines.some((l) => /phase=connect cause=dns/.test(l))).toBe(true)
    expect(log.join('\n')).not.toMatch(/secret-host|ENOTFOUND|127\.0\.0\.1/)
  })

  it('CONN2-06: failureCause names dns / refused / reset / tls / timeout / http status / closed, and anything else as "other"', () => {
    expect(failureCause(Object.assign(new Error('x'), { code: 'ENOTFOUND' }))).toBe('dns')
    expect(failureCause(Object.assign(new Error('x'), { code: 'EAI_AGAIN' }))).toBe('dns')
    expect(failureCause(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe('refused')
    expect(failureCause(Object.assign(new Error('x'), { cause: { code: 'ECONNRESET' } }))).toBe('reset')
    expect(failureCause(Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' }))).toBe('timeout')
    expect(failureCause(Object.assign(new Error('x'), { code: 'CERT_HAS_EXPIRED' }))).toBe('tls')
    expect(failureCause(Object.assign(new Error('x'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }))).toBe('tls')
    expect(failureCause(Object.assign(new Error('x'), { status: 503 }))).toBe('http:503')
    expect(failureCause(new Error('timeout'))).toBe('timeout')
    expect(failureCause(new Error('deadline'))).toBe('deadline')
    expect(failureCause(new Error('closed'))).toBe('closed')
    expect(failureCause(new Error('connect'))).toBe('connect')
    expect(failureCause(new Error('something with a host.example in it'))).toBe('other')
    expect(failureCause(undefined)).toBe('other')
  })
})
