// SPDX-License-Identifier: AGPL-3.0-only
// Q-REL: a used-up DAILY quota or CREDIT is not a passing rate limit. Real-shaped provider error bodies (Google Gemini, OpenAI, Anthropic,
// OpenRouter) through the real factory + streamText: one request, no SDK retry, no runtime resume, a plain sentence that names the provider,
// the limit and the reset time. Passing 429s and 503s keep the AC-16 backoff (Google's per-minute retryDelay now feeds it).
import { streamText } from 'ai'
import { describe, expect, it } from 'vitest'
import { createLanguageModel } from '../../src/providers/factory'
import { plainReason, toChatError } from '../../src/providers/chat-error'
import { classifyLimit } from '../../src/providers/quota'
import { backoffMs, failureOf, isAutoResumable } from '../../src/runtime/resume'
import { makeHarness, scriptedModel } from '../runtime/helpers'

const NOW = Date.parse('2026-11-17T14:30:00Z')

const GEMINI_DAILY = {
  error: {
    code: 429,
    message:
      'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-2.5-flash\nPlease retry in 17h40m34.5s.',
    status: 'RESOURCE_EXHAUSTED',
    details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaDimensions: { location: 'global', model: 'gemini-2.5-flash' }, quotaValue: '20' }] },
      { '@type': 'type.googleapis.com/google.rpc.Help', links: [{ description: 'Learn more about Gemini API quotas', url: 'https://ai.google.dev/gemini-api/docs/rate-limits' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '63634s' },
    ],
  },
}
const GEMINI_MINUTE = {
  error: {
    code: 429,
    message: 'You exceeded your current quota, please check your plan and billing details.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10, model: gemini-2.5-flash\nPlease retry in 17.2s.',
    status: 'RESOURCE_EXHAUSTED',
    details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', quotaValue: '10' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '17s' },
    ],
  },
}
const OPENAI_CREDIT = { error: { message: 'You exceeded your current quota, please check your plan and billing details. For more information on this error, read the docs: https://platform.openai.com/docs/guides/error-codes/api-errors.', type: 'insufficient_quota', param: null, code: 'insufficient_quota' } }
const OPENAI_TRANSIENT = { error: { message: 'Rate limit reached for gpt-4.1 in organization org-x on tokens per min (TPM): Limit 30000, Used 29800, Requested 900. Please try again in 1.4s.', type: 'tokens', param: null, code: 'rate_limit_exceeded' } }
const ANTHROPIC_CREDIT = { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } }
const ANTHROPIC_LIMIT = { type: 'error', error: { type: 'invalid_request_error', message: 'You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.' } }
const ANTHROPIC_TRANSIENT = { type: 'error', error: { type: 'rate_limit_error', message: 'This request would exceed the rate limit for your organization of 50 requests per minute.' } }
const OPENROUTER_CREDIT = { error: { code: 402, message: 'Insufficient credits. Add more using https://openrouter.ai/settings/credits' } }
const openrouterDaily = (now: number) => ({ error: { message: 'Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day', code: 429, metadata: { headers: { 'X-RateLimit-Limit': '50', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(now + 9.5 * 3600_000) }, provider_name: null } } })
const OPENROUTER_DAILY = openrouterDaily(NOW)
// The factory test runs on the real clock (the guard calls Date.now()): its reset epoch is built from it, or the test goes stale when the fixed NOW passes.

