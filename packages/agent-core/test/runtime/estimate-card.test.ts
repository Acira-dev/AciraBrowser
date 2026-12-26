// SPDX-License-Identifier: AGPL-3.0-only
// Competitor report item 6: the task card carries the plan, a before-you-start estimate (a range plus "estimate", or "cost unknown, capped at X") and,
// for bulk tasks, the "run on the first 3 first" offer; the checkpoint pauses INSIDE the same run (its own approvals), projecting the rest from what the
// sample really used.
import { afterEach, describe, expect, it } from 'vitest'
import type { PermissionCard } from '../../src/contracts'
import { createScriptedModel, type MockStep } from '../../src/providers/mock-model'
import { appliedNote } from '../../src/policy/propose-rules-tool'
import { type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const PRICED = { id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5' } as const
/** Run N plays `scripts[N]`; a script `'hang'` never finishes (so the run stays live for the test to look at). */
function mk(scripts: MockStep[][], provider: { id: string; kind: string; model: string } = PRICED, overrides: Record<string, unknown> = {}) {
  let n = 0
  const h = makeHarness({
    overrides: {
      models: async () => ({ ok: true, model: createScriptedModel({ steps: scripts[Math.min(n++, scripts.length - 1)] }).model as never, provider: provider as never }),
      ...overrides,
    } as never,
  })
  hs.push(h)
  return h
}
const HANG = [{ text: 'working', hang: true }]
const card = (runId: string, over: Partial<PermissionCard> = {}): PermissionCard => ({ cardId: 'card1', runId, revision: 1, sites: ['https://shop.test'], profiles: [], rows: [], hiddenDefaults: 0, state: 'draft', ...over })

describe('the task card carries the estimate, the plan and the bulk offer', () => {
  it('a priced model: a cost RANGE flagged as an estimate, steps and time, the model it is for; the cap is shown', async () => {
    const h = mk([HANG], PRICED, { costCaps: () => ({ maxCostUsd: 2 }) })
    const { runId } = await h.rt.send({ chatId: 'c1', text: 'Book the cheapest flight to Lisbon on shop.test' })
    await h.waitFor(() => h.rt.estimateFor(runId) !== undefined)
    // RA-2: the runtime still computes the guess (the budget line and the checkpoint use it), but the CARD shows no number that does not come from earlier runs on the same site
    const guess = h.rt.estimateFor(runId)!
    expect(guess).toMatchObject({ estimate: true, basis: 'default', model: 'anthropic/claude-sonnet-5-5', capUsd: 2 })
    expect(guess.costUsd!.high).toBeGreaterThan(guess.costUsd!.low)
    expect(guess.costUsd!.high).toBeLessThanOrEqual(2)
    expect(guess.steps.high).toBeGreaterThan(guess.steps.low)
    expect(guess.costUnknown).toBeUndefined()
    const c = h.rt.decorateCard(card(runId))
    expect(c.estimate).toBeUndefined()
    expect(c.bulk).toBeUndefined()
    // the same through the event path every task card takes
    h.rt.emitRunEvent(runId, { type: 'card', card: card(runId) })
    const ev = h.events.filter((e: any) => e.type === 'card').at(-1) as any
    expect(ev.card.estimate).toBeUndefined()
    await h.rt.stop(runId)
  })

  it('REPORT: an unpriced model says "cost unknown", names the token cap that stands in, and claims no dollar cap', async () => {
    const h = mk([HANG], { id: 'p1', kind: 'openrouter', model: 'vendor/never-priced-model' }, { costCaps: () => ({ maxCostUsd: 1.5 }) })
    const { runId } = await h.rt.send({ chatId: 'c2', text: 'Find the cheapest flight to Lisbon' })
    await h.waitFor(() => h.rt.estimateFor(runId) !== undefined)
    expect(h.rt.decorateCard(card(runId)).estimate).toBeUndefined() // RA-2: no guess on the card
    const e = h.rt.estimateFor(runId)!
    expect(e.costUnknown).toBe(true)
    expect(e.costUsd).toBeUndefined()
    expect(e.capUsd).toBeUndefined()
    expect(e.capTokens).toBeGreaterThan(0)
    expect(e.steps.high).toBeGreaterThan(0) // steps and time are still shown
    await h.rt.stop(runId)
  })

  it('REPORT: the SECOND run of the same task is estimated from the first: the range contains its actual steps, time and cost', async () => {
    const first = [{ toolCalls: [{ name: 'tabs', args: { action: 'open', url: 'https://shop.test/' } }] }, { toolCalls: [{ name: 'snapshot', args: {} }] }, { text: 'The first item is Alpha.' }]
    const h = mk([first, HANG])
    const r1 = await h.rt.send({ chatId: 'c3', text: 'What is on shop.test?' })
    await h.rt.idle()
    const row = h.store.repo<any>('runs').get(r1.runId)
    expect(row.state).toBe('done')
    expect(row.usage).toMatchObject({ model: 'anthropic/claude-sonnet-5-5', sites: ['shop.test'] })
    expect(row.usage.steps).toBeGreaterThanOrEqual(2)
    const r2 = await h.rt.send({ chatId: 'c4', text: 'What is on shop.test?' })
    await h.waitFor(() => h.rt.estimateFor(r2.runId, ['shop.test']) !== undefined)
    const e = h.rt.estimateFor(r2.runId, ['shop.test'])!
    expect(e).toMatchObject({ basis: 'history', basedOn: 1, estimate: true, similarBy: 'site' })
    // RA-2: an estimate from earlier runs on the SAME site is the one the card shows
    expect(h.rt.decorateCard(card(r2.runId)).estimate).toMatchObject({ basis: 'history', similarBy: 'site' })
    expect(e.costUsd!.low).toBeLessThanOrEqual(row.costUsd)
    expect(e.costUsd!.high).toBeGreaterThanOrEqual(row.costUsd)
    expect(e.steps.low).toBeLessThanOrEqual(row.usage.steps)
    expect(e.steps.high).toBeGreaterThanOrEqual(row.usage.steps)
    expect(e.seconds.low).toBeLessThanOrEqual(Math.max(1, Math.round(row.usage.activeMs / 1000)))
    expect(e.seconds.high).toBeGreaterThanOrEqual(Math.round(row.usage.activeMs / 1000))
    await h.rt.stop(r2.runId)
  })

  it('the plan: set by the model\'s proposal (and edited by the person), shown on every revision of the task card; a saved-rules card carries none of it', async () => {
    const h = mk([HANG])
    const { runId } = await h.rt.send({ chatId: 'c5', text: 'Book the flight on shop.test' })
    await h.waitFor(() => h.rt.estimateFor(runId) !== undefined)
    h.rt.setPlan(runId, ['Open the site', '  ', 'Pick the cheapest flight', 'Fill the passenger form'])
    expect(h.rt.decorateCard(card(runId)).plan).toEqual(['Open the site', 'Pick the cheapest flight', 'Fill the passenger form'])
    expect(h.rt.decorateCard(card(runId, { revision: 2 })).plan).toHaveLength(3)
    h.rt.recordCardAnswer(runId, { plan: ['Open the site', 'Pick the cheaper of the two flights'] })
    expect(h.rt.decorateCard(card(runId, { revision: 3 })).plan).toEqual(['Open the site', 'Pick the cheaper of the two flights'])
    expect(h.rt.takeCardAnswer(runId)).toEqual({ plan: ['Open the site', 'Pick the cheaper of the two flights'] })
    const saved = card(runId, { target: 'saved' })
    expect(h.rt.decorateCard(saved)).toBe(saved)
    expect(h.rt.decorateCard(card('no-such-run')).estimate).toBeUndefined()
    await h.rt.stop(runId)
  })

  it('a bulk task: the card offers the first N; a small N or a person who already asked for a sample gets none', async () => {
    const h = mk([HANG, HANG, HANG])
    const bulk = await h.rt.send({ chatId: 'c6', text: 'Archive the 30 oldest emails in my inbox' })
    await h.waitFor(() => h.rt.estimateFor(bulk.runId) !== undefined)
    expect(h.rt.decorateCard(card(bulk.runId)).bulk).toEqual({ items: 30, sample: 3, noun: 'emails' })
    const small = await h.rt.send({ chatId: 'c7', text: 'Archive these 3 emails' })
    await h.waitFor(() => h.rt.estimateFor(small.runId) !== undefined)
    expect(h.rt.decorateCard(card(small.runId)).bulk).toBeUndefined()
    const asked = await h.rt.send({ chatId: 'c8', text: 'Try it on the first 3 of my 40 emails' })
    await h.waitFor(() => h.rt.estimateFor(asked.runId) !== undefined)
    expect(h.rt.decorateCard(card(asked.runId)).bulk).toBeUndefined()
    for (const r of [bulk, small, asked]) await h.rt.stop(r.runId)
  })
})

describe('"run on the first 3 first": the checkpoint inside the same run', () => {
  async function bulkRun() {
    const h = mk([HANG])
    const { runId } = await h.rt.send({ chatId: 'c-sample', text: 'Archive the 30 oldest emails in my inbox' })
    await h.waitFor(() => h.rt.estimateFor(runId) !== undefined)
    const run = h.runObj(runId)
    h.rt.recordCardAnswer(runId, { sample: true })
    // the first 3 emails cost this much (tokens and dollars are the run's own accounting)
    run.budget.addStep({ inputTokens: 90_000, outputTokens: 3_000 }, 0.3)
    return { h, runId, run }
  }

  it('the model is told what the person chose (the propose tool answer), once', async () => {
    const { h, runId } = await bulkRun()
    const a = h.rt.takeCardAnswer(runId)
    expect(a.sample).toEqual({ items: 30, first: 3, noun: 'emails' })
    const note = appliedNote(a)
    expect(note).toContain('first 3 emails first (of 30)')
    expect(note).toContain('call sample_checkpoint')
    expect(appliedNote({ plan: ['Open the site', 'Pick one'] })).toContain('1. Open the site 2. Pick one')
    expect(appliedNote(undefined)).toBe('The person pressed Run. Continue with the task; Acira checks every action against the rules.')
    await h.rt.stop(runId)
  })

  it('REPORT: after the sample the run pauses with a card projecting the rest; "continue" lets it go on without asking again', async () => {
    const { h, runId, run } = await bulkRun()
    const asking = h.rt.sampleCheckpoint(run, 'root', 3, new AbortController().signal)
    await h.waitFor(() => h.rt.pendingApprovals(runId).length === 1)
    const a = h.rt.pendingApprovals(runId)[0]!
    expect(a.tpl).toBe('approval.sample_continue')
    expect(a.choices).toEqual(['allow_once', 'deny'])
    expect(a.values).toMatchObject({ done: 3, total: 30, remaining: 27, noun: 'emails', sampleSteps: 1, sampleCost: 0.3 })
    // $0.10 per email x 27 = $2.70, as a range (-20% / +25%)
    expect(a.values.costLow).toBeCloseTo(2.16, 2)
    expect(a.values.costHigh).toBeCloseTo(3.38, 2)
    expect(a.values.costUnknown).toBeUndefined()
    expect(h.rt.getRun(runId)?.state ?? run.state).toBe('awaiting_approval')
    h.rt.answerApproval({ id: a.id, choice: 'allow_once', via: 'panel' })
    const r = (await asking) as { ok: boolean; data: { text: string } }
    expect(r.ok).toBe(true)
    expect(r.data.text).toContain('approved the remaining 27 emails')
    // asked once only
    const again = (await h.rt.sampleCheckpoint(run, 'root', 3, new AbortController().signal)) as { ok: boolean; data: { text: string } }
    expect(again.data.text).toContain('already approved')
    expect(h.rt.pendingApprovals(runId)).toHaveLength(0)
    await h.rt.stop(runId)
  })

  it('"stop here" ends the rest honestly; no answer in time and Stop do the same; nothing new is authorised', async () => {
    const { h, runId, run } = await bulkRun()
    const asking = h.rt.sampleCheckpoint(run, 'root', 3, new AbortController().signal)
    await h.waitFor(() => h.rt.pendingApprovals(runId).length === 1)
    h.rt.answerApproval({ id: h.rt.pendingApprovals(runId)[0]!.id, choice: 'deny', via: 'panel' })
    const denied = (await asking) as { ok: boolean; code: string; message: string }
    expect(denied).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(denied.message).toContain('Do NOT do the rest')
    expect(denied.message).toContain('the other 27 were not done')
    // Stop while the question is open
    const ac = new AbortController()
    const stopping = h.rt.sampleCheckpoint(run, 'root', 3, ac.signal)
    await h.waitFor(() => h.rt.pendingApprovals(runId).length === 1)
    ac.abort()
    expect(await stopping).toMatchObject({ ok: false, code: 'cancelled' })
    await h.rt.stop(runId)
  })

  it('an unpriced model projects steps and time but says cost unknown; a task that never chose the sample has no checkpoint', async () => {
    const h = mk([HANG, HANG], { id: 'p1', kind: 'openrouter', model: 'vendor/never-priced-model' })
    const { runId } = await h.rt.send({ chatId: 'c-un', text: 'Archive the 30 oldest emails in my inbox' })
    await h.waitFor(() => h.rt.estimateFor(runId) !== undefined)
    const run = h.runObj(runId)
    h.rt.recordCardAnswer(runId, { sample: true })
    run.budget.addStep({ inputTokens: 90_000, outputTokens: 3_000 })
    const asking = h.rt.sampleCheckpoint(run, 'root', 3, new AbortController().signal)
    await h.waitFor(() => h.rt.pendingApprovals(runId).length === 1)
    const a = h.rt.pendingApprovals(runId)[0]!
    expect(a.values.costUnknown).toBe(true)
    expect(a.values.costLow).toBeUndefined()
    h.rt.answerApproval({ id: a.id, choice: 'allow_once', via: 'panel' })
    await asking
    await h.rt.stop(runId)

    const plain = await h.rt.send({ chatId: 'c-plain', text: 'Archive the 30 oldest emails in my inbox' })
    await h.waitFor(() => h.rt.estimateFor(plain.runId) !== undefined)
    expect(await h.rt.sampleCheckpoint(h.runObj(plain.runId), 'root', 3, new AbortController().signal)).toMatchObject({ ok: true })
    expect(h.rt.pendingApprovals(plain.runId)).toHaveLength(0)
    await h.rt.stop(plain.runId)
  })
})
