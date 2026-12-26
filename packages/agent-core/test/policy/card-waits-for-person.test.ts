// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL2 (REAL52 1b: pencil, new words, Enter about 1.2 s after the card showed; the old task ran): a card the person has been shown waits for the person. The run's wait on its task card ends in ONE way that starts the run:
// `card.apply` (panel-only IPC -> applyCard). A revision of the open card (the model's own offer arrives a second or two after the engine's first card), the AI check settling and the "ask before everything" settling make a NEW
// card (new id, the old one superseded) and never answer the wait. Stop, clearing the run and the expiry end the wait WITHOUT a result (the task does not start).
import { describe, expect, it } from 'vitest'
import type { ProfileRef } from '../../src/contracts'
import { createPolicyEngine } from '../../src/policy'
import { requestedClearance, taskIntent } from '../../src/policy/intent'
import { taskPlanOf } from '../../src/policy/task-kind'

const A: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const TASK = 'go to amazon and add everything i need to make a delicious steak to cart without asking me for anything'
const settledState = async (p: Promise<unknown>): Promise<'pending' | 'settled'> => Promise.race([p.then(() => 'settled' as const, () => 'settled' as const), new Promise<'pending'>((r) => setTimeout(() => r('pending'), 30))])

function raised() {
  const e = createPolicyEngine()
  const intent = taskIntent(TASK)
  const requested = requestedClearance(TASK, intent)
  const plan = taskPlanOf(TASK, intent)
  const card = e.buildCardX({
    runId: 'run1', profiles: [A], homeProfileId: 'p1', userMessage: TASK, proposals: [], sites: intent.sites.map((s) => s.replace(/^https:\/\/(?:www\.)?/, '')), raisedBy: 'engine', engineClasses: intent.actionClasses,
    proposal: { state: 'checking', count: 0 }, ...(requested ? { requested } : {}), ...(plan ? { plan } : {}),
  })
  return { e, card }
}

describe('PENCIL2: a card the person has been shown waits for the person', () => {
  it('the model\'s offer arrives as a new revision, then the check settles, nobody presses anything: the run still waits, on the newest card, and the older ones are superseded', async () => {
    const { e, card } = raised()
    const wait = e.waitForApply('run1', new AbortController().signal)
    expect(await settledState(wait)).toBe('pending')
    const offer = e.addAiRows('run1', [{ scope: 'website', origin: 'https://shop.example', actionClass: 'nav_new_origin', decision: 'allow', reason: 'task_needs' }], { model: 'openai/gpt-6.1-sol' })!
    expect(offer.cardId).not.toBe(card.cardId) // a revision is a NEW card id
    expect(e.getCard(card.cardId)?.state).toBe('superseded')
    expect(e.getCard(offer.cardId)?.state).toBe('draft')
    expect(await settledState(wait)).toBe('pending') // the offer did not answer the wait
    e.settleAiCheck('run1') // (nothing is checking after the offer: no revision)
    e.settleAskEverything('run1')
    expect(await settledState(wait)).toBe('pending')
    expect(e.taskRules('run1').filter((r) => r.layer === 'task' && r.decision === 'allow' && r.actionClass === 'nav_new_origin')).toEqual([]) // and nothing of the card is in force until Run
    // the person's Run is the one thing that answers it, with the card that was shown last
    const applied = e.applyCard(offer.cardId)
    expect(applied.runState).toBe('running')
    expect(await Promise.race([wait, new Promise((r) => setTimeout(() => r('late'), 100))])).toMatchObject({ card: { cardId: offer.cardId, state: 'applied' } })
  })

  it('the AI check settling with nothing to add is also only a revision: the wait goes on', async () => {
    const { e, card } = raised()
    const wait = e.waitForApply('run1', new AbortController().signal)
    const next = e.settleAiCheck('run1')!
    expect(next.cardId).not.toBe(card.cardId)
    expect(next.proposal).toEqual({ state: 'none', count: 0 })
    expect(await settledState(wait)).toBe('pending')
  })

  it('Stop (abort) and clearing the run end the wait with NO result: the task does not start', async () => {
    const a = raised()
    const ctrl = new AbortController()
    const w1 = a.e.waitForApply('run1', ctrl.signal)
    ctrl.abort()
    expect(await w1).toBeNull()
    const b = raised()
    const w2 = b.e.waitForApply('run1', new AbortController().signal)
    b.e.clearRun('run1')
    expect(await w2).toBeNull()
  })
})
