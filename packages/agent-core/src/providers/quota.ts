// SPDX-License-Identifier: AGPL-3.0-only
// Q-REL: a hosted provider whose DAILY quota or CREDIT is used up answered 429 / 402 / 400 like a passing rate limit. The SDK retried, the
// runtime resumed three times with backoff, and the chat ended "Acira hit a problem it could not get past". A used-up quota is not cured by
// waiting seconds: it resets in hours (or needs billing). This module tells the two apart from the provider's own error body:
//   Google Gemini   429 RESOURCE_EXHAUSTED, QuotaFailure quotaId ...PerDay... (+ RetryInfo retryDelay "63634s")      -> daily
//                   the same with ...PerMinute...  (retryDelay "17s")                                                    -> transient (backoff uses it)
//   OpenAI          429 insufficient_quota "You exceeded your current quota, please check your plan and billing details"  -> credit
//   Anthropic       400 "Your credit balance is too low ..."                                                             -> credit
//                   400 "You have reached your specified API usage limits. You will regain access on <date> at <time> UTC." -> limit (+ reset)
//   OpenRouter      402 "Insufficient credits" / "requires more credits"                                                 -> credit
//                   429 "Rate limit exceeded: free-models-per-day" (+ X-RateLimit-Reset, ms)                              -> daily
// quotaGuardFetch reads such an error response before the SDK sees it and throws ProviderQuotaError, so neither the SDK nor the runtime
// retries (not an APICallError; retryable false). chat-error.ts turns it into a plain sentence that names the provider, the limit and the
// reset time; the run ends at once with Retry ("try again later") and Change model (the provider/model settings). A configured fallback
// model still takes over (the code stays `rate_limited`, which fallback.ts switches on). Transient 429 / 503 keep the AC-16 backoff.

export type QuotaKind = 'daily' | 'credit' | 'limit'

export interface QuotaVerdict {
  /** undefined = a passing rate limit (retry with backoff). */
  quota?: QuotaKind
  /** Seconds until the limit resets / the provider asks to retry, when the error says. */
  retryAfterSeconds?: number
}

const PROVIDER_LABELS: Record<string, string> = {
  google: 'Google Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  acira: 'Acira AI',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
}

export function providerLabel(kind: string | undefined, label?: string): string {
  const own = label?.trim()
  return (kind && PROVIDER_LABELS[kind]) || (own ? own.slice(0, 40) : 'The model provider')
}

function header(headers: Headers | Record<string, string | undefined> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name) ?? undefined
  const rec = headers as Record<string, string | undefined>
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? rec[key] : undefined
}

/** "63634s" / "17.7s" (Google RetryInfo) -> seconds. */
function durationSeconds(text: string | undefined): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)s\s*$/.exec(text ?? '')
  return m ? Math.ceil(Number(m[1])) : undefined
}

/** A reset given as an epoch (ms or s) or a delay (s): seconds from now, or undefined. */
function resetSeconds(raw: string | undefined, now: number): number | undefined {
  if (!raw) return undefined
  const v = Number(raw)
  if (!Number.isFinite(v) || v <= 0) return undefined
  if (v > 1e12) return Math.max(0, Math.ceil((v - now) / 1000)) // epoch ms (OpenRouter X-RateLimit-Reset)
  if (v > 1e9) return Math.max(0, Math.ceil(v - now / 1000)) // epoch s
  return Math.ceil(v) // a delay in seconds (Retry-After)
}

/**
 * Classifies a provider error response. `body` is the raw response text (JSON or not). Never throws.
 * Returns undefined when the response is not a limit at all (not 400/402/403/429, or nothing quota-like in it).
 */
