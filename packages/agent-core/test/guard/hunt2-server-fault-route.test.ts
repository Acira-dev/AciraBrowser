// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (19 Dec 2026, guard area): which words of the server send a decision a step waits for to the strict away rules (guard/away-decision-client.ts SERVER_FAULT), and which keep the caller's flat
// fail-closed value. The server's verified `internal` and `slow_down`: the away rules (the founder's own-word searches ran while the server was up but failing / busy). A refusal of the record, a bad signature, a
// malformed answer, a ceiling, an expired permit: unchanged (they are thrown to the caller as before). A call nobody waits for (tables, permit, explain): unchanged.
import { describe, expect, it } from 'vitest'
import { type AwayRoute, SERVER_FAULT, awayCall } from '../../src/guard/away-decision-client'
import type { DecisionClient } from '../../src/guard/decision-client'
import { RemoteFailed } from '../../src/guard/remote-decision-client'

function rig() {
  const asked: string[] = []
  const client = new Proxy({}, { get: (_t, k) => async () => { asked.push(String(k)); return 'AWAY' } }) as unknown as DecisionClient
  const route: AwayRoute = { client, active: () => false, liveRetries: false } as AwayRoute
  return { route, asked }
}
const failing = (reason: string) => async (): Promise<never> => { throw new RemoteFailed(reason as never) }

describe('HUNT2: a verified server fault is decided by the away rules', () => {
  it('the set is exactly internal and slow_down', () => {
    expect([...SERVER_FAULT].sort()).toEqual(['internal', 'slow_down'])
  })
  for (const reason of ['internal', 'slow_down']) {
    for (const name of ['egress', 'step', 'ask', 'doubt', 'decideCase', 'request'] as const) {
      it(`${reason} on ${name}: the away client answers`, async () => {
        const r = rig()
        expect(await awayCall(r.route, name, {}, failing(reason))).toBe('AWAY')
        expect(r.asked).toEqual([name])
      })
    }
    for (const name of ['tables', 'permit', 'explain', 'backtest'] as const) {
      it(`${reason} on ${name} (nobody waits for it): thrown as before`, async () => {
        const r = rig()
        await expect(awayCall(r.route, name, {}, failing(reason))).rejects.toMatchObject({ reason })
        expect(r.asked).toEqual([])
      })
    }
  }
  for (const reason of ['refused', 'bad_signature', 'bad_answer', 'not_typed', 'ceiling', 'held_cap', 'expired', 'task_ended', 'device_revoked', 'sign_in_required', 'seq_conflict', 'unsendable']) {
    it(`${reason}: never the away rules (the caller's fail-closed value, as before)`, async () => {
      const r = rig()
      await expect(awayCall(r.route, 'egress', {}, failing(reason))).rejects.toMatchObject({ reason })
      expect(r.asked).toEqual([])
    })
  }
})
