// SPDX-License-Identifier: AGPL-3.0-only
// LAND20: the card guard's order total (values.orderTotal) survives the "when to ask" model. The person's own words name the payment ("pay with my saved card", "type my card"); the model
// still asks (card_fill is a floor), the question shows the "Order total" row and the approval binds it; a total that changed, went missing or cannot be read at the fill refuses and asks again.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TargetFacts, ToolResult } from '../../src/contracts'

vi.mock('../../src/tools/facts', () => ({ resolveTargetFacts: vi.fn(), targetFor: vi.fn() }))
vi.mock('../../src/vault/card-guard-run', async (orig) => {
  const real = await orig<typeof import('../../src/vault/card-guard-run')>()
  return { ...real, readOrder: vi.fn() }
})

import { resolveTargetFacts } from '../../src/tools/facts'
import { createVaultTools, resetVaultSessions } from '../../src/vault'
import { readOrder, resetCardGuardForTests, type OrderReading } from '../../src/vault/card-guard-run'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'

const resolve = vi.mocked(resolveTargetFacts)
const reading = vi.mocked(readOrder)
const CARD_ID = 'b'.repeat(32)
const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((done) => {
        if (opts.signal?.aborted) return done()
        opts.signal?.addEventListener('abort', () => done(), { once: true })
      }),
  )
const field = (over: Partial<TargetFacts>): TargetFacts => ({ ref: 'e1', role: 'textbox', name: '', tagName: 'input', inputType: 'text', backendNodeId: 1, isCredentialField: false, isPaymentField: false, documentId: 'D1', frameId: 'F1', rect: { x: 10, y: 10, width: 200, height: 24 }, ...over }) as TargetFacts
const NUMBER = field({ ref: 'e5', backendNodeId: 21, autocomplete: 'cc-number', isPaymentField: true, frameUrl: 'http://pay.localhost:3000/card', frameId: 'PAY' })

const SHOP = 'shop.localhost'
const read = (totalMinor: number | undefined, currency = 'USD'): OrderReading =>
  totalMinor === undefined ? { merchant: SHOP } : { merchant: SHOP, totalMinor, currency, display: `${currency === 'EUR' ? '€' : '$'}${(totalMinor / 100).toFixed(2)}` }

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
  resetVaultSessions()
  resetCardGuardForTests()
  resolve.mockReset()
  reading.mockReset()
})

/** `sequence`: what the page's order reads as, one entry per read (the last repeats): the question's facts, the post-answer re-check, the fill ... */
async function setup(sequence: OrderReading[], text = 'Go to shop.localhost, put the item in the cart and pay for it with my saved card, type my card number and my login') {
  let n = 0
  reading.mockImplementation(async () => sequence[Math.min(n++, sequence.length - 1)]!)
  const h = makeHarness({ agent: idleAgent(), extraTools: createVaultTools() })
  harnesses.push(h)
  const fill = vi.fn(async (_req: any, _signal: AbortSignal): Promise<ToolResult<{ filled: true }>> => ({ ok: true, delivery: 'done', data: { filled: true } }))
  ;(h.host as any).vault = { list: async () => [{ itemId: CARD_ID, revision: 2, kind: 'card', last4: '4242', brand: 'Visa', expired: false }], fill }
  const { run } = await startIdleAgentRun(h, { text })
  const tab = h.host.addTab(`http://${SHOP}:3000/checkout`, { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  resolve.mockImplementation(async () => NUMBER)
  const call = (tool: string, args: unknown) => h.rt.dispatcher.dispatch(run, { tool, args, workerId: 'root', signal: new AbortController().signal })
  const pending = async () => {
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    return h.rt.approvals.pending(run.id)[0]!
  }
  await call('list_saved_cards', {})
  const fillCard = () => call('fill_saved_card', { tab: tab.tabId, itemId: CARD_ID, numberRef: 'e5' })
  const answer = (id: string) => h.rt.answerApproval({ id, choice: 'allow_once', via: 'panel' })
  return { h, run, fill, fillCard, pending, answer, reads: () => n }
}
const text = (r: ToolResult<unknown>): string => JSON.stringify(r)

describe('LAND20 (b): the words of the person name the payment: the question is still asked and carries the order total', () => {
  it('one question, class card_fill, the "Order total" and the shop in its values; the fill is told the total', async () => {
    const { run, h, fill, fillCard, pending, answer } = await setup([read(1299)])
    const filling = fillCard()
    const q = await pending()
    expect(q.actionClass).toBe('card_fill')
    expect(q.values).toMatchObject({ orderTotal: '$12.99', merchant: SHOP })
    expect(h.rt.approvals.pending(run.id)).toHaveLength(1)
    answer(q.id)
    expect(await filling).toMatchObject({ ok: true, data: { filled: true } })
    expect(fill.mock.calls[0]![0].display).toContain('for $12.99')
  })

  it('a total that rises after the answer is not "covered by the earlier yes": nothing typed, a NEW question with the new total', async () => {
    const { fill, fillCard, pending, answer } = await setup([read(1299), read(1999)])
    const first = fillCard()
    const q1 = await pending()
    answer(q1.id)
    expect((await first).ok).toBe(false)
    expect(fill).not.toHaveBeenCalled()
    const second = fillCard()
    const q2 = await pending()
    expect(q2.id).not.toBe(q1.id)
    expect(q2.values).toMatchObject({ orderTotal: '$19.99' })
    answer(q2.id)
    expect(await second).toMatchObject({ ok: true })
    expect(fill).toHaveBeenCalledTimes(1)
  })

  it('the own check of the tool at the fill (a higher total after the re-check) refuses, and the next call is asked again, not waved through by the first yes', async () => {
    const { fill, fillCard, pending, answer } = await setup([read(1299), read(1299), read(1999)])
    const first = fillCard()
    answer((await pending()).id)
    const refused = await first
    expect(refused.ok).toBe(false)
    expect(text(refused)).toMatch(/higher than the amount you approved/)
    expect(fill).not.toHaveBeenCalled()
    const second = fillCard()
    const q2 = await pending()
    expect(q2.values).toMatchObject({ orderTotal: '$19.99' })
    answer(q2.id)
    expect(await second).toMatchObject({ ok: true })
  })

  it('a missing or unreadable total is refused, never filled on unknown (at the question: before anyone is asked; at the fill: refused)', async () => {
    const a = await setup([read(undefined)])
    const refusedA = await a.fillCard()
    expect(refusedA.ok).toBe(false)
    expect(text(refusedA)).toMatch(/could not read the total/)
    expect(a.h.rt.approvals.pending(a.run.id)).toHaveLength(0)
    expect(a.fill).not.toHaveBeenCalled()
    const b = await setup([read(1299), read(1299), read(undefined)])
    const firstB = b.fillCard()
    b.answer((await b.pending()).id)
    const refusedB = await firstB
    expect(refusedB.ok).toBe(false)
    expect(text(refusedB)).toMatch(/could not read the total/)
    expect(b.fill).not.toHaveBeenCalled()
  })
})
