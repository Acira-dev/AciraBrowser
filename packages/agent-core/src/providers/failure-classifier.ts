// SPDX-License-Identifier: AGPL-3.0-or-later
// HERMES-DATA. The provider-failure classifier: an answer (status, words, body, headers) -> a reason and the hints a retry loop needs.
//
// Ported from Hermes Agent (https://github.com/NousResearch/hermes-agent, MIT, Copyright (c) 2025 Nous Research) agent/error_classifier.py
// (`classify_api_error` and its stages), agent/retry_utils.py (`parse_retry_after_seconds`, `reset_delay_from_message`, `provider_retry_after_seconds`)
// and agent/model_metadata.py (`parse_available_output_tokens_from_error`, `is_output_cap_error`).
// ALL pattern tables come from ./hermes-error-data.generated.ts (written by scripts/import-hermes-errors.mjs from the original, verbatim). What is
// hand-written here is the LOGIC (the order of the stages, the status handlers); the hash of each Python original is in HERMES_PORTED_FINGERPRINTS.
//
// NOT ported (no counterpart in this product, listed so nothing is silently missing): the plugin and provider-profile hooks, the Nous free-tier gate,
// the ChatGPT-account masked-replay rule, the xAI / Grok entitlement rules, the MoA adapter shapes, the credential-pool wording, the reasoning-model
// stale-timeout floor, the inline-image size shrink check (`_oversized_message_content_rejection`). Without a token estimate of the request the
// "large session" overflow guesses (a bare 400, a dropped connection) never fire: a dropped connection is a retry, never a guessed overflow.
//
// No vendor names in this file: provider names live in the generated data and in failure-decisions.ts.

import * as H from './hermes-error-data.generated'

export type FailureReason =
  | 'auth'
  | 'billing'
  | 'rate_limit'
  | 'upstream_rate_limit'
  | 'upstream_blocked'
  | 'overloaded'
  | 'server_error'
  | 'timeout'
  | 'ssl_cert_verification'
  | 'context_overflow'
  | 'payload_too_large'
  | 'image_too_large'
  | 'image_corrupt'
  | 'model_not_found'
  | 'provider_policy_blocked'
  | 'data_policy_denied'
  | 'content_policy_blocked'
  | 'guardrail_blocked'
  | 'model_entitlement'
  | 'format_error'
  | 'role_alternation'
  | 'invalid_encrypted_content'
  | 'multimodal_tool_content_unsupported'
  | 'reasoning_mandatory'
  | 'thinking_signature'
  | 'long_context_tier'
  | 'oauth_long_context_beta_forbidden'
  | 'grammar_pattern'
  | 'unknown'

export interface FailureVerdict {
  reason: FailureReason
  statusCode?: number
  /** Hermes `retryable`: the same request may succeed if sent again. */
  retryable: boolean
  shouldCompress: boolean
  shouldRotateCredential: boolean
  shouldFallback: boolean
  /** Facts the reason alone does not carry (billing_unverified, malformed_tool_args, transport, quota_exhausted, route_rejects_model, upstream_provider, reset_in_seconds...). */
  context: Record<string, unknown>
}

export interface FailureInput {
  /** HTTP status when the answer had one (the cause chain already followed by the caller). */
  status?: number
  /** The error text as the SDK prints it (it usually carries the body). */
  message: string
  /** The parsed JSON body of the answer, when it was JSON. */
  body?: unknown
  headers?: Readonly<Record<string, string | undefined>>
  /** The class name of the thrown error ("TimeoutError", "ConnectError"...). */
  errorType?: string
  provider?: string
  model?: string
  approxTokens?: number
  contextLength?: number
  numMessages?: number
}

type Dict = Record<string, unknown>
const isDict = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)

// -------------------------------------------------------------------------------------------------------------------
// Helpers (error_classifier.py 1574-1760)
// -------------------------------------------------------------------------------------------------------------------
const has = (msg: string, patterns: readonly string[]): boolean => patterns.some((p) => msg.includes(p))

function errorObj(body: unknown): Dict {
  const e = isDict(body) ? body.error : undefined
  return isDict(e) ? e : {}
}

function jsonDict(text: unknown): Dict | undefined {
  if (typeof text !== 'string' || !text.trim()) return undefined
  try {
    const v = JSON.parse(text)
    return isDict(v) ? v : undefined
  } catch {
    return undefined
  }
}

function openrouterWrappedMessage(err: Dict): string {
  const meta = err.metadata
  const inner = isDict(meta) ? jsonDict(meta.raw) : undefined
  return inner ? String(errorObj(inner).message ?? '').toLowerCase() : ''
}

/** Lower-cased error text + the body's message + the wrapped upstream message (`_build_error_msg`). */
function buildMsg(message: string, body: unknown): string {
  const raw = String(message ?? '').toLowerCase()
  let bodyMsg = ''
  let meta = ''
  if (isDict(body)) {
    const err = errorObj(body)
    bodyMsg = String(err.message ?? '').toLowerCase() || String(body.message ?? '').toLowerCase()
    meta = Object.keys(err).length ? openrouterWrappedMessage(err) : ''
  }
  const parts = [raw]
  if (bodyMsg && !raw.includes(bodyMsg)) parts.push(bodyMsg)
  if (meta && !raw.includes(meta) && !bodyMsg.includes(meta)) parts.push(meta)
  return parts.join(' ')
}

function* bodyMessageCandidates(body: unknown): Generator<unknown> {
  const b = isDict(body) ? body : {}
  yield errorObj(b).message
  yield b.message
  yield b.errorMessage
  const args = b.errorArgs
  yield isDict(args) ? args.reason : undefined
  const detail = b.detail
  yield isDict(detail) ? detail.message : typeof detail === 'string' ? detail : undefined
}

