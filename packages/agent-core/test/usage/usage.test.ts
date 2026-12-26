// USAGE: every parser against samples shaped exactly like the primary sources (names from the Codex CLI source, Claude Code's headers, the Anthropic / OpenAI docs,
// gemini-cli, OpenRouter's docs), and the service (throttle, stale, account change, sign-out clears).
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  labelForMinutes,
  parseAnthropicApiHeaders,
  parseClaudeAcpRateLimit,
  parseClaudeOauthUsage,
  parseClaudeUnifiedHeaders,
  parseCodexEvent,
  parseCodexHeaders,
  parseCodexRateLimits,
  parseGeminiQuota,
  parseGoDuration,
  parseOpenAiHeaders,
  parseOpenRouter,
  parseWhamUsage,
} from '../../src/usage/parsers'
import { accountTag, createUsageService, getUsageSink, isCodexRateLimitsMethod, noteAgentCodexRateLimits, noteAgentRateLimit, noteHeaders, setUsageSink } from '../../src/usage/service'
import { createRefresherFor } from '../../src/usage/refreshers'
import { mayReportUsage } from '../../src/usage/may-report'

const NOW = Date.UTC(2026, 10, 23, 12, 0, 0)

describe('Codex (ChatGPT plan) parsers', () => {
  it('reads the x-codex headers (primary 5 h, secondary weekly, credits, plan)', () => {
    const h = new Headers({
      'x-codex-primary-used-percent': '12.5',
      'x-codex-primary-window-minutes': '300',
      'x-codex-primary-reset-at': '1795000000',
      'x-codex-secondary-used-percent': '41',
      'x-codex-secondary-window-minutes': '10080',
      'x-codex-secondary-reset-at': '1795500000',
      'x-codex-credits-has-credits': 'true',
      'x-codex-credits-unlimited': 'false',
      'x-codex-credits-balance': '12.5',
      'x-codex-plan-type': 'plus',
    })
    const r = parseCodexHeaders(h, NOW)
    expect(r.plan).toBe('plus')
    const [p, s, c] = r.windows
    expect(p).toMatchObject({ id: 'primary', label: { kind: 'hours', n: 5 }, usedFraction: 0.125, resetsAt: 1795000000000, source: 'headers', scope: 'quota' })
    expect(s).toMatchObject({ id: 'secondary', label: { kind: 'weekly' }, usedFraction: 0.41 })
    expect(c).toMatchObject({ id: 'credits', unit: 'credits', remaining: 12.5 })
    expect(c!.usedFraction).toBeUndefined()
  })
  it('reads other limit families and ignores a 0 % window with no length and no reset', () => {
    const h = { 'x-codex-bengalfox-primary-used-percent': '70', 'x-codex-bengalfox-primary-window-minutes': '300', 'x-codex-bengalfox-limit-name': 'GPT-5.3-Codex-Spark', 'x-codex-primary-used-percent': '0' }
    const r = parseCodexHeaders(h, NOW)
    expect(r.windows).toHaveLength(1)
    expect(r.windows[0]).toMatchObject({ id: 'codex-bengalfox.primary', usedFraction: 0.7, label: { kind: 'hours', n: 5, name: 'GPT-5.3-Codex-Spark' } })
  })
  it('no codex headers: no windows (never a guess)', () => {
    expect(parseCodexHeaders(new Headers({ 'content-type': 'text/event-stream' }), NOW).windows).toEqual([])
  })
  it('reads the codex.rate_limits stream event', () => {
    const r = parseCodexEvent({ type: 'codex.rate_limits', plan_type: 'pro', rate_limits: { primary: { used_percent: 33, window_minutes: 300, reset_at: 1795000000 }, secondary: { used_percent: 8, window_minutes: 10080, reset_at: 1795500000 } }, credits: { has_credits: true, unlimited: false, balance: '3' } }, NOW)
    expect(r?.plan).toBe('pro')
    expect(r?.windows.map((w) => [w.id, w.usedFraction, w.source])).toEqual([['primary', 0.33, 'stream'], ['secondary', 0.08, 'stream'], ['credits', undefined, 'stream']])
    expect(parseCodexEvent({ type: 'response.completed' }, NOW)).toBeUndefined()
  })
  it('reads GET wham/usage (percent, window seconds, reset_at, limit_reached, additional limits)', () => {
    const r = parseWhamUsage({ plan_type: 'plus', rate_limit: { allowed: false, limit_reached: true, primary_window: { used_percent: 100, limit_window_seconds: 18000, reset_after_seconds: 600, reset_at: 1795000000 }, secondary_window: { used_percent: 55, limit_window_seconds: 604800, reset_after_seconds: 90000, reset_at: 1795500000 } }, credits: { has_credits: false, unlimited: false, balance: '0' }, additional_rate_limits: [{ limit_name: 'GPT-5.3-Codex-Spark', metered_feature: 'codex_bengalfox', rate_limit: { allowed: true, limit_reached: false, primary_window: { used_percent: 4, limit_window_seconds: 18000, reset_after_seconds: 1, reset_at: 1795000100 } } }] }, NOW)
    expect(r.limitReached).toBe(true)
    expect(r.plan).toBe('plus')
    expect(r.windows.map((w) => [w.id, w.usedFraction])).toEqual([['primary', 1], ['secondary', 0.55], ['gpt-5.3-codex-spark.primary', 0.04]])
    expect(r.windows[0]).toMatchObject({ label: { kind: 'hours', n: 5 }, resetsAt: 1795000000000, source: 'endpoint' })
  })
  it('labels common window lengths', () => {
    expect(labelForMinutes(300)).toEqual({ kind: 'hours', n: 5 })
    expect(labelForMinutes(10080)).toEqual({ kind: 'weekly' })
    expect(labelForMinutes(1440)).toEqual({ kind: 'daily' })
    expect(labelForMinutes(4320)).toEqual({ kind: 'days', n: 3 })
    expect(labelForMinutes(undefined)).toEqual({ kind: 'window' })
  })
})

