// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/agent/chat-error.ts and packages/shared/src/schemas/chat-error.ts, AGPL-3.0-or-later; modified for Acira.
//
// Classifies a failed LLM turn into a ChatError envelope. The AI SDK masks stream errors by
// default ("An error occurred."); in Acira the "server" is the user's own Electron main process
// using the user's own key, so we classify instead and keep raw upstream text redacted and capped
// behind `details`. EVERY string that leaves this module is run through redactText, and callers
// may pass the provider's API key as an exact-match secret.

import { APICallError, InvalidPromptError, LoadAPIKeyError, NoSuchModelError } from '@ai-sdk/provider'
import { RetryError, StreamProviderError } from 'ai'
import { CHAIN_REFUSED_MESSAGE, isChainRefused } from './chain-refused'
import { errorToText, redactText } from './redact'
import { classifyLimit, findProviderQuota, ProviderQuotaError, providerLabel, type QuotaKind } from './quota'
import { findModelStall } from './stall-guard'
import { classifyFailure, isOutputCapError, providerRetryAfterSeconds, resetDelayFromMessage, type FailureInput } from './failure-classifier'
import { DECISION_BY_REASON, MALFORMED_TOOL_CALL, type RecoveryAction } from './failure-decisions'

export const CHAT_ERROR_CODES = [
  'rate_limited', // provider 429
  'auth_failed', // 401/403 - key or token rejected
  'provider_config', // missing/invalid provider setup, caught before streaming
  'context_length', // prompt exceeded the model's window
  'content_filter', // upstream refused the content
  'connection_failed', // provider unreachable
  'provider_unavailable', // 5xx, overloaded, or upstream outage
  'timeout', // our own timeout fired (test connection, structured call)
  'aborted', // the run was cancelled (Stop)
  'unknown',
] as const

export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number]

export interface ChatError {
  code: ChatErrorCode
  /** Card heading, e.g. 'Rate limited'. */
  title: string
  /** One user-facing sentence explaining what happened. Already redacted. */
  message: string
  /** Whether retrying the same request could plausibly succeed. */
  retryable: boolean
  provider?: string
  statusCode?: number
  retryAfterSeconds?: number
  /** Redacted upstream text, shown behind a disclosure. */
  details?: string
  /** HERMES-DATA: the failure category the classifier read (providers/failure-classifier.ts), set only for answers it recognised. */
  reason?: string
  /** HERMES-DATA: the one decision the runtime may take besides ending (providers/failure-decisions.ts); only `next_model` is read by the fallback chain. */
  recovery?: RecoveryAction
}

export interface ChatErrorContext {
  provider?: string
  /** Exact-match secrets (the API key in use) scrubbed from every string in the result. */
  secrets?: ReadonlyArray<string | undefined | null>
}

// `details` carries the full scrubbed upstream error so the card can show it. Bounded so a
// pathological body cannot flood the IPC channel.
const DETAILS_MAX_LENGTH = 20_000
const MESSAGE_MAX_LENGTH = 1_000

function scrub(ctx: ChatErrorContext, text: string): string {
  return redactText(text, { secrets: ctx.secrets })
}

function toDetails(ctx: ChatErrorContext, text: string | undefined): string | undefined {
  if (!text) return undefined
  const redacted = scrub(ctx, text).trim()
  if (!redacted) return undefined
  return redacted.length > DETAILS_MAX_LENGTH ? `${redacted.slice(0, DETAILS_MAX_LENGTH)}…` : redacted
}

/** Upstream text reaches the user, so it gets the same scrub as `details` (and a length cap). */
function safeMessage(ctx: ChatErrorContext, text: string, fallback: string): string {
  const redacted = scrub(ctx, text).trim()
  if (!redacted) return fallback
  return redacted.length > MESSAGE_MAX_LENGTH ? `${redacted.slice(0, MESSAGE_MAX_LENGTH)}…` : redacted
}

/**
 * The upstream body is the actionable evidence a generic gateway message hides (OpenRouter wraps
 * the real reason in `metadata.raw`). Prefer the response body (pretty-printed when JSON), then
 * the structured `data.raw`, then the message.
 */
