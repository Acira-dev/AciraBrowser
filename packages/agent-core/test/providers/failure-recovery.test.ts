// SPDX-License-Identifier: AGPL-3.0-or-later
// HERMES-DATA: provider answers -> OUR decision, in both directions (a recognised answer takes its recovery, an unrecognised or unsafe one takes none), the one-time request repairs, and the rule that
// no recovery ever repeats a tool call that already ran or drops / widens anything. The answers are shapes real providers send (and the ones Hermes lists); no key, no real address.
import { APICallError } from '@ai-sdk/provider'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toChatError, describeFailureShape } from '../../src/providers/chat-error'
import { decideFallback } from '../../src/providers/fallback'
import { DECISION_BY_REASON } from '../../src/providers/failure-decisions'
import { classifyFailure, parseAvailableOutputTokens, parseRetryAfterSeconds, resetDelayFromMessage } from '../../src/providers/failure-classifier'
import { DROPPABLE_PARAMS, mergeAdjacentUserMessages, planRepair, requestRepairFetch, resetRequestRepairs, stripSchemaKeywords } from '../../src/providers/request-repair'
import { backoffMs, failureOf, isAutoResumable, overflowNote, resumeNote } from '../../src/runtime/resume'

const api = (statusCode: number | undefined, message: string, body?: unknown, headers?: Record<string, string>): APICallError =>
  new APICallError({ message, url: 'https://provider.invalid/v1/chat/completions', requestBodyValues: {}, ...(statusCode !== undefined ? { statusCode } : {}), ...(headers ? { responseHeaders: headers } : {}), ...(body !== undefined ? { responseBody: typeof body === 'string' ? body : JSON.stringify(body) } : {}), isRetryable: false })

