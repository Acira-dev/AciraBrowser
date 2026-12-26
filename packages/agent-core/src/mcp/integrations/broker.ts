// SPDX-License-Identifier: AGPL-3.0-only
// The client of Acira Cloud's `connect-broker` Edge Function (services/acira-cloud/supabase/functions/connect-broker).
// It is how "managed" connector platforms work WITHOUT a vendor secret in the app: the function holds the founder's Pipedream / Klavis
// credentials, learns who is calling from the person's Acira session, and (for Pipedream) proxies the MCP traffic itself, pinning the vendor
// user id to that session so one person can never act as another.
//
// This module only knows how to call it: every request carries the CURRENT session token (read per request, so a refresh is picked up) and
// goes to the configured `functionsUrl` only. Without a configured / signed-in cloud the broker reports `available:false` and the panel says
// "sign in to Acira, or paste your own key".

import { IntegrationError, httpJson, type FetchFn, type HttpJsonResult } from './util'

export interface BrokerSessionLike {
  getAccessToken(opts?: { forceRefresh?: boolean }): Promise<string>
}

export interface BrokerDeps {
  /** `https://<project>.supabase.co/functions/v1` (public). Absent: no managed platforms. */
  functionsUrl?: string
  session?: BrokerSessionLike | null
  /** True while a person is signed in to Acira (does not read the token). */
  signedIn?: () => boolean
  fetch?: FetchFn
  now?: () => number
}

/** The service's per-person DAILY allowance for managed connectors was used up (HTTP 429 `broker_daily_limit`). */
export interface DailyLimit {
  plan: 'free' | 'pro' | 'team'
  /** Calls per day the plan allows. */
  limit: number
  /** Seconds until the allowance resets. */
  retryAfterSec: number
}

export interface BrokerPort {
  /** Acira Cloud is configured in this build. */
  readonly configured: boolean
  signedIn(): boolean
  /**
   * While the daily allowance is used up: the limit with the seconds LEFT now, else undefined. Nothing is sent to the service until then (no automatic retry
   * before `retryAfterSec`): `call()` answers the same limit from memory.
   */
  limited(): DailyLimit | undefined
  /** Remember a limit seen elsewhere (the MCP proxy answered 429 `broker_daily_limit` to a connector call). */
  noteLimit(l: DailyLimit): void
  call(path: string, o?: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number }): Promise<HttpJsonResult>
  /** The public `/status` answer (which platforms the service has credentials for). No session needed, none sent. */
  status(): Promise<HttpJsonResult>
  /** The proxy address for an MCP connector served by the broker. */
  mcpUrl(platform: 'pipedream', app: string): string
  /** `Bearer <session token>`: sent on every MCP request to the proxy (fresh each time). */
  authHeader(): Promise<string | undefined>
}

export function createBroker(deps: BrokerDeps): BrokerPort {
  const root = deps.functionsUrl ? deps.functionsUrl.replace(/\/+$/, '') : undefined
  const base = root ? `${root}/connect-broker` : undefined
  const signedIn = (): boolean => (deps.signedIn ? deps.signedIn() : !!deps.session)
  const token = async (force = false): Promise<string> => {
    if (!deps.session) throw new IntegrationError('not_signed_in', 'Sign in to Acira to use this.')
    try {
      return await deps.session.getAccessToken(force ? { forceRefresh: true } : undefined)
    } catch {
      throw new IntegrationError('not_signed_in', 'Sign in to Acira to use this.')
    }
  }
  const now = deps.now ?? Date.now
  let blocked: { until: number; plan: DailyLimit['plan']; limit: number } | undefined
  const limited = (): DailyLimit | undefined => {
    if (!blocked) return undefined
    const left = Math.ceil((blocked.until - now()) / 1000)
    if (left <= 0) {
      blocked = undefined
      return undefined
    }
    return { plan: blocked.plan, limit: blocked.limit, retryAfterSec: left }
  }
  const noteLimit = (l: DailyLimit): void => {
    blocked = { until: now() + Math.max(1, l.retryAfterSec) * 1000, plan: l.plan, limit: l.limit }
  }
  return {
    configured: !!base,
    signedIn,
    limited,
    noteLimit,
    async call(path, o = {}) {
      if (!base) throw new IntegrationError('cloud_unavailable', 'Acira Cloud is not set up in this build.')
      if (!/^\/[A-Za-z0-9_\-./?=&%]*$/.test(path)) throw new IntegrationError('invalid', 'Bad request.')
      // No automatic retry before the service said it resets: answered from memory, nothing is sent (and so nothing more is counted against the person).
      const wait = limited()
      if (wait) throw dailyLimitError(wait)
      const send = async (t: string): Promise<HttpJsonResult> =>
        httpJson(`${base}${path}`, {
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
          method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
          headers: { authorization: `Bearer ${t}` },
          ...(o.body !== undefined ? { body: o.body } : {}),
          ...(o.signal ? { signal: o.signal } : {}),
          ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
        })
      let res = await send(await token())
      if (res.status === 401) res = await send(await token(true))
      const hit = res.status === 429 ? parseDailyLimit(res.json) : undefined
      if (hit) noteLimit(hit)
      return res
    },
    async status() {
      if (!base) throw new IntegrationError('cloud_unavailable', 'Acira Cloud is not set up in this build.')
      return httpJson(`${base}/status`, { ...(deps.fetch ? { fetch: deps.fetch } : {}), timeoutMs: 10_000 })
    },
    mcpUrl(platform, app) {
      if (!base) throw new IntegrationError('cloud_unavailable', 'Acira Cloud is not set up in this build.')
      if (!/^[a-z0-9][a-z0-9_-]{0,127}$/.test(app)) throw new IntegrationError('invalid', 'Bad app name.')
      return `${base}/${platform}/mcp/${app}`
    },
    async authHeader() {
      try {
        return `Bearer ${await token()}`
      } catch {
        return undefined
      }
    },
  }
}