function codeFromPayload(payload: unknown, topKeys: readonly string[], peekMessage: boolean): string {
  if (!isDict(payload)) return ''
  const err = payload.error
  if (isDict(err)) {
    let code: unknown = err.code || err.type || ''
    if (typeof code !== 'string') code = err.status || code
    if (typeof code === 'string' && code.trim() && code.trim() !== '400') return code.trim()
    const message = err.message
    if (peekMessage && typeof message === 'string' && message.trim().startsWith('{')) {
      const nested = codeFromPayload(jsonDict(message), ['code', 'error_code'], false)
      if (nested) return nested
    }
  }
  const top = topKeys.map((k) => payload[k]).find((v) => !!v)
  const text = typeof top === 'string' || typeof top === 'number' ? String(top).trim() : ''
  return text && text !== '400' ? text : ''
}

/** A numeric 400-599 status carried only in the body (an upstream failure delivered inside an HTTP 200 stream). */
function statusFromBody(body: unknown): number | undefined {
  if (!isDict(body)) return undefined
  const e = errorObj(body)
  const candidates = ['status_code', 'status', 'http_status', 'code'].map((k) => e[k]).concat([body.code])
  return candidates.find((c): c is number => typeof c === 'number' && Number.isInteger(c) && c >= 400 && c < 600)
}

function headerGet(headers: FailureInput['headers'], name: string): string | undefined {
  if (!headers) return undefined
  const direct = headers[name]
  if (direct !== undefined) return direct
  const lower = name.toLowerCase()
  for (const k of Object.keys(headers)) if (k.toLowerCase() === lower) return headers[k]
  return undefined
}

// -------------------------------------------------------------------------------------------------------------------
// Retry-After and reset grammars (retry_utils.py)
// -------------------------------------------------------------------------------------------------------------------
const rx = (name: string): RegExp => {
  const r = H.HERMES_REGEXES[name]
  if (!r) throw new Error('missing generated regex ' + name)
  return new RegExp(r.source, r.flags)
}

/** `parse_retry_after_seconds`: a Retry-After value (seconds, or an HTTP date) or a headers map; seconds, never below 0; undefined when absent or unreadable. */
export function parseRetryAfterSeconds(valueOrHeaders: unknown, now: number = Date.now()): number | undefined {
  let raw: unknown = valueOrHeaders
  if (raw !== null && raw !== undefined && typeof raw !== 'string' && typeof raw !== 'number') {
    if (!isDict(raw)) return undefined
    const get = (n: string) => (raw as Dict)[n] ?? Object.entries(raw as Dict).find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1]
    raw = get('Retry-After') ?? get('retry-after')
  }
  if (raw === null || raw === undefined || typeof raw === 'boolean') return undefined
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.max(0, raw) : undefined
  const text = String(raw).trim()
  if (!text) return undefined
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return Math.max(0, Number(text))
  const when = Date.parse(text)
  if (Number.isNaN(when)) return undefined
  return Math.max(0, (when - now) / 1000)
}

const RETRY_DELAY_PATTERNS: ReadonlyArray<[RegExp, (m: RegExpExecArray) => number | undefined]> = [
  [rx('_QUOTA_RESET_DELAY_RE'), (m) => (m[2]?.toLowerCase() === 'ms' ? Number(m[1]) / 1000 : Number(m[1]))],
  [rx('_RETRY_AFTER_SECONDS_RE'), (m) => Number(m[1])],
  [rx('_RESETS_IN_SECONDS_FIELD_RE'), (m) => Number(m[1])],
  [rx('_RESETS_IN_RE'), (m) => (m[1] || m[2] || m[3] ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : undefined)],
]

/** `reset_delay_from_message`: seconds until a quota window reopens, from free text ("retry after 12 s", "resets in 4hr 5min"). */
export function resetDelayFromMessage(message: string): number | undefined {
  if (!message) return undefined
  for (const [re, toSeconds] of RETRY_DELAY_PATTERNS) {
    const m = re.exec(message)
    if (m) {
      const s = toSeconds(m)
      if (s !== undefined && Number.isFinite(s)) return s
    }
  }
  return undefined
}

/** The longest provider-named wait honoured (Hermes RETRY_AFTER_CAP_S). */
export const RETRY_AFTER_CAP_S: number = H.HRETRY_AFTER_CAP_S

/** `provider_retry_after_seconds`: the Retry-After header, else a `retry_after` body field (top level or under `error`); undefined when absent, unreadable or zero. */
export function providerRetryAfterSeconds(headers: FailureInput['headers'], body: unknown): number | undefined {
  let value = parseRetryAfterSeconds(headers as unknown)
  if (value === undefined && isDict(body)) {
    const nested = body.error
    value = parseRetryAfterSeconds((isDict(nested) ? nested : body).retry_after)
  }
  return value !== undefined && value > 0 ? value : undefined
}

function rateLimitResetSeconds(msg: string, body: unknown, headers: FailureInput['headers']): number | undefined {
  for (const payload of [body, errorObj(body)]) {
    if (!isDict(payload)) continue
    for (const name of H.HRESET_FIELDS) {
      const value = payload[name]
      if (value === undefined || value === null || value === '') continue
      if (name.endsWith('_at') && typeof value === 'number') return Math.max(0, value - Date.now() / 1000)
      const s = parseRetryAfterSeconds(value)
      if (s !== undefined) return s
    }
  }
  const h = parseRetryAfterSeconds(headers as unknown)
  if (h !== undefined) return h
  return resetDelayFromMessage(msg)
}