describe('classifyLimit: what a real provider body means', () => {
  it.each([
    ['Gemini per-day quota', 429, GEMINI_DAILY, {}, 'daily', 63634],
    ['Gemini per-minute quota (transient, retry delay from the body)', 429, GEMINI_MINUTE, {}, undefined, 17],
    ['OpenAI insufficient_quota', 429, OPENAI_CREDIT, {}, 'credit', undefined],
    ['OpenAI tokens-per-minute (transient)', 429, OPENAI_TRANSIENT, {}, undefined, undefined],
    ['Anthropic credit balance', 400, ANTHROPIC_CREDIT, {}, 'credit', undefined],
    ['Anthropic spend limit with a date', 400, ANTHROPIC_LIMIT, {}, 'limit', Math.ceil((Date.parse('2026-12-01T00:00:00Z') - NOW) / 1000)],
    ['Anthropic rate_limit_error (transient)', 429, ANTHROPIC_TRANSIENT, { 'retry-after': '12' }, undefined, undefined],
    ['OpenRouter 402 credits', 402, OPENROUTER_CREDIT, {}, 'credit', undefined],
    ['OpenRouter free-models-per-day', 429, OPENROUTER_DAILY, {}, 'daily', 9.5 * 3600],
  ] as const)('%s', (_name, status, body, headers, quota, retry) => {
    const v = classifyLimit(status, JSON.stringify(body), headers as Record<string, string>, NOW)
    expect(v?.quota).toBe(quota)
    if (retry !== undefined) expect(v?.retryAfterSeconds).toBe(retry)
  })
  it('anything else is not a limit (400 bad request, 401, 500)', () => {
    expect(classifyLimit(400, JSON.stringify({ error: { message: 'Invalid value for messages[0].role' } }))).toBeUndefined()
    expect(classifyLimit(401, JSON.stringify(OPENAI_CREDIT))).toBeUndefined()
    expect(classifyLimit(500, 'oops')).toBeUndefined()
    // Acira's own included-AI proxy keeps its plain-words message (plan, top-ups, reset): never reclassified here
    expect(classifyLimit(402, JSON.stringify({ error: { code: 'credits_exhausted', message: 'You have used all of your included AI credits for this month.' } }))).toBeUndefined()
  })
})

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: string[] = []
  const f = (async (input: unknown) => {
    calls.push(String(input))
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  }) as unknown as typeof fetch
  return { f, calls }
}

async function streamError(model: ReturnType<typeof createLanguageModel>, maxRetries?: number): Promise<unknown> {
  let caught: unknown
  try {
    // the SDK default (maxRetries 2) on purpose: a used-up quota must not be retried by it either
    const r = streamText({ model, prompt: 'hi', ...(maxRetries !== undefined ? { maxRetries } : {}), onError: ({ error }) => void (caught ??= error) })
    for await (const part of r.fullStream) if (part.type === 'error') caught ??= part.error
  } catch (error) {
    caught ??= error
  }
  return caught
}

