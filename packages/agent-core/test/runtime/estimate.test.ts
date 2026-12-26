// SPDX-License-Identifier: AGPL-3.0-only
// Item 6 (competitor report): the before-you-start estimate is a RANGE plus "estimate" (or "cost unknown"), learned from similar runs;
// bulk tasks are detected; the checkpoint projects the rest from what the sample really used.
import { describe, expect, it } from 'vitest'
import { pricingFor } from '../../src/providers/pricing'
import { BULK_MIN_ITEMS, defaultSteps, detectBulk, estimateRun, type EstimateInput, projectRemaining, rangeOf, type RunUsage, similarRuns } from '../../src/runtime/estimate'

const SONNET = pricingFor('anthropic', 'claude-sonnet-5-5')!
const MODEL = 'anthropic/claude-sonnet-5-5'
const base = (over: Partial<EstimateInput> = {}): EstimateInput => ({ task: 'Find the cheapest flight to Lisbon', sites: ['kayak.com'], model: MODEL, local: false, pricing: SONNET, maxSteps: 60, history: [], ...over })
const run = (over: Partial<RunUsage> = {}): RunUsage => ({ steps: 12, tokensIn: 120_000, tokensOut: 4_000, activeMs: 90_000, costUsd: 0.42, model: MODEL, sites: ['kayak.com'], ...over })

describe('default estimate (no history): step budget x model price', () => {
  it('a range plus "estimate", sized by the shape of the task and never above the step budget', () => {
    const read = estimateRun(base({ task: 'What is the capital of Portugal on this page?' }))
    const act = estimateRun(base({ task: 'Book the cheapest flight to Lisbon and fill the passenger form' }))
    expect(read.estimate).toBe(true)
    expect(read.basis).toBe('default')
    expect(read.steps.high).toBeLessThan(act.steps.high)
    expect(act.steps).toEqual({ low: 8, high: 25 })
    expect(act.costUsd!.low).toBeGreaterThan(0)
    expect(act.costUsd!.high).toBeGreaterThan(act.costUsd!.low)
    expect(act.seconds.high).toBeGreaterThan(act.seconds.low)
    expect(estimateRun(base({ task: 'Book a flight', maxSteps: 12 })).steps.high).toBe(12)
    expect(defaultSteps('x', 2).high).toBeGreaterThanOrEqual(defaultSteps('x', 2).low)
  })

  it('the per-run dollar cap is shown and the range never promises more than the cap allows', () => {
    const e = estimateRun(base({ task: 'Book a flight and pay', capUsd: 0.05 }))
    expect(e.capUsd).toBe(0.05)
    expect(e.costUsd!.high).toBeLessThanOrEqual(0.05)
  })

  it('an unpriced model: no dollar figure, "cost unknown", the token cap that stands in is named, no dollar cap is claimed', () => {
    const e = estimateRun(base({ pricing: undefined, capUsd: 1, capTokens: 333_333 }))
    expect(e.costUnknown).toBe(true)
    expect(e.costUsd).toBeUndefined()
    expect(e.capUsd).toBeUndefined()
    expect(e.capTokens).toBe(333_333)
    expect(e.steps.high).toBeGreaterThan(0) // steps and time are still shown
  })

  it('a local model is free: a 0 range, slower per step than a cloud model', () => {
    const local = estimateRun(base({ local: true, pricing: { inPerM: 0, outPerM: 0, estimate: false }, model: 'ollama/qwen3:8b' }))
    const cloud = estimateRun(base())
    expect(local.costUsd).toEqual({ low: 0, high: 0 })
    expect(local.seconds.high).toBeGreaterThan(cloud.seconds.high)
  })
})

