// SPDX-License-Identifier: AGPL-3.0-only
// UX2 item 3: every send waited the server's whole call deadline (10 s) with nothing shown when Acira's safety server could not be reached, then showed the "can't be reached" card. A start that follows a start
// which already found the server unreachable now waits only a short while for its permit and refuses with the same card; the deadline of a server believed healthy is never shortened; no task starts without its
// permit; a permit that arrives after the give-up is released at once; the first answer clears the "known down".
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

type Sent = { call: string; task_id?: string }
const CALL_DEADLINE_MS = 900
const FAST_MS = 150

function rig(opts: { permitDelayMs?: number } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
  const root = makeRoot()
  const chain = bundleOf(root, [{ kid: 'k1', public_key: raw }])
  const t0 = Date.now()
  const sent: Sent[] = []
  const state = { hang: false, permitDelayMs: opts.permitDelayMs ?? 0, held: [] as Array<() => void> }
  const net = createGuardNet({
    roots: [root.pin], endpoint: 'http://127.0.0.1:1', dir: mkdtempSync(join(tmpdir(), 'ux2-fast-')), keys: null,
    settings: { callTimeoutMs: CALL_DEADLINE_MS, reconnectSchedule: [30], maxOfflineStarts: 0, messageGapMs: 0 },
    transportFactory: () => ({
      async connect() { /* */ },
      async nonce() { return 'n-1' },
      async nonceInfo() { return { nonce: 'n-1', powDifficulty: 0 } },
      async send(env: { call: string; task_id?: string; install_id?: string }) {
        sent.push({ call: env.call, ...(env.task_id ? { task_id: env.task_id } : {}) })
        if (env.call === 'register_install') return { ok: true, call: 'register_install', seq: 0, body: { keys: [{ kid: 'k1', public_key: raw }] }, chain, next_nonce: 'n-2', server_time: Date.now() }
        if (env.call === 'permit') {
          const answer = () => {
            const permit = { permit_id: `pm-${env.task_id}`, run_id: env.task_id, install_id: env.install_id, issued_at: t0 - 1000, expires_at: t0 + 600_000, max_steps: 100, max_server_decisions: 50, rules_version: 'dev-1' }
            const sig = sign(null, Buffer.from(PERMIT_DOMAIN + canonicalize(permit)), privateKey).toString('base64url')
            return { ok: true, call: 'permit', seq: 1, body: { permit, kid: 'k1', sig }, chain, next_nonce: 'n-3', server_time: Date.now() }
          }
          if (state.hang) return new Promise((resolve) => state.held.push(() => resolve(answer())))
          if (state.permitDelayMs) await new Promise((r) => setTimeout(r, state.permitDelayMs))
          return answer()
        }
        if (env.call === 'end_task') return { ok: true, call: 'end_task', seq: 2, body: { receipt: null }, next_nonce: 'n-5', server_time: Date.now() }
        return { ok: false, error: 'internal', next_nonce: 'n-4', server_time: Date.now() }
      },
      close() { /* */ },
    }) as unknown as GuardTransport,
  })
  const tasks = createTaskLifecycle({
    net, mode: () => 'enforce', account: { signedIn: () => true, sessionRef: () => 'sess-1', refresh: async () => undefined },
    emit: () => undefined, stopRun: () => undefined, platform: 'win', appVersion: '1', runExists: () => true,
    fastFailMs: FAST_MS, probeMs: 50,
  })
  const begin = async (runId: string, principal = 'schedule') => { // START2: the short wait is for AUTOMATIC starts (a schedule, an outside app); a person's start (principal 'user') always makes a full attempt
    const at = Date.now()
    try { await tasks.begin({ runId, principal, posture: 'ask_first', homeProfileId: 'p1' }); return { ok: true as const, ms: Date.now() - at } } catch (error) { return { ok: false as const, ms: Date.now() - at, error: error as { reason?: string; message?: string } } }
  }
  return { tasks, sent, state, begin }
}

describe('UX2: a start that follows an unreachable server does not wait the whole deadline again', () => {
  it('the first start waits the call deadline and is refused; the next one is refused within the short wait, with the same refusal', async () => {
    const r = rig()
    r.state.hang = true
    const first = await r.begin('run1')
    expect(first.ok).toBe(false)
    expect(first.ms, 'the first start learns it the slow way: the whole call deadline').toBeGreaterThanOrEqual(CALL_DEADLINE_MS - 100)
    const second = await r.begin('run2')
    expect(second.ok, 'no permit, no task').toBe(false)
    expect(second.ms, 'the second start gave up after the short wait').toBeLessThan(CALL_DEADLINE_MS - 300)
    expect(second.error?.message).toBe(first.error?.message) // the same card
  })

  it('a permit that arrives after the give-up is released at once (the task is not left running at the server), and the server being back starts the next task normally', async () => {
    const r = rig()
    r.state.hang = true
    await r.begin('run1')
    await r.begin('run2')
    r.state.hang = false
    for (const release of r.state.held.splice(0)) release() // the late permits arrive
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(r.sent.filter((s) => s.call === 'end_task' && s.task_id === 'run2').length, 'the abandoned start was released').toBe(1)
    const third = await r.begin('run3')
    expect(third.ok, 'the server answers again: the task starts normally').toBe(true)
  })

  it('START2: a start the PERSON makes (a task they typed, Try again) right after a refused one waits the whole deadline like the first, never the short wait', async () => {
    const r = rig()
    r.state.hang = true
    await r.begin('run1', 'user')
    const again = await r.begin('run2', 'user')
    expect(again.ok).toBe(false)
    expect(again.ms, 'a full, real attempt').toBeGreaterThanOrEqual(CALL_DEADLINE_MS - 100)
    r.state.hang = false
    for (const release of r.state.held.splice(0)) release()
    const third = await r.begin('run3', 'user')
    expect(third.ok, 'Try again with the server back starts normally').toBe(true)
  })

  it('NEG: a server believed healthy keeps its whole deadline: a slow permit (longer than the short wait) still starts the task', async () => {
    const r = rig({ permitDelayMs: FAST_MS + 200 })
    const only = await r.begin('run1')
    expect(only.ok).toBe(true)
    expect(only.ms).toBeGreaterThanOrEqual(FAST_MS + 150)
  })
})