describe('Claude plan parsers', () => {
  it('reads the unified headers (utilization fraction, reset epoch seconds)', () => {
    const w = parseClaudeUnifiedHeaders(new Headers({ 'anthropic-ratelimit-unified-5h-reset': '1765944000', 'anthropic-ratelimit-unified-5h-status': 'allowed', 'anthropic-ratelimit-unified-5h-utilization': '0.042598363636363636', 'anthropic-ratelimit-unified-7d-reset': '1766030400', 'anthropic-ratelimit-unified-7d-utilization': '0.3068459187383675', 'anthropic-ratelimit-unified-fallback-percentage': '0.5' }), NOW)
    expect(w.map((x) => [x.id, x.usedFraction, x.resetsAt])).toEqual([['five_hour', 0.042598363636363636, 1765944000000], ['seven_day', 0.3068459187383675, 1766030400000]])
  })
  it('reads GET /api/oauth/usage (percent 0..100, ISO reset, per-model weekly, null windows skipped)', () => {
    const w = parseClaudeOauthUsage({ five_hour: { utilization: 62, resets_at: '2026-11-23T14:40:00.000Z' }, seven_day: { utilization: 17.5, resets_at: '2026-11-27T00:00:00Z' }, seven_day_opus: null, seven_day_sonnet: { utilization: 3, resets_at: null }, extra_usage: { is_enabled: false } }, NOW)
    expect(w.map((x) => [x.id, x.usedFraction])).toEqual([['five_hour', 0.62], ['seven_day', 0.175], ['seven_day_sonnet', 0.03]])
    expect(w[0]!.resetsAt).toBe(Date.UTC(2026, 10, 23, 14, 40))
    expect(w[2]!.label).toEqual({ kind: 'weekly', name: 'Sonnet' })
  })
  it('reads the hosted Claude Code rate-limit event', () => {
    const r = parseClaudeAcpRateLimit({ status: 'allowed_warning', resetsAt: 1795000000, rateLimitType: 'five_hour', utilization: 0.83 }, NOW)
    expect(r?.windows[0]).toMatchObject({ id: 'five_hour', usedFraction: 0.83, resetsAt: 1795000000000, source: 'agent' })
    expect(parseClaudeAcpRateLimit({ status: 'rejected', resetsAt: 1795000000, rateLimitType: 'seven_day' }, NOW)).toMatchObject({ limitReached: true, windows: [{ usedFraction: 1 }] })
    expect(parseClaudeAcpRateLimit({ status: 'allowed' }, NOW)).toBeUndefined()
    expect(parseClaudeAcpRateLimit({ status: 'allowed', rateLimitType: 'five_hour' }, NOW)).toBeUndefined() // no utilization: nothing shown
  })
  // LIMUI1: a RECORDED `account/rateLimits/updated` notification of the Codex app-server (the field names of codex-rs/app-server-protocol v2/account.rs: RateLimitSnapshot, RateLimitWindow, CreditsSnapshot)
  const RECORDED = {
    method: 'account/rateLimits/updated',
    params: { rateLimits: { limitId: 'codex', limitName: null, primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1795000000 }, secondary: { usedPercent: 18, windowDurationMins: 10080, resetsAt: 1795400000 }, credits: { hasCredits: true, unlimited: false, balance: '12.5' }, planType: 'plus', rateLimitReachedType: null } },
  }
  it('reads the hosted Codex rate-limit notification: the 5-hour and weekly windows, their reset (epoch s), the plan, the credit balance', () => {
    const r = parseCodexRateLimits(RECORDED.params, NOW)!
    expect(r.windows.map((x) => [x.id, x.label, x.usedFraction, x.resetsAt, x.source])).toEqual([
      ['primary', { kind: 'hours', n: 5 }, 0.42, 1795000000000, 'agent'],
      ['secondary', { kind: 'weekly' }, 0.18, 1795400000000, 'agent'],
      ['credits', { kind: 'credits' }, undefined, undefined, 'agent'],
    ])
    expect(r.windows[2]).toMatchObject({ unit: 'credits', remaining: 12.5 })
    expect(r.plan).toBe('plus')
    expect(r.limitReached).toBeUndefined()
    // the ChatGPT apps count what is LEFT: the words follow that, the number stays "used"
    expect(r.windows[0]!.show).toBe('left')
  })
  it('a reached limit: the reached type (also a workspace one) says so; the snake_case twin of the core protocol reads the same', () => {
    expect(parseCodexRateLimits({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1795000000 }, rateLimitReachedType: 'workspace_member_usage_limit_reached' } }, NOW)).toMatchObject({ limitReached: true, windows: [{ id: 'primary', usedFraction: 1 }] })
    expect(parseCodexRateLimits({ rate_limits: { primary: { used_percent: 30, window_minutes: 300, resets_at: 1795000000 }, plan_type: 'pro' } }, NOW)).toMatchObject({ plan: 'pro', windows: [{ id: 'primary', usedFraction: 0.3, resetsAt: 1795000000000 }] })
  })
  it('another limit bucket (rateLimitsByLimitId) is named and its windows keep their own ids; the main bucket is not doubled', () => {
    const codex = RECORDED.params.rateLimits
    const r = parseCodexRateLimits({ rateLimits: codex, rateLimitsByLimitId: { codex, spark: { limitId: 'spark', limitName: 'gpt-5.3-codex-spark', primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1795000000 } } } }, NOW)!
    expect(r.windows.map((x) => x.id)).toEqual(['primary', 'secondary', 'credits', 'gpt-5.3-codex-spark.primary'])
    expect(r.windows[3]!.label).toMatchObject({ kind: 'hours', n: 5, name: 'gpt-5.3-codex-spark' })
  })
  it('what cannot be read is not reported: no number, a text for a number, a window with no data, a non-object, nothing', () => {
    expect(parseCodexRateLimits({ rateLimits: { primary: { usedPercent: 'lots', windowDurationMins: 300 } } }, NOW)).toBeUndefined()
    expect(parseCodexRateLimits({ rateLimits: { primary: { usedPercent: 0 } } }, NOW)).toBeUndefined() // 0 %, no length, no reset = no data (as the CLI reads it)
    expect(parseCodexRateLimits({ rateLimits: { primary: null, secondary: null, credits: { hasCredits: false, unlimited: false, balance: '0' } } }, NOW)).toBeUndefined()
    expect(parseCodexRateLimits('garbage', NOW)).toBeUndefined()
    expect(parseCodexRateLimits(null, NOW)).toBeUndefined()
    expect(parseCodexRateLimits({}, NOW)).toBeUndefined()
    // a half-readable snapshot keeps only the readable window
    expect(parseCodexRateLimits({ rateLimits: { primary: { usedPercent: 'x' }, secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1795400000 } } }, NOW)!.windows.map((x) => x.id)).toEqual(['secondary'])
  })
  it('the hosted agent\'s notification reaches the service: only the rate-limit method, sparse updates merge, garbage adds nothing', () => {
    expect(isCodexRateLimitsMethod(RECORDED.method)).toBe(true)
    expect(isCodexRateLimitsMethod('codex/account/rateLimits/updated')).toBe(true)
    expect(isCodexRateLimitsMethod('account/updated')).toBe(false)
    expect(isCodexRateLimitsMethod(undefined)).toBe(false)
    const s = createUsageService()
    setUsageSink(s)
    try {
      noteAgentCodexRateLimits('a:codex', RECORDED.params)
      noteAgentCodexRateLimits('a:codex', { rateLimits: { primary: { usedPercent: 55, windowDurationMins: 300, resetsAt: 1795000000 } } }) // sparse: primary only
      noteAgentCodexRateLimits('a:codex', { codex: { rateLimits: { secondary: { usedPercent: 19, windowDurationMins: 10080, resetsAt: 1795400000 } } } }) // from a session update's _meta
      noteAgentCodexRateLimits('a:codex', 'garbage')
      noteAgentCodexRateLimits('a:other', { rateLimits: {} })
      const v = s.get('a:codex')!
      expect(v.windows.map((w) => [w.id, w.usedFraction])).toEqual([['primary', 0.55], ['secondary', 0.19], ['credits', undefined]])
      expect(s.get('a:other')).toBeUndefined()
    } finally {
      setUsageSink(undefined)
    }
  })
})