describe('through the real factory: one request, no retry, a plain sentence', () => {
  const cases = [
    { name: 'Google Gemini daily', kind: 'google', model: 'gemini-2.5-flash', status: 429, body: GEMINI_DAILY, title: 'Daily limit used up', says: [/^Google Gemini: the daily limit for gemini-2\.5-flash is used up\./, /resets in about 17 h 41 min/, /Switch to another model, or try again later/] },
    { name: 'OpenAI credit', kind: 'openai', model: 'gpt-4.1-mini', status: 429, body: OPENAI_CREDIT, title: 'Out of credit', says: [/^OpenAI: your account is out of credit or quota/, /Add credit/] },
    { name: 'Anthropic credit', kind: 'anthropic', model: 'claude-sonnet-4-5', status: 400, body: ANTHROPIC_CREDIT, title: 'Out of credit', says: [/^Anthropic: your account is out of credit/] },
    { name: 'OpenRouter credits', kind: 'openrouter', model: 'openai/gpt-4o-mini', status: 402, body: OPENROUTER_CREDIT, title: 'Out of credit', says: [/^OpenRouter: your account is out of credit/] },
    { name: 'OpenRouter free daily', kind: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free', status: 429, body: openrouterDaily(Date.now()), title: 'Daily limit used up', says: [/^OpenRouter: the daily limit/, /resets in about/] },
  ] as const
  for (const c of cases) {
    it(c.name, async () => {
      const { f, calls } = fakeFetch(c.status, c.body)
      const model = createLanguageModel({ id: 'p', kind: c.kind, model: c.model, apiKey: 'sk-test-123456' } as never, { fetch: f, stallGuard: false })
      const err = await streamError(model)
      expect(calls).toHaveLength(1) // no SDK retry
      const e = toChatError(err, { secrets: ['sk-test-123456'] })
      expect(e).toMatchObject({ code: 'rate_limited', retryable: false, title: c.title })
      for (const re of c.says) expect(e.message).toMatch(re)
      expect(e.message.length).toBeLessThanOrEqual(200) // the run's end reason is clipped at 200
      expect(plainReason(err)).toBe(e.message.replace(/\s+$/, '')) // the chat banner says it too (not "could not get past")
      expect(isAutoResumable(failureOf(undefined, err))).toBe(false) // no runtime resume loop
      expect(e.details).toBeTruthy() // the provider's own text stays behind the disclosure
    })
  }

  it('transient 429s still back off: Gemini per-minute uses the body retry delay; OpenAI TPM and a 503 resume', async () => {
    const g = fakeFetch(429, GEMINI_MINUTE)
    const ge = toChatError(await streamError(createLanguageModel({ id: 'p', kind: 'google', model: 'gemini-2.5-flash', apiKey: 'k' } as never, { fetch: g.f, stallGuard: false }), 0))
    expect(ge).toMatchObject({ code: 'rate_limited', retryable: true, retryAfterSeconds: 17 })
    expect(isAutoResumable(ge as never)).toBe(true)
    expect(backoffMs(ge as never, 1)).toBe(17_000)
    const o = fakeFetch(429, OPENAI_TRANSIENT)
    expect(toChatError(await streamError(createLanguageModel({ id: 'p', kind: 'openai', model: 'gpt-4.1', apiKey: 'k' } as never, { fetch: o.f, stallGuard: false }), 0))).toMatchObject({ code: 'rate_limited', retryable: true })
    const a = fakeFetch(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })
    expect(toChatError(await streamError(createLanguageModel({ id: 'p', kind: 'anthropic', model: 'claude-sonnet-4-5', apiKey: 'k' } as never, { fetch: a.f, stallGuard: false }), 0))).toMatchObject({ code: 'provider_unavailable', retryable: true })
  })
})

describe('in a run: the quota ends it at once with the plain reason', () => {
  it('one model request, no "trying again" notice, the run ends error with the sentence; Retry / Change model are the panel controls', async () => {
    const { f, calls } = fakeFetch(429, GEMINI_DAILY)
    const gemini = createLanguageModel({ id: 'p', kind: 'google', model: 'gemini-2.5-flash', apiKey: 'k' } as never, { fetch: f })
    const h = makeHarness({ model: scriptedModel([{ text: 'unused' }]).model, overrides: { models: async () => ({ ok: true, model: gemini as never, provider: { id: 'p', kind: 'google', model: 'gemini-2.5-flash' } }), settings: { resumeDelayMs: 5 } } as never })
    const { runId } = await h.rt.send({ chatId: 'chat-q', text: 'summarise the news' })
    await h.rt.idle()
    expect(calls).toHaveLength(1)
    expect(h.eventsOf('notice', runId).filter((e) => (e as { tpl?: string }).tpl === 'notice.provider_retry')).toHaveLength(0)
    expect(h.runObj(runId).state).toBe('error')
    const states = h.eventsOf('run.state', runId) as Array<{ state: string; reason?: string }>
    const said = JSON.stringify([states.at(-1), h.eventsOf('notice', runId), h.chunks.filter((c) => c.chunk.type === 'error').map((c) => c.chunk)])
    expect(said).toMatch(/Google Gemini: the daily limit for gemini-2\.5-flash is used up/)
    expect(said).not.toMatch(/could not get past/)
  })
})
