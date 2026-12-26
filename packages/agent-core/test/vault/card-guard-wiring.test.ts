// SPDX-License-Identifier: AGPL-3.0-only
// VAULT4: the card guard through the REAL dispatcher + approvals + fill_saved_card (only the page's order reading and the vault shell are stubbed). The decision function is unit-tested in
// card-guard.test.ts; what the real app showed is that the WIRING between "the person approved" and "the vault typed" must hold on its own:
//   * the total the person was asked about travels in the approval (`values.orderTotal`), and a total that changed before the fill is a NEW question with the new amount;
//   * the tool's own check at the fill (the second layer, after the dispatcher's digest check) refuses a higher total / another currency / an unreadable total;
//   * a total that cannot be read is NEVER "nothing to compare, so go": refused before anyone is asked, and at the fill.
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
async function setup(sequence: OrderReading[]) {
  let n = 0
  reading.mockImplementation(async () => sequence[Math.min(n++, sequence.length - 1)]!)
  const h = makeHarness({ agent: idleAgent(), extraTools: createVaultTools() })
  harnesses.push(h)
  const fill = vi.fn(async (_req: any, _signal: AbortSignal): Promise<ToolResult<{ filled: true }>> => ({ ok: true, delivery: 'done', data: { filled: true } }))
  ;(h.host as any).vault = { list: async () => [{ itemId: CARD_ID, revision: 2, kind: 'card', last4: '4242', brand: 'Visa', expired: false }], fill }
  const { run } = await startIdleAgentRun(h)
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

describe('card guard wiring: the field the person saw', () => {
  it('a card field that is hidden AFTER the person answered is not filled (checked again at the fill, not only when asked)', async () => {
    const { h, run, fill, fillCard, pending, answer } = await setup([read(1299)])
    // the third time the field is looked at (the question, the re-check, the fill) the page has shrunk it to nothing
    let looks = 0
    resolve.mockImplementation(async () => (++looks >= 3 ? ({ ...NUMBER, rect: { x: 10, y: 10, width: 0, height: 0 } } as TargetFacts) : NUMBER))
    const filling = fillCard()
    const q = await pending()
    answer(q.id)
    const refused = await filling
    expect(looks).toBeGreaterThanOrEqual(3)
    expect(refused.ok).toBe(false)
    expect(text(refused)).toMatch(/not visible/)
    expect(fill).not.toHaveBeenCalled()
    expect(h.rt.approvals.pending(run.id)).toHaveLength(0)
  })
})

describe('card guard wiring: the total the person approved', () => {
  it('the question carries the total the trusted layer read, and the fill is told it ("for $12.99") when nothing changed', async () => {
    const { fill, fillCard, pending, answer } = await setup([read(1299)])
    const filling = fillCard()
    const q = await pending()
    expect(q.actionClass).toBe('card_fill')
    expect(q.values).toMatchObject({ orderTotal: '$12.99', merchant: SHOP })
    answer(q.id)
    expect(await filling).toMatchObject({ ok: true, data: { filled: true } })
    expect(fill).toHaveBeenCalledTimes(1)
    expect(fill.mock.calls[0]![0].display).toContain('for $12.99')
  })

  it('the total rises BEFORE the post-answer re-check: nothing typed, a NEW question names the new total, and only that one fills', async () => {
    const { fill, fillCard, pending, answer } = await setup([read(1299), read(1999)])
    const first = fillCard()
    const q1 = await pending()
    expect(q1.values).toMatchObject({ orderTotal: '$12.99' })
    answer(q1.id)
    const refused = await first
    expect(refused.ok).toBe(false)
    expect(fill).not.toHaveBeenCalled()
    const second = fillCard()
    const q2 = await pending()
    expect(q2.id).not.toBe(q1.id)
    expect(q2.values).toMatchObject({ orderTotal: '$19.99' })
    answer(q2.id)
    expect(await second).toMatchObject({ ok: true })
    expect(fill).toHaveBeenCalledTimes(1)
    expect(fill.mock.calls[0]![0].display).toContain('for $19.99')
  })

  it('the total rises AFTER the re-check, in the last moment before the vault types (the tool\'s own second check): refused in one plain sentence, asked again with the new amount', async () => {
    // reads: the question's facts, the post-answer re-check (both $12.99: the digest still matches), then the fill ($19.99)
    const { fill, fillCard, pending, answer, reads } = await setup([read(1299), read(1299), read(1999)])
    const first = fillCard()
    const q1 = await pending()
    expect(q1.values).toMatchObject({ orderTotal: '$12.99' })
    answer(q1.id)
    const refused = await first
    expect(reads()).toBeGreaterThanOrEqual(3)
    expect(refused.ok).toBe(false)
    expect(text(refused)).toMatch(/higher than the amount you approved/)
    expect(text(refused)).toMatch(/Call fill_saved_card again/)
    expect(fill).not.toHaveBeenCalled()
    const second = fillCard()
    const q2 = await pending()
    expect(q2.values).toMatchObject({ orderTotal: '$19.99' })
    answer(q2.id)
    expect(await second).toMatchObject({ ok: true })
    expect(fill).toHaveBeenCalledTimes(1)
  })

  it('the currency switches after the re-check ($ to EUR, same number): refused, asked again', async () => {
    const { fill, fillCard, pending, answer } = await setup([read(1299), read(1299), read(1299, 'EUR')])
    const first = fillCard()
    answer((await pending()).id)
    const refused = await first
    expect(refused.ok).toBe(false)
    expect(text(refused)).toMatch(/currency .*changed after you approved/)
    expect(fill).not.toHaveBeenCalled()
  })

  it('the total cannot be read at the fill (it was readable when the person was asked): refused, never filled on "unknown"', async () => {
    const { fill, fillCard, pending, answer } = await setup([read(1299), read(1299), read(undefined)])
    const first = fillCard()
    answer((await pending()).id)
    const refused = await first
    expect(refused.ok).toBe(false)
    expect(text(refused)).toMatch(/could not read the total/)
    expect(fill).not.toHaveBeenCalled()
  })

  it('the total cannot be read when the question would be asked: refused BEFORE anyone is asked (nothing to show them), the model hands over to the person', async () => {
    const { h, run, fill, fillCard } = await setup([read(undefined)])
    const refused = await fillCard()
    expect(refused.ok).toBe(false)
    expect(text(refused)).toMatch(/could not read the total/)
    expect(text(refused)).toMatch(/request_user_help/)
    expect(h.rt.approvals.pending(run.id)).toHaveLength(0)
    expect(fill).not.toHaveBeenCalled()
  })
})