describe('estimate from history', () => {
  it('REPORT ACCEPTANCE: on the second run of the same task the range contains the first run\'s actual cost, steps and time', () => {
    const first = run({ steps: 14, costUsd: 0.37, activeMs: 105_000 })
    const e = estimateRun(base({ history: [first] }))
    expect(e.basis).toBe('history')
    expect(e.basedOn).toBe(1)
    expect(e.costUsd!.low).toBeLessThanOrEqual(0.37)
    expect(e.costUsd!.high).toBeGreaterThanOrEqual(0.37)
    expect(e.steps.low).toBeLessThanOrEqual(14)
    expect(e.steps.high).toBeGreaterThanOrEqual(14)
    expect(e.seconds.low).toBeLessThanOrEqual(105)
    expect(e.seconds.high).toBeGreaterThanOrEqual(105)
  })

  it('several runs: the range spans all of them (n<5) or the 10th-90th percentile (n>=5)', () => {
    const few = [run({ steps: 8, costUsd: 0.2 }), run({ steps: 16, costUsd: 0.5 }), run({ steps: 11, costUsd: 0.3 })]
    const e = estimateRun(base({ history: few }))
    for (const r of few) {
      expect(e.costUsd!.low).toBeLessThanOrEqual(r.costUsd!)
      expect(e.costUsd!.high).toBeGreaterThanOrEqual(r.costUsd!)
    }
    const many = Array.from({ length: 10 }, (_, i) => run({ steps: 10 + i, costUsd: 0.3 + i * 0.01 }))
    const m = estimateRun(base({ history: [...many, run({ steps: 55, costUsd: 3 })] })) // one runaway does not stretch the range to $3
    expect(m.costUsd!.high).toBeLessThan(1)
    expect(m.basedOn).toBe(11)
  })

  it('learns from the same sites first (same model), then the same sites on another model (cost recomputed from tokens at THIS model\'s price), then the same model anywhere', () => {
    const otherSite = run({ sites: ['amazon.com'], steps: 30, costUsd: 5 })
    const otherModel = run({ model: 'openai/gpt-5.6', costUsd: 9, tokensIn: 200_000, tokensOut: 5_000 })
    const sameBoth = run({ steps: 9, costUsd: 0.25 })
    expect(similarRuns({ sites: ['kayak.com'], model: MODEL, history: [otherSite, otherModel, sameBoth] })).toEqual({ runs: [sameBoth], sameModel: true, similarBy: 'site' })
    expect(similarRuns({ sites: ['kayak.com'], model: MODEL, history: [otherSite, otherModel] })).toEqual({ runs: [otherModel], sameModel: false, similarBy: 'site' })
    expect(similarRuns({ sites: ['kayak.com'], model: MODEL, history: [otherSite] })).toEqual({ runs: [otherSite], sameModel: true, similarBy: 'model' }) // same model, other site
    expect(similarRuns({ sites: ['nowhere.example'], model: 'x/y', history: [otherSite] })).toEqual({ runs: [], sameModel: false })
    const cross = estimateRun(base({ history: [otherModel] }))
    // 200k in + 5k out at Sonnet prices ($3 / $15 per M) = $0.675, not the $9 the other model cost
    expect(cross.costUsd!.high).toBeLessThan(2)
    expect(cross.costUsd!.low).toBeGreaterThan(0.4)
  })

  it('runs without steps / time recorded are ignored; a history run on an unpriced model gives steps and time but no dollars', () => {
    expect(similarRuns({ sites: ['kayak.com'], model: MODEL, history: [run({ steps: 1 }), run({ activeMs: 0 })] }).runs).toEqual([])
    const e = estimateRun(base({ pricing: undefined, history: [run()] }))
    expect(e.basis).toBe('history')
    expect(e.costUnknown).toBe(true)
    expect(e.costUsd).toBeUndefined()
  })

  it('rangeOf: min/max with a margin below 5 values, trimmed above', () => {
    expect(rangeOf([10])).toEqual({ low: 8, high: 12.5 })
    const r = rangeOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 100])
    expect(r.high).toBeLessThan(100)
  })
})

describe('bulk detection', () => {
  it('"N items" with N >= 6 is bulk', () => {
    expect(detectBulk('Archive the 30 oldest emails in my inbox')).toEqual({ items: 30, sample: 3, noun: 'emails' })
    expect(detectBulk('Reply to all 12 applications with the template')).toMatchObject({ items: 12, noun: 'applications' })
    expect(detectBulk('Check the price of these 8 products on the other shop')).toMatchObject({ items: 8, noun: 'products' })
    expect(detectBulk('Fill the form for 1,200 rows of the sheet')).toMatchObject({ items: 1200, noun: 'rows' })
    expect(detectBulk('process the first 50 invoices')).toMatchObject({ items: 50, noun: 'invoices' })
  })

  it('small N, no item noun, a version / year number, and an explicit sample request are not bulk', () => {
    expect(detectBulk('Send these 3 emails')).toBeUndefined()
    expect(BULK_MIN_ITEMS).toBe(6)
    expect(detectBulk('Open the settings page in Chrome 126 and tell me the version')).toBeUndefined()
    expect(detectBulk('What was the price on 14 November 2026?')).toBeUndefined()
    expect(detectBulk('Try it on the first 3 of my 40 emails')).toBeUndefined()
    expect(detectBulk('Do a test run on just the first two of the 30 rows')).toBeUndefined()
    expect(detectBulk('')).toBeUndefined()
  })

  it('"for each row" with an attached CSV uses the CSV\'s row count', () => {
    expect(detectBulk('For each row, look up the company and add its website', { csvRows: 42 })).toEqual({ items: 42, sample: 3, noun: 'rows' })
    expect(detectBulk('Summarize this file', { csvRows: 42 })).toBeUndefined()
    expect(detectBulk('For each row do X', { csvRows: 4 })).toBeUndefined()
  })

  it('a bulk task is estimated per item (history of other tasks does not apply)', () => {
    const e = estimateRun(base({ task: 'Archive the 30 oldest emails', bulk: { items: 30, sample: 3, noun: 'emails' }, history: [run()] }))
    expect(e.basis).toBe('default')
    expect(e.steps.high).toBe(60) // capped by the step budget
  })
})

describe('projection at the checkpoint', () => {
  it('projects the remaining items from what the sample really used, as a +-25% range', () => {
    const p = projectRemaining({ done: 3, remaining: 27, used: { steps: 9, tokensIn: 90_000, tokensOut: 3_000, activeMs: 60_000, costUsd: 0.3 }, pricing: SONNET })
    expect(p.sampleCostUsd).toBe(0.3)
    expect(p.costUsd).toEqual({ low: 2.16, high: 3.375 }) // $0.10 per item x 27 = $2.70, -20% / +25%
    expect(p.steps).toEqual({ low: 65, high: 101 }) // 3 steps per item x 27 = 81
    expect(p).toMatchObject({ done: 3, remaining: 27, sampleSteps: 9 })
    expect(p.seconds.low).toBeLessThan(p.seconds.high)
  })
})

describe('projection with an unpriced model', () => {
  it('no dollar projection: steps and time only, flagged cost unknown', () => {
    const p = projectRemaining({ done: 3, remaining: 27, used: { steps: 9, tokensIn: 90_000, tokensOut: 3_000, activeMs: 60_000 } })
    expect(p.costUnknown).toBe(true)
    expect(p.costUsd).toBeUndefined()
    expect(p.steps.high).toBeGreaterThan(0)
  })
})
