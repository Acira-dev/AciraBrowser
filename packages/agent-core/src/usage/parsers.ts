// SPDX-License-Identifier: AGPL-3.0-only
// USAGE parsers: pure functions from what a provider sent to UsageWindow[]. Field names follow the primary sources named per function (Codex CLI codex-rs
// codex-api/src/rate_limits.rs and backend-client; OpenAI and Anthropic API docs; Claude Code's unified rate-limit headers and /api/oauth/usage; the claude-agent-acp
// `_claude/rateLimit` event; gemini-cli retrieveUserQuota; OpenRouter GET /api/v1/key). A value that is missing or not a number yields no window: never a guess.

import type { UsageLabel, UsageSource, UsageWindow } from './types'

export type HeadersLike = Headers | Record<string, string | string[] | undefined> | { get(name: string): string | null }

function header(h: HeadersLike | undefined, name: string): string | undefined {
  if (!h) return undefined
  if (typeof (h as Headers).get === 'function') return (h as Headers).get(name) ?? undefined
  const rec = h as Record<string, string | string[] | undefined>
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name.toLowerCase())
  const v = key ? rec[key] : undefined
  return Array.isArray(v) ? v[0] : v
}

function headerNames(h: HeadersLike | undefined): string[] {
  if (!h) return []
  const iter = h as unknown as { keys?: () => Iterable<string> }
  if (typeof iter.keys === 'function') return [...iter.keys()].map((k) => k.toLowerCase())
  return Object.keys(h as Record<string, unknown>).map((k) => k.toLowerCase())
}

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n))
const cleanName = (s: unknown): string | undefined => (typeof s === 'string' && s.trim() ? s.trim().replace(/[^\p{L}\p{N} ._:/@+-]/gu, '').slice(0, 40) || undefined : undefined)
/**
 * LEVELS: Anthropic's `utilization` is a fraction 0..1 in the unified rate-limit headers (Claude Code's own reading) and the agent SDK's event, a percent 0..100 on `/api/oauth/usage` (read by its own parser).
 * O10 (ruled 17 Dec 2026 by the team): on these fraction-scale sources a value above 1.0 is OVER the limit (an account past its allowance), never "1.2 %" (it used to be read as a percent).
 */
const utilization = (n: number): number => clamp01(n)
const epochMs = (sec: number | undefined): number | undefined => (sec && sec > 0 ? (sec > 1e12 ? sec : sec * 1000) : undefined)

/** A window's length in minutes -> its label ("5-hour limit", "Weekly limit", ...). */
export function labelForMinutes(minutes: number | undefined, name?: string): UsageLabel {
  const out = (l: UsageLabel): UsageLabel => (name ? { ...l, name } : l)
  if (!minutes || minutes <= 0) return out({ kind: name ? 'named' : 'window' })
  if (minutes < 60) return out({ kind: 'minutes', n: Math.max(1, Math.round(minutes)) }) // O10: "30-minute limit", never "1-hour limit"
  if (minutes === 10080) return out({ kind: 'weekly' })
  if (minutes === 1440) return out({ kind: 'daily' })
  if (minutes >= 43200 && minutes <= 44640) return out({ kind: 'monthly' })
  if (minutes % 1440 === 0 && minutes > 1440) return out({ kind: 'days', n: minutes / 1440 })
  if (minutes % 60 === 0) return out({ kind: 'hours', n: minutes / 60 })
  return out({ kind: 'hours', n: Math.max(1, Math.round(minutes / 60)) })
}

const win = (w: Omit<UsageWindow, 'scope' | 'unit'> & { scope?: UsageWindow['scope']; unit?: UsageWindow['unit'] }): UsageWindow => ({ scope: 'quota', unit: 'percent', ...w })

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// ChatGPT plan (Codex backend)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

function codexWindow(id: string, used: number | undefined, minutes: number | undefined, resetAtSec: number | undefined, name: string | undefined, now: number, source: UsageSource): UsageWindow | undefined {
  if (used === undefined) return undefined
  // codex-api: a window with 0 % and no length and no reset is "no data"
  if (used === 0 && !minutes && !resetAtSec) return undefined
  const resetsAt = epochMs(resetAtSec)
  // the ChatGPT apps show what is LEFT ("94% left"); the field is used_percent, so it is stored as used and only the words follow the app
  return win({ id, label: labelForMinutes(minutes, name), usedFraction: clamp01(used / 100), show: 'left', ...(resetsAt ? { resetsAt } : {}), source, updatedAt: now })
}