function upstreamDetails(ctx: ChatErrorContext, error: APICallError): string | undefined {
  if (error.responseBody) {
    try {
      return toDetails(ctx, JSON.stringify(JSON.parse(error.responseBody), null, 2))
    } catch {
      return toDetails(ctx, error.responseBody)
    }
  }
  const raw = (error.data as { raw?: unknown } | undefined)?.raw
  if (raw !== undefined) return toDetails(ctx, JSON.stringify(raw, null, 2))
  return toDetails(ctx, error.message)
}

function retryAfterSeconds(error: APICallError): number | undefined {
  const headers = error.responseHeaders
  // Some services (Azure OpenAI) send BOTH: `retry-after-ms` is in milliseconds, `retry-after` in seconds; each is read as what it is. A wait is never longer than 10 minutes here.
  const ms = Number(headers?.['retry-after-ms'])
  if (Number.isFinite(ms) && ms > 0) return Math.min(Math.ceil(ms / 1000), 600)
  const sec = Number(headers?.['retry-after'])
  if (Number.isFinite(sec) && sec > 0) return Math.min(Math.ceil(sec), 600)
  // HERMES-DATA: the other ways a service names its wait: an HTTP date in Retry-After, a retry_after / resets_in_seconds field of the body, "retry after 12 s" / "resets in 4hr 5min" in the words
  let body: unknown
  try {
    body = error.responseBody ? JSON.parse(error.responseBody) : undefined
  } catch {
    body = undefined
  }
  const named = providerRetryAfterSeconds(headers, body) ?? resetDelayFromMessage(`${error.message} ${error.responseBody ?? ''}`.slice(0, 4000))
  return named !== undefined && named > 0 ? Math.min(Math.ceil(named), 600) : undefined
}

/** Words a vendor uses when it rejects the KEY itself (never a missing model or a bad request body). */
const KEY_REJECTED =
  /(?:incorrect|invalid|wrong|bad|unknown|expired|revoked)\s+(?:api[\s_-]*key|authentication|credentials?|access[\s_-]*token|bearer)|api[\s_-]*key\s+(?:is\s+)?(?:not\s+valid|invalid|incorrect|expired|revoked|missing)|unauthenticated request|authentication (?:fails|failed|required|error)|(?:missing|no)\s+(?:bearer\s+)?authentication|could not validate your (?:token|refresh token)|token (?:is )?(?:expired|invalid)/i

/** I1: the subscription fetch marks a plan-limit 429 (providers/subscriptions/fetch.ts limitResponse). */
const isSubscriptionLimit = (error: APICallError): boolean => /"reason":"subscription_limit"/.test(error.responseBody ?? '')

const QUOTA_TITLES: Record<QuotaKind, string> = { daily: 'Daily limit used up', credit: 'Out of credit', limit: 'Usage limit reached' }

function quotaChatError(kind: QuotaKind, message: string, statusCode: number | undefined, retryAfter: number | undefined, ctx: ChatErrorContext, body?: string): ChatError {
  return {
    code: 'rate_limited',
    title: QUOTA_TITLES[kind],
    message: safeMessage(ctx, message, 'The model provider says your limit is used up. Switch to another model, or try again later.'),
    retryable: false,
    provider: ctx.provider,
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(retryAfter ? { retryAfterSeconds: retryAfter } : {}),
    ...(body ? { details: toDetails(ctx, body) } : {}),
  }
}

