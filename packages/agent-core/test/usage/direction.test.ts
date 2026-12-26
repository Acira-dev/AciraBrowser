// SPDX-License-Identifier: AGPL-3.0-only
// LEVELS (23 Nov, founder: "ChatGPT has a decreasing count while Claude has an increasing count"): every parser stores ONE meaning, "fraction USED" (0..1), whichever way the provider's own app counts. The same
// reading, 6 % used / 94 % left, is fed in each provider's real shape (primary sources: Codex CLI rate-limit headers and /wham/usage, Claude Code's unified headers and /api/oauth/usage, the agent SDK's
// rate-limit event, gemini-cli retrieveUserQuota, OpenAI / Anthropic API headers, OpenRouter /key); every one must come out as usedFraction 0.06. `show` only says whose words to use ("94% left" / "6% used").
import { describe, expect, it } from 'vitest'
import {
  parseAnthropicApiHeaders,
  parseClaudeAcpRateLimit,
  parseClaudeOauthUsage,
  parseClaudeUnifiedHeaders,
  parseCodexEvent,
  parseCodexHeaders,
  parseGeminiQuota,
  parseOpenAiHeaders,
  parseOpenRouter,
  parseWhamUsage,
} from '../../src/usage/parsers'

const NOW = Date.UTC(2026, 10, 23, 12, 0, 0)
const near = (n: number | undefined, want = 0.06): void => expect(n).toBeCloseTo(want, 6)

describe('every parser stores "fraction used", whichever way the provider\'s own app counts', () => {
  it('ChatGPT plan (counts DOWN in its app: "94% left"): used_percent 6 is used 0.06, worded as left', () => {
    const headers = { 'x-codex-primary-used-percent': '6.0', 'x-codex-primary-window-minutes': '300', 'x-codex-primary-reset-at': String(Math.floor(NOW / 1000) + 7800), 'x-codex-secondary-used-percent': '94', 'x-codex-secondary-window-minutes': '10080', 'x-codex-secondary-reset-at': String(Math.floor(NOW / 1000) + 86400) }
    const w = parseCodexHeaders(headers, NOW).windows
    near(w.find((x) => x.id === 'primary')?.usedFraction)
    near(w.find((x) => x.id === 'secondary')?.usedFraction, 0.94) // a nearly full weekly window is FULL, not empty
    expect(w.every((x) => x.show === 'left')).toBe(true)
    const ev = parseCodexEvent({ type: 'codex.rate_limits', rate_limits: { primary: { used_percent: 6, window_minutes: 300, reset_at: Math.floor(NOW / 1000) + 60 } } }, NOW)
    near(ev?.windows[0]?.usedFraction)
    const wham = parseWhamUsage({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: 6, limit_window_seconds: 18000, reset_after_seconds: 7800 }, secondary_window: { used_percent: 94, limit_window_seconds: 604800, reset_at: Math.floor(NOW / 1000) + 5000 } } }, NOW)
    near(wham.windows[0]?.usedFraction)
    near(wham.windows[1]?.usedFraction, 0.94)
    expect(wham.windows.every((x) => x.show === 'left')).toBe(true)
  })

  it('Claude plan (counts UP in its app: "6% used"): the unified headers carry a fraction, /api/oauth/usage a percent; both read as 0.06', () => {
    const fraction = parseClaudeUnifiedHeaders({ 'anthropic-ratelimit-unified-5h-utilization': '0.06', 'anthropic-ratelimit-unified-5h-reset': String(Math.floor(NOW / 1000) + 600), 'anthropic-ratelimit-unified-7d-utilization': '0.38' }, NOW)
    near(fraction.find((x) => x.id === 'five_hour')?.usedFraction)
    near(fraction.find((x) => x.id === 'seven_day')?.usedFraction, 0.38)
    expect(fraction.every((x) => x.show === undefined)).toBe(true) // used is the default words
    // O10 (ruled 17 Dec 2026 by the team): above 1.0 on a fraction scale is OVER the limit (it was read as a percent: "6" = 6 %)
    near(parseClaudeUnifiedHeaders({ 'anthropic-ratelimit-unified-5h-utilization': '6' }, NOW)[0]?.usedFraction, 1)
    near(parseClaudeUnifiedHeaders({ 'anthropic-ratelimit-unified-5h-utilization': '1' }, NOW)[0]?.usedFraction, 1)
    const oauth = parseClaudeOauthUsage({ five_hour: { utilization: 6.0, resets_at: '2026-11-23T14:10:00Z' }, seven_day: { utilization: 38.5, resets_at: '2026-11-27T09:00:00Z' }, seven_day_sonnet: { utilization: 12, resets_at: '2026-11-27T09:00:00Z' }, seven_day_opus: null }, NOW)
    near(oauth.find((x) => x.id === 'five_hour')?.usedFraction)
    near(oauth.find((x) => x.id === 'seven_day')?.usedFraction, 0.385)
    expect(oauth.map((x) => x.id)).toEqual(['five_hour', 'seven_day', 'seven_day_sonnet'])
    near(parseClaudeAcpRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.06, resetsAt: Math.floor(NOW / 1000) + 60 }, NOW)?.windows[0]?.usedFraction)
    near(parseClaudeAcpRateLimit({ status: 'rejected', rateLimitType: 'seven_day' }, NOW)?.windows[0]?.usedFraction, 1)
  })

  it('Gemini sign-in reports what REMAINS: 0.94 remaining is used 0.06 (a stored remaining would read backwards)', () => {
    const w = parseGeminiQuota({ buckets: [{ modelId: 'gemini-3.1-pro-preview', tokenType: 'REQUESTS', remainingFraction: 0.94, resetTime: '2026-11-24T00:00:00Z' }] }, NOW)
    near(w[0]?.usedFraction)
    expect(w[0]?.show).toBe('left')
  })

  it('API keys report limit and remaining: used = limit - remaining', () => {
    near(parseOpenAiHeaders({ 'x-ratelimit-limit-requests': '500', 'x-ratelimit-remaining-requests': '470', 'x-ratelimit-reset-requests': '6m0s' }, NOW)[0]?.usedFraction)
    near(parseAnthropicApiHeaders({ 'anthropic-ratelimit-requests-limit': '1000', 'anthropic-ratelimit-requests-remaining': '940', 'anthropic-ratelimit-requests-reset': '2026-11-23T12:01:00Z' }, NOW)[0]?.usedFraction)
    near(parseOpenRouter({ data: { limit: 10, limit_remaining: 9.4, limit_reset: 'monthly' } }, undefined, NOW)[0]?.usedFraction)
  })

  it('a reading never fills the bar the wrong way: more use is a larger fraction in every parser', () => {
    const lo = parseCodexHeaders({ 'x-codex-primary-used-percent': '10', 'x-codex-primary-window-minutes': '300' }, NOW).windows[0]!.usedFraction!
    const hi = parseCodexHeaders({ 'x-codex-primary-used-percent': '90', 'x-codex-primary-window-minutes': '300' }, NOW).windows[0]!.usedFraction!
    expect(hi).toBeGreaterThan(lo)
    const glo = parseGeminiQuota({ buckets: [{ modelId: 'm', remainingFraction: 0.9 }] }, NOW)[0]!.usedFraction!
    const ghi = parseGeminiQuota({ buckets: [{ modelId: 'm', remainingFraction: 0.1 }] }, NOW)[0]!.usedFraction!
    expect(ghi).toBeGreaterThan(glo)
  })
})