function creditsWindow(c: { has_credits?: unknown; unlimited?: unknown; balance?: unknown } | undefined, now: number, source: UsageSource, prefix = ''): UsageWindow | undefined {
  if (!c || c.unlimited === true || c.unlimited === 'true') return undefined
  const balance = num(c.balance)
  if (balance === undefined || (c.has_credits === false && balance === 0)) return undefined
  return win({ id: `${prefix}credits`, label: { kind: 'credits' }, unit: 'credits', remaining: balance, source, updatedAt: now })
}

/** Response headers of chatgpt.com/backend-api/codex: `x-codex-primary-used-percent`, `-window-minutes`, `-reset-at` (epoch s), the same for `secondary`, `x-codex-credits-*`, and other limit families `x-<id>-primary-*`. */
export function parseCodexHeaders(h: HeadersLike | undefined, now = Date.now()): { windows: UsageWindow[]; plan?: string } {
  const windows: UsageWindow[] = []
  const ids = new Set<string>(['codex'])
  for (const n of headerNames(h)) {
    const m = /^x-(.+)-primary-used-percent$/.exec(n)
    if (m) ids.add(m[1]!.replace(/_/g, '-'))
  }
  for (const id of ids) {
    const name = id === 'codex' ? undefined : cleanName(header(h, `x-${id}-limit-name`)) ?? cleanName(id.replace(/-/g, ' '))
    const tag = id === 'codex' ? '' : `${id}.`
    for (const slot of ['primary', 'secondary'] as const) {
      const w = codexWindow(`${tag}${slot}`, num(header(h, `x-${id}-${slot}-used-percent`)), num(header(h, `x-${id}-${slot}-window-minutes`)), num(header(h, `x-${id}-${slot}-reset-at`)), name, now, 'headers')
      if (w) windows.push(w)
    }
  }
  const has = header(h, 'x-codex-credits-has-credits')
  if (has !== undefined) {
    const c = creditsWindow({ has_credits: has === 'true' || has === '1', unlimited: header(h, 'x-codex-credits-unlimited'), balance: header(h, 'x-codex-credits-balance') }, now, 'headers')
    if (c) windows.push(c)
  }
  const plan = cleanName(header(h, 'x-codex-plan-type'))
  return { windows, ...(plan ? { plan } : {}) }
}

/** SSE event `{"type":"codex.rate_limits","plan_type","rate_limits":{"primary":{"used_percent","window_minutes","reset_at"},"secondary":{...}},"credits":{...},"metered_limit_name"}`. */
export function parseCodexEvent(json: unknown, now = Date.now()): { windows: UsageWindow[]; plan?: string } | undefined {
  const e = json as { type?: unknown; plan_type?: unknown; rate_limits?: { primary?: Record<string, unknown>; secondary?: Record<string, unknown> }; credits?: Record<string, unknown>; metered_limit_name?: unknown; limit_name?: unknown } | null
  if (!e || e.type !== 'codex.rate_limits') return undefined
  const raw = cleanName(e.metered_limit_name ?? e.limit_name)
  const named = raw && raw.toLowerCase() !== 'codex' ? raw : undefined
  const tag = named ? `${named.toLowerCase().replace(/\s+/g, '-')}.` : ''
  const windows: UsageWindow[] = []
  for (const slot of ['primary', 'secondary'] as const) {
    const w = e.rate_limits?.[slot]
    const x = w ? codexWindow(`${tag}${slot}`, num(w.used_percent), num(w.window_minutes), num(w.reset_at), named, now, 'stream') : undefined
    if (x) windows.push(x)
  }
  const c = creditsWindow(e.credits as never, now, 'stream', tag)
  if (c) windows.push(c)
  const plan = cleanName(e.plan_type)
  return { windows, ...(plan ? { plan } : {}) }
}