function fromApiCallError(error: APICallError, ctx: ChatErrorContext): ChatError {
  const base = {
    provider: ctx.provider,
    statusCode: error.statusCode,
    details: upstreamDetails(ctx, error),
  }
  // Q-REL: the same quota classification for an error that did not pass through quotaGuardFetch (a custom model, a gateway), and Google's
  // per-minute retry delay (it is in the body's RetryInfo, not in a header) for the backoff
  const limit = classifyLimit(error.statusCode, error.responseBody, error.responseHeaders)
  if (limit?.quota && !isSubscriptionLimit(error)) {
    const sentence = new ProviderQuotaError({ quota: limit.quota, provider: providerLabel(ctx.provider), statusCode: error.statusCode ?? 429, ...(limit.retryAfterSeconds ? { retryAfterSeconds: limit.retryAfterSeconds } : {}) }).message
    return quotaChatError(limit.quota, sentence, error.statusCode, limit.retryAfterSeconds, ctx, error.responseBody)
  }
  // R101 INT-REAL: not every vendor answers a wrong key with 401. Real answers, 21 Nov 2026, to a made-up key: xAI and Gemini say 400 ("Incorrect API key provided",
  // "API key not valid. Please pass a valid API key."), Vercel's AI Gateway says "Unauthenticated request" (found by test/providers/real-endpoints.test.ts). A key problem
  // read as "something went wrong" sends the person hunting for a bug instead of to the key box.
  if ((error.statusCode === 400 || error.statusCode === 404 || error.statusCode === 422 || error.statusCode === 401 || error.statusCode === 403) && KEY_REJECTED.test(`${error.message} ${error.responseBody ?? ''}`)) {
    return {
      ...base,
      code: 'auth_failed',
      title: 'Authentication failed',
      message: safeMessage(ctx, error.message, 'The provider rejected your credentials. Check your API key in AI settings.'),
      retryable: false,
    }
  }
  // HERMES-DATA: a 401 / 403 / 429 the classifier reads as something more specific than "key rejected" / "rate limited" (a firewall page, a safety guard, a data policy, a long-context gate, an
  // overloaded service behind a 429, a model the account cannot use) takes that card and decision instead
  if (error.statusCode === 401 || error.statusCode === 403 || error.statusCode === 429) {
    const input = failureInputOf(error, ctx)
    const verdict = classifyFailure(input)
    if (OVERRIDES_AUTH_AND_RATE.has(verdict.reason)) {
      const specific = fromFailure(input, ctx, { ...base, rawText: input.message, providerText: error.message })
      if (specific) return specific
    }
  }
  switch (error.statusCode) {
    case 401:
    case 403:
      return {
        ...base,
        code: 'auth_failed',
        title: 'Authentication failed',
        message: safeMessage(ctx, error.message, 'The provider rejected your credentials. Check your API key in AI settings.'),
        retryable: false,
      }
    case 429:
      return {
        ...base,
        code: 'rate_limited',
        // I1: an AI subscription's plan limit (resets in minutes or hours) is not cured by retrying: say so at once (fallback chains still switch on the code)
        title: isSubscriptionLimit(error) ? 'Plan limit reached' : 'Rate limited',
        message: safeMessage(ctx, error.message, 'The provider is rate limiting requests. Wait a moment and try again.'),
        retryable: !isSubscriptionLimit(error),
        retryAfterSeconds: retryAfterSeconds(error) ?? limit?.retryAfterSeconds,
      }
    case 413:
      return {
        ...base,
        code: 'context_length',
        title: 'Conversation too long',
        message: safeMessage(
          ctx,
          error.message,
          'This conversation exceeded the model context window. Start a new chat or pick a model with a larger window.',
        ),
        retryable: false,
      }
    default:
      break
  }

  if (error.statusCode !== undefined && error.statusCode >= 500) {
    return {
      ...base,
      code: 'provider_unavailable',
      title: 'Provider unavailable',
      message: safeMessage(ctx, error.message, 'The model provider returned a server error. This is usually temporary.'),
      retryable: true,
      // EXEC2 port E: a 503 / 529 that names its own wait (Retry-After) is honoured by the run's backoff (runtime/resume.ts)
      ...(retryAfterSeconds(error) ? { retryAfterSeconds: retryAfterSeconds(error) } : {}),
    }
  }

  // R101 BE-2: the SDK wraps a refused / unresolvable / dropped connection as an APICallError with NO status ("Cannot connect to API: fetch failed",
  // the real reason in the cause). That is a connection problem, not "something went wrong": a wrong address or a server that is down is the commonest
  // thing a new provider's check meets, and the fallback chain switches on the code.
  // The same when the answer had started with a 2xx and then broke ("Failed to process successful response", the real reason in the cause: the other side closed the stream): a stream cut in the middle is a dropped connection.
  if (error.statusCode === undefined || (error.statusCode >= 200 && error.statusCode < 300)) {
    const cause = error.cause as { message?: unknown; code?: unknown; cause?: { message?: unknown; code?: unknown } } | undefined
    const text = [error.message, typeof cause?.message === 'string' ? cause.message : '', typeof cause?.code === 'string' ? cause.code : '', typeof cause?.cause?.message === 'string' ? cause.cause.message : '', typeof cause?.cause?.code === 'string' ? cause.cause.code : ''].join(' ')
    const matched = fromMessage(text, ctx)
    if (matched?.code === 'connection_failed' || matched?.code === 'timeout') return { ...matched, details: base.details ?? matched.details }
  }

  // EXEC3 port 3: Anthropic ("prompt is too long: N tokens > M maximum") and OpenAI ("context_length_exceeded") answer a request that does not fit with a plain 400 / 422:
  // the words, not the status, say so (Hermes classifies by the same patterns)
  // HERMES-DATA: every other shape goes through the Hermes classifier (generated tables, providers/failure-classifier.ts): a 400 that says "does not fit", a 404 for a model the provider does not have,
  // a refused setting, a 403 that a firewall wrote... Each reads as its own card; what it does not recognise stays "unknown" with the provider's own sentence, and the shape is logged under the QA switch.
  const input = failureInputOf(error, ctx)
  const classified = fromFailure(input, ctx, { ...base, rawText: input.message, providerText: error.message })
  if (classified) return classified
  noteUnknownShape(input, ctx)
  return {
    ...base,
    code: 'unknown',
    title: 'Something went wrong',
    message: unknownSentence(ctx, error.message, 'The model request failed.'),
    retryable: error.isRetryable,
  }
}