describe('provider answer -> category -> our decision', () => {
  interface Row {
    id: string
    error: unknown
    code: string
    retryable: boolean
    /** the run resumes by itself after a backoff */
    resumes: boolean
    /** the run compresses old tool results and retries */
    overflow?: boolean
    /** the configured fallback model takes over */
    fallback: boolean
    reason?: string
  }
  const rows: Row[] = [
    { id: 'a 503 "overloaded" with no status words', error: api(503, 'Overloaded'), code: 'provider_unavailable', retryable: true, resumes: true, fallback: true },
    { id: 'a 500 with an empty-reply advisory', error: api(500, 'Provider returned an empty response despite retries'), code: 'provider_unavailable', retryable: true, resumes: true, fallback: true },
    { id: 'a dropped connection by words only', error: new TypeError('fetch failed'), code: 'connection_failed', retryable: true, resumes: true, fallback: true },
    { id: 'a name lookup that fails', error: new Error('getaddrinfo ENOTFOUND api.example.invalid'), code: 'connection_failed', retryable: true, resumes: true, fallback: true },
    { id: 'a certificate that does not verify: no retry', error: new Error('unable to verify the first certificate'), code: 'connection_failed', retryable: false, resumes: false, fallback: true, reason: 'ssl_cert_verification' },
    { id: 'a 429 throttle', error: api(429, 'Rate limit reached for requests', undefined, { 'retry-after': '3' }), code: 'rate_limited', retryable: true, resumes: true, fallback: true },
    { id: 'a 400 that says the prompt is too long', error: api(400, 'prompt is too long: 250000 tokens > 200000 maximum'), code: 'context_length', retryable: false, resumes: false, overflow: true, fallback: false, reason: 'context_overflow' },
    { id: 'a 400 "does not fit" in the body only', error: api(400, 'Bad Request', { error: { message: 'Input length 131393 exceeds the maximum allowed input length of 131040 tokens.' } }), code: 'context_length', retryable: false, resumes: false, overflow: true, fallback: false },
    { id: 'a 413', error: api(413, 'Request Entity Too Large'), code: 'context_length', retryable: false, resumes: false, overflow: true, fallback: false },
    { id: 'a byte cap on a 400 (a long picture history)', error: api(400, 'request body too large, must be less than 20MB'), code: 'context_length', retryable: false, resumes: false, overflow: true, fallback: false, reason: 'payload_too_large' },
    { id: 'a long-context tier gate on a 429', error: api(429, 'Extra usage is required for long context requests'), code: 'context_length', retryable: false, resumes: false, overflow: true, fallback: false, reason: 'long_context_tier' },
    { id: 'a too-long REPLY is not an overflow (compressing would loop on the same limit)', error: api(400, 'max_tokens is too large: 65536. This model supports at most 32768 completion tokens.'), code: 'unknown', retryable: false, resumes: false, overflow: false, fallback: false },
    { id: 'a memory ceiling of a local engine is not an overflow', error: api(400, 'Prefill memory guard rejected request: dynamic ceiling is 13.50 GB. Reduce context length.'), code: 'provider_unavailable', retryable: true, resumes: true, overflow: false, fallback: true },
    { id: 'a 404 for a model the provider does not have', error: api(404, 'The model qwen-x does not exist'), code: 'provider_config', retryable: false, resumes: false, fallback: true, reason: 'model_not_found' },
    { id: 'an account that cannot use the model', error: api(400, 'The model qwen3:8b is not supported when using this account'), code: 'provider_config', retryable: false, resumes: false, fallback: true, reason: 'model_entitlement' },
    { id: 'a firewall page in front of the provider (a 403)', error: api(403, 'Error code: 403 - Your request was blocked.'), code: 'connection_failed', retryable: false, resumes: false, fallback: true, reason: 'upstream_blocked' },
    { id: 'a rejected key stays a key problem, no other model hides it', error: api(401, 'Unauthorized'), code: 'auth_failed', retryable: false, resumes: false, fallback: false },
    { id: 'a content filter: not retried, not sent to another model', error: api(400, 'Your request was flagged by our safety system', {}), code: 'content_filter', retryable: false, resumes: false, fallback: false, reason: 'content_policy_blocked' },
    { id: 'a prompt-injection guard of an aggregator', error: api(403, 'Request blocked: prompt injection patterns detected'), code: 'content_filter', retryable: false, resumes: false, fallback: false, reason: 'guardrail_blocked' },
    { id: 'strict chat template: two user messages in a row', error: api(400, 'Conversation roles must alternate user/assistant/user/assistant'), code: 'unknown', retryable: false, resumes: false, fallback: false, reason: 'role_alternation' },
    { id: 'a proxy rejected the MODEL\'s tool-call JSON: Continue, no blind retry, no other model', error: api(400, 'invalid tool call arguments'), code: 'unknown', retryable: true, resumes: false, fallback: false },
    { id: 'a request refused as malformed stays a plain card', error: api(400, 'Bad Request'), code: 'unknown', retryable: false, resumes: false, fallback: false, reason: 'format_error' },
    { id: 'an unrecognised shape stays unknown: no resume, no fallback', error: api(400, 'zorp quux frobnicated'), code: 'unknown', retryable: false, resumes: false, fallback: false },
  ]
  it.each(rows.map((r) => [r.id, r] as const))('%s', (_id, r) => {
    const e = toChatError(r.error, { provider: 'custom' })
    expect(e.code).toBe(r.code)
    expect(e.retryable).toBe(r.retryable)
    if (r.reason) expect(e.reason).toBe(r.reason)
    const f = failureOf(undefined, r.error)
    expect(isAutoResumable(f)).toBe(r.resumes)
    expect(f.overflow ?? false).toBe(r.overflow ?? false)
    expect(decideFallback(r.error).fallback).toBe(r.fallback)
  })

  it('every decision row is one of the five actions, never asks, and its sentence has no vendor name', () => {
    for (const [reason, d] of Object.entries(DECISION_BY_REASON)) {
      expect(['retry_backoff', 'compress_retry', 'repair_request', 'next_model', 'fail'], reason).toContain(d.action)
      expect(d.message, reason).not.toMatch(/\?\s*$/)
      expect(`${d.title} ${d.message}`, reason).not.toMatch(/openai|anthropic|gemini|claude|gpt|openrouter|ollama|nous|hermes/i)
    }
  })

  it('a wait the provider names is honoured: a date, a body field, words', () => {
    const date = new Date(Date.now() + 9_000).toUTCString()
    expect(toChatError(api(429, 'Too Many Requests', undefined, { 'retry-after': date })).retryAfterSeconds).toBeGreaterThan(0)
    expect(toChatError(api(429, 'Too Many Requests', { retry_after: 12 })).retryAfterSeconds).toBe(12)
    expect(toChatError(api(429, 'Rate limit reached. Please retry after 7 seconds')).retryAfterSeconds).toBe(7)
    expect(toChatError(api(503, 'Service Unavailable', undefined, { 'retry-after': '20' })).retryAfterSeconds).toBe(20)
    expect(backoffMs({ code: 'rate_limited', retryable: true, retryAfterSeconds: 12 }, 1)).toBeGreaterThanOrEqual(12_000)
    expect(parseRetryAfterSeconds({ 'Retry-After': '5' })).toBe(5)
    expect(parseRetryAfterSeconds('not a number or a date')).toBeUndefined()
    expect(resetDelayFromMessage('Weekly usage limit reached. Resets in 6hr 29min.')).toBe(6 * 3600 + 29 * 60)
    expect(resetDelayFromMessage('quotaResetDelay: 1500ms')).toBe(1.5)
    expect(resetDelayFromMessage('nothing here')).toBeUndefined()
  })

  it('the output-cap parser reads the numbers providers quote', () => {
    expect(parseAvailableOutputTokens('max_tokens is too large: 65536. This model supports at most 32768 completion tokens.')).toBe(32768)
    expect(parseAvailableOutputTokens('Range of max_tokens should be [1, 8192]')).toBe(8192)
    expect(parseAvailableOutputTokens('max_tokens: 100000 > 64000, which is the maximum allowed number of output tokens')).toBe(64000)
    expect(parseAvailableOutputTokens('an unrelated sentence')).toBeUndefined()
  })
})