/** GET chatgpt.com/backend-api/wham/usage (what the Codex CLI's /status reads): `{plan_type, rate_limit:{allowed, limit_reached, primary_window:{used_percent, limit_window_seconds, reset_after_seconds, reset_at}, secondary_window}, credits, additional_rate_limits[]}`. */
export function parseWhamUsage(json: unknown, now = Date.now()): { windows: UsageWindow[]; plan?: string; limitReached?: boolean } {
  const p = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>
  const windows: UsageWindow[] = []
  const fromDetails = (d: unknown, tag: string, name?: string): boolean | undefined => {
    const det = d as { limit_reached?: unknown; primary_window?: Record<string, unknown> | null; secondary_window?: Record<string, unknown> | null } | null | undefined
    if (!det || typeof det !== 'object') return undefined
    for (const [slot, w] of [['primary', det.primary_window], ['secondary', det.secondary_window]] as const) {
      if (!w || typeof w !== 'object') continue
      const seconds = num(w.limit_window_seconds)
      const reset = num(w.reset_at) ?? (num(w.reset_after_seconds) !== undefined ? Math.round(now / 1000) + num(w.reset_after_seconds)! : undefined)
      const x = codexWindow(`${tag}${slot}`, num(w.used_percent), seconds ? Math.round(seconds / 60) : undefined, reset, name, now, 'endpoint')
      if (x) windows.push(x)
    }
    return det.limit_reached === true
  }
  let reached = fromDetails(p.rate_limit, '') === true
  const extra = Array.isArray(p.additional_rate_limits) ? (p.additional_rate_limits as Array<Record<string, unknown>>) : []
  for (const a of extra.slice(0, 6)) {
    if (!a || typeof a !== 'object') continue // REVIEW: one bad entry never costs the rest of the answer
    const name = cleanName(a.limit_name) ?? cleanName(a.metered_feature)
    if (!name) continue
    if (fromDetails(a.rate_limit, `${name.toLowerCase().replace(/\s+/g, '-')}.`, name) === true) reached = true
  }
  const c = creditsWindow(p.credits as never, now, 'endpoint')
  if (c) windows.push(c)
  const plan = cleanName(p.plan_type)
  return { windows, ...(plan ? { plan } : {}), ...(reached ? { limitReached: true } : {}) }
}

/**
 * LIMUI1: the hosted Codex agent's own rate limits. Names follow the Codex app-server protocol (codex-rs/app-server-protocol, v2/account.rs): `RateLimitSnapshot` = `{limitId, limitName, primary, secondary,
 * credits, planType, rateLimitReachedType}` with `RateLimitWindow` = `{usedPercent, windowDurationMins, resetsAt (epoch s)}` and `CreditsSnapshot` = `{hasCredits, unlimited, balance}` (camelCase), or the core
 * protocol's snake_case twin of the same fields (`used_percent`, `window_minutes`, `resets_at`, ...). It arrives as `account/rateLimits/updated` (`{rateLimits}`) or as the answer of `account/rateLimits/read`
 * (`{rateLimits, rateLimitsByLimitId}`). Whatever does not parse as a number is simply not there: never a guess.
 */
export function parseCodexRateLimitSnapshot(json: unknown, now = Date.now()): { windows: UsageWindow[]; plan?: string; limitReached?: boolean } | undefined {
  const s = json as Record<string, unknown> | null
  if (!s || typeof s !== 'object' || Array.isArray(s)) return undefined
  const pick = (o: Record<string, unknown> | null | undefined, camel: string, snake: string): unknown => (o ? (o[camel] ?? o[snake]) : undefined)
  const raw = cleanName(pick(s, 'limitName', 'limit_name')) ?? cleanName(pick(s, 'limitId', 'limit_id'))
  const named = raw && raw.toLowerCase() !== 'codex' ? raw : undefined
  const tag = named ? `${named.toLowerCase().replace(/\s+/g, '-')}.` : ''
  const windows: UsageWindow[] = []
  for (const slot of ['primary', 'secondary'] as const) {
    const w = s[slot] as Record<string, unknown> | null | undefined
    if (!w || typeof w !== 'object') continue
    const x = codexWindow(`${tag}${slot}`, num(pick(w, 'usedPercent', 'used_percent')), num(pick(w, 'windowDurationMins', 'window_minutes')), num(pick(w, 'resetsAt', 'resets_at')), named, now, 'agent')
    if (x) windows.push(x)
  }
  const c = s.credits as Record<string, unknown> | null | undefined
  const credits = c && typeof c === 'object' ? creditsWindow({ has_credits: pick(c, 'hasCredits', 'has_credits'), unlimited: c.unlimited, balance: c.balance }, now, 'agent', tag) : undefined
  if (credits) windows.push(credits)
  const plan = cleanName(pick(s, 'planType', 'plan_type'))
  // `rateLimitReachedType` is set only while a limit is reached (rate limit, or a workspace's credits / usage limit)
  const reachedType = pick(s, 'rateLimitReachedType', 'rate_limit_reached_type')
  const reached = typeof reachedType === 'string' && reachedType.length > 0
  if (windows.length === 0 && !reached) return undefined
  return { windows, ...(plan ? { plan } : {}), ...(reached ? { limitReached: true } : {}) }
}