/** The classifier's input for an API error: status, the words, the parsed body, the headers, the class name. */
function failureInputOf(error: APICallError, ctx?: ChatErrorContext): FailureInput {
  let body: unknown
  try {
    body = error.responseBody ? JSON.parse(error.responseBody) : undefined
  } catch {
    body = undefined
  }
  const text = typeof body === 'object' && body !== null ? error.message : `${error.message} ${error.responseBody ?? ''}`
  return {
    message: text.slice(0, 4000),
    ...(error.statusCode !== undefined ? { status: error.statusCode } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(error.responseHeaders ? { headers: error.responseHeaders } : {}),
    errorType: error.name,
    ...(ctx?.provider ? { provider: ctx.provider } : {}),
  }
}

/** Reasons that win over the plain 401 / 403 / 429 cards. */
const OVERRIDES_AUTH_AND_RATE: ReadonlySet<string> = new Set(['upstream_blocked', 'guardrail_blocked', 'content_policy_blocked', 'data_policy_denied', 'long_context_tier', 'upstream_rate_limit', 'model_not_found', 'model_entitlement', 'provider_policy_blocked'])

/** Reasons where the provider's own sentence is more useful than the table's words (it names the model or the setting). */
const SENTENCE_REASONS: ReadonlySet<string> = new Set(['format_error', 'model_not_found', 'model_entitlement', 'provider_policy_blocked', 'image_too_large', 'image_corrupt', 'multimodal_tool_content_unsupported', 'reasoning_mandatory', 'role_alternation', 'grammar_pattern', 'oauth_long_context_beta_forbidden'])

/** HERMES-DATA: the ChatError for a failure the classifier recognised (its decision row in failure-decisions.ts); null for "unknown". */
function fromFailure(input: FailureInput, ctx: ChatErrorContext, base: { provider?: string; statusCode?: number; details?: string; rawText: string; providerText?: string }): ChatError | null {
  const verdict = classifyFailure({ ...input, ...(ctx.provider ? { provider: ctx.provider } : {}) })
  if (verdict.reason === 'unknown') return null
  let decision = DECISION_BY_REASON[verdict.reason]
  if (verdict.reason === 'format_error' && verdict.context.malformed_tool_args) decision = MALFORMED_TOOL_CALL
  // "max_tokens too large" is about the REPLY, not the history: compressing would loop on the same limit
  if (decision.action === 'compress_retry' && isOutputCapError(base.rawText)) {
    decision = { action: 'fail', code: 'unknown', title: 'Reply length refused', message: 'The model refused the length of reply that was asked for. Pick another model, or try again.', retryable: false }
  }
  // the provider's own plain sentence says which model / setting / part it refused: it replaces the table's general words for these reasons (developer-speak never does)
  let message = decision.message
  if (base.providerText && SENTENCE_REASONS.has(verdict.reason) && decision !== MALFORMED_TOOL_CALL) {
    const clean = scrub(ctx, base.providerText).replace(/\s+/g, ' ').trim()
    if (clean && clean.length <= 240 && !looksTechnical(clean)) message = clean
  }
  const wait = typeof verdict.context.reset_in_seconds === 'number' ? Math.min(Math.ceil(verdict.context.reset_in_seconds), 600) : undefined
  return {
    code: decision.code,
    title: decision.title,
    message,
    retryable: decision.retryable,
    provider: ctx.provider ?? base.provider,
    ...(base.statusCode !== undefined ? { statusCode: base.statusCode } : {}),
    ...(base.details ? { details: base.details } : {}),
    ...(decision.code === 'rate_limited' && wait ? { retryAfterSeconds: wait } : {}),
    reason: verdict.reason,
    ...(decision.action === 'next_model' ? { recovery: decision.action } : {}),
  }
}

/** One plain sentence with the provider's own short words (scrubbed); developer-speak and long dumps become the plain problem sentence (the raw text stays in details and in the log). */
function unknownSentence(ctx: ChatErrorContext, text: string, fallback: string): string {
  const clean = scrub(ctx, text).replace(/\s+/g, ' ').trim()
  if (!clean) return fallback
  if (looksTechnical(clean) || clean.length > 240) return PLAIN_PROBLEM
  return clean
}

/**
 * HERMES-DATA, QA runs only (ACIRA_QA_RUN=1): the SHAPE of an answer no pattern recognised, so the table can grow. Status, class name, the body's code, and at most 120 characters of the
 * words with every number, long token and address replaced. Never the key, never the body.
 */
export function describeFailureShape(input: FailureInput, ctx: ChatErrorContext = {}): string {
  const body = input.body as { error?: { code?: unknown; type?: unknown }; code?: unknown } | undefined
  const code = [body?.error?.code, body?.error?.type, body?.code].find((c): c is string => typeof c === 'string')
  const words = scrub(ctx, input.message)
    .replace(/https?:\/\/\S+/gi, '<url>')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/[A-Za-z0-9_\-]{24,}/g, '<token>')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return `status=${input.status ?? '-'} type=${input.errorType ?? '-'} code=${(code ?? '-').slice(0, 40).replace(/[^\w.:-]/g, '_')} words="${words}"`
}

