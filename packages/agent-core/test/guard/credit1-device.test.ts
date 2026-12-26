// SPDX-License-Identifier: AGPL-3.0-only
// CREDIT1 (device side): the additive credit fields are read strictly and change nothing a build without them does. The server decides; the word for "the credits ran out" is the existing `ceiling`.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseEndCredits } from '../../src/guard/credits'
import { createGuardConnection, createGuardLink, createInstallKey } from '../../src/guard/net'
import type { GuardResponse, GuardTransport, InstallIdentity } from '../../src/guard/net'
import { parseTaskCredits } from '../../src/cloud/account'

const identity = (): InstallIdentity => {
  const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-credit1-')), keys: null }).ensure()
  if (r.state !== 'ready') throw new Error('key')
  return r.identity
}
const step = (no: number) => ({ step_no: no, phase: 'p1', site: 'example.com', flags: [] })
function conn(answer: (env: Record<string, unknown>) => GuardResponse) {
  const factory = (): GuardTransport => ({
    async connect() { /* open */ },
    async nonce() { return 'n-1' },
    async send(env) { return answer(env as Record<string, unknown>) },
    close() { /* nothing */ },
  })
  return createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: identity(), sessionRef: () => 's', taskId: 'task-1', link: createGuardLink(), transportFactory: factory, settings: { reconnectSchedule: [0.02] } })
}
const refusal = (env: Record<string, unknown>, extra: Record<string, unknown> = {}, error = 'ceiling') => ({ ok: false, error, rid: env.rid as string, next_nonce: 'n-2', server_time: Date.now(), ...extra }) as unknown as GuardResponse

describe('the end answer: credits { task, left, out? }', () => {
  it('reads a good block; an absent, partial or wrong one is unknown (the panel keeps showing tasks)', () => {
    expect(parseEndCredits({ credits: { task: 11, left: 389 } })).toEqual({ task: 11, left: 389 })
    expect(parseEndCredits({ credits: { task: 14, left: -4, out: true } })).toEqual({ task: 14, left: -4, out: true }) // an overdraft after a run-out
    expect(parseEndCredits({ credits: { task: 14, left: 0, out: 1 } })).toEqual({ task: 14, left: 0, out: true })
    expect(parseEndCredits({ credits: { task: 5, left: 9, kinds: { look: 2, change: 1, commit: 0 } } })).toEqual({ task: 5, left: 9, kinds: { look: 2, change: 1, commit: 0 } })
    expect(parseEndCredits({ credits: { task: 5, left: 9, kinds: { look: 2 } } })).toEqual({ task: 5, left: 9 }) // a partial kinds block is dropped, the rest stays
    for (const bad of [undefined, null, {}, { credits: null }, { credits: [] }, { credits: { task: 1 } }, { credits: { left: 1 } }, { credits: { task: -1, left: 1 } }, { credits: { task: 1.5, left: 1 } }, { credits: { task: '1', left: 1 } }, { credits: { task: 1e9, left: 1 } }])
      expect(parseEndCredits(bad)).toBeUndefined()
  })
})

describe('the entitlements: taskCredits -> snapshot.guardCredits', () => {
  const GOOD = { limit: 400, used: 12, held: 60, left: 328, factor: 20, weights: { look: 1, change: 2, commit: 5, start: 3 }, periodStart: 1_800_000_000_000, periodEnd: 1_802_600_000_000 }
  it('strict: whole non-negative numbers, factor at least 1, the period in order; `left` can never exceed what the parts allow; weights are optional', () => {
    expect(parseTaskCredits(GOOD)).toEqual(GOOD)
    expect(parseTaskCredits({ ...GOOD, left: 9999 })?.left).toBe(328)
    expect(parseTaskCredits({ ...GOOD, weights: undefined })).not.toHaveProperty('weights')
    expect(parseTaskCredits({ ...GOOD, weights: { look: 1 } })).not.toHaveProperty('weights')
    for (const bad of [null, [], { ...GOOD, limit: '400' }, { ...GOOD, used: -1 }, { ...GOOD, held: 1.5 }, { ...GOOD, factor: 0 }, { ...GOOD, periodEnd: GOOD.periodStart - 1 }, { limit: 400 }])
      expect(parseTaskCredits(bad)).toBeUndefined()
  })
})

describe('the out-of-credits note on a refusal', () => {
  it('a verified `ceiling` with the note is remembered (creditsOut); a plain ceiling is not; the note on another word is nothing', async () => {
    const withNote = conn((env) => refusal(env, { credits_out: true }))
    expect(withNote.creditsOut()).toBe(false)
    expect(await withNote.call('decide_step', step(1))).toMatchObject({ ok: false, error: 'ceiling' })
    expect(withNote.creditsOut()).toBe(true)
    const plain = conn((env) => refusal(env))
    await plain.call('decide_step', step(1))
    expect(plain.creditsOut()).toBe(false)
    const other = conn((env) => refusal(env, { credits_out: true }, 'refused'))
    await other.call('decide_step', step(1))
    expect(other.creditsOut()).toBe(false)
    const junk = conn((env) => refusal(env, { credits_out: 'yes' }))
    await junk.call('decide_step', step(1))
    expect(junk.creditsOut()).toBe(false)
  })
})