function hasUsageLimitTransientSignal(msg: string, body: unknown, headers: FailureInput['headers']): boolean {
  if (has(msg, H.HUSAGE_LIMIT_TRANSIENT_SIGNALS)) return true
  for (const payload of [body, errorObj(body)]) {
    if (!isDict(payload)) continue
    if (H.HRESET_FIELDS.some((f) => payload[f] !== undefined && payload[f] !== null && payload[f] !== '')) return true
  }
  if (headers) return H.HRESET_HEADERS.some((h) => headerGet(headers, h) !== undefined && headerGet(headers, h) !== '')
  return false
}

// -------------------------------------------------------------------------------------------------------------------
// Output cap ("max_tokens too large") - model_metadata.py
// -------------------------------------------------------------------------------------------------------------------
const anyPhraseGroup = (text: string, groups: ReadonlyArray<ReadonlyArray<string>>): boolean => groups.some((g) => g.every((p) => text.includes(p)))

function completionSplitBudget(lower: string): number | undefined {
  const split = rx('_COMPLETION_SPLIT_RE').exec(lower)
  const ctx = /maximum context length is (\d+)/.exec(lower)
  if (!split || !ctx) return undefined
  const available = Number(ctx[1]) - Number(split[1])
  return available >= 1 ? available : undefined
}

function sglangWindowAndInput(lower: string): [number, number] | undefined {
  const ctx = /maximum context length of (\d+)\s*token/.exec(lower)
  const inp = /(\d+)\s*tokens from the input messages/.exec(lower)
  return ctx && inp ? [Number(ctx[1]), Number(inp[1])] : undefined
}