function noteUnknownShape(input: FailureInput, ctx: ChatErrorContext): void {
  if (process.env.ACIRA_QA_RUN !== '1') return
  try {
    console.log(`[acira-failure-shape] ${describeFailureShape(input, ctx)}`)
  } catch {
    /* a log line is never a failure */
  }
}

/** True when the Hermes classifier reads this text as a request that does not fit the window (and not as a too-long reply). */
function isTooLongText(lower: string): boolean {
  const r = classifyFailure({ message: lower }).reason
  return (r === 'context_overflow' || r === 'payload_too_large') && !isOutputCapError(lower)
}

/** Last-resort rungs for errors that carry no structured evidence at all. */
function fromMessage(message: string, ctx: ChatErrorContext): ChatError | null {
  const lower = message.toLowerCase()

  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('aborted due to timeout')) {
    return {
      code: 'timeout',
      title: 'Timed out',
      message: 'The model provider did not respond in time.',
      retryable: true,
      provider: ctx.provider,
      details: toDetails(ctx, message),
    }
  }

  // EXEC2 port E (FAILCLASS: three tasks died on "overloaded" with no retry): an overloaded / unavailable service that arrives as words only (an in-stream error
  // event, a gateway page, an error that lost its status) is the same temporary 5xx as one that carried the number.
  if (/\b(?:overloaded|overloaded_error|server_error|internal server error|service unavailable|service_unavailable|bad gateway|gateway time-?out|temporarily unavailable)\b/i.test(lower)) {
    return {
      code: 'provider_unavailable',
      title: 'Provider unavailable',
      message: 'The model provider is busy or unavailable. This is usually temporary.',
      retryable: true,
      provider: ctx.provider,
      details: toDetails(ctx, message),
    }
  }

  if (
    lower.includes('failed to fetch') ||
    // EXEC2 port E: a stream cut short (the other side closed it) is a dropped connection, retried like one
    lower.includes('socket hang up') ||
    lower.includes('other side closed') ||
    lower.includes('premature close') ||
    lower.includes('und_err_socket') ||
    lower.includes('econnaborted') ||
    lower.includes('epipe') ||
    lower === 'terminated' ||
    lower.includes('fetch failed') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('econnreset') ||
    lower.includes('network error') ||
    // our own sentence for a sign-in server that could not be reached ("Could not reach auth.example.com. Check your connection and try again.")
    lower.includes('could not reach ')
  ) {
    return {
      code: 'connection_failed',
      title: 'Connection failed',
      message: 'Could not reach the model provider. Check your network connection and any local provider URL.',
      retryable: true,
      provider: ctx.provider,
      details: toDetails(ctx, message),
    }
  }

  // HERMES-DATA: the ways providers say "the request does not fit" come from the generated Hermes table (all 29 patterns, in the classifier's own order of checks: a throttle, a memory ceiling or a
  // too-large REPLY is never read as overflow). The two spellings below are code names Hermes reads from the body's code field, not from the words.
  if (isTooLongText(lower) || lower.includes('context_length_exceeded') || lower.includes('maximum number of input tokens')) {
    return {
      code: 'context_length',
      title: 'Conversation too long',
      message: 'This conversation exceeded the model context window. Start a new chat or pick a model with a larger window.',
      retryable: false,
      provider: ctx.provider,
      details: toDetails(ctx, message),
    }
  }

  if (lower.includes('content filter') || lower.includes('content_filter') || lower.includes('content policy')) {
    return {
      code: 'content_filter',
      title: 'Content was rejected',
      message: 'The provider rejected the content being sent or generated. Try rephrasing and send it again.',
      retryable: false,
      provider: ctx.provider,
      details: toDetails(ctx, message),
    }
  }

  if (
    lower.includes('requires apikey') ||
    lower.includes('requires baseurl') ||
    lower.includes('requires a model') ||
    lower.includes('paste it again in ai settings') ||
    lower.includes('api key is required') ||
    lower.includes('is required for')
  ) {
    return {
      code: 'provider_config',
      title: 'Provider not configured',
      message: safeMessage(ctx, message, 'This provider is not fully configured.'),
      retryable: false,
      provider: ctx.provider,
      details: toDetails(ctx, message),
    }
  }

  return null
}

