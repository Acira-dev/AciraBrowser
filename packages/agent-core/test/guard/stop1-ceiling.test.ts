// SPDX-License-Identifier: AGPL-3.0-only
// STOP1 (RULED 14 Dec 2026, the team): a founder run "stopped in its place" with nobody pressing Stop: the safety server's decision ceiling (150 decisions of one task) ended it. The record could not say
// which decisions used the 150 (the task's own steps, or the page's held background requests, which the server counts apart against 600). The connection now counts both, and the ceiling notice carries the two
// numbers (counts only). This file pins the counting against the REAL connection; the notice is pinned in wire5-stop.test.ts. Also: who ended a run is one fixed code (runtime/end-cause.ts).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport, InstallIdentity } from '../../src/guard/net'
import { endedByOf, systemEndCode } from '../../src/runtime/end-cause'
import { openProgressNote, openProgressOf } from '../../src/runtime/turn-shape'

const identity = (): InstallIdentity => {
  const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-stop1-')), keys: null }).ensure()
  if (r.state !== 'ready') throw new Error('key')
  return r.identity
}
const ok = (env: Record<string, unknown>): GuardResponse => ({ ok: true, call: env.call as never, seq: env.seq as number, rid: env.rid as string, body: { verdict: 'ask' }, next_nonce: 'n-next', server_time: Date.now() })
const transport = (): GuardTransport => {
  let nonces = 0
  return {
    async connect() { /* open */ },
    async nonce() { return `n-${++nonces}` },
    async send(env) { return ok(env as Record<string, unknown>) },
    close() { /* nothing */ },
  }
}
const step = (no: number) => ({ step_no: no, phase: 'p1', site: 'example.com', flags: [] })
const heldBody = { v: 1, point: 'held', late: false, clickHeld: false, facts: { pageInit: false, bodyless: true, clean: false, data: false } }

describe('STOP1: the connection counts the decisions of the task\'s own steps apart from the held page requests', () => {
  it('own steps count as own_calls, held page requests (decide_request, a decide_ask at point held) as held_calls; calls that are not decisions count as neither', async () => {
    const conn = createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: identity(), sessionRef: () => 's', taskId: 'task-1', link: createGuardLink(), transportFactory: transport, settings: { reconnectSchedule: [0.02] } })
    await conn.call('decide_step', step(1))
    await conn.call('decide_step', step(2))
    await conn.call('decide_request', heldBody)
    await conn.call('decide_request', heldBody)
    await conn.call('decide_request', heldBody)
    await conn.call('decide_ask', { v: 1, point: 'held', late: false, facts: { pageInit: false, bodyless: true, clean: false, data: false } } as never)
    expect(conn.stats()).toMatchObject({ own_calls: 2, held_calls: 4 })
    conn.close()
  })
})

describe('STOP1: who ended a run is one fixed code', () => {
  it('the person\'s own Stop (panel, page pill, takeover bar, keyboard, phone) and the actions of theirs that end their runs carry no code', () => {
    for (const r of [undefined, '', 'user', 'phone', 'chat_deleted', 'signed_out', 'shutdown']) { expect(systemEndCode(r), String(r)).toBeUndefined(); expect(endedByOf(r)).toEqual({ endedBy: 'person' }) }
  })
  it('Acira\'s own stops carry a closed-shape code: the decision ceiling, the credits, a refused answer, the kill switch (its source is not part of the code), a network restart, a question nobody answered', () => {
    expect(systemEndCode('guard_ceiling')).toBe('guard_ceiling')
    expect(systemEndCode('guard_credits_out')).toBe('guard_credits_out')
    expect(systemEndCode('guard_bad_answer')).toBe('guard_bad_answer')
    expect(systemEndCode('kill:Some Admin Panel')).toBe('kill')
    expect(systemEndCode('network_restart')).toBe('network_restart')
    expect(systemEndCode('wait_expired')).toBe('wait_expired')
    expect(endedByOf('guard_ceiling')).toEqual({ endedBy: 'acira', endCode: 'guard_ceiling' })
  })
  it('a code is never a sentence: letters, digits and underscores only, 40 characters at most', () => {
    expect(systemEndCode('Some reason with spaces, and: punctuation!')).toBe('some_reason_with_spaces_and_punctuation')
    expect(systemEndCode('x'.repeat(200))!.length).toBe(40)
    expect(systemEndCode('!!!')).toBe('system')
  })
})

describe('STOP1: a checklist with open items and no answer is counted, never quoted', () => {
  it('counts open and done items', () => {
    expect(openProgressOf([])).toEqual({ open: 0, done: 0, total: 0 })
    expect(openProgressOf([{ status: 'done' }, { status: 'in_progress' }, { status: 'pending' }])).toEqual({ open: 2, done: 1, total: 3 })
  })
  it('the note names the number and nothing the model wrote', () => {
    expect(openProgressNote(2)).toContain('2 open items')
    expect(openProgressNote(1)).toContain('1 open item ')
    expect(openProgressNote(3)).not.toMatch(/<|task_list|http/)
  })
})
