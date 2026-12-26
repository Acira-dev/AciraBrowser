// SPDX-License-Identifier: AGPL-3.0-only
// WIRE5 part 3 (REVIEW3 R3-04, HIGH): which typed server refusals of a decision call stop a RUNNING task. Written failing first from the reviewer's proof (review3-p7): before the fix only `ceiling` stopped a run.
//   stop (typed reason + one chat line): device_revoked, task_ended, expired, and sign_in_required twice in a row with no answer between (a verifier that is momentarily unavailable says the same word)
//   never stop: none_left (a task that runs out of tasks mid-way finishes normally), too_many_running, task_unknown, ledger_unreachable, refused, slow_down, seq_*, internal ...
//   the run is the one whose context the decision ran in (or the one the call names); no context = nothing is stopped; a stop happens once per task; shadow mode never stops.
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
import { runInTask } from '../../src/guard/task-context'
import { createTaskLifecycle, type GuardMode } from '../../src/guard/task-lifecycle'

async function rig(mode: GuardMode = 'enforce') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
  const trust = { roots: [] as ReturnType<typeof makeRoot>['pin'][], chain: undefined as unknown }
  { const root = makeRoot(); trust.roots = [root.pin]; trust.chain = bundleOf(root, [{ kid: 'k1', public_key: raw }]) } // KEY1: the server's key is certified by a test root the device pins
  const t0 = Date.now()
  const stops: Array<[string, string]> = []
  const lines: Array<[string, string]> = []
  const events: Array<[string, { tpl: string; values?: Record<string, number> }]> = [] // STOP1: the whole notice, with its counts
  const secondSteps: number[] = []
  const net = createGuardNet({
    roots: trust.roots, endpoint: 'http://127.0.0.1:1', dir: mkdtempSync(join(tmpdir(), 'wire5-stop-')), keys: null,
    transportFactory: () => ({
      async connect() { /* */ },
      async nonce() { return 'n-1' },
      async nonceInfo() { return { nonce: 'n-1', powDifficulty: 0 } },
      async send(env: { call: string; task_id?: string; install_id?: string }) {
        if (env.call === 'register_install') return { ok: true, call: 'register_install', seq: 0, body: { keys: [{ kid: 'k1', public_key: raw }] }, chain: trust.chain, next_nonce: 'n-2', server_time: Date.now() }
        if (env.call === 'permit') {
          const permit = { permit_id: `pm-${env.task_id}`, run_id: env.task_id, install_id: env.install_id, issued_at: t0 - 1000, expires_at: t0 + 600_000, max_steps: 100, max_server_decisions: 50, rules_version: 'dev-1' }
          const sig = sign(null, Buffer.from(PERMIT_DOMAIN + canonicalize(permit)), privateKey).toString('base64url')
          return { ok: true, call: 'permit', seq: 1, body: { permit, kid: 'k1', sig }, chain: trust.chain, next_nonce: 'n-3', server_time: Date.now() }
        }
        return { ok: false, error: 'internal', next_nonce: 'n-4', server_time: Date.now() }
      },
      close() { /* */ },
    }) as unknown as GuardTransport,
  })
  const tasks = createTaskLifecycle({
    net, mode: () => mode, account: { signedIn: () => true, sessionRef: () => 'sess-1', refresh: async () => undefined },
    emit: (id, e) => { lines.push([id, e.tpl]); events.push([id, e]) }, stopRun: (id, why) => stops.push([id, why]), onSecondStep: () => secondSteps.push(1), platform: 'win', appVersion: '1', runExists: () => true,
  })
  for (const id of ['runA', 'runB']) await tasks.begin({ runId: id, principal: 'user', posture: 'ask_first', homeProfileId: 'p1' })
  expect(tasks.open().tasks).toBe(2) // two real, permitted tasks
  return { tasks, stops, lines, events, secondSteps }
}