describe('API-key rate-limit headers', () => {
  it('OpenAI: remaining / limit and Go-style reset durations', () => {
    const w = parseOpenAiHeaders(new Headers({ 'x-ratelimit-limit-requests': '60', 'x-ratelimit-remaining-requests': '59', 'x-ratelimit-reset-requests': '1s', 'x-ratelimit-limit-tokens': '150000', 'x-ratelimit-remaining-tokens': '149984', 'x-ratelimit-reset-tokens': '6m0s' }), NOW)
    expect(w).toHaveLength(2)
    expect(w[0]).toMatchObject({ id: 'requests', scope: 'rate', used: 1, limit: 60, resetsAt: NOW + 1000 })
    expect(w[1]).toMatchObject({ id: 'tokens', used: 16, limit: 150000, resetsAt: NOW + 360000 })
    expect(parseGoDuration('1m30.5s')).toBe(90.5)
    expect(parseGoDuration('20ms')).toBe(0.02)
    expect(parseGoDuration('nope')).toBeUndefined()
  })
  it('Anthropic: requests and tokens with RFC 3339 resets; input/output only when the combined tokens header is absent', () => {
    const w = parseAnthropicApiHeaders(new Headers({ 'anthropic-ratelimit-requests-limit': '50', 'anthropic-ratelimit-requests-remaining': '10', 'anthropic-ratelimit-requests-reset': '2026-11-23T12:01:00Z', 'anthropic-ratelimit-tokens-limit': '40000', 'anthropic-ratelimit-tokens-remaining': '0', 'anthropic-ratelimit-tokens-reset': '2026-11-23T12:00:30Z', 'anthropic-ratelimit-input-tokens-limit': '30000', 'anthropic-ratelimit-input-tokens-remaining': '1' }), NOW)
    expect(w.map((x) => [x.id, x.usedFraction])).toEqual([['requests', 0.8], ['tokens', 1]])
    expect(w[0]!.resetsAt).toBe(Date.UTC(2026, 10, 23, 12, 1))
    const sep = parseAnthropicApiHeaders({ 'anthropic-ratelimit-input-tokens-limit': '100', 'anthropic-ratelimit-input-tokens-remaining': '25', 'anthropic-ratelimit-output-tokens-limit': '50', 'anthropic-ratelimit-output-tokens-remaining': '50' }, NOW)
    expect(sep.map((x) => [x.id, x.usedFraction])).toEqual([['tokens.input', 0.75], ['tokens.output', 0]])
  })
  it('no headers: nothing', () => {
    expect(parseOpenAiHeaders(new Headers(), NOW)).toEqual([])
    expect(parseAnthropicApiHeaders({}, NOW)).toEqual([])
  })
})