const OUTPUT_CAP_NUMBER_PATTERNS: readonly RegExp[] = [
  /exceeds model(?:'s)? maximum output tokens\s*\(?\s*(\d+)\s*\)?/,
  /max_tokens\s*:\s*\d+\s*>\s*(\d+)\s*,?\s*which is the maximum allowed number of output tokens/,
  /range of max_tokens should be\s*\[\s*\d+\s*,\s*(\d+)\s*\]/,
  /available_tokens[:\s]+(\d+)/,
  /available\s+tokens[:\s]+(\d+)/,
  /output limit (?:of|is)\s*(\d+)/,
  /supports at most\s+(\d+)\s*(?:completion\s+)?tokens/,
  /(?:max_tokens|max_completion_tokens) is limited to\s*(\d+)/,
  /=\s*(\d+)\s*$/,
]

/** `parse_available_output_tokens_from_error`: the output tokens the provider says are still available ("max_tokens too large"), or undefined. A smaller max_tokens fixes it; compressing the history does not. */
export function parseAvailableOutputTokens(errorMsg: string): number | undefined {
  const lower = errorMsg.toLowerCase()
  if (!anyPhraseGroup(lower, H.HPARSEABLE_OUTPUT_CAP_SIGNALS)) return undefined
  for (const re of OUTPUT_CAP_NUMBER_PATTERNS) {
    const m = re.exec(lower)
    if (m && Number(m[1]) >= 1) return Number(m[1])
  }
  const ctx = /maximum context length is (\d+)/.exec(lower)
  const parts = /\((\d+)\s+of text input,\s*(\d+)\s+of tool input,\s*(\d+)\s+in the output\)/.exec(lower)
  if (ctx && parts) {
    const a = Number(ctx[1]) - Number(parts[1]) - Number(parts[2])
    if (a >= 1) return a
  }
  const split = completionSplitBudget(lower)
  if (split !== undefined) return split
  const ctxTok = /maximum context length is (\d+)\s*token/.exec(lower)
  const chars = /prompt contains (\d+)\s*character/.exec(lower)
  if (ctxTok && chars) {
    const a = Number(ctxTok[1]) - Math.floor((Number(chars[1]) + 2) / 3)
    if (a >= 1) return a
  }
  const sg = sglangWindowAndInput(lower)
  if (sg && sg[0] - sg[1] >= 1) return sg[0] - sg[1]
  const vllmInput = /prompt contains (?:at least )?(\d+)\s*input tokens/.exec(lower)
  if (ctxTok && vllmInput) {
    const available = Number(ctxTok[1]) - Number(vllmInput[1])
    const requested = /requested (\d+)\s*output tokens/.exec(lower)
    if (lower.includes('at least') && requested) {
      const out = Number(requested[1])
      if (available >= out - 1) return Math.max(1, Math.floor(out / 2))
    }
    if (available >= 1) return available
  }
  return undefined
}

/** `is_output_cap_error`: the failure talks about max_tokens as a cap and NOT about an oversized input (compressing would loop on the same max_tokens). */
export function isOutputCapError(errorMsg: string): boolean {
  const lower = errorMsg.toLowerCase()
  if (completionSplitBudget(lower) !== undefined) return true
  const sg = sglangWindowAndInput(lower)
  return (
    ['max_tokens', 'max_output_tokens', 'max_completion_tokens', 'tokens for the completion'].some((p) => lower.includes(p)) &&
    anyPhraseGroup(lower, H.HOUTPUT_CAP_SIGNALS) &&
    !has(lower, H.HINPUT_OVERFLOW_SIGNALS) &&
    !(sg && sg[1] >= sg[0])
  )
}

// -------------------------------------------------------------------------------------------------------------------
// Verdicts (error_classifier.py 546-600)
// -------------------------------------------------------------------------------------------------------------------
interface Hints {
  retryable?: boolean
  shouldCompress?: boolean
  shouldRotateCredential?: boolean
  shouldFallback?: boolean
  context?: Record<string, unknown>
}
const v = (reason: FailureReason, h: Hints = {}): FailureVerdict => ({
  reason,
  retryable: h.retryable ?? true,
  shouldCompress: h.shouldCompress ?? false,
  shouldRotateCredential: h.shouldRotateCredential ?? false,
  shouldFallback: h.shouldFallback ?? false,
  context: h.context ?? {},
})
const ROTATE_FALLBACK = { shouldRotateCredential: true, shouldFallback: true } as const
const ABORT_FALLBACK = { retryable: false, shouldFallback: true } as const

const V_BILLING = v('billing', { retryable: false, ...ROTATE_FALLBACK })
const V_RATE_LIMIT = v('rate_limit', ROTATE_FALLBACK)
const V_AUTH_ROTATE = v('auth', { retryable: false, ...ROTATE_FALLBACK })
const V_AUTH_FALLBACK = v('auth', ABORT_FALLBACK)
const V_MODEL_NOT_FOUND = v('model_not_found', ABORT_FALLBACK)
const V_UPSTREAM_BLOCKED = v('upstream_blocked', ABORT_FALLBACK)
const V_CONTENT_BLOCKED = v('content_policy_blocked', ABORT_FALLBACK)
const V_GUARDRAIL_BLOCKED = v('guardrail_blocked', ABORT_FALLBACK)
const V_MODEL_ENTITLEMENT = v('model_entitlement', { retryable: false, ...ROTATE_FALLBACK })
const V_FORMAT_ERROR = v('format_error', ABORT_FALLBACK)
const V_POLICY_BLOCKED = v('provider_policy_blocked', ABORT_FALLBACK)
const V_SSL_CERT = v('ssl_cert_verification', ABORT_FALLBACK)
const V_CONTEXT_OVERFLOW = v('context_overflow', { shouldCompress: true })
const V_PAYLOAD_TOO_LARGE = v('payload_too_large', { shouldCompress: true })
const V_OVERLOADED = v('overloaded')
const V_SERVER_ERROR = v('server_error')
const V_TIMEOUT = v('timeout')
const V_UNKNOWN = v('unknown')
const V_IMAGE_TOO_LARGE = v('image_too_large')
const V_IMAGE_CORRUPT = v('image_corrupt')
const V_MULTIMODAL = v('multimodal_tool_content_unsupported')
const V_INVALID_ENCRYPTED = v('invalid_encrypted_content')
const V_REASONING_MANDATORY = v('reasoning_mandatory')
const V_ROLE_ALTERNATION = v('role_alternation', ABORT_FALLBACK)
/** The MODEL wrote unparseable tool-call JSON and a proxy rejected it: no other provider can fix that output (Hermes #12770). */
const V_MALFORMED_TOOL_ARGS = v('format_error', { retryable: false, shouldFallback: false, context: { malformed_tool_args: true } })

const VERDICT_BY_SYMBOL: Readonly<Record<string, FailureVerdict>> = {
  '@_V_SERVER_ERROR': V_SERVER_ERROR,
  '@_V_OVERLOADED': V_OVERLOADED,
  '@_V_TIMEOUT': V_TIMEOUT,
  '@_V_RATE_LIMIT': V_RATE_LIMIT,
}

type Rule = readonly [readonly string[], FailureVerdict | ((msg: string) => FailureVerdict)]

function firstMatch(msg: string, rules: readonly Rule[]): FailureVerdict | undefined {
  for (const [patterns, verdict] of rules) if (has(msg, patterns)) return typeof verdict === 'function' ? verdict(msg) : verdict
  return undefined
}

function billingHints(msg: string): FailureVerdict {
  return has(msg, H.HUNVERIFIED_BILLING_PATTERNS) ? { ...V_BILLING, context: { billing_unverified: true, possible_content_filter: true } } : V_BILLING
}

const IMAGE_TOOL_RULES: readonly Rule[] = [
  [H.HMULTIMODAL_TOOL_CONTENT_PATTERNS, V_MULTIMODAL],
  [H.HIMAGE_CORRUPT_PATTERNS, V_IMAGE_CORRUPT],
  [H.HIMAGE_TOO_LARGE_PATTERNS, V_IMAGE_TOO_LARGE],
]
const OVERFLOW_AS_5XX_RULES: readonly Rule[] = [
  [H.HEMPTY_PROVIDER_RESPONSE_PATTERNS, V_SERVER_ERROR],
  [H.HMEMORY_CEILING_PATTERNS, V_OVERLOADED],
  [H.HCONTEXT_OVERFLOW_PATTERNS, V_CONTEXT_OVERFLOW],
]
const NOT_FOUND_RULES: readonly Rule[] = [
  [H.H403_404_WALL_PATTERNS, V_BILLING],
  [H.HPROVIDER_POLICY_BLOCKED_PATTERNS, V_POLICY_BLOCKED],
  [H.HMODEL_NOT_FOUND_PATTERNS, V_MODEL_NOT_FOUND],
]
const BAD_REQUEST_TAIL_RULES: readonly Rule[] = [
  ...OVERFLOW_AS_5XX_RULES,
  [H.HPROVIDER_POLICY_BLOCKED_PATTERNS, V_POLICY_BLOCKED],
  [H.HMODEL_NOT_FOUND_PATTERNS, V_MODEL_NOT_FOUND],
  [H.HRATE_LIMIT_PATTERNS, V_RATE_LIMIT],
  [H.HBILLING_PATTERNS, billingHints],
]
const MESSAGE_HEAD_RULES: readonly Rule[] = [
  [H.HMEMORY_CEILING_PATTERNS, V_OVERLOADED],
  [H.HPAYLOAD_TOO_LARGE_PATTERNS, V_PAYLOAD_TOO_LARGE],
  [H.HROLE_ALTERNATION_PATTERNS, V_ROLE_ALTERNATION],
  [H.HSTREAM_RENDER_ERROR_PATTERNS, V_FORMAT_ERROR],
  ...IMAGE_TOOL_RULES,
]
const MESSAGE_TAIL_RULES: readonly Rule[] = [
  [H.HOVERLOADED_PATTERNS, V_OVERLOADED],
  [H.HACCOUNT_WALL_PATTERNS, billingHints],
  [H.HRATE_LIMIT_PATTERNS, V_RATE_LIMIT],
  [H.HEMPTY_PROVIDER_RESPONSE_PATTERNS, V_SERVER_ERROR],
  [H.HCONTEXT_OVERFLOW_PATTERNS, V_CONTEXT_OVERFLOW],
  [H.HAUTH_PATTERNS, V_AUTH_ROTATE],
  [H.HPROVIDER_POLICY_BLOCKED_PATTERNS, V_POLICY_BLOCKED],
  [H.HMODEL_NOT_FOUND_PATTERNS, V_MODEL_NOT_FOUND],
  [H.HTIMEOUT_MESSAGE_PATTERNS, V_TIMEOUT],
  [H.HCONNECTION_MESSAGE_PATTERNS, V_TIMEOUT],
]

// Structured error code -> verdict (`_ERROR_CODE_VERDICTS`; the three short lists are copied from the original statement, which is fingerprinted).
const ERROR_CODE_VERDICTS: ReadonlyMap<string, FailureVerdict> = new Map<string, FailureVerdict>([
  ...['resource_exhausted', 'throttled', 'rate_limit_exceeded'].map((c): [string, FailureVerdict] => [c, v('rate_limit', { shouldRotateCredential: true })]),
  ...H.HBILLING_ERROR_CODES.map((c): [string, FailureVerdict] => [c, V_BILLING]),
  ...['model_not_found', 'model_not_available', 'invalid_model'].map((c): [string, FailureVerdict] => [c, V_MODEL_NOT_FOUND]),
  ...['context_length_exceeded', 'max_tokens_exceeded'].map((c): [string, FailureVerdict] => [c, V_CONTEXT_OVERFLOW]),
  ...H.HMEMORY_CEILING_ERROR_CODES.map((c): [string, FailureVerdict] => [c, V_OVERLOADED]),
  ['invalid_encrypted_content', V_INVALID_ENCRYPTED],
])

const PROVIDER_CODE_FAMILIES = H.HPROVIDER_CODE_FAMILIES as Readonly<Record<string, string>>
const PROVIDER_CODE_VERDICTS = H.HPROVIDER_CODE_VERDICTS as Readonly<Record<string, Readonly<Record<string, string>>>>

const VALIDATION_CODES_400 = new Set(['unknown_parameter', 'unsupported_parameter'])
const VALIDATION_CODES_5XX = new Set([...VALIDATION_CODES_400, 'invalid_request_error'])
const VALIDATION_PATTERNS_400 = H.HREQUEST_VALIDATION_PATTERNS.filter((p) => p !== 'invalid_request_error')

// -------------------------------------------------------------------------------------------------------------------
// Context of one failed call
// -------------------------------------------------------------------------------------------------------------------
interface Ctx {
  status: number | undefined
  body: unknown
  msg: string
  provider: string
  model: string
  errorType: string
  code: string
  headers: FailureInput['headers']
  approxTokens: number
  contextLength: number
  numMessages: number
}

function largeSession(c: Ctx, frac: number, tokens: number, messages: number): boolean {
  return c.approxTokens > c.contextLength * frac || (c.contextLength <= 256000 && (c.approxTokens > tokens || c.numMessages > messages))
}

// --- reasoning-field rejections (error_classifier.py 609-697) -------------------------------------------------------
const REASONING_FIELD_TOKEN = rx('_REASONING_FIELD_TOKEN')
const REASONING_PARAM_REJECTION = rx('_REASONING_PARAM_REJECTION')

function reasoningNear(msg: string, before: number, after: number): { found: boolean; near: string } {
  const m = REASONING_FIELD_TOKEN.exec(msg)
  if (!m) return { found: false, near: '' }
  return { found: true, near: msg.slice(Math.max(0, m.index - before), m.index + m[0].length + after) }
}

/** `is_reasoning_level_rejection`: a 400 that names the reasoning field and refuses its VALUE against a closed level set. */
export function isReasoningLevelRejection(errorMsg: string): boolean {
  const msg = (errorMsg || '').toLowerCase()
  const { found, near } = reasoningNear(msg, 48, 96)
  return found && H.HREASONING_LEVEL_REJECTION_MARKERS.some((m) => near.includes(m))
}

/** `is_reasoning_required_rejection`: "reasoning is mandatory / cannot be disabled". */
export function isReasoningRequiredRejection(errorMsg: string): boolean {
  const msg = (errorMsg || '').toLowerCase()
  const { found, near } = reasoningNear(msg, 48, 96)
  return found && (H.HREASONING_REQUIRED_MARKERS.some((m) => near.includes(m)) || isReasoningLevelRejection(msg))
}

/** `is_reasoning_field_rejection`: a 400 that rejects a reasoning wire control by name. */
export function isReasoningFieldRejection(errorMsg: string): boolean {
  const msg = (errorMsg || '').toLowerCase()
  if (REASONING_PARAM_REJECTION.test(msg)) return true
  const { found, near } = reasoningNear(msg, 32, 32)
  return found && (near.includes('unsupported') || H.HUNSUPPORTED_PARAM_MARKERS.some((m) => msg.includes(m)))
}

// --- byte-size caps (error_classifier.py 215-246) ---------------------------------------------------------------------
const BYTE_SIZE_SUBJECT = rx('_BYTE_SIZE_SUBJECT')
const BYTE_SIZE_OVERFLOW = rx('_BYTE_SIZE_OVERFLOW')
const TOKEN_COUNT = rx('_TOKEN_COUNT')
const REQUEST_WORDS = new Set(['request', 'requestsize', 'byte', 'bytes'])

export function isByteSizeLimitMessage(errorMsg: string): boolean {
  const msg = (errorMsg || '').toLowerCase()
  if (!BYTE_SIZE_OVERFLOW.test(msg) || TOKEN_COUNT.test(msg)) return false
  if (BYTE_SIZE_SUBJECT.test(msg)) return true
  const contentLength = msg.includes('content length') || msg.includes('content-length')
  return contentLength && msg.split(/[^a-z0-9_]+/).some((w) => REQUEST_WORDS.has(w))
}

// --- injected parameter (a gateway-added field it then rejects) -------------------------------------------------------
const SERVER_INJECTED = H.HSERVER_INJECTED_PARAM_SENDERS as Readonly<Record<string, readonly string[]>>
function isServerInjectedParamRejection(msg: string, provider: string): boolean {
  const slug = (provider || '').trim().toLowerCase()
  for (const [param, senders] of Object.entries(SERVER_INJECTED)) {
    if (msg && msg.includes(param) && H.HPARAM_REJECTION_WORDS.some((w) => msg.includes(w))) return !senders.some((s) => slug.includes(s))
  }
  return false
}

// --- account gating of a model ("The model X is not supported for this account") --------------------------------------
// The original uses a possessive quantifier ({1,96}+); JavaScript has none, the plain quantifier is bounded the same way.
const MODEL_ID = String.raw`(?=[^\s,]{0,64}[\d\-:/.'"\x60])[^\s,]{1,96}(?<!:)`
const ACCOUNT_GATING_TAIL = rx('_ACCOUNT_GATING_TAIL_RE')
const ACCOUNT_GATING_TAIL_G = new RegExp(ACCOUNT_GATING_TAIL.source, 'g')
const ACCOUNT_GATED_MODEL = new RegExp(
  String.raw`(?:^|[^\w\s,]\s*)(?:(?:the|this|your|requested)\s+(?:${MODEL_ID}\s+)?model(?:\s+${MODEL_ID})?|model\s+${MODEL_ID}|${MODEL_ID}\s+model)\s+$`,
)

function accountGatesModel(msg: string): boolean {
  ACCOUNT_GATING_TAIL_G.lastIndex = 0
  for (let i = 0; i < 4; i++) {
    const m = ACCOUNT_GATING_TAIL_G.exec(msg)
    if (!m) break
    if (ACCOUNT_GATED_MODEL.test(msg.slice(Math.max(0, m.index - 160), m.index))) return !has(msg, H.HWALL_WORDS)
  }
  return false
}

// -------------------------------------------------------------------------------------------------------------------
// Stages
// -------------------------------------------------------------------------------------------------------------------
function isOpenrouterUpstreamError(body: unknown, provider: string): boolean {
  const err = errorObj(body)
  if (String(err.message ?? '').trim().toLowerCase() !== 'provider returned error') return false
  if ((provider || '').trim().toLowerCase() === 'openrouter') return true
  const meta = err.metadata
  return isDict(meta) && ('raw' in meta || 'provider_name' in meta)
}

function upstreamProviderName(body: unknown): string | undefined {
  const meta = errorObj(body).metadata
  const name = isDict(meta) ? meta.provider_name : undefined
  return typeof name === 'string' && name.trim() ? name.trim() : undefined
}

function providerSpecialCases(c: Ctx): FailureVerdict | undefined {
  const { msg, status } = c
  if (c.code === 'data_policy_denied') return v('data_policy_denied', { retryable: false, shouldFallback: false })
  if (has(msg, H.HCONTENT_POLICY_BLOCKED_PATTERNS)) return V_CONTENT_BLOCKED
  if (has(msg, H.HPROMPT_INJECTION_GUARDRAIL_PATTERNS)) return V_GUARDRAIL_BLOCKED
  if (msg.includes('bad-credentials') && (status === 403 || status === undefined || msg.includes('unauthenticated'))) return V_AUTH_ROTATE
  if (has(msg, H.HACCOUNT_POLICY_BLOCK_PATTERNS)) return V_POLICY_BLOCKED
  if (status === 400 && (c.code === 'thinking_signature_invalid' || msg.includes('thinking_signature_invalid'))) return V_INVALID_ENCRYPTED
  if (status === 400 && msg.includes('thinking') && (H.HTHINKING_MUTATION_WORDS.some((p) => msg.includes(p)) || (msg.includes('redacted_thinking') && msg.includes('invalid')))) return v('thinking_signature')
  if (status === 429 && msg.includes('extra usage') && msg.includes('long context')) return v('long_context_tier', { shouldCompress: true })
  if (status === 400 && msg.includes('long context beta') && msg.includes('not yet available')) return v('oauth_long_context_beta_forbidden')
  const grammarHit =
    msg.includes('error parsing grammar') ||
    msg.includes('json-schema-to-grammar') ||
    (msg.includes('unable to generate parser') && msg.includes('template')) ||
    (msg.includes('invalid json schema') && msg.includes('regex lookaround') && msg.includes('not supported'))
  if (status === 400 && grammarHit && !msg.includes(H.HNO_USER_QUERY_SIGNAL)) return v('grammar_pattern')
  return undefined
}

function classify402(msg: string): FailureVerdict {
  const transient = has(msg, H.HUSAGE_LIMIT_PATTERNS) && has(msg, H.HUSAGE_LIMIT_TRANSIENT_SIGNALS)
  return transient ? V_RATE_LIMIT : V_BILLING
}

function status403(c: Ctx): FailureVerdict {
  if (H.H403_TRANSIENT_CODES.includes(c.code)) return V_OVERLOADED
  if (has(c.msg, H.H403_404_WALL_PATTERNS)) return V_BILLING
  if (has(c.msg, H.HUPSTREAM_BLOCKED_PATTERNS)) return V_UPSTREAM_BLOCKED
  return V_AUTH_FALLBACK
}

function status404(c: Ctx): FailureVerdict {
  if (H.HBILLING_ERROR_CODES.includes(c.code)) return V_BILLING
  return firstMatch(c.msg, NOT_FOUND_RULES) ?? V_UNKNOWN
}

function status429(c: Ctx): FailureVerdict {
  if (H.HBILLING_ERROR_CODES.includes(c.code)) return V_BILLING
  if (has(c.msg, H.HOVERLOADED_PATTERNS)) return V_OVERLOADED
  if (isOpenrouterUpstreamError(c.body, c.provider)) {
    const upstream = upstreamProviderName(c.body)
    return v('upstream_rate_limit', { shouldFallback: true, context: upstream ? { upstream_provider: upstream } : {} })
  }
  const transient = hasUsageLimitTransientSignal(c.msg, c.body, c.headers)
  if (!transient && has(c.msg, H.HLONG_QUOTA_WINDOW_PATTERNS)) return V_BILLING
  const quotaWall = c.code === 'usage_limit_reached' || has(c.msg, ['usage_limit_reached', ...H.HUSAGE_LIMIT_PATTERNS, ...H.HACCOUNT_WALL_PATTERNS])
  const explicitRateLimit = has(c.msg, H.HRATE_LIMIT_PATTERNS)
  if (quotaWall && !explicitRateLimit && !transient) return V_BILLING
  const reset = rateLimitResetSeconds(c.msg, c.body, c.headers)
  if (reset) return v('rate_limit', { ...ROTATE_FALLBACK, context: { reset_in_seconds: reset } })
  return V_RATE_LIMIT
}

function status5xx(c: Ctx): FailureVerdict {
  const validation = has(c.msg, H.HREQUEST_VALIDATION_PATTERNS) || VALIDATION_CODES_5XX.has(c.code)
  if (validation && !isServerInjectedParamRejection(c.msg, c.provider)) return V_FORMAT_ERROR
  return firstMatch(c.msg, OVERFLOW_AS_5XX_RULES) ?? V_SERVER_ERROR
}

function classify400(c: Ctx): FailureVerdict {
  const { msg, code } = c
  const image = firstMatch(msg, IMAGE_TOOL_RULES)
  if (image) return image
  // Invalid encrypted reasoning replay blob; before overflow because "encrypted content ... could not be verified" would trip it.
  if (
    code === 'invalid_encrypted_content' ||
    msg.includes('invalid_encrypted_content') ||
    (msg.includes('encrypted content for item') && msg.includes('could not be verified')) ||
    msg.includes('could not decrypt the provided encrypted_content') ||
    msg.includes('encrypted content could not be decrypted or parsed') ||
    (msg.includes('encrypted_content') && msg.includes('was not issued to this caller')) ||
    msg.includes('conflicting authenticated continuation identities')
  ) {
    return V_INVALID_ENCRYPTED
  }
  if (H.HREASONING_MANDATORY_PATTERN && (msg.includes(H.HREASONING_MANDATORY_PATTERN) || isReasoningFieldRejection(msg) || isReasoningLevelRejection(msg))) {
    return V_REASONING_MANDATORY
  }
  if (isServerInjectedParamRejection(msg, c.provider)) return V_SERVER_ERROR
  if (has(msg, H.HMALFORMED_TOOL_ARGS_PATTERNS)) return V_MALFORMED_TOOL_ARGS
  if (has(msg, H.HROLE_ALTERNATION_PATTERNS)) return V_ROLE_ALTERNATION
  if (isByteSizeLimitMessage(msg)) return V_PAYLOAD_TOO_LARGE
  // Before overflow: "Unsupported parameter: 'max_tokens'" contains it.
  if (has(msg, VALIDATION_PATTERNS_400) || VALIDATION_CODES_400.has(code)) return V_FORMAT_ERROR
  if (has(msg, H.HINVALID_MESSAGE_BODY_PATTERNS) || code === 'invalid_request_body') return V_FORMAT_ERROR
  if (H.HMEMORY_CEILING_ERROR_CODES.includes(code)) return V_OVERLOADED
  if (accountGatesModel(msg)) return V_MODEL_ENTITLEMENT
  const tail = firstMatch(msg, BAD_REQUEST_TAIL_RULES)
  if (tail) return tail
  const bodyMsg = [...bodyMessageCandidates(c.body)].map((x) => String(x ?? '').trim().toLowerCase()).find((m) => m) ?? ''
  const generic = bodyMsg.length < 30 || bodyMsg === 'error'
  if (generic && largeSession(c, 0.4, 80000, 80)) return V_CONTEXT_OVERFLOW
  return V_FORMAT_ERROR
}

const STATUS_HANDLERS: Readonly<Record<number, (c: Ctx) => FailureVerdict>> = {
  400: classify400,
  401: () => V_AUTH_ROTATE,
  402: (c) => classify402(c.msg),
  403: status403,
  404: status404,
  408: () => V_TIMEOUT,
  413: () => V_PAYLOAD_TOO_LARGE,
  422: (c) => firstMatch(c.msg, IMAGE_TOOL_RULES) ?? V_FORMAT_ERROR,
  429: status429,
  500: status5xx,
  502: status5xx,
  503: (c) => firstMatch(c.msg, OVERFLOW_AS_5XX_RULES) ?? V_OVERLOADED,
  529: (c) => firstMatch(c.msg, OVERFLOW_AS_5XX_RULES) ?? V_OVERLOADED,
}

function byStatus(c: Ctx): FailureVerdict | undefined {
  const status = c.status
  if (status === undefined) return undefined
  const handler = STATUS_HANDLERS[status]
  if (handler) return handler(c)
  return status >= 400 && status < 500 ? V_FORMAT_ERROR : status >= 500 && status < 600 ? V_SERVER_ERROR : undefined
}

function byErrorCode(c: Ctx): FailureVerdict | undefined {
  const direct = ERROR_CODE_VERDICTS.get(c.code)
  if (direct) return direct
  const provider = (c.provider || '').trim().toLowerCase()
  const family = PROVIDER_CODE_FAMILIES[provider] ?? provider
  const sym = PROVIDER_CODE_VERDICTS[family]?.[c.code]
  return sym ? VERDICT_BY_SYMBOL[sym] : undefined
}

function byMessage(c: Ctx): FailureVerdict | undefined {
  const head = firstMatch(c.msg, MESSAGE_HEAD_RULES)
  if (head) return head
  if (isByteSizeLimitMessage(c.msg)) return V_PAYLOAD_TOO_LARGE
  if (has(c.msg, H.HLONG_QUOTA_WINDOW_PATTERNS)) return hasUsageLimitTransientSignal(c.msg, c.body, c.headers) ? V_RATE_LIMIT : V_BILLING
  if (accountGatesModel(c.msg)) return V_MODEL_ENTITLEMENT
  const usageLimit = has(c.msg, H.HUSAGE_LIMIT_PATTERNS)
  return usageLimit ? classify402(c.msg) : firstMatch(c.msg, MESSAGE_TAIL_RULES)
}

function byTransport(c: Ctx): FailureVerdict | undefined {
  const msg = c.msg
  if (has(msg, H.HSSL_CERT_VERIFY_PATTERNS)) return V_SSL_CERT
  if (has(msg, H.HSSL_TRANSIENT_PATTERNS)) return V_TIMEOUT
  if (has(msg, H.HSERVER_DISCONNECT_PATTERNS) && !c.status) return largeSession(c, 0.6, 120000, 200) ? V_CONTEXT_OVERFLOW : V_TIMEOUT
  if (has(msg, H.HPREMATURE_CLOSE_PATTERNS) && !c.status) return V_TIMEOUT
  if (c.errorType === 'RuntimeError' && msg.includes('consecutive stale attempts') && msg.includes('aborting this call')) return v('timeout', ABORT_FALLBACK)
  const transport = H.HTRANSPORT_ERROR_TYPES.includes(c.errorType) || H.HTRANSPORT_TYPE_MARKERS.some((m) => c.errorType.includes(m))
  return transport ? V_TIMEOUT : undefined
}

function shapeContext(c: Ctx, verdict: FailureVerdict): Record<string, unknown> {
  const extra: Record<string, unknown> = {}
  if (c.errorType.includes('Timeout') || c.msg.includes('timed out')) extra.transport = 'timeout'
  else if ((verdict.reason === 'timeout' && !c.status) || has(c.msg, [...H.HSERVER_DISCONNECT_PATTERNS, ...H.HPREMATURE_CLOSE_PATTERNS, ...H.HCONNECTION_MESSAGE_PATTERNS])) extra.transport = 'connection'
  if ([undefined, 402, 403, 404, 429].includes(c.status) && verdict.reason !== 'upstream_rate_limit' && !['data_policy_denied', 'content_policy_blocked', 'guardrail_blocked'].includes(verdict.reason) && has(c.msg, H.HQUOTA_WINDOW_PATTERNS)) {
    extra.quota_exhausted = true
  }
  if ((c.status === undefined || c.status === 400) && (verdict.reason === 'format_error' || verdict.reason === 'unknown') && has(c.msg, H.HROUTE_MODEL_REJECTION_PATTERNS) && !has(c.msg, H.HWALL_WORDS)) {
    extra.route_rejects_model = true
  }
  return extra
}

/**
 * The failure classifier: stages in the original's order (provider special cases, HTTP status, structured error code, message patterns, SSL / disconnect /
 * transport types, unknown). Never throws: an unreadable input is `unknown`.
 */
export function classifyFailure(input: FailureInput): FailureVerdict {
  try {
    let status = input.status
    const errorType = input.errorType ?? ''
    if (status === undefined) status = errorType === 'RateLimitError' ? 429 : errorType.toLowerCase().includes('authenticationerror') ? 401 : undefined
    const body = input.body
    if (status === undefined) status = statusFromBody(body)
    const c: Ctx = {
      status,
      body,
      msg: buildMsg(input.message, body),
      provider: input.provider ?? '',
      model: input.model ?? '',
      errorType,
      code: codeFromPayload(body, ['code', 'error_code', 'errorCode'], true).toLowerCase(),
      headers: input.headers,
      approxTokens: input.approxTokens ?? 0,
      contextLength: input.contextLength ?? 200000,
      numMessages: input.numMessages ?? 0,
    }
    // a stream-delivered body code that is a plain-text SSE validation failure (PROVIDER_STREAM_NON_JSON_ERROR_CODE) has no counterpart here
    const verdict = providerSpecialCases(c) ?? byStatus(c) ?? byErrorCode(c) ?? byMessage(c) ?? byTransport(c) ?? V_UNKNOWN
    const extra = shapeContext(c, verdict)
    return { ...verdict, ...(status !== undefined ? { statusCode: status } : {}), context: { ...verdict.context, ...extra } }
  } catch {
    return { ...V_UNKNOWN, context: {} }
  }
}