/** `{error:{code:'broker_daily_limit', plan, limit, retryAfterSec}}` as the function sends it, or undefined when it is anything else (or malformed). */
export function parseDailyLimit(json: unknown): DailyLimit | undefined {
  const e = (json as { error?: Record<string, unknown> } | undefined)?.error
  if (!e || e.code !== 'broker_daily_limit') return undefined
  const plan = e.plan === 'pro' || e.plan === 'team' ? e.plan : 'free'
  const limit = Number(e.limit)
  const retry = Number(e.retryAfterSec)
  return { plan, limit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0, retryAfterSec: Number.isFinite(retry) && retry > 0 ? Math.min(Math.ceil(retry), 86_400) : 3600 }
}

/** "1 h", "3 h", "40 min", "under a minute": plain words for how long until the allowance resets. */
export function waitText(sec: number): string {
  if (sec < 60) return 'under a minute'
  const min = Math.round(sec / 60)
  if (min < 60) return `${min} min`
  return `${Math.max(1, Math.round(sec / 3600))} h`
}

/** The sentence the panel shows: plain, with the numbers. */
export function dailyLimitMessage(l: DailyLimit): string {
  const plan = l.plan === 'free' ? 'Free' : l.plan === 'team' ? 'Team' : 'Pro'
  return `Daily limit for connected apps reached${l.limit ? ` (${l.limit.toLocaleString('en-US')} calls on ${plan})` : ` on ${plan}`}. Resets in ${waitText(l.retryAfterSec)}.`
}

/** The error for a used-up daily allowance, with the plain fields the panel uses (Upgrade only on Free; the retry time to stop polling). */
export function dailyLimitError(l: DailyLimit): IntegrationError {
  return new IntegrationError('broker_daily_limit', dailyLimitMessage(l), { plan: l.plan, dailyLimit: l.limit, retryAfterSec: l.retryAfterSec, ...(l.plan === 'free' ? { upgrade: true } : {}) })
}

/** What the function answers on failure: `{error:{code,message}}` (OpenAI-compatible envelope used by the other functions). */
export function brokerError(res: HttpJsonResult, fallback = 'The Acira service could not do that right now.'): IntegrationError {
  const daily = res.status === 429 ? parseDailyLimit(res.json) : undefined
  if (daily) return dailyLimitError(daily)
  const e = (res.json as { error?: { code?: unknown; message?: unknown } } | undefined)?.error
  const code = typeof e?.code === 'string' ? e.code.slice(0, 60) : res.status === 401 ? 'not_signed_in' : res.status === 429 ? 'rate_limited' : 'broker_error'
  // Our own function's sentence is safe to show; a vendor's words never pass through it (the function maps them to fixed codes).
  const message = typeof e?.message === 'string' && e.message.length < 300 ? e.message : fallback
  return new IntegrationError(code, message)
}
