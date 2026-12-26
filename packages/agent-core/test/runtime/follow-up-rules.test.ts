// SPDX-License-Identifier: AGPL-3.0-only
// CH-3: the permission card the person reviewed in one turn is not shown again on a follow-up turn of the same chat while the task stays on the same sites;
// a new site, a different chat, or a task that did not finish reviewing asks again.
import { afterEach, describe, expect, it } from 'vitest'
import type { Rule } from '../../src/contracts'
import { fakeAgentFactory, type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const reviewed: Omit<Rule, 'id' | 'revision' | 'createdAt'> = { layer: 'task', scope: 'website', origin: 'https://shop.test', actionClass: 'submit_form', decision: 'ask', locked: false, source: 'user' }

function setup(review: (runId: string, rules: any) => void) {
  const h = makeHarness({
    agent: fakeAgentFactory(async (opts) => {
      review(opts.runId, (h.rt as unknown as { svc: { rules: any } }).svc.rules)
    }),
  })
  hs.push(h)
  return h
}

const rulesOf = (h: Harness) => (h.rt as unknown as { svc: { rules: { hasAppliedCard(id: string): boolean; taskRulesOf(id: string): Rule[] } } }).svc.rules

describe('follow-up turns keep the reviewed task rules', () => {
  it('the second turn on the same site starts with the rules applied; the person is not asked again', async () => {
    const h = setup((runId, rules) => {
      if (!rules.hasAppliedCard(runId)) rules.seedTaskRules(runId, [reviewed]) // the first turn: the person applied the card
    })
    const first = await h.rt.send({ chatId: 'c-1', text: 'Fill the form on shop.test' })
    await h.rt.idle()
    expect(rulesOf(h).hasAppliedCard(first.runId)).toBe(false) // cleared when the run ended (task rules never leak)
    const second = await h.rt.send({ chatId: 'c-1', text: 'Now fill it again with the other address' })
    expect(rulesOf(h).hasAppliedCard(second.runId)).toBe(true)
    expect(rulesOf(h).taskRulesOf(second.runId).map((r) => [r.actionClass, r.decision, r.runId])).toEqual([['submit_form', 'ask', second.runId]])
    await h.rt.idle()
  })

  it('a follow-up that names a new site asks for a new card', async () => {
    const h = setup((runId, rules) => {
      if (!rules.hasAppliedCard(runId)) rules.seedTaskRules(runId, [reviewed])
    })
    await h.rt.send({ chatId: 'c-1', text: 'Fill the form on shop.test' })
    await h.rt.idle()
    const second = await h.rt.send({ chatId: 'c-1', text: 'Do the same on https://other.test' })
    expect(rulesOf(h).hasAppliedCard(second.runId)).toBe(false)
    await h.rt.idle()
  })

  it('another chat does not inherit them', async () => {
    const h = setup((runId, rules) => {
      if (!rules.hasAppliedCard(runId)) rules.seedTaskRules(runId, [reviewed])
    })
    await h.rt.send({ chatId: 'c-1', text: 'Fill the form on shop.test' })
    await h.rt.idle()
    const other = await h.rt.send({ chatId: 'c-2', text: 'Fill the form on shop.test' })
    expect(rulesOf(h).hasAppliedCard(other.runId)).toBe(false)
    await h.rt.idle()
  })

  it('a turn that never had its card applied carries nothing', async () => {
    const h = setup(() => undefined)
    await h.rt.send({ chatId: 'c-1', text: 'Fill the form on shop.test' })
    await h.rt.idle()
    const second = await h.rt.send({ chatId: 'c-1', text: 'And again' })
    expect(rulesOf(h).hasAppliedCard(second.runId)).toBe(false)
    await h.rt.idle()
  })
})
