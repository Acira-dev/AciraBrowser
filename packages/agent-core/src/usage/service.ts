// SPDX-License-Identifier: AGPL-3.0-only
// USAGE service: what each connection last reported about its plan / quota, in memory only (never written to disk, never sent anywhere, cleared on sign-out and
// disconnect). It is fed first by data that already flows (response headers, stream events, a hosted agent's event: `note`), and by one explicit cheap read of the
// provider's own official endpoint (`refresh`), throttled to once a minute per connection and only on demand (the model menu or Settings opening). No background loop,
// no model request: a usage read carries no task text.

import { codexRateLimitsOfMeta, parseClaudeAcpRateLimit, parseClaudeUnifiedHeaders, parseCodexHeaders, parseAnthropicApiHeaders, parseOpenAiHeaders, type HeadersLike } from './parsers'
import type { UsageView, UsageWindow } from './types'

/** What a refresher (a cheap official endpoint call) returns; undefined = the endpoint said nothing usable. */
export interface UsageReading {
  windows: UsageWindow[]
  plan?: string
  limitReached?: boolean
}

export interface UsageServiceOptions {
  now?: () => number
  /** A reading older than this is `stale` (greyed, "updated 14 min ago"). */
  staleMs?: number
  /** At most one endpoint read per connection in this time. */
  throttleMs?: number
  /** The refresher of a connection, when it has an official endpoint. Called only by `refresh`. */
  refresher?: (key: string) => ((signal?: AbortSignal) => Promise<UsageReading | undefined>) | undefined
}

interface Entry {
  windows: Map<string, UsageWindow>
  plan?: string
  limitReached?: boolean
  /** A fingerprint of the account the data is for (never the account id itself): another account starts fresh. */
  account?: string
  updatedAt: number
}

export const USAGE_STALE_MS = 5 * 60_000
export const USAGE_THROTTLE_MS = 60_000

