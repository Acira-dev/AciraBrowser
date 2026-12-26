// SPDX-License-Identifier: AGPL-3.0-only
// First-run "does this key work?" (AC-03). One tiny call, but with the SAME catalog the agent uses (models.ts), and an honest verdict:
//   - a model that does not exist for this key is skipped (the next recommended id is tried), never reported as a bad key;
//   - a quota / rate-limit answer (429, "quota exceeded", no credit) means the key WORKS: try a cheaper recommended model, and if every
//     candidate is quota-limited report "key works, quota exceeded" instead of "That key didn't work";
//   - only an auth failure says the key is wrong.
// Gemini free-tier keys: gemini-3.5-flash is the default and works on them; the Pro preview returns a quota error there.

import type { ProviderKind, ResolvedProvider } from '../contracts'
import { isLocalProvider } from './factory'
import { RECOMMENDED_MODELS } from './models'
import { type ConnectionTestResult, testConnection } from './test-connection'

export interface ChainTestResult {
  ok: boolean
  /** The model id that answered (or, with quotaExceeded, the first candidate). */
  model?: string
  latencyMs: number
  /** Model ids tried, in order. */
  tried: string[]
  error?: string
  errorCode?: string
  /** The key is accepted but the quota / credit for the candidates is used up. ok is true: the provider can be saved. */
  quotaExceeded?: boolean
  /** User-presentable note to show after connecting (quota). */
  warning?: string
}

const MAX_TRIES = 4

/** Ids to try, best first: the one asked for (when given), then the catalog default, then the rest of the catalog (skipping ones that timed out live). */
export function candidateModels(kind: ProviderKind, asked?: string): string[] {
  if (isLocalProvider(kind) || kind === 'openai-compatible' || kind === 'acira') return asked ? [asked] : []
  const list = RECOMMENDED_MODELS[kind] ?? []
  const ordered = [...list.filter((m) => m.isDefault), ...list.filter((m) => !m.isDefault && m.verified !== 'uncertain')].map((m) => m.id)
  return [...new Set([...(asked ? [asked] : []), ...ordered])].slice(0, MAX_TRIES)
}

export function isQuotaFailure(r: Pick<ConnectionTestResult, 'errorCode' | 'error'>): boolean {
  return r.errorCode === 'rate_limited' || /quota|resource.?exhausted|insufficient[_ ]?(quota|funds|credit)|billing|out of credit|exceeded your current/i.test(r.error ?? '')
}

export function isModelMissing(r: Pick<ConnectionTestResult, 'errorCode' | 'error'>): boolean {
  if (r.errorCode === 'auth_failed' || r.errorCode === 'connection_failed' || r.errorCode === 'timeout') return false
  return /not found|no such model|unknown model|does not exist|is not supported|not available|decommission|deprecated|invalid model|model_not_found|unsupported model/i.test(r.error ?? '')
}

export async function testProviderChain(
  base: ResolvedProvider,
  options: { asked?: string; test?: (p: ResolvedProvider) => Promise<ConnectionTestResult>; candidates?: string[] } = {},
): Promise<ChainTestResult> {
  const test = options.test ?? ((p: ResolvedProvider) => testConnection(p))
  // I6: a preset provider supplies its own candidates (the catalogue's picks); the core kinds use the curated list in models.ts
  const ids = options.candidates && options.candidates.length > 0 ? options.candidates.slice(0, MAX_TRIES) : candidateModels(base.kind, options.asked ?? (base.model || undefined))
  const candidates = ids.length > 0 ? ids : [base.model]
  const tried: string[] = []
  let quota: ConnectionTestResult | undefined
  let last: ConnectionTestResult | undefined
  let latency = 0
  for (const id of candidates) {
    tried.push(id)
    const r = await test({ ...base, model: id })
    latency += r.latencyMs
    if (r.ok) return { ok: true, model: id, latencyMs: latency, tried }
    last = r
    if (isQuotaFailure(r)) {
      quota = quota ?? r
      continue // the key was accepted; a cheaper model may still have quota
    }
    if (isModelMissing(r) && candidates.length > 1) continue
    break // auth failure, unreachable, timeout, or a custom endpoint's own error: say so
  }
  if (quota && last && (isQuotaFailure(last) || isModelMissing(last))) {
    return {
      ok: true,
      model: candidates[0],
      latencyMs: latency,
      tried,
      quotaExceeded: true,
      warning: `Your key works, but its quota is used up for ${tried.length > 1 ? 'the models I tried' : tried[0]}${quota.error ? ` (${quota.error.slice(0, 160)})` : ''}. Runs will fail until the quota resets or you add credit.`,
    }
  }
  return { ok: false, latencyMs: latency, tried, ...(last?.error ? { error: last.error } : {}), ...(last?.errorCode ? { errorCode: last.errorCode } : {}) }
}