describe('endpoint parsers', () => {
  it('OpenRouter: key limit and account credits (USD)', () => {
    const w = parseOpenRouter({ data: { label: 'k', limit: 10, limit_reset: 'monthly', limit_remaining: 4, usage: 6, is_free_tier: false } }, { data: { total_credits: 50, total_usage: 12.5 } }, NOW)
    expect(w.map((x) => [x.id, x.label.kind, x.used, x.limit, x.usedFraction])).toEqual([['key_limit', 'monthly', 6, 10, 0.6], ['credits', 'credits', 12.5, 50, 0.25]])
    expect(parseOpenRouter({ data: { limit: null, usage: 3 } }, undefined, NOW)).toEqual([])
  })
  it('Gemini Code Assist retrieveUserQuota: remaining fraction -> used, busiest buckets first', () => {
    const w = parseGeminiQuota({ buckets: [{ modelId: 'gemini-2.5-flash', tokenType: 'REQUESTS', remainingFraction: 0.9, resetTime: '2026-11-24T00:00:00Z' }, { modelId: 'gemini-2.5-pro', tokenType: 'REQUESTS', remainingFraction: 0.25, remainingAmount: '25', resetTime: '2026-11-24T00:00:00Z' }, { modelId: 'x' }] }, NOW)
    expect(w.map((x) => [x.label.name, x.usedFraction])).toEqual([['gemini-2.5-pro', 0.75], ['gemini-2.5-flash', 0.09999999999999998]])
    expect(w[0]!.resetsAt).toBe(Date.UTC(2026, 10, 24))
  })
})

