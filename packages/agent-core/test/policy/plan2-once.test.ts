// SPDX-License-Identifier: AGPL-3.0-only
// R101 PLAN2: the plan card is shown to the person at most ONCE per task, and never beside another question. After the person pressed Run, whatever the model proposes with
// propose_task_rules is one of three things, and none of them is a second plan card:
//   1. nothing new, or only a tightening  -> applied quietly as task rules (no card, no question)
//   2. something that WIDENS the plan (a site the card did not list) -> ONE question through the approvals (offerSites: "Acira also needs these sites"), asked once, never a card
//   3. a proposal that arrives while that question (or any approval) is still open -> no card is raised; the run is not asked a second thing
import { describe, expect, it } from 'vitest'
import type { ProfileRef, ToolContext } from '../../src/contracts'
import { createPolicyEngine, createProposeTaskRulesTool, ENGINE_COVERED_NOTE, ENGINE_RAISE } from '../../src/policy'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Me', home: true }
const SHOP = 'https://shop.test'

function setup(runId: string, offer: (sites: string[]) => Promise<unknown>) {
  const e = createPolicyEngine()
  const shown: Array<{ cardId: string; state: string }> = []
  const offered: string[][] = []
  const tool = createProposeTaskRulesTool({
    service: e,
    runContext: () => ({ posture: 'ask_first', userMessage: 'add the cheapest product on shop.test to the cart', profiles: [HOME], homeProfileId: 'p1' }),
    emitCard: (card) => {
      shown.push(card)
      if (shown.length === 1) queueMicrotask(() => e.applyCard(card.cardId)) // the person presses Run
    },
    // the dispatcher drops the sites the plan already lists (vetPlanSites) before it asks; the stand-in does the same
    offerSites: (_run, sites) => {
      const fresh = sites.filter((s) => s !== 'shop.test')
      if (fresh.length === 0) return Promise.resolve()
      offered.push(fresh)
      return offer(fresh)
    },
  })
  const ctx = { runId, workerId: 'root', signal: new AbortController().signal } as unknown as ToolContext
  const propose = (args: Record<string, unknown>) => tool.run(ctx, { target: 'task', ...args } as never, undefined as never)
  const first = () => propose({ sites: ['shop.test'], rules: [], [ENGINE_RAISE]: { classes: ['cart_add'], when: 'pre_run' } })
  return { e, shown, offered, propose, first }
}

describe('R101 PLAN2: one plan card per task, never beside another question', () => {
  it('1. nothing new, or only a tightening: applied quietly as task rules, no card, no question', async () => {
    const t = setup('p2a', async () => undefined)
    expect(await t.first()).toMatchObject({ ok: true, data: { state: 'applied' } })
    const same = await t.propose({ sites: ['shop.test'], rules: [{ scope: 'website', origin: SHOP, actionClass: 'cart_add', decision: 'allow', reason: 'user_asked' }] })
    expect(same).toMatchObject({ ok: true, data: { state: 'covered', note: ENGINE_COVERED_NOTE } })
    const tighter = await t.propose({ sites: ['shop.test'], rules: [{ scope: 'website', origin: SHOP, actionClass: 'purchase', decision: 'block', reason: 'user_asked' }] })
    expect(tighter).toMatchObject({ ok: true, data: { state: 'covered', note: ENGINE_COVERED_NOTE } })
    expect(t.shown).toHaveLength(1) // only the first card ever
    expect(t.offered).toHaveLength(0) // nothing was asked
    expect(t.e.taskRules('p2a').some((r) => r.actionClass === 'purchase' && r.decision === 'block' && r.origin === SHOP)).toBe(true)
  })

  it('2. a proposal that widens the plan (a site the card did not list): one question through the approvals naming only the new site; still no second card', async () => {
    const t = setup('p2b', async () => undefined)
    await t.first()
    const widen = await t.propose({ sites: ['shop.test', 'partner.test'], rules: [{ scope: 'website', origin: 'https://partner.test', actionClass: 'submit_form', decision: 'allow', reason: 'task_needs' }] })
    expect(widen).toMatchObject({ ok: true, data: { state: 'covered' } })
    expect(t.shown).toHaveLength(1)
    expect(t.offered).toHaveLength(1)
    expect(t.offered[0]).toEqual(expect.arrayContaining(['partner.test']))
    // a loosening row is dropped: it did not become a task rule
    expect(t.e.taskRules('p2b').some((r) => r.actionClass === 'submit_form' && r.decision === 'allow')).toBe(false)
  })

  it('3. a proposal that arrives while a question of the run is open raises no card of its own (the card is never the second thing asked)', async () => {
    let release!: () => void
    const open = new Promise<void>((resolve) => (release = resolve)) // the approval is still open
    const t = setup('p2c', () => open)
    await t.first()
    const pending = t.propose({ sites: ['shop.test', 'partner.test'], rules: [] }) // raises the one question and waits for it
    await new Promise((r) => setTimeout(r, 20))
    const later = await t.propose({ sites: ['shop.test'], rules: [{ scope: 'website', origin: SHOP, actionClass: 'delete', decision: 'block', reason: 'task_needs' }] })
    expect(later).toMatchObject({ ok: true, data: { state: 'covered' } })
    expect(t.shown).toHaveLength(1) // no second plan card while the approval is open
    release()
    await pending
    expect(t.shown).toHaveLength(1)
  })
})