/** `account/rateLimits/updated` params, or the `account/rateLimits/read` result: the single snapshot and every bucket of `rateLimitsByLimitId`, merged. Undefined = nothing readable in it. */
export function parseCodexRateLimits(payload: unknown, now = Date.now()): { windows: UsageWindow[]; plan?: string; limitReached?: boolean } | undefined {
  const p = payload as Record<string, unknown> | null
  if (!p || typeof p !== 'object') return undefined
  const parts: unknown[] = [p.rateLimits ?? p.rate_limits]
  const byId = (p.rateLimitsByLimitId ?? p.rate_limits_by_limit_id) as Record<string, unknown> | null | undefined
  if (byId && typeof byId === 'object' && !Array.isArray(byId)) parts.push(...Object.values(byId).slice(0, 8))
  const merged = new Map<string, UsageWindow>()
  let plan: string | undefined, reached = false
  for (const part of parts) {
    const r = parseCodexRateLimitSnapshot(part, now)
    if (!r) continue
    for (const w of r.windows) merged.set(w.id, w)
    plan ??= r.plan
    reached ||= r.limitReached === true
  }
  if (merged.size === 0 && !reached) return undefined
  return { windows: [...merged.values()], ...(plan ? { plan } : {}), ...(reached ? { limitReached: true } : {}) }
}