describe('UsageService', () => {
  afterEach(() => setUsageSink(undefined))
  const win = (id: string, fraction: number, at: number, extra: Record<string, unknown> = {}) => ({ id, label: { kind: 'hours' as const, n: 5 }, scope: 'quota' as const, unit: 'percent' as const, usedFraction: fraction, source: 'headers' as const, updatedAt: at, ...extra })

  it('ok, then stale after five minutes, then stale when a reset time has passed', () => {
    let t = NOW
    const s = createUsageService({ now: () => t })
    s.note('k', { windows: [win('primary', 0.5, t, { resetsAt: t + 3600_000 })] })
    expect(s.get('k')?.state).toBe('ok')
    t += 6 * 60_000
    expect(s.get('k')?.state).toBe('stale')
    s.note('k', { windows: [win('primary', 0.6, t, { resetsAt: t + 1000 })] })
    expect(s.get('k')?.state).toBe('ok')
    t += 2000
    expect(s.get('k')?.state).toBe('stale')
  })
  it('limitReached from a window at 100 %', () => {
    const s = createUsageService({ now: () => NOW })
    s.note('k', { windows: [win('primary', 1, NOW)] })
    expect(s.get('k')?.limitReached).toBe(true)
  })
  it('a connection with no data and no endpoint has no view; with an endpoint it says unavailable and can refresh', () => {
    const none = createUsageService()
    expect(none.get('x')).toBeUndefined()
    const some = createUsageService({ refresher: () => async () => undefined })
    expect(some.get('x')).toMatchObject({ state: 'unavailable', canRefresh: true, windows: [] })
  })
  it('refresh is throttled to once a minute per connection, never loops, and a failed read keeps the last reading', async () => {
    let t = NOW
    const run = vi.fn(async () => ({ windows: [win('primary', 0.7, t)] }))
    const s = createUsageService({ now: () => t, refresher: () => run })
    await s.refresh('k')
    await s.refresh('k')
    await Promise.all([s.refresh('k'), s.refresh('k')])
    expect(run).toHaveBeenCalledTimes(1)
    t += 61_000
    await s.refresh('k')
    expect(run).toHaveBeenCalledTimes(2)
    await s.refresh('k', { force: true })
    expect(run).toHaveBeenCalledTimes(3)
    const bad = createUsageService({ now: () => t, throttleMs: 0, refresher: () => async () => { throw new Error('boom') } })
    bad.note('k', { windows: [win('primary', 0.2, t)] })
    expect((await bad.refresh('k'))?.windows[0]?.usedFraction).toBe(0.2)
  })
  it('another account starts fresh; clear (sign-out / disconnect) removes everything', () => {
    const s = createUsageService({ now: () => NOW })
    s.note('k', { windows: [win('primary', 0.9, NOW), win('secondary', 0.4, NOW)] }, { account: accountTag('acct-1') })
    s.note('k', { windows: [win('primary', 0.1, NOW)] }, { account: accountTag('acct-2') })
    expect(s.get('k')?.windows.map((w) => w.id)).toEqual(['primary'])
    expect(s.get('k')?.windows[0]?.usedFraction).toBe(0.1)
    s.clear('k')
    expect(s.get('k')).toBeUndefined()
    expect(s.keys()).toEqual([])
  })
  it('the sink: headers and agent events are noted, a missing sink is harmless, nothing throws', () => {
    noteHeaders('sub-chatgpt-codex', 'codex', new Headers({ 'x-codex-primary-used-percent': '5', 'x-codex-primary-window-minutes': '300' })) // no sink yet
    const s = createUsageService()
    setUsageSink(s)
    expect(getUsageSink()).toBe(s)
    noteHeaders('sub-chatgpt-codex', 'codex', new Headers({ 'x-codex-primary-used-percent': '5', 'x-codex-primary-window-minutes': '300' }), 'acct')
    noteHeaders('sub-claude', 'claude-plan', undefined)
    noteAgentRateLimit('a:claude', { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5, resetsAt: Math.floor(Date.now() / 1000) + 3600 })
    noteAgentRateLimit('a:claude', 'garbage')
    expect(s.get('sub-chatgpt-codex')?.windows[0]?.usedFraction).toBe(0.05)
    expect(s.get('a:claude')?.windows[0]?.source).toBe('agent')
  })
})

