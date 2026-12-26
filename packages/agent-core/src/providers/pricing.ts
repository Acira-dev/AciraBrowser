// SPDX-License-Identifier: AGPL-3.0-only
// Approximate per-model prices for the "cost of this run" figure in the budget event. These are LIST-PRICE
// ESTIMATES keyed by model family (the exact 2026 prices of the newest model ids could not be verified offline), so
// every figure is shown as "about $X" and `estimate: true`. Replace the table (or pass `pricing` to
// createAciraAgent) with the real numbers or with Acira Cloud's meter when they are known. Local models are free.

import type { ProviderKind } from '../contracts'

export interface ModelPricing {
  /** USD per million input tokens that were NOT served from cache. */
  inPerM: number
  outPerM: number
  /** USD per million cached-read input tokens (Anthropic cache read, OpenAI cached input). Default: inPerM. */
  cacheReadPerM?: number
  /** USD per million cache-write input tokens (Anthropic). Default: inPerM. */
  cacheWritePerM?: number
  /** True for every hosted-model price in this file (family list prices, not a billing source of truth). */
  estimate: boolean
  /** I1 (additive): the model is paid for by the person's AI subscription ("Included in your ChatGPT plan"): no per-token charge. */
  includedIn?: string
  /** I6 (additive): the price came from the model catalogue (models.dev) for this exact provider + model, so it wins over the family-name guess in pricingFor. */
  source?: 'catalog'
}

const FREE: ModelPricing = { inPerM: 0, outPerM: 0, estimate: false }

/** I1: a subscription model costs nothing per token (the plan pays); `label` = "ChatGPT plan". */
export function includedPricing(label: string): ModelPricing {
  return { inPerM: 0, outPerM: 0, estimate: false, includedIn: label }
}

export function pricingFor(kind: ProviderKind, model: string): ModelPricing | undefined {
  const m = model.toLowerCase()
  switch (kind) {
    case 'ollama':
    case 'lmstudio':
      return FREE
    case 'anthropic':
      if (m.includes('opus')) return { inPerM: 5, outPerM: 25, cacheReadPerM: 0.5, cacheWritePerM: 6.25, estimate: true }
      if (m.includes('sonnet')) return { inPerM: 3, outPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75, estimate: true }
      if (m.includes('haiku')) return { inPerM: 1, outPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25, estimate: true }
      return undefined
    case 'openai':
      if (m.includes('nano')) return { inPerM: 0.05, outPerM: 0.4, cacheReadPerM: 0.005, estimate: true }
      if (m.includes('mini')) return { inPerM: 0.25, outPerM: 2, cacheReadPerM: 0.025, estimate: true }
      if (m.includes('gpt-5')) return { inPerM: 1.25, outPerM: 10, cacheReadPerM: 0.125, estimate: true }
      return undefined
    case 'google':
      if (m.includes('flash-lite')) return { inPerM: 0.1, outPerM: 0.4, cacheReadPerM: 0.025, estimate: true }
      if (m.includes('flash')) return { inPerM: 0.3, outPerM: 2.5, cacheReadPerM: 0.075, estimate: true }
      if (m.includes('pro')) return { inPerM: 1.25, outPerM: 10, cacheReadPerM: 0.31, estimate: true }
      return undefined
    // openrouter prices vary per upstream; acira is metered by Acira Cloud; compatible endpoints are unknown.
    default:
      return undefined
  }
}

/** The usage fields the AI SDK reports per step (all optional). */
export interface UsageForCost {
  inputTokens?: number | undefined
  outputTokens?: number | undefined
  /** Cache-read input tokens (a subset of inputTokens). */
  cachedInputTokens?: number | undefined
  /** Cache-write input tokens (a subset of inputTokens). */
  cacheWriteTokens?: number | undefined
}

/** Estimated USD for one step. Cached and cache-write tokens are carved out of inputTokens and priced separately. */
export function estimateCostUsd(p: ModelPricing, u: UsageForCost): number {
  const input = u.inputTokens ?? 0
  const cacheRead = Math.min(u.cachedInputTokens ?? 0, input)
  const cacheWrite = Math.min(u.cacheWriteTokens ?? 0, Math.max(0, input - cacheRead))
  const plain = Math.max(0, input - cacheRead - cacheWrite)
  const usd =
    (plain * p.inPerM + cacheRead * (p.cacheReadPerM ?? p.inPerM) + cacheWrite * (p.cacheWritePerM ?? p.inPerM) + (u.outputTokens ?? 0) * p.outPerM) / 1_000_000
  return usd
}

// ---------------------------------------------------------------------------------------------
// AC-11: prices that are not in the family table
// ---------------------------------------------------------------------------------------------

/**
 * OpenRouter's /models lists `pricing: { prompt, completion, input_cache_read?, input_cache_write? }` in USD PER TOKEN (strings).
 * Converts one entry to per-million figures; undefined when the entry has no usable prompt/completion price (e.g. "-1" for routers).
 */
export function parseOpenRouterPricing(entry: unknown): ModelPricing | undefined {
  const p = (entry as { pricing?: Record<string, unknown> } | undefined)?.pricing
  if (!p || typeof p !== 'object') return undefined
  const perM = (v: unknown): number | undefined => {
    const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : Number.NaN
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e6) / 1e6 : undefined
  }
  const inPerM = perM(p.prompt)
  const outPerM = perM(p.completion)
  if (inPerM === undefined || outPerM === undefined) return undefined
  const cacheReadPerM = perM(p.input_cache_read)
  const cacheWritePerM = perM(p.input_cache_write)
  return { inPerM, outPerM, ...(cacheReadPerM !== undefined ? { cacheReadPerM } : {}), ...(cacheWritePerM !== undefined ? { cacheWritePerM } : {}), estimate: true }
}

/**
 * The price Acira uses for a run: the family table, else a price learned at provider setup (OpenRouter's models endpoint, cached by the
 * provider service). undefined = UNKNOWN: a dollar cap cannot be enforced and the run is capped by tokens instead.
 */
export function pricingForRun(kind: ProviderKind, model: string, learned?: ModelPricing): ModelPricing | undefined {
  // a subscription's "included" price wins over the API list price of the same model id
  if (learned?.includedIn) return learned
  // I6: a catalogue price is for this exact provider + model; the family table only guesses from a name
  if (learned?.source === 'catalog') return learned
  return pricingFor(kind, model) ?? learned
}

/** What one token costs on average for a mid-priced hosted model (USD per million, input-heavy browsing mix). Used ONLY to size a token cap. */
export const UNKNOWN_PRICE_ASSUMED_USD_PER_M = 3

/**
 * A dollar cap cannot be enforced for a model without a known price, so the run gets a token cap instead: about what that many
 * dollars buy on a mid-priced model, never below 150k tokens (a short task must be able to finish) and never above `ceiling`.
 */
export function unknownPriceTokenCap(maxCostUsd: number, ceiling = 1_500_000): number {
  const raw = Math.round((maxCostUsd / UNKNOWN_PRICE_ASSUMED_USD_PER_M) * 1_000_000)
  return Math.min(ceiling, Math.max(150_000, raw))
}