describe('an answer no pattern recognises: one plain sentence, the provider\'s own short words, never a secret', () => {
  const KEY = 'sk-test-1234567890abcdefghij'
  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.ACIRA_QA_RUN
  })
  it('keeps the provider\'s plain sentence and scrubs the key', () => {
    const e = toChatError(api(404, `The teapot refuses to brew. key ${KEY}`), { provider: 'custom', secrets: [KEY] })
    expect(e.code).toBe('unknown')
    expect(e.reason).toBeUndefined() // not recognised: no category
    expect(e.message).toContain('The teapot refuses to brew.')
    expect(JSON.stringify(e)).not.toContain(KEY)
  })
  it('turns developer-speak into the plain problem sentence (the raw text stays behind the disclosure)', () => {
    const e = toChatError(api(404, '{"error":{"stack":"at x (file.js:1)"}}'))
    expect(e.message).toMatch(/hit a problem it could not get past/)
  })
  it('logs the SHAPE under the QA switch only: no key, no number, no address', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    toChatError(api(404, 'zorp 12345 quux https://secret.example/path?token=abc ' + KEY), { secrets: [KEY] })
    expect(log).not.toHaveBeenCalled()
    process.env.ACIRA_QA_RUN = '1'
    toChatError(api(404, 'zorp 12345 quux https://secret.example/path?token=abc ' + KEY, { error: { code: 'teapot_busy' } }), { secrets: [KEY] })
    expect(log).toHaveBeenCalledTimes(1)
    const line = String(log.mock.calls[0]![0])
    expect(line).toMatch(/^\[acira-failure-shape\] status=404 type=\S+ code=teapot_busy words="zorp # quux/)
    expect(line).not.toContain(KEY)
    expect(line).not.toContain('secret.example')
    expect(line).not.toMatch(/12345/)
  })
  it('describeFailureShape never prints more than 120 characters of the words', () => {
    expect(describeFailureShape({ message: 'a '.repeat(500) })).toMatch(/words="[^"]{0,120}"$/)
  })
})