describe('refreshers', () => {
  const cred = { access: 'SECRET-TOKEN', accountId: 'acct', projectId: 'proj', expires: 0 }
  const make = (respond: (url: string, init?: RequestInit) => unknown) => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      const body = respond(String(input), init)
      return body === undefined ? new Response('no', { status: 500 }) : new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const f = createRefresherFor({ fetch: fetchMock, now: () => NOW, credential: async () => cred as never, endpoints: (id) => ({ 'chatgpt-codex': { api: 'https://chatgpt.com/backend-api/codex' }, claude: { api: 'https://api.anthropic.com/v1' }, gemini: { codeAssist: 'https://cloudcode-pa.googleapis.com/v1internal' } } as Record<string, Record<string, string>>)[id] ?? {}, provider: (key) => (key === 'or' ? ({ id: 'or', kind: 'openrouter', model: 'm', apiKey: 'sk-or-1' } as never) : key === 'oa' ? ({ id: 'oa', kind: 'openai', model: 'm', apiKey: 'sk-1' } as never) : undefined) })
    return { f, calls }
  }
  it('ChatGPT plan: GET backend-api/wham/usage with the account header', async () => {
    const { f, calls } = make(() => ({ plan_type: 'plus', rate_limit: { allowed: true, limit_reached: false, primary_window: { used_percent: 20, limit_window_seconds: 18000, reset_after_seconds: 100, reset_at: 1795000000 } } }))
    const r = await f('sub-chatgpt-codex')!()
    expect(calls[0]!.url).toBe('https://chatgpt.com/backend-api/wham/usage')
    expect((calls[0]!.init!.headers as Record<string, string>)['chatgpt-account-id']).toBe('acct')
    expect(r?.windows[0]?.usedFraction).toBe(0.2)
    expect(JSON.stringify(r)).not.toContain('SECRET-TOKEN')
  })
  it('Claude plan: GET api/oauth/usage with the oauth beta header; Gemini: POST retrieveUserQuota with the project', async () => {
    const a = make(() => ({ five_hour: { utilization: 10, resets_at: '2026-11-23T14:00:00Z' } }))
    expect((await a.f('sub-claude')!())?.windows[0]?.usedFraction).toBe(0.1)
    expect(a.calls[0]!.url).toBe('https://api.anthropic.com/api/oauth/usage')
    expect((a.calls[0]!.init!.headers as Record<string, string>)['anthropic-beta']).toBe('oauth-2025-04-20')
    const g = make(() => ({ buckets: [{ modelId: 'gemini-2.5-pro', remainingFraction: 0.5, resetTime: '2026-11-24T00:00:00Z' }] }))
    expect((await g.f('sub-gemini')!())?.windows[0]?.usedFraction).toBe(0.5)
    expect(g.calls[0]!.url).toBe('https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota')
    expect(JSON.parse(String(g.calls[0]!.init!.body))).toEqual({ project: 'proj' })
  })
  it('OpenRouter key: /key and /credits; an OpenAI key and every other connection have no endpoint', async () => {
    const { f, calls } = make((url) => (url.endsWith('/key') ? { data: { limit: 10, limit_remaining: 5, limit_reset: 'daily' } } : { data: { total_credits: 20, total_usage: 5 } }))
    const r = await f('or')!()
    expect(calls.map((c) => c.url).sort()).toEqual(['https://openrouter.ai/api/v1/credits', 'https://openrouter.ai/api/v1/key'])
    expect(r?.windows.map((w) => w.id)).toEqual(['key_limit', 'credits'])
    expect(f('oa')).toBeUndefined()
    expect(f('sub-copilot')).toBeUndefined()
    expect(f('nobody')).toBeUndefined()
  })
  it('an endpoint that answers an error gives nothing (the last reading stays)', async () => {
    const { f } = make(() => undefined)
    expect(await f('sub-chatgpt-codex')!()).toBeUndefined()
  })
})

