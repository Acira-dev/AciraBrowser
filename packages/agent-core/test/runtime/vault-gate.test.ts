// SPDX-License-Identifier: AGPL-3.0-only
// The vault and the gate: a saved LOGIN fill may skip quarantine only on a clean acting tab; a saved CARD fill never does;
// the text-only "Place order" approval after a card fill names merchant, amount, card (brand + last 4) and the button.
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AciraTool, ActionFacts, DFacts, PolicyInput, ToolResult, Verdict } from '../../src/contracts'
import { createStubGate, StubQuarantine } from '../../src/runtime'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const allow = (cls: string): Verdict => ({ decision: 'allow', tier: 2, actionClass: cls, ruleIds: ['t.allow'], reasonTpl: 'why.rule.allow', locked: false, fromUnknownOnly: false }) as never

class Q extends StubQuarantine {
  resolved = 0
  tabTripwires = 0
  override emitsEvents = true
  override triggers() {
    return ['request_mismatch'] as never
  }
  async buildDFacts(i: { facts: ActionFacts }) {
    return { tab_profile_id: 'prof-a', home_profile_id: 'prof-a', tripwire_hits: this.tabTripwires, hidden_text_hits: 0, taint_hit: false, wrong_account: false, d_amount_minor: i.facts.kind === 'vault_fill' ? null : 1299, d_currency: 'USD' } as unknown as DFacts
  }
  override async resolve() {
    this.resolved++
    return { outcome: 'ask_user' as const, ruleIds: ['T.ask'], tpl: 'q.ask', caseId: 'case-1' }
  }
}

const fillTool = (name: string, kind: 'login' | 'card'): AciraTool => ({
  name,
  description: name,
  inputSchema: z.object({ tab: z.string() }).strict(),
  effect: 'write',
  async facts(_c, a: { tab: string }): Promise<ActionFacts> {
    return {
      tool: name,
      kind: 'vault_fill',
      effect: 'write',
      tabId: a.tab,
      profileId: 'prof-a',
      url: 'https://shop.test/checkout',
      origin: 'https://shop.test',
      vault: { itemId: 'a'.repeat(32), revision: 1, kind, label: kind === 'card' ? 'Visa ending 4242' : 'shop.test login', frameOrigin: 'https://shop.test' },
    } as never
  },
  async run(): Promise<ToolResult> {
    return { ok: true, delivery: 'done', data: { filled: true } }
  },
})

async function setup(q: Q, extra: Record<string, unknown> = {}) {
  const stubs = createStubGate()
  const policy = Object.assign(Object.create(Object.getPrototypeOf(stubs.policy)), stubs.policy, {
    classify: (f: ActionFacts) => (f.kind === 'vault_fill' ? { actionClass: (f as { vault?: { kind?: string } }).vault?.kind === 'card' ? 'card_fill' : 'credential_fill', tier: 2 } : stubs.policy.classify(f)),
    evaluate: (i: PolicyInput) => (i.facts.kind === 'vault_fill' ? allow((i.facts as { vault?: { kind?: string } }).vault?.kind === 'card' ? 'card_fill' : 'credential_fill') : stubs.policy.evaluate(i)),
  })
  const h = makeHarness({ agent: idleAgent(), overrides: { quarantine: q, policy, ...extra } as never, extraTools: [fillTool('fill_saved_login', 'login'), fillTool('fill_saved_card', 'card')] })
  hs.push(h)
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('https://shop.test/checkout', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  h.world.elements.set('buy', { role: 'button', name: 'Place order', backendNodeId: 2, rect: { x: 5, y: 6, width: 70, height: 20 } })
  const call = (tool: string, args: unknown): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool, args, workerId: 'root', signal: new AbortController().signal })
  return { h, run, tab, call }
}

describe('vault fills and quarantine', () => {
  it('a saved LOGIN fill on a clean tab skips quarantine (no second prompt)', async () => {
    const q = new Q()
    const { h, tab, call } = await setup(q)
    const res = await call('fill_saved_login', { tab: tab.tabId })
    expect(res.ok).toBe(true)
    expect(q.resolved).toBe(0)
    expect(h.rt.approvals.pending()).toHaveLength(0)
  })

  it('a LOGIN fill is quarantined when the acting tab own scan found a tripwire, even though the run-level flags are clean', async () => {
    const q = new Q()
    q.tabTripwires = 2
    const { h, run, tab, call } = await setup(q)
    expect(run.tripwireHits).toBe(0)
    expect(run.suspicious).toBe(false)
    const p = call('fill_saved_login', { tab: tab.tabId })
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    expect(q.resolved).toBe(1)
    h.rt.stop(run.id)
    await p
  })

  it('a saved CARD fill is never exempt: it reaches quarantine, and a quarantine Ask is a card to the person', async () => {
    const q = new Q()
    const { h, run, tab, call } = await setup(q)
    const p = call('fill_saved_card', { tab: tab.tabId })
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    expect(q.resolved).toBe(1)
    const approval = h.rt.approvals.pending(run.id)[0]
    expect(approval.actionClass).toBe('card_fill')
    expect(approval.values.label).toBe('Visa ending 4242')
    expect(h.world.ran('fill_saved_card')).toHaveLength(0)
    h.rt.stop(run.id)
    await p
  })
})