export function classifyLimit(status: number | undefined, body: string | undefined, headers?: Headers | Record<string, string | undefined>, now = Date.now()): QuotaVerdict | undefined {
  try {
    if (status !== 400 && status !== 402 && status !== 403 && status !== 429) return undefined
    const text = String(body ?? '')
    // Acira's included-AI proxy speaks for itself (plan, top-ups, reset): its codes are handled by run-manager isPlanLimit, never here
    if (/credits_exhausted|plan_required|free_tier_busy|included_ai_busy/.test(text)) return undefined
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      json = undefined
    }
    const err = ((json as { error?: unknown } | undefined)?.error ?? json) as Record<string, unknown> | undefined
    const details = Array.isArray(err?.details) ? (err!.details as Array<Record<string, unknown>>) : []
    const lower = text.toLowerCase()
    const headerRetry = resetSeconds(header(headers, 'retry-after'), now)
    const metaHeaders = ((err?.metadata as { headers?: Record<string, string> } | undefined)?.headers ?? {}) as Record<string, string>
    const orReset = resetSeconds(header(headers, 'x-ratelimit-reset') ?? metaHeaders['X-RateLimit-Reset'] ?? metaHeaders['x-ratelimit-reset'], now)

    // Google: QuotaFailure + RetryInfo say exactly which quota and when
    const retryInfo = details.find((d) => String(d['@type'] ?? '').endsWith('google.rpc.RetryInfo'))
    const googleDelay = durationSeconds(retryInfo?.retryDelay as string | undefined)
    const quotaIds = details
      .filter((d) => String(d['@type'] ?? '').endsWith('google.rpc.QuotaFailure'))
      .flatMap((d) => (Array.isArray(d.violations) ? (d.violations as Array<{ quotaId?: string }>) : []))
      .map((v) => String(v.quotaId ?? ''))
    if (err?.status === 'RESOURCE_EXHAUSTED' || quotaIds.length > 0) {
      const retryAfterSeconds = googleDelay ?? headerRetry
      if (quotaIds.some((q) => /PerDay/i.test(q))) return { quota: 'daily', ...(retryAfterSeconds ? { retryAfterSeconds } : {}) }
      if (quotaIds.some((q) => /PerMinute|PerSecond/i.test(q))) return { ...(retryAfterSeconds ? { retryAfterSeconds } : {}) }
      // no quota id: an hour or more to wait is not a passing limit
      if (retryAfterSeconds !== undefined && retryAfterSeconds >= 3600) return { quota: 'daily', retryAfterSeconds }
      return { ...(retryAfterSeconds ? { retryAfterSeconds } : {}) }
    }

    // OpenRouter's free-model daily cap (and its per-minute cousin, which is transient)
    if (status === 429 && /free-models-per-day|per[- ]day|daily (?:limit|quota)|requests per day/.test(lower)) return { quota: 'daily', ...((orReset ?? headerRetry) ? { retryAfterSeconds: orReset ?? headerRetry } : {}) }

    // Anthropic spend limit with a date: "You will regain access on 2026-12-01 at 00:00 UTC."
    const regain = /regain access on (\d{4}-\d{2}-\d{2}) at (\d{2}:\d{2}) utc/i.exec(text)
    if (/reached your specified api usage limits?/.test(lower)) {
      const at = regain ? Date.parse(`${regain[1]}T${regain[2]}:00Z`) : NaN
      return { quota: 'limit', ...(Number.isFinite(at) && at > now ? { retryAfterSeconds: Math.ceil((at - now) / 1000) } : {}) }
    }

    // Credit / billing: OpenAI insufficient_quota, Anthropic credit balance, OpenRouter 402
    const code = String(err?.code ?? err?.type ?? '').toLowerCase()
    if (
      code === 'insufficient_quota' ||
      status === 402 ||
      (status !== 403 && /insufficient[_ ]quota|exceeded your current quota|credit balance is too low|insufficient (?:credits|funds|balance)|requires more credits|out of credits?|purchase credits|billing (?:details|hard limit)|payment required/.test(lower))
    ) {
      return { quota: 'credit', ...(headerRetry ? { retryAfterSeconds: headerRetry } : {}) }
    }
    return undefined
  } catch {
    return undefined
  }
}

function aboutDuration(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`
  const min = Math.round(seconds / 60)
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  if (h < 48) return m ? `${h} h ${m} min` : `${h} h`
  return `${Math.round(h / 24)} days`
}

export class ProviderQuotaError extends Error {
  readonly quota: QuotaKind
  readonly provider: string
  readonly model: string
  readonly statusCode: number
  readonly retryAfterSeconds?: number
  /** The provider's own (unredacted) body; chat-error.ts redacts it into `details`. */
  readonly responseBody: string

  constructor(o: { quota: QuotaKind; provider: string; model?: string; statusCode: number; retryAfterSeconds?: number; responseBody?: string }) {
    const model = (o.model ?? '').replace(/[^\w.:/@-]/g, '').slice(0, 48)
    const forModel = model ? ` for ${model}` : ''
    const when = o.retryAfterSeconds ? ` It resets in about ${aboutDuration(o.retryAfterSeconds)}.` : ''
    const head =
      o.quota === 'daily'
        ? `${o.provider}: the daily limit${forModel} is used up.${when}`
        : o.quota === 'limit'
          ? `${o.provider}: your usage limit${forModel} is reached.${when}`
          : `${o.provider}: your account is out of credit or quota${forModel}.`
    const what = o.quota === 'credit' ? ' Add credit in your provider account, or switch to another model.' : ' Switch to another model, or try again later.'
    super(head + what)
    this.name = 'ProviderQuotaError'
    this.quota = o.quota
    this.provider = o.provider
    this.model = model
    this.statusCode = o.statusCode
    if (o.retryAfterSeconds) this.retryAfterSeconds = o.retryAfterSeconds
    this.responseBody = (o.responseBody ?? '').slice(0, 20_000)
  }
}

/** The quota error anywhere in an SDK wrapper chain (APICallError.cause, RetryError.lastError / errors, ...). */
export function findProviderQuota(error: unknown, depth = 0): ProviderQuotaError | undefined {
  if (!error || typeof error !== 'object' || depth > 5) return undefined
  if (error instanceof ProviderQuotaError || (error as { name?: unknown }).name === 'ProviderQuotaError') return error as ProviderQuotaError
  const e = error as { cause?: unknown; lastError?: unknown; errors?: unknown }
  return findProviderQuota(e.cause, depth + 1) ?? findProviderQuota(e.lastError, depth + 1) ?? (Array.isArray(e.errors) ? findProviderQuota(e.errors[e.errors.length - 1], depth + 1) : undefined)
}

/**
 * Wraps a provider fetch: a 400 / 402 / 403 / 429 whose body says the daily quota or the credit is used up becomes ProviderQuotaError
 * (thrown, so the SDK does not retry it). Anything else, including a passing 429, is returned untouched (the body is read from a clone).
 */
export function quotaGuardFetch(base: typeof fetch, who: { kind?: string; label?: string; model?: string }, now: () => number = Date.now): typeof fetch {
  const guarded = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const res = await base(input, init)
    if (res.status !== 400 && res.status !== 402 && res.status !== 403 && res.status !== 429) return res
    let body = ''
    try {
      body = (await res.clone().text()).slice(0, 64_000)
    } catch {
      return res
    }
    const verdict = classifyLimit(res.status, body, res.headers, now())
    if (!verdict?.quota) return res
    throw new ProviderQuotaError({ quota: verdict.quota, provider: providerLabel(who.kind, who.label), model: who.model, statusCode: res.status, retryAfterSeconds: verdict.retryAfterSeconds, responseBody: body })
  }
  return guarded as typeof fetch
}
