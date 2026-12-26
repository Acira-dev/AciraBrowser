// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B, gap 6.1 / 6.2 (council 111 top-10 #7): the per-task effect counters and the double-submit guard (runtime/effect-limits.ts).
import { describe, expect, it } from 'vitest'
import type { ActionFacts } from '../../src/contracts'
import { DUPLICATE_WINDOW_MS, EFFECT_LIMITS, EffectLimits, limitKeyOf } from '../../src/runtime/effect-limits'

const facts = (over: Partial<ActionFacts> & { name?: string; role?: string; href?: string; formAction?: string } = {}): ActionFacts => {
  const { name, role, href, formAction, ...rest } = over
  return {
    tool: 'act',
    kind: 'click',
    effect: 'write',
    tabId: 't1',
    url: 'https://shop.example/cart',
    origin: 'https://shop.example',
    target: { ref: 'e1', role: role ?? 'button', name: name ?? 'Send', backendNodeId: 1, isCredentialField: false, isPaymentField: false, ...(href ? { href } : {}), ...(formAction ? { formAction } : {}) },
    ...rest,
  }
}
const run = {}

describe('limitKeyOf: what an action counts under', () => {
  it('counts messages and posts under one counter, payments under another, whatever the site', () => {
    expect(limitKeyOf(facts(), 'send_message', 'p1')).toMatchObject({ kind: 'send', key: 'send' })
    expect(limitKeyOf(facts(), 'post_public', 'p1')).toMatchObject({ kind: 'send', key: 'send' })
    expect(limitKeyOf(facts(), 'purchase', 'p1')).toMatchObject({ kind: 'buy', key: 'buy' })
    expect(limitKeyOf(facts(), 'transfer', 'p1')).toMatchObject({ kind: 'buy', key: 'buy' })
    expect(limitKeyOf(facts(), 'subscribe', 'p1')).toMatchObject({ kind: 'buy', key: 'buy' })
  })

  it('counts an "add" style write per site, class and target: a different button or another site is another counter', () => {
    const a = limitKeyOf(facts({ name: 'Add to cart' }), 'click', 'p1')
    expect(a).toMatchObject({ kind: 'add' })
    expect(limitKeyOf(facts({ name: 'Add to cart' }), 'click', 'p1')!.key).toBe(a!.key)
    expect(limitKeyOf(facts({ name: 'Add to wishlist' }), 'click', 'p1')!.key).not.toBe(a!.key)
    expect(limitKeyOf(facts({ name: 'Add to cart', origin: 'https://other.example', url: 'https://other.example/x' }), 'click', 'p1')!.key).not.toBe(a!.key)
    expect(limitKeyOf(facts({ name: 'Add to cart' }), 'click', 'p2')!.key).not.toBe(a!.key)
  })

  it('knows the "add" words of the other catalog languages', () => {
    for (const name of ['Ajouter au panier', 'Añadir al carrito', 'In den Warenkorb', 'Adicionar ao carrinho', 'Aggiungi al carrello', '加入购物车', 'カートに入れる', 'Add item', 'Create task', 'Invite member', 'Nouveau contact']) {
      expect(limitKeyOf(facts({ name }), 'click', 'p1'), name).toMatchObject({ kind: 'add' })
    }
  })

  it('counts nothing else: a plain click, a read, a delete, a short label that only contains "add"', () => {
    expect(limitKeyOf(facts({ name: 'Next page' }), 'click', 'p1')).toBeUndefined()
    expect(limitKeyOf(facts({ name: 'Address book' }), 'click', 'p1')).toBeUndefined()
    expect(limitKeyOf(facts({ name: 'Add to cart', effect: 'read' }), 'click', 'p1')).toBeUndefined()
    expect(limitKeyOf(facts({ name: 'Add to cart' }), 'delete', 'p1')).toBeUndefined()
    expect(limitKeyOf(facts({ name: 'Add to cart' }), 'input_text', 'p1')).toBeUndefined()
  })
})

