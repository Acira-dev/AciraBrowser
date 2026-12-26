// SPDX-License-Identifier: AGPL-3.0-only
// Before-you-start estimate and bulk detection (competitor report item 6: credits and costs that are hard to read are the category's top
// complaint). Pure functions: the run manager supplies the history, the model price and the caps.
//
// HONESTY RULES
//   - Always a RANGE plus "estimate"; never a single figure, never a promise.
//   - A model without a known price has NO dollar figure: `costUnknown`, and the token cap that stands in for the dollar cap is named.
//   - History beats defaults; with 1-4 similar runs the range spans their min..max with a margin (so the next run of the same task lands
//     inside it), with 5+ it uses the 10th..90th percentile with a smaller margin.

import type { BulkInfo, RunEstimate } from '../contracts'
import { estimateCostUsd, type ModelPricing } from '../providers/pricing'

/** What a finished run cost, kept in its run row so later runs can be estimated from it. */
export interface RunUsage {
  steps: number
  tokensIn: number
  tokensOut: number
  cachedIn?: number
  /** ACTIVE time (waits on the person are not counted). */
  activeMs: number
  costUsd?: number
  /** "anthropic/claude-sonnet-5-5" */
  model: string
  /** Hostnames the run worked on. */
  sites: string[]
}

export interface EstimateInput {
  task: string
  /** Hostnames the task will use (from the proposed rules / the tabs). May be empty. */
  sites: string[]
  /** "anthropic/claude-sonnet-5-5" */
  model: string
  local: boolean
  /** undefined = the model has no known price. */
  pricing?: ModelPricing
  capUsd?: number
  capTokens?: number
  maxSteps: number
  /** Finished runs with recorded usage (state done, 2+ steps). Newest first or any order. */
  history: ReadonlyArray<RunUsage>
  bulk?: BulkInfo
}

const ACTION_WORDS = /\b(buy|purchase|order|book|reserve|fill|submit|send|reply|apply|checkout|check out|sign up|sign in|log in|post|schedule|pay|subscribe|upload|download|delete|archive|compare|collect|gather|find all|each|every)\b/i

/** Default step range from the shape of the task, never above the step budget. */
export function defaultSteps(task: string, maxSteps: number, bulk?: BulkInfo): { low: number; high: number } {
  let low: number
  let high: number
  if (bulk) {
    low = bulk.items * 3
    high = bulk.items * 8
  } else if (ACTION_WORDS.test(task)) {
    low = 8
    high = 25
  } else {
    low = 3
    high = 10
  }
  high = Math.min(maxSteps, Math.max(high, low + 2))
  low = Math.min(low, high)
  return { low: Math.max(1, Math.round(low)), high: Math.max(1, Math.round(high)) }
}

// Average tokens one step adds to the bill: the transcript is re-sent every step, so input dominates. Measured on the live evals (5-9k per
// step on a 16k local window, more for cloud models with screenshots and longer histories).
const STEP_TOKENS = { cloud: { input: 9_000, output: 350 }, local: { input: 6_000, output: 250 } } as const
// Seconds per step (model latency + page work): cloud models 4-9 s, local models slower.
const STEP_SECONDS = { cloud: { low: 3.5, high: 9 }, local: { low: 6, high: 16 } } as const

const costOf = (p: ModelPricing, u: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }): number => estimateCostUsd(p, u)

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 1) return sorted[0]
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/** Range over finished runs: min..max with a margin for 1-4 runs, p10..p90 with a smaller one for 5+. The range always contains each run when n<5. */
export function rangeOf(values: number[]): { low: number; high: number } {
  const v = [...values].sort((a, b) => a - b)
  if (v.length < 5) return { low: v[0] * 0.8, high: v[v.length - 1] * 1.25 }
  return { low: percentile(v, 0.1) * 0.9, high: percentile(v, 0.9) * 1.15 }
}

const hostsOverlap = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => a.some((x) => b.includes(x))