describe('the one-time repairs of a refused request', () => {
  afterEach(() => resetRequestRepairs())
  const tool = (name: string) => ({ type: 'function', function: { name, description: 'd', parameters: { type: 'object', required: ['q'], properties: { q: { type: 'string', pattern: '^[a-z]+$', format: 'uri' } } } } })
  const history = [
    { role: 'system', content: 'Never send money without asking.' },
    { role: 'user', content: 'Find the price.' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search', arguments: '{"q":"x"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'result of the search' },
    { role: 'user', content: 'Now open the first result.' },
  ]
  const request = (extra: Record<string, unknown> = {}) => ({ model: 'm', messages: history, tools: [tool('search'), tool('open')], tool_choice: 'auto', temperature: 0.7, max_tokens: 65536, ...extra })

  const toolFacts = (b: Record<string, unknown>) => ({
    toolNames: (b.tools as Array<{ function: { name: string; parameters: { required: string[] } } }>).map((t) => `${t.function.name}:${t.function.parameters.required.join(',')}`),
    toolChoice: b.tool_choice,
    calls: (b.messages as Array<Record<string, unknown>>).filter((m) => m.role === 'assistant' || m.role === 'tool'),
    system: (b.messages as Array<Record<string, unknown>>).filter((m) => m.role === 'system'),
  })

  it('drops a setting the model does not know (temperature) and nothing else', () => {
    const plan = planRepair(400, JSON.stringify({ error: { message: "Unsupported parameter: 'temperature' is not supported with this model.", param: 'temperature', code: 'unsupported_parameter' } }), request())!
    expect(plan.kind).toBe('drop_param')
    expect('temperature' in plan.body).toBe(false)
    expect(toolFacts(plan.body)).toEqual(toolFacts(request()))
  })
  it('renames max_tokens to max_completion_tokens when the provider says so, same value', () => {
    const plan = planRepair(400, "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", request())!
    expect(plan.body.max_completion_tokens).toBe(65536)
    expect('max_tokens' in plan.body).toBe(false)
  })
  it('lowers the reply limit to what the provider says it can give, and never raises it', () => {
    const plan = planRepair(400, 'max_tokens is too large: 65536. This model supports at most 32768 completion tokens.', request())!
    expect(plan.kind).toBe('clamp_output')
    expect(plan.body.max_tokens).toBe(32768)
    expect(planRepair(400, 'max_tokens is too large: 100. This model supports at most 32768 completion tokens.', request({ max_tokens: 100 }))).toBeUndefined()
  })
  it('a credit-limited answer lowers the limit to the affordable budget minus a margin of 64', () => {
    const plan = planRepair(402, 'This request requires more credits, or fewer max_tokens. You requested up to 128000 tokens, but can only afford 81664.', request({ max_tokens: 128000 }))!
    expect(plan.body.max_tokens).toBe(81664 - 64)
  })
  it('a plain 429 throttle with a "limited to" sentence is never read as an output cap', () => {
    expect(planRepair(429, 'You are limited to 100 requests per minute', request())).toBeUndefined()
  })
  it('joins two user messages in a row for a strict chat template, text kept whole and in order', () => {
    const doubled = request({ messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'first' }, { role: 'user', content: 'second' }, { role: 'assistant', content: 'a' }] })
    const plan = planRepair(400, 'Conversation roles must alternate user/assistant/user/assistant', doubled)!
    expect(plan.kind).toBe('merge_roles')
    expect(plan.body.messages).toEqual([{ role: 'system', content: 's' }, { role: 'user', content: 'first\n\nsecond' }, { role: 'assistant', content: 'a' }])
  })
  it('never merges across a tool result, an assistant message, or a system line', () => {
    const r = mergeAdjacentUserMessages(history)
    expect(r.merged).toBe(0)
    expect(r.messages).toEqual(history)
  })
  it('removes only the pattern / format keywords of the tool descriptions: names, required lists, the tool list and the tool choice are the same', () => {
    const plan = planRepair(400, 'error parsing grammar: json-schema-to-grammar failed on pattern', request())!
    expect(plan.kind).toBe('strip_schema')
    expect(toolFacts(plan.body)).toEqual(toolFacts(request()))
    expect(JSON.stringify(plan.body.tools)).not.toMatch(/"pattern"|"format"/)
    expect(JSON.stringify(plan.body.tools)).toMatch(/"type":"string"/)
    expect(stripSchemaKeywords({ tools: [{ function: { parameters: { properties: { pattern: { type: 'object' } } } } }] }).stripped).toBe(0) // a property NAMED pattern is not the keyword
  })
  it('refuses to touch anything that is not a tuning setting: tools, tool choice, messages, the model', () => {
    for (const p of ['tools', 'tool_choice', 'messages', 'model', 'stream', 'response_format', 'system']) {
      expect(DROPPABLE_PARAMS.has(p), p).toBe(false)
      expect(planRepair(400, `Unsupported parameter: '${p}'`, request()), p).toBeUndefined()
    }
  })

  it('every repair keeps every tool call and tool result exactly once, the system line verbatim, and never raises a limit', () => {
    const answers: Array<[number, string]> = [
      [400, "Unsupported parameter: 'temperature' is not supported with this model."],
      [400, 'max_tokens is too large: 65536. This model supports at most 32768 completion tokens.'],
      [400, 'error parsing grammar'],
      [400, 'Conversation roles must alternate'],
    ]
    for (const [status, text] of answers) {
      const req = request({ messages: [...history.slice(0, 2), { role: 'user', content: 'extra' }, ...history.slice(2)] })
      const plan = planRepair(status, text, req)
      expect(plan, text).toBeDefined()
      const ids = (plan!.body.messages as Array<{ tool_calls?: Array<{ id: string }>; tool_call_id?: string }>).flatMap((m) => [...(m.tool_calls?.map((c) => c.id) ?? []), ...(m.tool_call_id ? [m.tool_call_id] : [])])
      expect(ids, text).toEqual(['call_1', 'call_1']) // the call and its result, once each
      expect((plan!.body.messages as Array<{ role: string; content: string }>)[0]).toEqual({ role: 'system', content: 'Never send money without asking.' })
      expect(Number(plan!.body.max_tokens ?? plan!.body.max_completion_tokens)).toBeLessThanOrEqual(65536)
      expect((plan!.body.tools as unknown[]).length).toBe(2)
    }
  })
})