export function createUsageService(o: UsageServiceOptions = {}) {
  const now = o.now ?? Date.now
  const staleMs = o.staleMs ?? USAGE_STALE_MS
  const throttleMs = o.throttleMs ?? USAGE_THROTTLE_MS
  const entries = new Map<string, Entry>()
  const lastRefresh = new Map<string, number>()
  const inflight = new Map<string, Promise<UsageView | undefined>>()
  const listeners = new Set<(key: string) => void>()
  /** REVIEW: moves when a connection is cleared (sign-out, disconnect): a read that was on its way then is dropped, never noted for the next account */
  const gens = new Map<string, number>()
  const genOf = (key: string): number => gens.get(key) ?? 0

  function note(key: string, reading: UsageReading, opts: { account?: string } = {}): void {
    if (!key || reading.windows.length === 0) return
    let e = entries.get(key)
    if (e && opts.account && e.account && e.account !== opts.account) e = undefined // another account: nothing of the old one stays
    if (!e) {
      e = { windows: new Map(), updatedAt: 0 }
      entries.set(key, e)
    }
    if (opts.account) e.account = opts.account
    for (const w of reading.windows) { const held = e.windows.get(w.id); if (!held || w.updatedAt >= held.updatedAt) e.windows.set(w.id, w) } // O10: an older reading of a window never replaces a newer one
    if (reading.plan) e.plan = reading.plan
    e.limitReached = reading.limitReached === true || [...e.windows.values()].some((w) => w.scope === 'quota' && (w.usedFraction ?? 0) >= 1)
    e.updatedAt = Math.max(...reading.windows.map((w) => w.updatedAt), e.updatedAt)
    for (const l of listeners) l(key)
  }

  function get(key: string): UsageView | undefined {
    const e = entries.get(key)
    const canRefresh = Boolean(o.refresher?.(key))
    if (!e || e.windows.size === 0) return canRefresh ? { windows: [], state: 'unavailable', canRefresh } : undefined
    const t = now()
    const windows = [...e.windows.values()]
    // a window whose reset time has passed no longer says how much is used: the reading is stale until a new one arrives
    const reset = windows.some((w) => w.resetsAt !== undefined && w.resetsAt <= t)
    const stale = reset || t - e.updatedAt > staleMs || e.updatedAt - t > staleMs // REVIEW: a reading dated far ahead of this clock (the clock went back) is not "fresh" for ever
    return { windows, state: stale ? 'stale' : 'ok', updatedAt: e.updatedAt, ...(e.plan ? { plan: e.plan } : {}), ...(e.limitReached && !reset ? { limitReached: true } : {}), canRefresh }
  }

  function clear(key: string): void {
    entries.delete(key)
    lastRefresh.delete(key)
    inflight.delete(key) // REVIEW: a new read is its own, never the cleared one joined
    gens.set(key, genOf(key) + 1)
    for (const l of listeners) l(key)
  }

  function clearAll(): void {
    for (const k of new Set([...entries.keys(), ...inflight.keys()])) clear(k)
  }

  /** Reads the provider's cheap official endpoint (at most once a minute per connection unless `force`). Never throws; no endpoint or no answer leaves what is there. */
  async function refresh(key: string, opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<UsageView | undefined> {
    const run = o.refresher?.(key)
    if (!run) return get(key)
    const pending = inflight.get(key)
    if (pending) return pending
    const t = now()
    const since = t - (lastRefresh.get(key) ?? 0)
    if (!opts.force && since >= 0 && since < throttleMs) return get(key) // REVIEW: a clock set back (a negative gap) does not hold the read off until it catches up
    lastRefresh.set(key, t)
    const g = genOf(key)
    const job = (async () => {
      try {
        const reading = await run(opts.signal)
        if (genOf(key) !== g) return get(key) // REVIEW: cleared (signed out) while the read was on its way: the old account's numbers never come back
        // O10 (ruled 17 Dec 2026 by the team): what the endpoint says is as old as the moment it was ASKED: a model answer's headers that came while it was on its way are newer and stay
        if (reading && reading.windows.length > 0) note(key, { ...reading, windows: reading.windows.map((w) => ({ ...w, updatedAt: Math.min(w.updatedAt, t) })) })
      } catch {
        /* a failed read leaves the last reading (stale in time) */
      }
      return get(key)
    })().finally(() => { if (inflight.get(key) === job) inflight.delete(key) })
    inflight.set(key, job)
    return job
  }

  return {
    note,
    get,
    clear,
    clearAll,
    refresh,
    keys: (): string[] => [...entries.keys()],
    subscribe(l: (key: string) => void): () => void {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
}

export type UsageService = ReturnType<typeof createUsageService>

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// The process-wide sink the request path writes to (set once by compose; a test sets its own).
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

let sink: UsageService | undefined

export function setUsageSink(s: UsageService | undefined): void {
  sink = s
}

export const getUsageSink = (): UsageService | undefined => sink

/** A short non-reversible tag of an account id (the id itself is not kept). */
export function accountTag(id: string | undefined): string | undefined {
  if (!id) return undefined
  let h = 5381
  for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

export type UsageFamily = 'codex' | 'claude-plan' | 'openai' | 'anthropic'

/**
 * Called by the request path with the response headers it already has: the headers of the provider's own rate-limit family are read, the rest ignored.
 * Never throws, never reads the body, never logs a header value.
 */
export function noteHeaders(key: string, family: UsageFamily, headers: HeadersLike | undefined, account?: string): void {
  try {
    if (!sink || !headers) return
    const t = Date.now()
    if (family === 'codex') {
      const r = parseCodexHeaders(headers, t)
      if (r.windows.length) sink.note(key, r, { account: accountTag(account) })
    } else if (family === 'claude-plan') {
      const windows = parseClaudeUnifiedHeaders(headers, t)
      if (windows.length) sink.note(key, { windows }, { account: accountTag(account) })
    } else if (family === 'openai' || family === 'anthropic') {
      const windows = family === 'openai' ? parseOpenAiHeaders(headers, t) : parseAnthropicApiHeaders(headers, t)
      if (windows.length) sink.note(key, { windows })
    }
  } catch {
    /* a header that cannot be read shows nothing */
  }
}

/**
 * When the limit that is reached resets (epoch seconds), from what the plan reported on the way: the error of a refused request may not say. Undefined = the plan has not said
 * (or nothing is at its limit). Used to put the reset time into the run's limit sentence.
 */
export function usageResetSec(key: string): number | undefined {
  try {
    const view = sink?.get(key)
    const full = (view?.windows ?? []).filter((w) => w.scope === 'quota' && (w.usedFraction ?? 0) >= 1 && w.resetsAt !== undefined && w.resetsAt > Date.now())
    if (full.length === 0) return undefined
    // every full window must reset before the plan works again: the latest of them
    return Math.ceil(Math.max(...full.map((w) => w.resetsAt!)) / 1000)
  } catch {
    return undefined
  }
}

/** A hosted agent's rate-limit event (claude-agent-acp: `usage_update._meta["_claude/rateLimit"]`). */
export function noteAgentRateLimit(key: string, info: unknown): void {
  try {
    const r = sink && parseClaudeAcpRateLimit(info)
    if (r && sink) sink.note(key, r)
  } catch {
    /* ignore */
  }
}

/**
 * LIMUI1: a hosted Codex agent's rate limits: the app-server's `account/rateLimits/updated` notification (`{rateLimits}`) or the same snapshot in a session update's `_meta`. Sparse updates merge into
 * what is there (a window that is not in the update keeps its last reading). Nothing readable = nothing noted.
 */
export function noteAgentCodexRateLimits(key: string, payload: unknown): void {
  try {
    const r = sink && codexRateLimitsOfMeta(payload)
    if (r && sink) sink.note(key, r)
  } catch {
    /* ignore */
  }
}

/** True for the Codex app-server's rate-limit notification (`account/rateLimits/updated`), however an adapter prefixes the method. */
export const isCodexRateLimitsMethod = (method: unknown): boolean => typeof method === 'string' && /(^|\/)account\/rateLimits\/updated$/.test(method)

/** Notes a codex.rate_limits stream event. */
export function noteStreamEvent(key: string, reading: UsageReading | undefined, account?: string): void {
  try {
    if (sink && reading && reading.windows.length) sink.note(key, reading, { account: accountTag(account) })
  } catch {
    /* ignore */
  }
}