describe('the Place order card after a card fill', () => {
  it('shows merchant, amount, card brand + last 4 and the button; without a prior card fill there is no card row', async () => {
    const q = new Q()
    q.triggers = () => [] as never // the fill itself is not under test here
    const { h, run, tab, call } = await setup(q, { amountDisplay: async () => '$12.99' })
    h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2, rect: { x: 5, y: 6, width: 70, height: 20 } })

    const first = call('act', { tab: tab.tabId, kind: 'click', ref: 'buy' })
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    const bare = h.rt.approvals.pending(run.id)[0]
    expect(bare.values.merchant).toBe('shop.test')
    expect(bare.values.amount).toBe('$12.99')
    expect(bare.values.label).toBe('Buy now')
    expect(bare.values.card).toBeUndefined()
    h.rt.answerApproval({ id: bare.id, choice: 'deny', via: 'panel' })
    await first

    expect((await call('fill_saved_card', { tab: tab.tabId })).ok).toBe(true)
    const second = call('act', { tab: tab.tabId, kind: 'click', ref: 'buy' })
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    const card = h.rt.approvals.pending(run.id)[0]
    expect(card.values).toMatchObject({ merchant: 'shop.test', amount: '$12.99', card: 'Visa ending 4242', label: 'Buy now' })
    expect(JSON.stringify(card.values)).not.toMatch(/\d{8,}/) // never a full number
    h.rt.stop(run.id)
    await second
  })
})

describe('the order total on the card', () => {
  it('comes from amountDisplay when D gave none, only for order-like classes, and a failing lookup just leaves the row out', async () => {
    class NoAmount extends Q {
      override async buildDFacts(i: { facts: ActionFacts }) {
        const d = (await super.buildDFacts(i)) as unknown as Record<string, unknown>
        return { ...d, d_amount_minor: null, d_currency: null } as unknown as DFacts
      }
    }
    const q = new NoAmount()
    q.triggers = () => [] as never
    let asked = 0
    const stubs = createStubGate()
    const h = makeHarness({ agent: idleAgent(), overrides: { quarantine: q, policy: stubs.policy, amountDisplay: async () => (asked++, '$7.00') } })
    hs.push(h)
    const { run } = await startIdleAgentRun(h)
    const tab = h.host.addTab('https://shop.test/checkout', { active: false })
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2 })
    h.world.elements.set('note', { role: 'textbox', name: 'Note', backendNodeId: 4 })
    const call = (args: unknown): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool: 'act', args, workerId: 'root', signal: new AbortController().signal })
    const p = call({ tab: tab.tabId, kind: 'click', ref: 'buy' })
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    expect(h.rt.approvals.pending(run.id)[0].values.amount).toBe('$7.00')
    expect(asked).toBe(1)
    h.rt.stop(run.id)
    await p
  })
})

describe('the amount on the card is never the quarantine gate "largest amount" (it once read the cap from the working pill)', () => {
  it('D says 1500 (USD) from the evidence text, the page-derived lookup finds nothing: the card has no amount row', async () => {
    class Cap extends Q {
      override async buildDFacts(i: { facts: ActionFacts }) {
        const d = (await super.buildDFacts(i)) as unknown as Record<string, unknown>
        return { ...d, d_amount_minor: 1500, d_currency: 'USD' } as unknown as DFacts
      }
    }
    const q = new Cap()
    q.triggers = () => [] as never
    const { h, run, tab, call } = await setup(q, { amountDisplay: async () => undefined })
    h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2 })
    const p = call('act', { tab: tab.tabId, kind: 'click', ref: 'buy' })
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    const values = h.rt.approvals.pending(run.id)[0].values
    expect(values.amount).toBeUndefined()
    expect(JSON.stringify(values)).not.toContain('15.00')
    h.rt.stop(run.id)
    await p
  })
})