describe('the fetch wrapper: one repeat, learned per model, everything else untouched', () => {
  afterEach(() => resetRequestRepairs())
  const body = (extra: Record<string, unknown> = {}) => JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], temperature: 0.7, max_tokens: 100, ...extra })
  const answer = (status: number, text: string) => new Response(text, { status, headers: { 'content-type': 'application/json' } })
  const refuseTemp = JSON.stringify({ error: { message: "Unsupported parameter: 'temperature'", param: 'temperature' } })

  it('repeats a refused request once without the refused setting, then sends later requests of that model without it', async () => {
    const seen: Array<Record<string, unknown>> = []
    const base = vi.fn(async (_u: unknown, init?: { body?: unknown }) => {
      const b = JSON.parse(String(init?.body)) as Record<string, unknown>
      seen.push(b)
      return 'temperature' in b ? answer(400, refuseTemp) : answer(200, '{"ok":true}')
    })
    const f = requestRepairFetch(base as unknown as typeof fetch, { kind: 'openai-compatible', model: 'm' })
    const r1 = await f('https://x.invalid', { method: 'POST', body: body() })
    expect(r1.status).toBe(200)
    expect(base).toHaveBeenCalledTimes(2)
    expect('temperature' in seen[1]!).toBe(false)
    const r2 = await f('https://x.invalid', { method: 'POST', body: body() })
    expect(r2.status).toBe(200)
    expect(base).toHaveBeenCalledTimes(3) // learned: one call
    expect(seen[2]!.messages).toEqual(seen[0]!.messages)
  })
  it('does not repeat twice: a second refusal is returned as it is', async () => {
    const base = vi.fn(async () => answer(400, refuseTemp))
    const f = requestRepairFetch(base as unknown as typeof fetch, { kind: 'openai-compatible', model: 'm2' })
    const r = await f('https://x.invalid', { method: 'POST', body: body() })
    expect(r.status).toBe(400)
    expect(base).toHaveBeenCalledTimes(2)
  })
  it('leaves an answer it cannot repair, a success and a server error untouched (one call)', async () => {
    for (const [status, text] of [[400, 'Bad Request'], [200, '{}'], [500, 'oops'], [401, 'no']] as const) {
      const base = vi.fn(async () => answer(status, text))
      const f = requestRepairFetch(base as unknown as typeof fetch, { kind: 'k', model: `m-${status}` })
      expect((await f('https://x.invalid', { method: 'POST', body: body() })).status).toBe(status)
      expect(base).toHaveBeenCalledTimes(1)
    }
  })
  it('a body that is not JSON is passed through untouched', async () => {
    const base = vi.fn(async () => answer(400, refuseTemp))
    const f = requestRepairFetch(base as unknown as typeof fetch, { kind: 'k', model: 'm-nj' })
    await f('https://x.invalid', { method: 'POST', body: 'not json' })
    expect(base).toHaveBeenCalledTimes(1)
  })
})

describe('no executed tool call is ever repeated by a recovery', () => {
  it('the notes of the two run-level recoveries tell the model that finished work is done', () => {
    expect(overflowNote(3)).toMatch(/do not repeat actions that already succeeded/)
    expect(resumeNote({ code: 'rate_limited', retryable: true }, 3)).toMatch(/do not repeat actions that already succeeded/)
  })
  it('a repair acts on the refused HTTP request: a request that was refused never reached a model, so no tool ran for it', () => {
    // the only code that sends a repaired request is requestRepairFetch (above): it has no access to tools, a dispatcher or a run
    const verdict = classifyFailure({ message: "Unsupported parameter: 'temperature'", status: 400 })
    expect(DECISION_BY_REASON[verdict.reason].action).toMatch(/^(fail|repair_request)$/)
  })
})