/** The similar runs to learn from, best first: same model + same sites, then same sites on any model, then same model. */
export function similarRuns(input: Pick<EstimateInput, 'sites' | 'model' | 'history'>): { runs: RunUsage[]; sameModel: boolean; similarBy?: 'site' | 'model' } {
  const usable = input.history.filter((r) => r.steps >= 2 && r.activeMs > 0)
  const sameSites = (r: RunUsage) => input.sites.length > 0 && hostsOverlap(r.sites, input.sites)
  const tier1 = usable.filter((r) => r.model === input.model && sameSites(r))
  if (tier1.length > 0) return { runs: tier1, sameModel: true, similarBy: 'site' }
  const tier2 = usable.filter(sameSites)
  if (tier2.length > 0) return { runs: tier2, sameModel: false, similarBy: 'site' }
  const tier3 = usable.filter((r) => r.model === input.model)
  if (tier3.length > 0) return { runs: tier3, sameModel: true, similarBy: 'model' }
  return { runs: [], sameModel: false }
}

export function estimateRun(input: EstimateInput): RunEstimate {
  const out: RunEstimate = { steps: { low: 0, high: 0 }, seconds: { low: 0, high: 0 }, model: input.model, basis: 'default', estimate: true }
  const similar = input.bulk ? { runs: [], sameModel: false } : similarRuns(input)
  const kindKey = input.local ? 'local' : 'cloud'

  if (similar.runs.length > 0) {
    const runs = similar.runs
    const steps = rangeOf(runs.map((r) => r.steps))
    const secs = rangeOf(runs.map((r) => r.activeMs / 1000))
    out.basis = 'history'
    out.basedOn = runs.length
    if (similar.similarBy) out.similarBy = similar.similarBy
    out.steps = { low: Math.max(1, Math.floor(steps.low)), high: Math.max(1, Math.min(input.maxSteps, Math.ceil(steps.high))) }
    out.steps.low = Math.min(out.steps.low, out.steps.high)
    out.seconds = { low: Math.max(1, Math.floor(secs.low)), high: Math.max(2, Math.ceil(secs.high)) }
    if (input.pricing) {
      const costs = runs.map((r) =>
        similar.sameModel && r.costUsd !== undefined ? r.costUsd : costOf(input.pricing as ModelPricing, { inputTokens: r.tokensIn, outputTokens: r.tokensOut, ...(r.cachedIn ? { cachedInputTokens: r.cachedIn } : {}) }),
      )
      const c = rangeOf(costs)
      out.costUsd = { low: floor4(c.low), high: ceil4(Math.max(c.high, c.low)) }
    }
  } else {
    const steps = defaultSteps(input.task, input.maxSteps, input.bulk)
    out.steps = steps
    out.seconds = { low: Math.round(steps.low * STEP_SECONDS[kindKey].low), high: Math.round(steps.high * STEP_SECONDS[kindKey].high) }
    if (input.pricing) {
      const per = costOf(input.pricing, { inputTokens: STEP_TOKENS[kindKey].input, outputTokens: STEP_TOKENS[kindKey].output })
      out.costUsd = { low: floor4(steps.low * per * 0.6), high: ceil4(steps.high * per * 1.5) }
    }
  }

  if (!input.pricing) {
    out.costUnknown = true
    if (input.capTokens !== undefined) out.capTokens = input.capTokens
  } else if (input.capUsd !== undefined) {
    out.capUsd = input.capUsd
    // never promise more than the cap lets the run spend
    if (out.costUsd) out.costUsd = { low: Math.min(out.costUsd.low, input.capUsd), high: Math.min(out.costUsd.high, input.capUsd) }
  }
  return out
}

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000
// a range's ends round OUTWARD, so a rounded range still contains the runs it was made from
const floor4 = (n: number): number => Math.floor(n * 10_000 + 1e-9) / 10_000 + 0
const ceil4 = (n: number): number => Math.ceil(n * 10_000 - 1e-9) / 10_000 + 0 // + 0: never -0

// ---------------------------------------------------------------------------------------------
// Bulk detection ("the 30 emails", "all 40 rows") and the projection at the checkpoint
// ---------------------------------------------------------------------------------------------

/** Run on this many first. */
export const SAMPLE_ITEMS = 3
/** Below this many items there is nothing worth sampling. */
export const BULK_MIN_ITEMS = 6