/** The status a provider's own error type or code stands for, when the stream event carried none. */
function statusOfStreamError(type: unknown, code: unknown): number | undefined {
  const words = `${typeof type === 'string' ? type : ''} ${typeof code === 'string' || typeof code === 'number' ? code : ''}`.toLowerCase()
  if (/insufficient_quota|rate_limit|too_many_requests|resource_exhausted|\brequests\b|\btokens\b/.test(words)) return 429
  if (/overloaded|server_error|api_error|internal_error|service_unavailable|unavailable|bad_gateway|gateway_timeout|temporarily/.test(words)) return 503
  if (/authentication|invalid_api_key|unauthorized|unauthenticated/.test(words)) return 401
  if (/permission|forbidden/.test(words)) return 403
  if (/not_found|model_not_found/.test(words)) return 404
  if (/context_length|invalid_request|bad_request|invalid_argument/.test(words)) return 400
  return undefined
}

function safeJson(v: unknown): string | undefined {
  try {
    const text = JSON.stringify(v)
    return typeof text === 'string' ? text.slice(0, 20_000) : undefined
  } catch {
    return undefined
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'ResponseAborted')
}

/** Maps any thrown value onto the envelope the panel renders. Never contains a secret. */
export function toChatError(error: unknown, ctx: ChatErrorContext = {}): ChatError {
  // R101 W-GAPS-B2: the fallback chain refused to hand a task that holds pages of a site that stays on this computer to a model that is not on it (providers/chain-refused.ts)
  if (isChainRefused(error)) {
    return { code: 'provider_config', title: 'Kept on this computer', message: CHAIN_REFUSED_MESSAGE, retryable: false, provider: ctx.provider }
  }
  // Q-REL: our own stall guard fired (stall-guard.ts), possibly wrapped by the SDK ("Failed to process successful response", RetryError):
  // a retryable timeout in plain words, whatever the wrapper says.
  const stall = findModelStall(error)
  if (stall) {
    return {
      code: 'timeout',
      title: "The model isn't responding",
      message: stall.phase === 'first_byte' ? `The model isn't responding (no reply in ${Math.round(stall.waitedMs / 1000)} s).` : `The model isn't responding (it stopped sending for ${Math.round(stall.waitedMs / 1000)} s).`,
      retryable: true,
      provider: ctx.provider,
    }
  }
  // Q-REL: a used-up daily quota / credit (quota.ts): not retryable, the provider's limit and reset in plain words. The code stays
  // `rate_limited` so a configured fallback model still takes over and the connection test still reports "quota exceeded".
  const quota = findProviderQuota(error)
  if (quota) return quotaChatError(quota.quota, quota.message, quota.statusCode, quota.retryAfterSeconds, ctx, quota.responseBody)
  // Audit 99 ERR-3: the SDK can re-raise the stream's own error text as a plain Error (seen after a tool step: the RetryError is classified, then an
  // Error whose message IS that envelope arrives and used to overwrite it as "unknown"). An envelope keeps its classification.
  if (error instanceof Error && !APICallError.isInstance(error) && typeof error.message === 'string' && error.message.startsWith('{"error"')) {
    const own = parseChatError(error.message)
    if (own) return own
  }
  // The SDK wraps exhausted retries; the last failure is the informative one.
  if (RetryError.isInstance(error)) {
    return toChatError(error.lastError ?? error.errors.at(-1), ctx)
  }

  if (APICallError.isInstance(error)) return fromApiCallError(error, ctx)

  // An error the provider sent INSIDE a stream that had already started (OpenAI `server_error`, Anthropic `overloaded_error`, a rate limit or a quota event): the SDK keeps its type, code and status, which the words
  // alone do not carry. It is read as the answer to a request with that status, so every rule above applies to it.
  if (StreamProviderError.isInstance(error)) {
    const status = error.statusCode ?? statusOfStreamError(error.type, error.code)
    if (status !== undefined) {
      const body = error.data !== undefined && error.data !== null ? safeJson(error.data) : safeJson({ error: { message: error.message, type: error.type, code: error.code } })
      return fromApiCallError(new APICallError({ message: error.message, url: 'https://provider.invalid/stream', requestBodyValues: {}, statusCode: status, ...(body ? { responseBody: body } : {}), isRetryable: error.isRetryable }), ctx)
    }
  }

  if (LoadAPIKeyError.isInstance(error) || NoSuchModelError.isInstance(error)) {
    return {
      code: 'provider_config',
      title: 'Provider not configured',
      message: safeMessage(ctx, error.message, 'This provider is not fully configured.'),
      retryable: false,
      provider: ctx.provider,
      details: toDetails(ctx, error.message),
    }
  }

  if (InvalidPromptError.isInstance(error)) {
    return {
      code: 'context_length',
      title: 'Message could not be sent',
      message: safeMessage(ctx, error.message, 'This message could not be sent.'),
      retryable: false,
      provider: ctx.provider,
      details: toDetails(ctx, error.message),
    }
  }

  if (isAbortError(error)) {
    return {
      code: 'aborted',
      title: 'Stopped',
      message: 'The request was cancelled.',
      retryable: false,
      provider: ctx.provider,
    }
  }

  const message = errorToText(error)
  const matched = fromMessage(message, ctx)
  if (matched) return matched
  // HERMES-DATA: words only (a plain Error from a stream, a gateway page): the same classifier, by the words and the class name
  const wordsOnly: FailureInput = { message: message.slice(0, 4000), ...(error instanceof Error ? { errorType: error.name } : {}) }
  const recognised = fromFailure(wordsOnly, ctx, { rawText: message, providerText: message, details: toDetails(ctx, message) })
  if (recognised) return recognised
  noteUnknownShape(wordsOnly, ctx)

  return {
    code: 'unknown',
    title: 'Something went wrong',
    // developer-speak ("Invalid input for tool fill_saved_card ... itemId") never reaches the person; the raw text stays in details
    message: looksTechnical(message) ? PLAIN_PROBLEM : safeMessage(ctx, message, 'An unexpected error occurred.'),
    retryable: true,
    provider: ctx.provider,
    details: toDetails(ctx, message),
  }
}

