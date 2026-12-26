// SPDX-License-Identifier: AGPL-3.0-only
// AC-11 through the runtime: a spend cap on a model with no known price is not silently inert. The run says "cost unknown", is capped by
// tokens, and never claims a dollar cap; with a learned price (OpenRouter) the dollar cap works.
import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../src/providers/mock-model'
import { type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const steps = () => [
  { toolCalls: [{ name: 'tabs', args: { action: 'open', url: 'https://shop.test/' } }], usage: { input: 200_000, output: 500 } },
  { toolCalls: [{ name: 'snapshot', args: {} }], usage: { input: 200_000, output: 500 } },
  { text: 'wrapped up' },
]

const mk = (price: { inPerM: number; outPerM: number; estimate: boolean } | undefined) => {
  const model = createScriptedModel({ steps: steps() as never }).model
  const h = makeHarness({
    model: model as never,
    overrides: {
      models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'openrouter', model: 'vendor/unknown-1' } }),
      costCaps: () => ({ maxCostUsd: 1 }),
      pricing: () => price,
    } as never,
  })
  hs.push(h)
  return h
}
const notices = (h: Harness, runId: string) => h.events.filter((e: any) => e.type === 'notice' && e.runId === runId) as any[]
const budgets = (h: Harness, runId: string) => h.events.filter((e: any) => e.type === 'budget' && e.runId === runId) as any[]

describe('unknown price (OpenRouter model outside the table, no learned price)', () => {
  it('says so once, caps tokens (about $1 worth), reports costUnknown and no dollar figure, and the cap really stops the run', async () => {
    const h = mk(undefined)
    const { runId } = await h.rt.send({ chatId: 'chat-unknown', text: 'look at shop.test' })
    await h.rt.idle()
    const unknown = notices(h, runId).filter((n) => n.tpl === 'notice.cost_unknown')
    expect(unknown).toHaveLength(1)
    expect(unknown[0].values).toMatchObject({ model: 'vendor/unknown-1', tokens: 333_333 })
    const b = budgets(h, runId)
    expect(b.length).toBeGreaterThan(0)
    expect(b.every((e) => e.costUnknown === true && e.costUsd === undefined && e.costMicroUsd === undefined)).toBe(true)
    // 2 x 200k tokens went past the 333k token cap: the budget notice says tokens, not money
    const limit = notices(h, runId).find((n) => n.tpl === 'notice.budget')
    expect(limit?.values.limit).toBe('max_tokens')
    expect(h.runObj(runId).budget.snapshot()).toMatchObject({ costUnknown: true, maxTokens: 333_333 })
    expect(h.runObj(runId).budget.snapshot().maxCostUsd).toBeUndefined() // no dollar cap is claimed
  })
})

describe('CMT-words (Q2): the built-in default cap is not a limit the person set', () => {
  // the same 400k tokens of steps as above, but the $1 is only the default for own-key providers
  const mkDefault = () => {
    const model = createScriptedModel({ steps: steps() as never }).model
    const h = makeHarness({
      model: model as never,
      overrides: {
        models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'openrouter', model: 'vendor/unknown-1' } }),
        costCaps: () => ({ maxCostUsd: 1, maxCostIsDefault: true }),
        pricing: () => undefined,
      } as never,
    })
    hs.push(h)
    return h
  }

  it('an unpriced model with only the DEFAULT cap runs to the end (no 333k token stand-in, no budget notice, no "cost unknown" warning); it still says cost unknown in the budget', async () => {
    const h = mkDefault()
    const { runId } = await h.rt.send({ chatId: 'chat-default-cap', text: 'look at shop.test' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    expect(notices(h, runId).some((n) => n.tpl === 'notice.budget')).toBe(false)
    expect(notices(h, runId).some((n) => n.tpl === 'notice.cost_unknown')).toBe(false)
    const snap = h.runObj(runId).budget.snapshot()
    expect(snap.costUnknown).toBe(true)
    expect(snap.maxTokens).toBeGreaterThan(333_333) // the run's own token budget, not a stand-in
    expect(snap.maxCostUsd).toBeUndefined()
  })

  it('a limit the person SET still gets the token stand-in (as before), and so does a daily limit', async () => {
    const h = mk(undefined) // costCaps: { maxCostUsd: 1 } without the default flag = the person's own setting
    const { runId } = await h.rt.send({ chatId: 'chat-set-cap', text: 'look at shop.test' })
    await h.rt.idle()
    expect(h.runObj(runId).budget.snapshot().maxTokens).toBe(333_333)
    const model = createScriptedModel({ steps: steps() as never }).model
    const d = makeHarness({ model: model as never, overrides: { models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'openrouter', model: 'vendor/unknown-1' } }), costCaps: () => ({ maxCostUsd: 1, maxCostIsDefault: true, dailyCapUsd: 3 }), pricing: () => undefined } as never })
    hs.push(d)
    const r = await d.rt.send({ chatId: 'chat-daily-cap', text: 'look at shop.test' })
    await d.rt.idle()
    expect(d.runObj(r.runId).budget.snapshot().maxTokens).toBe(1_000_000) // $3 a day on a mid-priced model
  })
})

describe('known price (learned from OpenRouter at setup)', () => {
  it('the dollar cap works: the cost is computed from the learned price and the run stops at max_cost; no "cost unknown"', async () => {
    const h = mk({ inPerM: 10, outPerM: 30, estimate: true })
    const { runId } = await h.rt.send({ chatId: 'chat-priced', text: 'look at shop.test' })
    await h.rt.idle()
    expect(notices(h, runId).some((n) => n.tpl === 'notice.cost_unknown')).toBe(false)
    const b = budgets(h, runId)
    expect(b.every((e) => e.costUnknown === undefined)).toBe(true)
    expect(b[0].costUsd).toBeGreaterThan(1.9) // 200k input at $10/M = $2
    expect(notices(h, runId).find((n) => n.tpl === 'notice.budget')?.values.limit).toBe('max_cost')
    expect(h.runObj(runId).budget.snapshot()).toMatchObject({ maxCostUsd: 1 })
  })
})