describe('which connections can ever report', () => {
  it('plans and keys that expose usage; local, Gemini key, Copilot do not', () => {
    const p = (o: Record<string, unknown>) => ({ kind: 'openai', local: false, ...o }) as never
    expect(mayReportUsage(p({ subscription: { id: 'chatgpt-codex' } }))).toBe(true)
    expect(mayReportUsage(p({ subscription: { id: 'claude' } }))).toBe(true)
    expect(mayReportUsage(p({ subscription: { id: 'copilot' } }))).toBe(false)
    expect(mayReportUsage(p({ kind: 'anthropic' }))).toBe(true)
    expect(mayReportUsage(p({ kind: 'openrouter' }))).toBe(true)
    expect(mayReportUsage(p({ kind: 'google' }))).toBe(false)
    expect(mayReportUsage(p({ kind: 'ollama', local: true }))).toBe(false)
  })
})

describe('the limit sentence', () => {
  afterEach(() => setUsageSink(undefined))
  it('names the reset time the plan itself reported when the refused request does not', async () => {
    const { limitResponse } = await import('../../src/providers/subscriptions/fetch')
    const { SUBSCRIPTIONS } = await import('../../src/providers/subscriptions/defs')
    const { usageResetSec } = await import('../../src/usage/service')
    const body = JSON.stringify({ error: { type: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus' } })
    const message = async () => ((await (await limitResponse(SUBSCRIPTIONS['chatgpt-codex'], new Response(body, { status: 429 }))).json()) as { error: { message: string } }).error.message
    expect(await message()).not.toMatch(/Try again in/)
    const s = createUsageService()
    setUsageSink(s)
    const at = Date.now() + 3 * 3600_000 + 60_000
    s.note('sub-chatgpt-codex', { windows: [{ id: 'primary', label: { kind: 'hours', n: 5 }, scope: 'quota', unit: 'percent', usedFraction: 1, resetsAt: at, source: 'headers', updatedAt: Date.now() }, { id: 'secondary', label: { kind: 'weekly' }, scope: 'quota', unit: 'percent', usedFraction: 0.4, resetsAt: at + 9e7, source: 'headers', updatedAt: Date.now() }] })
    expect(usageResetSec('sub-chatgpt-codex')).toBe(Math.ceil(at / 1000))
    expect(await message()).toMatch(/Try again in about 3 h\./)
    expect(usageResetSec('nobody')).toBeUndefined()
  })
})