/** Where a hosted Codex puts the same snapshot in the `_meta` of a session update (`rateLimits` / `rate_limits`, at the top or under `codex`): the one place a plain `usage_update` could carry it. */
export function codexRateLimitsOfMeta(meta: unknown, now = Date.now()): { windows: UsageWindow[]; plan?: string; limitReached?: boolean } | undefined {
  const m = meta as Record<string, unknown> | null
  if (!m || typeof m !== 'object') return undefined
  const inner = m.codex && typeof m.codex === 'object' ? (m.codex as Record<string, unknown>) : undefined
  return parseCodexRateLimits(m, now) ?? parseCodexRateLimits(inner, now)
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// Claude plan
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

const UNIFIED: Array<{ abbrev: string; id: string; label: UsageLabel }> = [
  { abbrev: '5h', id: 'five_hour', label: { kind: 'hours', n: 5 } },
  { abbrev: '7d', id: 'seven_day', label: { kind: 'weekly' } },
]

/** Response headers of api.anthropic.com/v1/messages for a Claude plan sign-in: `anthropic-ratelimit-unified-5h-utilization` (0..1), `-5h-reset` (epoch s), `-5h-status`, the same for `7d`. */
export function parseClaudeUnifiedHeaders(h: HeadersLike | undefined, now = Date.now()): UsageWindow[] {
  const out: UsageWindow[] = []
  for (const u of UNIFIED) {
    const used = num(header(h, `anthropic-ratelimit-unified-${u.abbrev}-utilization`))
    if (used === undefined) continue
    const resetsAt = epochMs(num(header(h, `anthropic-ratelimit-unified-${u.abbrev}-reset`)))
    out.push(win({ id: u.id, label: u.label, usedFraction: utilization(used), ...(resetsAt ? { resetsAt } : {}), source: 'headers', updatedAt: now }))
  }
  return out
}

/** GET api.anthropic.com/api/oauth/usage (Claude Code's /usage): `{five_hour:{utilization 0..100, resets_at ISO}, seven_day, seven_day_opus, seven_day_sonnet, extra_usage:{is_enabled, monthly_limit, used_credits, utilization}}`. */
export function parseClaudeOauthUsage(json: unknown, now = Date.now()): UsageWindow[] {
  const p = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>
  const out: UsageWindow[] = []
  const slots: Array<{ key: string; id: string; label: UsageLabel }> = [
    { key: 'five_hour', id: 'five_hour', label: { kind: 'hours', n: 5 } },
    { key: 'seven_day', id: 'seven_day', label: { kind: 'weekly' } },
    { key: 'seven_day_opus', id: 'seven_day_opus', label: { kind: 'weekly', name: 'Opus' } },
    { key: 'seven_day_sonnet', id: 'seven_day_sonnet', label: { kind: 'weekly', name: 'Sonnet' } },
  ]
  for (const s of slots) {
    const w = p[s.key] as { utilization?: unknown; resets_at?: unknown } | null | undefined
    if (!w || typeof w !== 'object') continue
    const used = num(w.utilization)
    if (used === undefined) continue
    const at = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN
    out.push(win({ id: s.id, label: s.label, usedFraction: clamp01(used / 100), ...(Number.isFinite(at) ? { resetsAt: at } : {}), source: 'endpoint', updatedAt: now }))
  }
  const extra = p.extra_usage as { is_enabled?: unknown; monthly_limit?: unknown; used_credits?: unknown; utilization?: unknown } | null | undefined
  if (extra && typeof extra === 'object' && extra.is_enabled === true) {
    const util = num(extra.utilization)
    if (util !== undefined) out.push(win({ id: 'extra_usage', label: { kind: 'monthly', name: 'Extra usage' }, usedFraction: clamp01(util / 100), source: 'endpoint', updatedAt: now }))
  }
  return out
}

/** claude-agent-acp `usage_update._meta["_claude/rateLimit"]` (the Agent SDK's SDKRateLimitInfo): `{status, resetsAt (epoch s), rateLimitType, utilization (0..1), ...}`. */
export function parseClaudeAcpRateLimit(info: unknown, now = Date.now()): { windows: UsageWindow[]; limitReached?: boolean } | undefined {
  const i = info as { status?: unknown; resetsAt?: unknown; rateLimitType?: unknown; utilization?: unknown } | null
  if (!i || typeof i !== 'object' || typeof i.rateLimitType !== 'string') return undefined
  const map: Record<string, { id: string; label: UsageLabel; scope?: 'quota' }> = {
    five_hour: { id: 'five_hour', label: { kind: 'hours', n: 5 } },
    seven_day: { id: 'seven_day', label: { kind: 'weekly' } },
    seven_day_opus: { id: 'seven_day_opus', label: { kind: 'weekly', name: 'Opus' } },
    seven_day_sonnet: { id: 'seven_day_sonnet', label: { kind: 'weekly', name: 'Sonnet' } },
    seven_day_overage_included: { id: 'seven_day', label: { kind: 'weekly' } },
    overage: { id: 'overage', label: { kind: 'monthly', name: 'Extra usage' } },
  }
  const m = map[i.rateLimitType]
  if (!m) return undefined
  const rejected = i.status === 'rejected'
  const util = num(i.utilization)
  const fraction = rejected ? 1 : util !== undefined ? utilization(util) : undefined
  if (fraction === undefined) return undefined
  const resetsAt = epochMs(num(i.resetsAt))
  return { windows: [win({ id: m.id, label: m.label, usedFraction: fraction, ...(resetsAt ? { resetsAt } : {}), source: 'agent', updatedAt: now })], ...(rejected ? { limitReached: true } : {}) }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// API keys: per-minute rate limits
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

/** OpenAI's duration words: "1s", "6m0s", "20ms", "1m30.5s", "2h3m" -> seconds. */
export function parseGoDuration(text: string | undefined): number | undefined {
  if (!text) return undefined
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g
  let total = 0
  let matched = false
  let m: RegExpExecArray | null
  while ((m = re.exec(text.trim()))) {
    matched = true
    const v = Number(m[1])
    total += m[2] === 'h' ? v * 3600 : m[2] === 'm' ? v * 60 : m[2] === 's' ? v : v / 1000
  }
  return matched ? total : undefined
}

function rateWindow(id: 'requests' | 'tokens', limit: number | undefined, remaining: number | undefined, resetsAt: number | undefined, now: number, name?: string): UsageWindow | undefined {
  if (!limit || limit <= 0 || remaining === undefined) return undefined
  const used = Math.max(0, limit - remaining)
  return win({ id: name ? `${id}.${name}` : id, label: { kind: id, ...(name ? { name } : {}) }, scope: 'rate', unit: id, used, limit, usedFraction: clamp01(used / limit), ...(resetsAt ? { resetsAt } : {}), source: 'headers', updatedAt: now })
}

/** OpenAI (and Azure OpenAI) response headers: `x-ratelimit-limit-requests|tokens`, `x-ratelimit-remaining-requests|tokens`, `x-ratelimit-reset-requests|tokens` ("6m0s"). */
export function parseOpenAiHeaders(h: HeadersLike | undefined, now = Date.now()): UsageWindow[] {
  const out: UsageWindow[] = []
  for (const kind of ['requests', 'tokens'] as const) {
    const reset = parseGoDuration(header(h, `x-ratelimit-reset-${kind}`))
    const w = rateWindow(kind, num(header(h, `x-ratelimit-limit-${kind}`)), num(header(h, `x-ratelimit-remaining-${kind}`)), reset !== undefined ? now + Math.round(reset * 1000) : undefined, now)
    if (w) out.push(w)
  }
  return out
}

/** Anthropic API response headers: `anthropic-ratelimit-requests|tokens|input-tokens|output-tokens-limit|remaining|reset` (reset is RFC 3339). */
export function parseAnthropicApiHeaders(h: HeadersLike | undefined, now = Date.now()): UsageWindow[] {
  const out: UsageWindow[] = []
  const slots: Array<{ prefix: string; id: 'requests' | 'tokens'; name?: string }> = [
    { prefix: 'requests', id: 'requests' },
    { prefix: 'tokens', id: 'tokens' },
  ]
  if (header(h, 'anthropic-ratelimit-tokens-limit') === undefined) slots.push({ prefix: 'input-tokens', id: 'tokens', name: 'input' }, { prefix: 'output-tokens', id: 'tokens', name: 'output' })
  for (const s of slots) {
    const at = Date.parse(header(h, `anthropic-ratelimit-${s.prefix}-reset`) ?? '')
    const w = rateWindow(s.id, num(header(h, `anthropic-ratelimit-${s.prefix}-limit`)), num(header(h, `anthropic-ratelimit-${s.prefix}-remaining`)), Number.isFinite(at) ? at : undefined, now, s.name)
    if (w) out.push(w)
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

/** GET openrouter.ai/api/v1/key -> `data{label, limit, limit_remaining, limit_reset, usage, usage_daily, usage_weekly, usage_monthly, is_free_tier}` (USD); GET /api/v1/credits -> `data{total_credits, total_usage}`. */
export function parseOpenRouter(key: unknown, credits: unknown, now = Date.now()): UsageWindow[] {
  const out: UsageWindow[] = []
  const k = ((key as { data?: Record<string, unknown> } | null)?.data ?? {}) as Record<string, unknown>
  const limit = num(k.limit)
  const remaining = num(k.limit_remaining)
  if (limit && limit > 0 && remaining !== undefined) {
    const used = Math.max(0, limit - remaining)
    const reset = typeof k.limit_reset === 'string' ? k.limit_reset : undefined
    out.push(win({ id: 'key_limit', label: { kind: reset === 'daily' ? 'daily' : reset === 'weekly' ? 'weekly' : reset === 'monthly' ? 'monthly' : 'budget' }, unit: 'usd', used, limit, usedFraction: clamp01(used / limit), source: 'endpoint', updatedAt: now }))
  }
  const c = ((credits as { data?: Record<string, unknown> } | null)?.data ?? {}) as Record<string, unknown>
  const total = num(c.total_credits)
  const spent = num(c.total_usage)
  if (total && total > 0 && spent !== undefined) {
    out.push(win({ id: 'credits', label: { kind: 'credits' }, unit: 'usd', used: Math.min(spent, total), limit: total, usedFraction: clamp01(spent / total), source: 'endpoint', updatedAt: now }))
  }
  return out
}

/** POST cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota -> `{buckets:[{modelId, tokenType, remainingFraction, remainingAmount, resetTime (ISO)}]}` (gemini-cli /stats). */
export function parseGeminiQuota(json: unknown, now = Date.now()): UsageWindow[] {
  const buckets = (json as { buckets?: unknown } | null)?.buckets
  if (!Array.isArray(buckets)) return []
  const out: UsageWindow[] = []
  for (const b of buckets as Array<Record<string, unknown>>) {
    if (!b || typeof b !== 'object') continue // REVIEW: one bad entry never costs the rest of the answer
    const remaining = num(b.remainingFraction)
    const name = cleanName(b.modelId)
    if (remaining === undefined || !name) continue
    const at = typeof b.resetTime === 'string' ? Date.parse(b.resetTime) : NaN
    out.push(win({ id: `bucket.${name}${typeof b.tokenType === 'string' ? '.' + String(b.tokenType).toLowerCase().slice(0, 12) : ''}`, label: { kind: 'named', name }, usedFraction: clamp01(1 - remaining), show: 'left', ...(Number.isFinite(at) ? { resetsAt: at } : {}), source: 'endpoint', updatedAt: now }))
  }
  // the busiest few: a long list of every model helps nobody
  return out.sort((a, b) => (b.usedFraction ?? 0) - (a.usedFraction ?? 0)).slice(0, 4)
}