describe('EffectLimits: the counters', () => {
  const lim = () => new EffectLimits(() => 1_000)

  it('is silent up to the limit and over after it (5 sends, 2 payments, 10 identical adds)', () => {
    for (const [kind, name, cls, limit] of [['send', 'Send', 'send_message', EFFECT_LIMITS.send], ['buy', 'Pay', 'purchase', EFFECT_LIMITS.buy], ['add', 'Add to cart', 'click', EFFECT_LIMITS.add]] as const) {
      const l = lim()
      const r = {}
      const k = limitKeyOf(facts({ name }), cls, 'p1')!
      expect(k.kind).toBe(kind)
      for (let i = 0; i < limit; i++) {
        expect(l.status(r, k).over, `${kind} #${i + 1}`).toBe(false)
        l.start(r, k)
      }
      expect(l.status(r, k)).toMatchObject({ count: limit, limit, next: limit * 2, over: true })
    }
  })

  it('counts a write that was not sent as nothing, and one that may have gone through as one', () => {
    const l = lim()
    const k = limitKeyOf(facts(), 'send_message', 'p1')!
    l.settle(run, l.start(run, k), 'not_sent')
    expect(l.status(run, k).count).toBe(0)
    l.settle(run, l.start(run, k), 'unknown')
    l.settle(run, l.start(run, k), 'done')
    expect(l.status(run, k).count).toBe(2)
  })

  it('Keep going doubles that limit for this task only; another task starts from the default', () => {
    const l = lim()
    const k = limitKeyOf(facts(), 'send_message', 'p1')!
    for (let i = 0; i < 5; i++) l.start(run, k)
    expect(l.status(run, k).over).toBe(true)
    l.raise(run, k)
    expect(l.status(run, k)).toMatchObject({ limit: 10, over: false })
    for (let i = 0; i < 5; i++) l.start(run, k)
    expect(l.status(run, k).over).toBe(true)
    const other = {}
    expect(l.status(other, k)).toMatchObject({ count: 0, limit: 5, over: false })
  })

  it('Stop here is remembered, per counter', () => {
    const l = lim()
    const k = limitKeyOf(facts(), 'send_message', 'p1')!
    const k2 = limitKeyOf(facts(), 'purchase', 'p1')!
    l.stop(run, k)
    expect(l.isStopped(run, k)).toBe(true)
    expect(l.isStopped(run, k2)).toBe(false)
    l.raise(run, k)
    expect(l.isStopped(run, k)).toBe(false)
  })
})

describe('EffectLimits: the double submit', () => {
  const submit = (over: Partial<ActionFacts> & { name?: string } = {}) => facts({ name: 'Send message', formAction: 'https://shop.example/contact', ...over })

  it('a submit just like the one that started moments ago on the same page, nothing typed since, is a duplicate', () => {
    let t = 1_000
    const l = new EffectLimits(() => t)
    expect(l.duplicate(run, submit(), 'submit_form', 'p1')).toBeUndefined()
    l.remember(run, submit(), 'submit_form', 'p1')
    l.settleRemembered(run, submit(), 'submit_form', 'p1', 'done')
    t += 3_000
    expect(l.duplicate(run, submit(), 'submit_form', 'p1')).toMatchObject({ state: 'done', label: 'Send message' })
  })

  it('also catches a send, and a write that may have gone through reads as unknown', () => {
    const l = new EffectLimits(() => 1_000)
    const f = facts({ name: 'Send' })
    l.remember(run, f, 'send_message', 'p1')
    l.settleRemembered(run, f, 'send_message', 'p1', 'unknown')
    expect(l.duplicate(run, f, 'send_message', 'p1')).toMatchObject({ state: 'unknown' })
  })

  it('is not a duplicate: typing between, another page, another account, too long ago, not sent', () => {
    let t = 1_000
    const l = new EffectLimits(() => t)
    const f = submit()
    l.remember(run, f, 'submit_form', 'p1')
    l.settleRemembered(run, f, 'submit_form', 'p1', 'done')
    l.noteTyping(run, facts({ kind: 'fill', tabId: 't1' }))
    expect(l.duplicate(run, f, 'submit_form', 'p1')).toBeUndefined()
    l.remember(run, f, 'submit_form', 'p1') // the next submit clears the typed mark
    expect(l.duplicate(run, f, 'submit_form', 'p1')).toBeDefined()
    expect(l.duplicate(run, submit({ url: 'https://shop.example/contact/step-2' }), 'submit_form', 'p1')).toBeUndefined()
    expect(l.duplicate(run, f, 'submit_form', 'p2')).toBeUndefined()
    t += DUPLICATE_WINDOW_MS + 1
    expect(l.duplicate(run, f, 'submit_form', 'p1')).toBeUndefined()
    const l2 = new EffectLimits(() => 1_000)
    l2.remember(run, f, 'submit_form', 'p1')
    l2.settleRemembered(run, f, 'submit_form', 'p1', 'not_sent')
    expect(l2.duplicate(run, f, 'submit_form', 'p1')).toBeUndefined()
  })

  it('leaves payments and plain clicks to the journal and to nothing', () => {
    const l = new EffectLimits(() => 1_000)
    const f = facts({ name: 'Place order' })
    l.remember(run, f, 'purchase', 'p1')
    expect(l.duplicate(run, f, 'purchase', 'p1')).toBeUndefined()
    l.remember(run, f, 'click', 'p1')
    expect(l.duplicate(run, f, 'click', 'p1')).toBeUndefined()
  })
})
