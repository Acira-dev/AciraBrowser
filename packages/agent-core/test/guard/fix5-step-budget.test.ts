// SPDX-License-Identifier: AGPL-3.0-only
// FIX5 (item 4, 1f): ONE budget of guard time per step (3 x the decision timeout, FIX3 proposal). `resolve` can make up to six sequential guarded calls, each allowed its own timeout: a hanging server cost six
// timeouts. Now a step's guarded calls share a budget; when it is spent, a later call is not even sent and fails closed at once (the wrapper's own fail-closed value, never an allow). Time the step spends
// waiting for the PERSON (`personWait`) is not guard time and is not spent. Also: an egress refusal made because the server gave no answer is not counted as a rule refusal (`counted: false`).
import { describe, expect, it } from 'vitest'
import { DECISION_TIMEOUT_MS, guardCall, personWait, STEP_BUDGET_FACTOR, withStepBudget } from '../../src/guard/call'
import { EGRESS_FAIL, egressVia } from '../../src/guard/calls'
import type { DecisionClient, EgressFeatures } from '../../src/guard/decision-client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const hangingClient = (): { client: DecisionClient; sent: () => number } => {
  let n = 0
  const client = { egress: () => { n++; return new Promise(() => undefined) } } as unknown as DecisionClient
  return { client, sent: () => n }
}
const FEATURES = {} as EgressFeatures

describe('FIX5 1f: one budget per step', () => {
  it('six sequential calls on a hanging server cost three timeouts, and the calls after the budget are not even sent', async () => {
    const h = hangingClient()
    const t0 = Date.now()
    const out = await withStepBudget(150, async () => {
      const r = []
      for (let i = 0; i < 6; i++) r.push(await egressVia(h.client, FEATURES, 50))
      return r
    })
    const took = Date.now() - t0
    expect(out.every((d) => JSON.stringify(d) === JSON.stringify(EGRESS_FAIL))).toBe(true) // every one failed closed (a refusal), none allowed
    expect(h.sent()).toBeLessThanOrEqual(3) // the 4th to the 6th were never sent
    expect(took).toBeLessThan(260) // six timeouts would be 300 ms
  })
  it('without a budget nothing changes: every call has its own timeout', async () => {
    const h = hangingClient()
    for (let i = 0; i < 4; i++) expect(await egressVia(h.client, FEATURES, 20)).toEqual(EGRESS_FAIL)
    expect(h.sent()).toBe(4)
  })
  it('the budget is the step\'s: a second step has its own', async () => {
    const h = hangingClient()
    await withStepBudget(60, async () => { for (let i = 0; i < 3; i++) await egressVia(h.client, FEATURES, 30) })
    const before = h.sent()
    await withStepBudget(60, async () => { await egressVia(h.client, FEATURES, 30) })
    expect(h.sent()).toBe(before + 1) // the new step could send
  })
  it('a good answer spends only the time it took; a step of fast answers is never starved', async () => {
    const fast = { egress: async () => ({ kind: 'allow', code: 'named' }) } as unknown as DecisionClient
    await withStepBudget(100, async () => {
      for (let i = 0; i < 40; i++) expect(await guardCall(() => fast.egress({} as never), 100, { kind: 'refuse' } as never)).toMatchObject({ kind: 'allow' })
    })
  })
  it('time waiting for the person is not guard time', async () => {
    const out = await withStepBudget(80, async () => {
      const first = await guardCall(() => personWait(() => new Promise<string>((r) => setTimeout(() => r('answered'), 150))), 80, 'failed')
      const second = await guardCall(async () => 'second', 80, 'failed')
      return [first, second]
    })
    expect(out).toEqual(['answered', 'second']) // 150 ms of waiting did not spend the 80 ms budget
  })
  it('the default budget is three decision timeouts', () => {
    expect(STEP_BUDGET_FACTOR * DECISION_TIMEOUT_MS).toBe(24_000)
  })
  it('the step gate of the dispatcher runs `resolve` under the budget (structural: the only call site)', () => {
    const src = readFileSync(resolve(__dirname, '../../src/runtime/dispatcher.ts'), 'utf8')
    expect(src).toMatch(/withStepBudget\([^\n]*\)\s*,?\s*\(\)\s*=>\s*g\.quarantine\.resolve\(/)
  })
})

describe('FIX5 1f: an answer that did not come is not a rule refusal', () => {
  it('EGRESS_FAIL still refuses (rule 3, why error) but is not counted toward the route-closing counter and the end-of-run notice', () => {
    expect(EGRESS_FAIL).toMatchObject({ kind: 'refuse', code: 'hard', why: 'error', counted: false })
  })
})