describe('R3-04: a refused running task is stopped', () => {
  it.each([
    ['device_revoked', 'guard_device_revoked', 'guard.revoked'],
    ['task_ended', 'guard_task_ended', 'guard.task_ended'],
    ['expired', 'guard_expired', 'guard.expired'],
  ] as const)('%s stops exactly that run, once, with %s and one %s line', async (reason, code, tpl) => {
    const r = await rig()
    r.tasks.noteFailure('runA', reason)
    r.tasks.noteFailure('runA', reason) // a second refusal of the same task changes nothing
    r.tasks.noteFailure('runA', 'device_revoked')
    expect(r.stops).toEqual([['runA', code]])
    expect(r.lines.filter(([, t]) => t === tpl)).toEqual([['runA', tpl]])
    expect(r.lines.filter(([id]) => id === 'runB')).toEqual([])
  })

  it('INS8 (I-M2): second_step_required (the account turned a second step on mid-session) stops that run at once, once, says so, and asks the app to sign out so the sign-in step shows', async () => {
    const r = await rig()
    r.tasks.noteFailure('runA', 'second_step_required')
    r.tasks.noteFailure('runA', 'second_step_required')
    expect(r.stops).toEqual([['runA', 'guard_second_step']])
    expect(r.lines.filter(([, t]) => t === 'guard.second_step')).toEqual([['runA', 'guard.second_step']])
    expect(r.secondSteps).toEqual([1])
  })

  it('sign_in_required stops only after two refusals in a row: an answer in between starts the count again', async () => {
    const r = await rig()
    r.tasks.noteFailure('runA', 'sign_in_required')
    expect(r.stops).toEqual([])
    r.tasks.noteAnswered('runA') // the server answered a call of this task
    r.tasks.noteFailure('runA', 'sign_in_required')
    expect(r.stops).toEqual([])
    r.tasks.noteFailure('runA', 'sign_in_required')
    expect(r.stops).toEqual([['runA', 'guard_signed_out']])
    expect(r.lines.filter(([, t]) => t === 'guard.signed_out')).toHaveLength(1)
  })

  it.each(['none_left', 'too_many_running', 'task_unknown', 'ledger_unreachable', 'refused', 'slow_down', 'seq_stale', 'seq_conflict', 'late_cap', 'scope_mismatch', 'internal', 'deadline', 'closed', 'away', 'no_task', 'bad_answer', 'unsendable'] as const)('%s does not stop a running task', async (reason) => {
    const r = await rig()
    for (let i = 0; i < 4; i++) r.tasks.noteFailure('runA', reason)
    expect(r.stops).toEqual([])
    expect(r.lines).toEqual([])
  })

  it('a decision that names no task stops the run whose context it ran in; with no context nothing is stopped (never a guess)', async () => {
    const r = await rig()
    r.tasks.noteFailure(undefined, 'device_revoked')
    expect(r.stops).toEqual([])
    runInTask('runB', () => r.tasks.noteFailure(undefined, 'task_ended'))
    expect(r.stops).toEqual([['runB', 'guard_task_ended']])
    runInTask('runB', () => r.tasks.noteFailure(undefined, 'expired')) // already stopped: not again
    expect(r.stops).toHaveLength(1)
    r.tasks.noteFailure('runA', 'ceiling') // the ceiling still works on its own
    expect(r.stops).toEqual([['runB', 'guard_task_ended'], ['runA', 'guard_ceiling']])
  })

  it('a task that is not open (never permitted, ended) is not stopped by a refusal', async () => {
    const r = await rig()
    r.tasks.noteFailure('runZ', 'device_revoked')
    await r.tasks.end('runA', { state: 'done' })
    r.tasks.noteFailure('runA', 'device_revoked')
    expect(r.stops).toEqual([])
  })

  it('shadow mode never stops a task', async () => {
    const r = await rig('shadow')
    r.tasks.noteFailure('runA', 'device_revoked')
    expect(r.stops).toEqual([])
  })
})

describe('CREDIT1: the credits running out is the same `ceiling` with its own typed reason and sentence', () => {
  it('a plain ceiling (an older server, or a real ceiling) stays guard_ceiling / guard.ceiling', async () => {
    const r = await rig()
    r.tasks.noteFailure('runA', 'ceiling')
    expect(r.stops).toEqual([['runA', 'guard_ceiling']])
    expect(r.lines.filter(([, t]) => t === 'guard.ceiling')).toEqual([['runA', 'guard.ceiling']])
  })
  it('STOP1: the ceiling notice carries two COUNTS of the connection (the decisions the task\'s own steps asked, the ones held page requests asked), nothing else, so a real run says which used the 150', async () => {
    const r = await rig()
    const conn = r.tasks.connectionFor('runA')!
    Object.assign(conn, { stats: () => ({ own_calls: 37, held_calls: 115 }) }) // what the connection counted (proved against the real connection in stop1-ceiling.test.ts)
    r.tasks.noteFailure('runA', 'ceiling')
    const note = r.events.filter(([, e]) => e.tpl === 'guard.ceiling')
    expect(note).toEqual([['runA', { type: 'notice', level: 'warn', tpl: 'guard.ceiling', values: { own: 37, held: 115 } }]])
  })
  it('a ceiling the server noted as the credits running out ends the run with guard_credits_out / guard.credits_out, once; the other run is untouched', async () => {
    const r = await rig()
    const conn = r.tasks.connectionFor('runA')!
    Object.assign(conn, { creditsOut: () => true }) // what the connection says after a verified `ceiling` that carried the note (proved in credit1-device.test.ts)
    r.tasks.noteFailure('runA', 'ceiling')
    r.tasks.noteFailure('runA', 'ceiling')
    expect(r.stops).toEqual([['runA', 'guard_credits_out']])
    expect(r.lines.filter(([, t]) => t === 'guard.credits_out')).toEqual([['runA', 'guard.credits_out']])
    expect(r.lines.filter(([, t]) => t === 'guard.ceiling')).toEqual([])
    expect(r.lines.filter(([id]) => id === 'runB')).toEqual([])
  })
})