const NOUNS =
  'emails?|e-mails?|messages?|threads?|rows?|records?|products?|listings?|applications?|candidates?|leads?|contacts?|orders?|invoices?|tickets?|items?|links?|files?|accounts?|posts?|reviews?|jobs?|entries|urls?|profiles|resumes|cvs|companies|properties|apartments|flights|names|people|pages|documents|receipts|transactions|comments'
const BULK_RE = new RegExp(`(?:^|[^\\d.,])((?:\\d{1,3}(?:,\\d{3})+)|\\d{1,5})\\s+(?:[a-z-]+\\s+){0,2}?(${NOUNS})\\b`, 'gi')
const ALREADY_SAMPLE = /\b(sample|test run|dry run|try (it )?(out )?on (the )?(first )?(1|2|3|one|two|three)\b|(only|just) (the )?(first )?(1|2|3|one|two|three)\b)/i
const PER_ROW =/\b(for each|for every|each row|every row|each line|every line|row by row|one by one|per row)\b/i

/**
 * Is the task clearly BULK (N similar items)? `csvRows` = rows of an attached CSV when the task says "each row". Returns undefined for
 * small N, for "the top 5" style asks, and when the person already asked for a small sample.
 */
export function detectBulk(task: string, opts: { csvRows?: number } = {}): BulkInfo | undefined {
  const text = String(task ?? '')
  if (ALREADY_SAMPLE.test(text)) return undefined // the person already asked for a small sample / a test run
  if (opts.csvRows !== undefined && opts.csvRows >= BULK_MIN_ITEMS && PER_ROW.test(text)) return { items: opts.csvRows, sample: SAMPLE_ITEMS, noun: 'rows' }
  let best: BulkInfo | undefined
  for (const m of text.matchAll(BULK_RE)) {
    const n = Number(m[1].replace(/,/g, ''))
    if (!Number.isFinite(n) || n < BULK_MIN_ITEMS || n > 100_000) continue
    if (!best || n > best.items) best = { items: n, sample: SAMPLE_ITEMS, noun: m[2].toLowerCase() }
  }
  return best
}

export interface UsageSoFar {
  steps: number
  tokensIn: number
  tokensOut: number
  cachedIn?: number
  activeMs: number
  costUsd?: number
}

export interface Projection {
  /** Items done / left, the numbers shown on the card. */
  done: number
  remaining: number
  steps: { low: number; high: number }
  seconds: { low: number; high: number }
  costUsd?: { low: number; high: number }
  costUnknown?: boolean
  /** What the sample itself used, for "the first 3 cost about $X". */
  sampleCostUsd?: number
  sampleSteps: number
}

/** Projects the rest from what the sample actually used (usage now minus usage when the sample started), as a ±25% range. */
export function projectRemaining(args: { done: number; remaining: number; used: UsageSoFar; pricing?: ModelPricing }): Projection {
  const done = Math.max(1, Math.floor(args.done))
  const remaining = Math.max(0, Math.floor(args.remaining))
  const perStepsPerItem = args.used.steps / done
  const steps = args.used.steps > 0 ? { low: Math.round(perStepsPerItem * remaining * 0.8), high: Math.round(perStepsPerItem * remaining * 1.25) } : { low: 0, high: 0 }
  const seconds = { low: Math.round(((args.used.activeMs / 1000) / done) * remaining * 0.8), high: Math.round(((args.used.activeMs / 1000) / done) * remaining * 1.25) }
  const out: Projection = { done, remaining, steps, seconds, sampleSteps: args.used.steps }
  const sampleCost = args.used.costUsd ?? (args.pricing ? costOf(args.pricing, { inputTokens: args.used.tokensIn, outputTokens: args.used.tokensOut, ...(args.used.cachedIn ? { cachedInputTokens: args.used.cachedIn } : {}) }) : undefined)
  if (sampleCost !== undefined && args.pricing) {
    out.sampleCostUsd = round4(sampleCost)
    const per = sampleCost / done
    out.costUsd = { low: round4(per * remaining * 0.8), high: round4(per * remaining * 1.25) }
  } else {
    out.costUnknown = true
  }
  return out
}