/** Serialized form for the `errorText` field of a UI message stream `error` chunk. */
export function serializeChatError(error: ChatError): string {
  return JSON.stringify({ error })
}

/** Parses an `errorText` back into a ChatError; null for anything that is not an envelope. */
export function parseChatError(text: string): ChatError | null {
  try {
    const parsed = JSON.parse(text) as { error?: Partial<ChatError> }
    const e = parsed?.error
    if (!e || typeof e !== 'object') return null
    if (typeof e.code !== 'string' || !(CHAT_ERROR_CODES as readonly string[]).includes(e.code)) return null
    if (typeof e.title !== 'string' || typeof e.message !== 'string') return null
    return e as ChatError
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------
// Plain words for the person (dogfood round 4): tool and parameter jargon must never reach the chat.
// ---------------------------------------------------------------------------------------------

/** Words that only developers use: parameter / schema / validation / stack-trace talk, internal tool names and ids. */
const TECHNICAL =
  /\b(?:invalid (?:tool )?(?:input|arguments?)|no such tool|tool[- ]?call|tool[- ]?input|tool_use|schema|zod|type validation|validation (?:failed|error)|required parameter|requires the \w+ parameter|parameter|itemId|tabId|undefined is not|is not a function|is not iterable|is not defined|cannot (?:read|set) propert(?:y|ies)|cannot (?:destructure|convert|mix)\b|invalid array length|reduce of empty array|request failed with status code|typeerror|referenceerror|syntaxerror|unexpected token|json\b|stack|at \S+ \(|\[object |ECONNRESET|ERR_[A-Z_]+|call list_\w+|mcp error|internal error)\b|[{}]\s*"|^\s*[\[{]/i

export const PLAIN_PROBLEM = 'Acira hit a problem it could not get past. Nothing was changed beyond what the activity list shows. You can try again, or pick another model in Settings.'

/** True for text that reads like a developer error (it would mean nothing to the person). */
export function looksTechnical(text: string): boolean {
  return TECHNICAL.test(text)
}

/**
 * One short sentence for the chat banner: the error's own text when it is already plain, otherwise a plain sentence (the raw text stays in
 * `details` of the chat error and in the log). Redacted like every other error text. Never throws.
 */
export function plainReason(error: unknown, ctx: ChatErrorContext = {}): string {
  try {
    const text = scrub(ctx, errorToText(error)).trim()
    if (!text) return PLAIN_PROBLEM
    if (looksTechnical(text) || text.length > 240) return PLAIN_PROBLEM
    return text
  } catch {
    return PLAIN_PROBLEM
  }
}

export function toChatErrorText(error: unknown, ctx: ChatErrorContext = {}): string {
  return serializeChatError(toChatError(error, ctx))
}
