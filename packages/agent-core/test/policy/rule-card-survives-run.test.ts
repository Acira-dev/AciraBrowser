// Dogfood finding (E, real browser): "never buy anything over $50 on shop" proposes a rule-change card, the model finishes its sentence
// ~2 s later and the run ends; every Apply after that failed with "That card is no longer open." because clearRun dropped the card.
import { describe, expect, it } from 'vitest'
import type { ProfileRef } from '../../src/contracts'
import { createPolicyEngine } from '../../src/policy'
import { RULE_CARD_KEEP_MS } from '../../src/policy/policy-engine'

const A: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const base = { runId: 'run1', profiles: [A], homeProfileId: 'p1' }

describe('an open rule-change card outlives the run that proposed it', () => {
  it('Apply works after clearRun and saves the rule', () => {
    const e = createPolicyEngine()
    const card = e.proposeFromText({ ...base, text: 'never let it buy anything over $50 on shop.example' }).card!
    expect(card.state).toBe('draft')
    e.clearRun('run1')
    expect(e.getCard(card.cardId)?.state).toBe('draft')
    const res = e.applyCard(card.cardId)
    expect(res.savedRules.length).toBeGreaterThan(0)
    expect(res.card.state).toBe('applied')
  })

  it('an applied or superseded card is gone with the run (only OPEN rule-change cards are kept)', () => {
    const e = createPolicyEngine()
    const card = e.proposeFromText({ ...base, text: 'block linkedin' }).card!
    e.applyCard(card.cardId)
    e.clearRun('run1')
    expect(e.getCard(card.cardId)).toBeUndefined()
  })

  it('the keep time is bounded: after RULE_CARD_KEEP_MS the card is stale again', () => {
    let t = 1_000_000
    const e = createPolicyEngine({ now: () => t })
    const card = e.proposeFromText({ ...base, text: 'never let it buy anything over $50 on shop.example' }).card!
    e.clearRun('run1')
    t += RULE_CARD_KEEP_MS + 1
    expect(() => e.applyCard(card.cardId)).toThrow(/no longer open/)
  })

  it('a task card (the run waits on it) is still dropped with the run', () => {
    const e = createPolicyEngine()
    const card = e.buildCard({ runId: 'run1', userMessage: 'Order coffee from bluebottle', proposals: [], sites: ['bluebottle.com'], profiles: [A], homeProfileId: 'p1' })
    e.clearRun('run1')
    expect(e.getCard(card.cardId)).toBeUndefined()
  })
})
