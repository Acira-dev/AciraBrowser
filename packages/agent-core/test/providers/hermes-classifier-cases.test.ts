// SPDX-License-Identifier: MIT
// HERMES-DATA: the classifier test cases of Hermes Agent (https://github.com/NousResearch/hermes-agent, MIT, Copyright (c) 2025 Nous Research) as vitest tables,
// run against src/providers/failure-classifier.ts. Each group names the original test file; the case ids repeat the original test name.
//   tests/agent/test_error_classifier.py                    (TestClassifyApiError, TestAdversarialEdgeCases, TestSSL*, TestProviderCodeOnlyErrors, ...)
//   tests/agent/test_error_classifier_byte_size.py          tests/agent/test_error_classifier_content_policy.py
//   tests/agent/test_error_classifier_guardrail_blocked.py  tests/agent/test_error_classifier_upstream_blocked.py
//   tests/agent/test_error_classifier_reasoning_level.py    tests/agent/test_error_classifier_observed.py
//   tests/agent/test_error_classifier_aux_phrasings.py
// Where the original's message text was a long literal I kept the part the classifier reads (the sentence), and said so in the id. Cases that need parts of Hermes this product
// does not have (the Nous free tier, the ChatGPT-account rules, the model catalogue, the MoA adapter) are not here; see the HERMES-DATA notes. Nothing in this file is a key.
import { describe, expect, it } from 'vitest'
import { classifyFailure, type FailureInput, type FailureReason } from '../../src/providers/failure-classifier'

interface Expect {
  retryable?: boolean
  compress?: boolean
  rotate?: boolean
  fallback?: boolean
  ctx?: Record<string, unknown>
}
type Row = readonly [id: string, input: FailureInput, reason: FailureReason, expect?: Expect]

const m = (message: string, status?: number, body?: unknown, extra: Partial<FailureInput> = {}): FailureInput => ({ message, ...(status !== undefined ? { status } : {}), ...(body !== undefined ? { body } : {}), ...extra })
const BIG = { approxTokens: 226_000, contextLength: 100_864, numMessages: 300 }

let total = 0
function run(group: string, rows: readonly Row[]): void {
  total += rows.length
  describe(group, () => {
    it.each(rows.map((r) => [r[0], r] as const))('%s', (_id, r) => {
      const [, input, reason, expect] = r
      const v = classifyFailure(input)
      expect_(v.reason).toBe(reason)
      if (expect?.retryable !== undefined) expect_(v.retryable).toBe(expect.retryable)
      if (expect?.compress !== undefined) expect_(v.shouldCompress).toBe(expect.compress)
      if (expect?.rotate !== undefined) expect_(v.shouldRotateCredential).toBe(expect.rotate)
      if (expect?.fallback !== undefined) expect_(v.shouldFallback).toBe(expect.fallback)
      for (const [k, val] of Object.entries(expect?.ctx ?? {})) expect_(v.context[k]).toEqual(val)
    })
  })
}
const expect_ = expect

// ---------------------------------------------------------------------------------------------------------------------------------
// tests/agent/test_error_classifier.py :: TestClassifyApiError
// ---------------------------------------------------------------------------------------------------------------------------------
const TERMINAL_AUTH = { retryable: false, rotate: true, fallback: true }
const retryRotateFallback = { retryable: true, rotate: true, fallback: true }

run('test_error_classifier.py: status codes', [
  ['test_401_classified_as_auth', m('Unauthorized', 401, undefined, { provider: 'openrouter' }), 'auth', TERMINAL_AUTH],
  ['test_403_classified_as_auth', m('Forbidden', 403, undefined, { provider: 'anthropic' }), 'auth', { fallback: true }],
  ['test_403_upstream_unavailable_code_is_transient_not_auth', m('Forbidden', 403, { error: { message: 'Upstream service temporarily unavailable. Please retry later.', code: 'upstream_unavailable' } }, { provider: 'custom' }), 'overloaded', { retryable: true, rotate: false }],
  ['test_402_plain_billing', m('Payment Required', 402), 'billing', { retryable: false }],
  ['test_404_free_tier_model_block_is_billing', m('Model not available on the free tier', 404, { message: 'Model gpt-5 is not available on the free tier.' }, { provider: 'nous' }), 'billing', { retryable: false, fallback: true }],
  ['test_404_requires_available_credits_is_billing', m('Not found', 404, { message: "Model 'openai/gpt-5.5-pro' requires available credits. Your account balance is too low to use paid models." }), 'billing', { retryable: false, fallback: true }],
  ['test_404_retired_free_route_is_model_not_found', m('Not found', 404, { message: "Model 'meituan/longcat-2.0:free' is no longer free and has been retired." }), 'model_not_found', { retryable: false, fallback: true }],
  ['test_wrapped_402_uses_nested_body_message', m('Error code: 402', 402, { error: { message: 'Usage limit reached, try again in 5 minutes' } }), 'rate_limit', { retryable: true }],
  ['test_429_rate_limit', m('Too Many Requests', 429), 'rate_limit', { fallback: true }],
  ['test_429_generic_quota_wall_is_billing: Monthly quota reached.', m('Monthly quota reached.', 429, undefined, { provider: 'groq', model: 'llama-3' }), 'billing', { retryable: false }],
  ['test_429_generic_quota_wall_is_billing: API key limit exceeded.', m('API key limit exceeded.', 429, undefined, { provider: 'groq' }), 'billing', { retryable: false }],
  ['test_429_insufficient_credits_is_billing', m('Insufficient credits remaining.', 429, undefined, { provider: 'openrouter' }), 'billing', { retryable: false }],
  ['test_anthropic_429_usage_limit_without_reset_is_billing', m('Error 429', 429, { error: { type: 'usage_limit_reached', message: 'Your account has reached its usage limit.' } }, { provider: 'anthropic' }), 'billing', { retryable: false, fallback: true }],
  ['test_anthropic_429_usage_limit_with_structured_reset_stays_rate_limit', m('Error 429', 429, { error: { type: 'usage_limit_reached', message: 'Your account has reached its usage limit.', resets_in_seconds: 3600 } }), 'rate_limit', { retryable: true }],
  ...['retry-after', 'Retry-After', 'x-ratelimit-reset', 'X-RateLimit-Reset'].map(
    (h): Row => [`test_anthropic_429_usage_limit_with_reset_header_stays_rate_limit[${h}]`, m('Error 429', 429, { error: { type: 'usage_limit_reached', message: 'Your account has reached its usage limit.' } }, { headers: { [h]: '3600' } }), 'rate_limit', { retryable: true }],
  ),
  ...[
    ['request rejected', 'credit_balance_exhausted'],
    ['request rejected', 'organization_spend_limit_exceeded'],
    ['request rejected', 'organization_usage_limit_exceeded'],
    ['request rejected', 'project_spend_limit_exceeded'],
  ].flatMap(([msg, code]) =>
    ([undefined, 429] as const).map((status): Row => [`test_openai_spend_usage_limit_codes_are_billing[${code},${status}]`, m(msg!, status, { error: { code, message: 'request rejected' } }, { provider: 'openai', model: 'gpt-5' }), 'billing', { retryable: false, rotate: true, fallback: true }]),
  ),
  ['test_429_rate_limit_phrase_never_promotes_to_billing: Rate limit exceeded', m('Rate limit exceeded, please slow down.', 429, undefined, { provider: 'anthropic' }), 'rate_limit', { retryable: true }],
  ['test_429_rate_limit_phrase_never_promotes_to_billing: rate_limit hit', m('Too many requests; rate_limit hit.', 429), 'rate_limit', { retryable: true }],
  ['test_codex_weekly_usage_limit_resets_in_stays_rate_limit', m('Weekly usage limit reached. Resets in 6hr 29min.', 429), 'rate_limit', { retryable: true }],
  ['test_429_usage_limit_with_extra_transient_phrases: reset after', m('usage limit reached, reset after 3600s', 429), 'rate_limit', { retryable: true }],
  ['test_429_usage_limit_with_extra_transient_phrases: available in', m('usage limit reached, available in 42 minutes', 429), 'rate_limit', { retryable: true }],
  ['test_429_usage_limit_with_extra_transient_phrases: per minute', m('usage limit reached; 20 requests per minute', 429), 'rate_limit', { retryable: true }],
  ['test_alibaba_rate_increased_too_quickly', m('Requests rate increased too quickly', 400), 'rate_limit', retryRotateFallback],
  ['test_500_server_error', m('Internal Server Error', 500), 'server_error', { retryable: true }],
  ['test_502_server_error', m('Bad Gateway', 502), 'server_error'],
  ['test_503_overloaded', m('Service Unavailable', 503), 'overloaded'],
  ['test_408_request_timeout_is_retryable_timeout', m('Request Timeout', 408, undefined, { provider: 'vllm' }), 'timeout', { retryable: true }],
  ['test_400_bad_request_still_non_retryable_format_error', m('Bad Request', 400), 'format_error', { retryable: false }],
  ['test_message_only_overloaded_without_status_is_overloaded', m('Overloaded', undefined, undefined, { provider: 'anthropic' }), 'overloaded', { retryable: true, rotate: false }],
  ['test_429_with_overloaded_body_is_overloaded_not_rate_limit', m('Error 429', 429, { error: { message: 'The service may be temporarily overloaded, please try again later', code: '1305' } }, { provider: 'zai' }), 'overloaded', { retryable: true, rotate: false }],
  ['test_429_server_overload_is_overloaded_not_rate_limit', m('Error 429', 429, { error: { message: 'server overload, please try again later' } }), 'overloaded', { retryable: true, fallback: false, rotate: false }],
  ['test_429_normal_rate_limit_still_rotates', m('Rate limit exceeded: too many requests', 429, undefined, { provider: 'zai' }), 'rate_limit', { rotate: true }],
  ['test_429_with_structured_terminal_quota_code_is_billing', m('request failed', 429, { error: { code: 'terminal_quota_exhausted', message: 'request failed' } }), 'billing', { retryable: false, fallback: true }],
  ['test_429_hard_billing_limit_text_is_billing', m('hard billing limit reached for this key', 429), 'billing', { retryable: false }],
  ['test_404_model_not_found', m('model not found', 404), 'model_not_found', { fallback: true, retryable: false }],
  ['test_404_generic', m('Not Found', 404), 'unknown', { retryable: true, fallback: false }],
  ['test_message_only_cyber_content_policy_blocked', m('Your request was flagged for possible cybersecurity risk. See trusted access for cyber.', undefined, undefined, { provider: 'openai-codex' }), 'content_policy_blocked', { retryable: false, fallback: true, compress: false }],
  ['test_400_content_exists_risk_commandcode_moderation', m('Error 400', 400, { error: { message: 'Content Exists Risk' } }, { provider: 'commandcode' }), 'content_policy_blocked', { retryable: false, fallback: true, compress: false }],
  ['test_413_payload_too_large', m('Request Entity Too Large', 413), 'payload_too_large', { compress: true }],
  ['test_anthropic_long_context_tier', m('Extra usage is required for long context requests', 429), 'long_context_tier', { compress: true }],
  ['test_message_account_id_token_extraction_failure_is_auth', m('Failed to extract accountId from token', undefined, undefined, { provider: 'openai-codex' }), 'auth', TERMINAL_AUTH],
  ['test_deepseek_402_chinese', m('余额不足', 402, undefined, { provider: 'deepseek' }), 'billing'],
  ['test_zai_glm_token_limit_overflow', m('Prompt exceeds max length', 400, { error: { code: '1210', message: 'Prompt exceeds max length' } }, { provider: 'zai' }), 'context_overflow'],
])

run('test_error_classifier.py: resource exhausted spellings (status-less)', ['resource exhausted', 'RESOURCE_EXHAUSTED', 'ResourceExhausted', 'resource-exhausted'].map(
  (s): Row => [`test_resource_exhausted_separator_variants_without_status[${s}]`, m(`${s}: Worker local total request limit reached (32/32)`, undefined, undefined, { provider: 'nvidia' }), 'rate_limit', retryRotateFallback],
))

run('test_error_classifier.py: memory ceiling is overloaded, never overflow', [
  ['memory guard 0.5.6 (400)', m('Prefill memory guard rejected request: Prefill would require ~13.87 GB peak, dynamic ceiling is 13.50 GB. Reduce context length or lower memory_guard_tier.', 400, undefined, { provider: 'omlx' }), 'overloaded', { compress: false, rotate: false }],
  ['memory guard 0.5.7 wording (400)', m('process memory limit exceeded: predicted peak would require ~78.57 GB, prefill safety cap is 77.76 GB (90% of metal_cap ceiling 86.40 GB). Reduce context size.', 400), 'overloaded', { compress: false }],
  ['mid-stream generic 500', m('predicted peak would exceed prefill safety cap 77.8GB. Reduce context length.', 500), 'overloaded', { compress: false }],
  ['status-less "memory limit exceeded" is not billing', m('process memory limit exceeded: predicted peak would require ~78.57 GB. Reduce context size.'), 'overloaded', { compress: false }],
  ['code only (proxy stripped the words)', m('Request failed.', 400, { error: { message: 'Request failed.', code: 'prefill_memory_exceeded' } }), 'overloaded', { compress: false }],
  ['test_genuine_context_overflow_still_compresses', m("This model's maximum context length is 32768 tokens. Please reduce the length of the messages.", 400, undefined, { provider: 'omlx' }), 'context_overflow', { compress: true }],
])

run('test_error_classifier.py: replay, reasoning and grammar rejections', [
  ['test_invalid_encrypted_content_code_is_case_insensitive_for_400[lower]', m('Bad request', 400, { error: { code: 'invalid_encrypted_content', message: 'Bad request' } }, { provider: 'custom' }), 'invalid_encrypted_content', { retryable: true, fallback: false }],
  ['test_invalid_encrypted_content_code_is_case_insensitive_for_400[upper]', m('Bad request', 400, { error: { code: 'INVALID_ENCRYPTED_CONTENT', message: 'Bad request' } }), 'invalid_encrypted_content', { retryable: true }],
  ['test_opencode_zen_wrapped_replay_rejection_reaches_replay_strip', m('Error code: 400', 400, { error: { message: 'The encrypted_content for item rs_1 was not issued to this caller', type: 'invalid_request_error' } }), 'invalid_encrypted_content', { retryable: true, fallback: false }],
  ['test_thinking_signature_invalid_uses_encrypted_replay_recovery', m('Error 400', 400, { error: { code: 'thinking_signature_invalid', message: 'The reasoning signature is no longer valid.' } }, { provider: 'openai' }), 'invalid_encrypted_content', { retryable: true, fallback: false }],
  ['test_reasoning_mandatory_400_is_retryable_not_format_error', m('Error 400', 400, { error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled' } }, { provider: 'nous' }), 'reasoning_mandatory', { retryable: true, fallback: false, compress: false }],
  ['test_reasoning_field_rejection: Unrecognized request argument', m('Unrecognized request argument supplied: reasoning_effort', 400, undefined, { provider: 'custom' }), 'reasoning_mandatory', { retryable: true, fallback: false }],
  ['test_reasoning_field_rejection: unsupported none', m("reasoning_effort 'none' unsupported; use minimal|low|medium|high|xhigh", 400), 'reasoning_mandatory', { retryable: true }],
  ['test_reasoning_field_rejection: not gated by a model id', m('The model kimi-k2-thinking is not supported when using this account', 400, undefined, { provider: 'custom' }), 'model_entitlement'],
  ['test_structured_invalid_reasoning_effort_400_never_compresses (small)', m("Error code: 400 - {'error': {'param': 'reasoning.effort'}}", 400, { error: { param: 'reasoning.effort', error_code: 'invalid_reasoning_effort', retryable: false } }, { approxTokens: 77, contextLength: 200000, numMessages: 3 }), 'reasoning_mandatory', { compress: false }],
  ['test_structured_invalid_reasoning_effort_400_never_compresses (large)', m("Error code: 400 - {'error': {'param': 'reasoning.effort'}}", 400, { error: { param: 'reasoning.effort', error_code: 'invalid_reasoning_effort', retryable: false } }, { approxTokens: 90000, contextLength: 200000, numMessages: 100 }), 'reasoning_mandatory', { compress: false }],
  ['test_structured_invalid_reasoning_effort_400: a real overflow still compresses', m("This model's maximum context length is 128000 tokens. Please reduce the length of the messages.", 400, undefined, { approxTokens: 77, numMessages: 3 }), 'context_overflow', { compress: true }],
  ['test_openai_unsupported_none_effort_body_is_reasoning_mandatory', m("Unsupported value: 'none' is not supported with this model. Supported values are: 'low', 'medium'. reasoning_effort", 400, undefined, { provider: 'openai-api', model: 'o4-mini' }), 'reasoning_mandatory', { retryable: true, fallback: false }],
  ['test_llama_cpp_unable_to_generate_parser_template', m('Unable to generate parser for this template. error parsing grammar', 400, undefined, { provider: 'custom', model: 'local-llama' }), 'grammar_pattern', { retryable: true, compress: false }],
  ['test_openai_regex_lookaround_rejection_strips_pattern_and_retries', m('Invalid JSON schema: regex lookaround is not supported in pattern', 400, undefined, { provider: 'custom', model: 'gpt-5.5' }), 'grammar_pattern'],
  ['test_openai_regex_lookaround_rejection: other schema error is not grammar', m('Invalid JSON schema: regex syntax error in pattern', 400, undefined, { provider: 'custom' }), 'format_error'],
  ['test_qwen_apply_prompt_template_no_user_query_not_llama_cpp_grammar', m('{"error":{"code":400,"message":"Unable to generate parser for this template. No user query found in messages."}}', 400, undefined, { provider: 'custom', model: 'qwen/qwen3.6-35b-a3b', ...BIG }), 'format_error', { retryable: false, compress: false, fallback: true }],
  ['test_bare_no_user_query_found_is_format_error_even_on_large_session', m('No user query found in messages', 400, undefined, BIG), 'format_error', { retryable: false, compress: false }],
])

run('test_error_classifier.py: transport types', [
  ['test_read_timeout', m('timed out', undefined, undefined, { errorType: 'ReadTimeout' }), 'timeout', { retryable: true }],
  ['test_connect_error', m('Connection refused', undefined, undefined, { errorType: 'ConnectError' }), 'timeout'],
  ['test_connection_error_builtin', m('Connection reset by peer', undefined, undefined, { errorType: 'ConnectionError' }), 'timeout'],
  ['test_timeout_error_builtin', m('timed out', undefined, undefined, { errorType: 'TimeoutError' }), 'timeout'],
  ['test_connection_refused_error', m('Connection refused: localhost:11434', undefined, undefined, { errorType: 'ConnectionRefusedError', provider: 'ollama' }), 'timeout'],
  ['TestRateLimitErrorWithoutStatusCode: RateLimitError class, no status', m('rate limited', undefined, undefined, { errorType: 'RateLimitError', provider: 'copilot' }), 'rate_limit'],
  ['TestRateLimitErrorWithoutStatusCode: another class is not forced', m('boom', undefined, undefined, { errorType: 'APIError', provider: 'copilot' }), 'unknown'],
  ['test_stale_breaker_runtime_error_triggers_fallback_not_retry', m('4 consecutive stale attempts; aborting this call', undefined, undefined, { errorType: 'RuntimeError', approxTokens: 126327, contextLength: 200000, numMessages: 274 }), 'timeout', { retryable: false, fallback: true, compress: false }],
  ['test_copilot_oversized_body_408_retries_as_timeout_not_compress', m('Request Timeout', 408, { error: { message: 'Timed out reading request body. Try again, or use a smaller request size.' } }, { provider: 'copilot' }), 'timeout', { retryable: true, compress: false }],
])

run('test_error_classifier.py: SSL, disconnects, large sessions', [
  ['test_bad_record_mac_classifies_as_timeout', m('[SSL: SSLV3_ALERT_BAD_RECORD_MAC] sslv3 alert bad record mac'), 'timeout', { retryable: true, compress: false }],
  ['test_transient_ssl_alert_still_retries', m('[SSL: TLSV1_ALERT_INTERNAL_ERROR] tlsv1 alert internal error'), 'timeout', { retryable: true }],
  ['test_python_cert_verify_failed_is_non_retryable', m('[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: unable to get local issuer certificate', undefined, undefined, { errorType: 'SSLCertVerificationError' }), 'ssl_cert_verification', { retryable: false, compress: false }],
  ['test_disconnect_pattern_ordering (large session -> overflow)', m('Server disconnected without sending a response', undefined, undefined, { approxTokens: 150000, contextLength: 200000 }), 'context_overflow', { compress: true }],
  ['test_plain_disconnect_on_large_session_still_compresses', m('peer closed connection without sending complete message body', undefined, undefined, { approxTokens: 180000, contextLength: 200000, numMessages: 300 }), 'context_overflow', { compress: true }],
  ['test_midstream_disconnect_patterns_still_use_disconnect_path', m('Connection reset by peer', undefined, undefined, { approxTokens: 180000, contextLength: 200000, numMessages: 400 }), 'context_overflow', { compress: true }],
  ['test_connect_failure_never_routes_to_compression_on_large_session', m('connect ECONNREFUSED 10.0.0.5:443', undefined, undefined, { approxTokens: 180000, contextLength: 200000, numMessages: 400 }), 'timeout', { compress: false }],
  ['test_plain_unknown_error_still_unknown', m('something exploded', undefined, undefined, { errorType: 'RuntimeError' }), 'unknown'],
  ['test_non_dict_body: a status 400 with a plain-text body', m('bad', 400, 'bad request text'), 'format_error'],
  ['test_500_with_none_body', m('fail', 500, undefined), 'server_error'],
  ['test_200_with_error_body', m('model loading', 200, { error: { message: 'loading' } }, { errorType: 'WeirdSuccess' }), 'unknown'],
])

run('test_error_classifier.py: TestConnectionMessagePatterns (13 wordings)', [
  'connect ECONNREFUSED 127.0.0.1:11434',
  'Connection refused by proxy',
  'getaddrinfo failed',
  'getaddrinfo ENOTFOUND api.example.com',
  '[Errno -3] Temporary failure in name resolution',
  '[Errno 8] nodename nor servname provided, or not known',
  'getaddrinfo EAI_AGAIN openrouter.ai',
  'Name or service not known',
  'No route to host',
  '[Errno 101] Network is unreachable',
  'fetch failed',
  'TypeError: Failed to fetch',
  'upstream connect error or disconnect/reset before headers',
].map((w): Row => [`test_generic_exception_with_connect_failure_message_is_timeout[${w}]`, m(w, undefined, undefined, { errorType: 'RuntimeError' }), 'timeout', { retryable: true, compress: false }]))

run('test_error_classifier.py: bodies and statuses', [
  ['test_400_with_rate_limit_text', m('Error 400', 400, { error: { message: 'rate limit exceeded on this model' } }, { provider: 'openrouter' }), 'rate_limit'],
  ['test_400_anthropic_extra_usage_exhausted', m('Error 400', 400, { error: { message: "You're out of extra usage. Add more at claude.ai/settings/usage and keep going." } }, { provider: 'anthropic' }), 'billing', { fallback: true, retryable: false, rotate: true, ctx: { billing_unverified: true, possible_content_filter: true } }],
  ['test_400_unambiguous_billing_body_is_not_marked_unverified', m('Error 400', 400, { error: { message: 'Your credit balance is too low to access the Anthropic API.' } }, { provider: 'anthropic' }), 'billing', { ctx: { billing_unverified: undefined } }],
  ['test_statusless_extra_usage_is_marked_unverified', m("You're out of extra usage."), 'billing', { ctx: { billing_unverified: true } }],
  ['test_400_litellm_invalid_request_body_shape', m('Error 400', 400, { errorCode: 'INVALID_REQUEST_BODY', errorMessage: 'messages must have non-empty content' }, { approxTokens: 66000, contextLength: 200000, numMessages: 219 }), 'format_error', { retryable: false, compress: false }],
  ['test_400_top_level_detail_body_is_not_a_bare_400_on_large_session (string detail)', m("Error code: 400 - {'detail': 'The requested operation is not valid for this account state'}", 400, { detail: 'The requested operation is not valid for this account state' }, { approxTokens: 109_962, contextLength: 272_000, numMessages: 223 }), 'format_error', { compress: false, fallback: true }],
  ['test_400_top_level_detail_body_is_not_a_bare_400_on_large_session (nested detail)', m('Error code: 400', 400, { detail: { message: 'The requested operation is not valid for this account state' } }, { approxTokens: 109_962, contextLength: 272_000, numMessages: 223 }), 'format_error', { compress: false }],
  ['test_400_top_level_detail: a bare "Error" on a large session is overflow', m("Error code: 400 - {'error': {'message': 'Error'}}", 400, { error: { message: 'Error' } }, { approxTokens: 109_962, contextLength: 272_000, numMessages: 223 }), 'context_overflow'],
  ['TestMultimodalToolContentUnsupported: text is not set', m('Error 400', 400, { error: { message: 'text is not set' } }, { provider: 'xiaomi', model: 'mimo-v2.5' }), 'multimodal_tool_content_unsupported', { retryable: true }],
  ['TestMultimodalToolContentUnsupported: an unrelated 400 is not misclassified', m("bad request: missing field 'model'", 400, undefined, { provider: 'openrouter' }), 'format_error'],
])

run('test_error_classifier.py: provider-native codes (no status, no prose)', [
  ['openai server_error', m('server_error', undefined, { error: { code: 'server_error' } }, { provider: 'openai' }), 'server_error', { retryable: true, rotate: false }],
  ['gemini unavailable', m('UNAVAILABLE', undefined, { error: { code: 'UNAVAILABLE' } }, { provider: 'gemini' }), 'overloaded', { retryable: true, rotate: false }],
  ['gemini deadline_exceeded', m('DEADLINE_EXCEEDED', undefined, { error: { code: 'DEADLINE_EXCEEDED' } }, { provider: 'gemini' }), 'timeout'],
  ['gemini internal', m('INTERNAL', undefined, { error: { code: 'INTERNAL' } }, { provider: 'google' }), 'server_error'],
  ['anthropic api_error', m('api_error', undefined, { error: { code: 'api_error' } }, { provider: 'anthropic' }), 'server_error'],
  ['test_code_meaning_does_not_leak_across_providers', m('UNAVAILABLE', undefined, { error: { code: 'UNAVAILABLE' } }, { provider: 'openai' }), 'unknown'],
  ['test_gemini_wire_body_numeric_code_falls_back_to_status', m('Service unavailable.', undefined, { error: { code: 503, status: 'UNAVAILABLE', message: 'Service unavailable.' } }, { provider: 'gemini' }), 'overloaded'],
  ['test_anthropic_rate_limit_error_code_rotates_credential', m('rate limited', undefined, { error: { code: 'rate_limit_error' } }, { provider: 'anthropic' }), 'rate_limit', { rotate: true, fallback: true }],
])

run('test_error_classifier.py: aggregator wrappers', [
  ['test_openrouter_upstream_429_classified_as_upstream_rate_limit', m('Provider returned error', 429, { error: { message: 'Provider returned error', code: 429, metadata: { raw: '{"error":{"message":"Rate limit exceeded"}}', provider_name: 'DeepSeek' } } }, { provider: 'openrouter', model: 'deepseek/deepseek-v4-flash' }), 'upstream_rate_limit', { rotate: false, fallback: true, ctx: { upstream_provider: 'DeepSeek' } }],
  ['test_account_level_429_still_rotates_credential', m('Rate limit exceeded: 200 requests per minute', 429, { error: { message: 'Rate limit exceeded: 200 requests per minute' } }, { provider: 'openrouter' }), 'rate_limit', { rotate: true }],
  ['test_upstream_unavailable_keeps_credential_healthy (429)', m('Upstream model provider is temporarily unavailable. Please try again in a moment.', 429, undefined, { provider: 'commandcode' }), 'overloaded', { rotate: false }],
  ['test_non_outage_rate_limits_still_rotate_credential', m('Rate limit exceeded for this model', 429, undefined, { provider: 'commandcode' }), 'rate_limit', { rotate: true }],
])

run('test_error_classifier.py: overflow wordings, throttling, injected parameters', [
  ['test_bedrock_throttling_too_many_tokens_is_rate_limit', m('Throttling error: Too many tokens, please wait before trying again.', undefined, undefined, { provider: 'bedrock' }), 'rate_limit', { compress: false }],
  ['test_plain_too_many_tokens_still_overflow', m('Too many tokens', undefined, undefined, { provider: 'zai' }), 'context_overflow', { compress: true }],
  ['test_maximum_allowed_input_length_is_overflow', m('Input length 131393 exceeds the maximum allowed input length of 131040 tokens.', undefined, undefined, { provider: 'together' }), 'context_overflow', { compress: true }],
  ['test_request_too_large_message_only_is_payload_too_large', m('{"error":{"type":"request_too_large","message":"Request exceeds the maximum size"}}', undefined, undefined, { provider: 'anthropic' }), 'payload_too_large', { compress: true }],
  ['test_longer_than_context_length_still_overflow', m("The input (516368 tokens) is longer than the model's context length (262144 tokens).", undefined, undefined, { provider: 'openrouter' }), 'context_overflow'],
  ['test_codex_retention_400_is_retryable_server_error', m('Error code: 400 - prompt_cache_retention is not supported on this model', 400, { message: 'prompt_cache_retention is not supported on this model', type: 'invalid_request_error', param: 'prompt_cache_retention', code: 'invalid_parameter' }, { provider: 'openai-codex', approxTokens: 546912, contextLength: 272000, numMessages: 576 }), 'server_error', { retryable: true, compress: false }],
  ['test_codex_gateway_terse_retention_400_is_retryable', m('Unsupported parameter: prompt_cache_retention', 400, { detail: 'Unsupported parameter: prompt_cache_retention' }, { provider: 'openai-codex' }), 'server_error', { retryable: true }],
  ['test_other_unsupported_parameter_400_stays_non_retryable', m("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", 400, { message: "Unsupported parameter: 'max_tokens' is not supported.", type: 'invalid_request_error', param: 'max_tokens', code: 'unsupported_parameter' }, { provider: 'openai-codex' }), 'format_error', { retryable: false }],
  ['test_retention_rejection_from_meta_host_stays_non_retryable', m('prompt_cache_retention is not supported on this model', 400, { message: 'prompt_cache_retention is not supported on this model', param: 'prompt_cache_retention', code: 'invalid_parameter' }, { provider: 'meta-ai' }), 'format_error', { retryable: false }],
  ['test_retention_rejection_via_5xx_proxy_is_retryable (500)', m('Unsupported parameter: prompt_cache_retention', 500, { error: { param: 'prompt_cache_retention', message: 'prompt_cache_retention is not supported' } }, { provider: 'openai-codex' }), 'server_error', { retryable: true }],
  ['test_retention_rejection_via_5xx_proxy_is_retryable (502)', m('Unsupported parameter: prompt_cache_retention', 502, { error: { param: 'prompt_cache_retention', message: 'prompt_cache_retention is not supported' } }, { provider: 'openai-codex' }), 'server_error', { retryable: true }],
  ['test_other_bad_parameter_via_5xx_stays_non_retryable (500)', m("Unknown parameter: 'frequency_penalty'", 500, { error: { message: "Unknown parameter: 'frequency_penalty'", code: 'unknown_parameter' } }, { provider: 'custom' }), 'format_error', { retryable: false }],
  ['test_other_bad_parameter_via_5xx_stays_non_retryable (502)', m("Unknown parameter: 'frequency_penalty'", 502, { error: { message: "Unknown parameter: 'frequency_penalty'", code: 'unknown_parameter' } }, { provider: 'custom' }), 'format_error', { retryable: false }],
  ['TestStreamingRenderFormatError: jinja render fails mid-stream', m('error rendering prompt with jinja template'), 'format_error'],
])

// ---------------------------------------------------------------------------------------------------------------------------------
// tests/agent/test_error_classifier_byte_size.py
// ---------------------------------------------------------------------------------------------------------------------------------
const NOVITA = { code: 400, reason: 'INVALID_REQUEST_BODY', message: 'request body too large, must be less than 20MB' }
const ZAI = { code: 1214, msg: 'Request size exceeds the limit of {0}', success: false }
run('test_error_classifier_byte_size.py: a body byte cap compresses', [
  ['RequestSize(bytes) 400', m('Server received a request which exceeds maximum allowed content length. RequestSize(bytes): 34021227, Limit(bytes): 33554432.', 400), 'payload_too_large', { retryable: true, compress: true }],
  ['request body size exceeds', m('Request body size exceeds the maximum allowed limit', 400), 'payload_too_large', { compress: true }],
  ['Content-Length exceeds', m('Content-Length exceeds the maximum allowed request size', 400), 'payload_too_large', { compress: true }],
  ['novita body', m(`Error code: 400 - ${JSON.stringify(NOVITA)}`, 400, NOVITA), 'payload_too_large', { compress: true }],
  ['zai body', m(`Error code: 400 - ${JSON.stringify(ZAI)}`, 400, ZAI), 'payload_too_large', { compress: true }],
  ['status-less RequestSize(bytes)', m('Server received a request which exceeds maximum allowed content length. RequestSize(bytes): 34021227, Limit(bytes): 33554432.'), 'payload_too_large', { compress: true }],
])
describe('test_error_classifier_byte_size.py: field length is neither payload nor overflow', () => {
  it.each(['metadata length exceeds maximum allowed', 'tools[0].description content length exceeds maximum allowed', 'response body size exceeds the maximum allowed', 'request size parameter page_size exceeds the maximum of 100'])('%s', (msg) => {
    const r = classifyFailure(m(msg, 400))
    expect(['payload_too_large', 'context_overflow']).not.toContain(r.reason)
  })
  it('test_sdk_400_field_length_is_not_a_body_byte_cap', () => {
    const body = { error: { message: 'tools[0].description content length exceeds maximum allowed', type: 'invalid_request_error', param: null, code: null } }
    const r = classifyFailure(m('Error code: 400', 400, body))
    expect([r.reason, r.shouldCompress]).toEqual(['format_error', false])
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// content policy, guardrail, WAF, reasoning level
// ---------------------------------------------------------------------------------------------------------------------------------
run('test_error_classifier_content_policy.py', [
  ['alibaba guardrail 502', m('Upstream error from Alibaba: Output data may contain inappropriate content.', 502, {}, { provider: 'nous' }), 'content_policy_blocked', { retryable: false }],
  ['alibaba guardrail status-less', m('Upstream error from Alibaba: Output data may contain inappropriate content.', undefined, {}, { provider: 'nous' }), 'content_policy_blocked', { retryable: false }],
  ['alibaba data_inspection_failed 400', m("Error code: 400 - {'error': {'message': 'Input data may contain inappropriate content.', 'type': 'data_inspection_failed', 'code': 'data_inspection_failed'}}", 400, {}, { provider: 'nous' }), 'content_policy_blocked', { retryable: false }],
])
const GUARDRAIL = "Error code: 403 - {'error': {'message': 'Request blocked: prompt injection patterns detected', 'code': 403, 'metadata': {'patterns': ['role_tag_injection'], 'provider_name': None}}}"
run('test_error_classifier_guardrail_blocked.py + upstream_blocked.py + data_policy.py', [
  ['guardrail 403 body', m(GUARDRAIL, 403, undefined, { provider: 'openrouter' }), 'guardrail_blocked', { retryable: false, fallback: true, rotate: false }],
  ['guardrail 403 short', m('403: Request blocked: prompt injection patterns detected', 403, undefined, { provider: 'openrouter' }), 'guardrail_blocked', { retryable: false }],
  ['guardrail stream relay lost the status', m('Request blocked: prompt injection patterns detected', undefined, undefined, { provider: 'openrouter' }), 'guardrail_blocked'],
  ['test_waf_and_auth_shapes_keep_their_own_reasons: waf', m('Error code: 403 - Your request was blocked.', 403, undefined, { provider: 'openrouter' }), 'upstream_blocked'],
  ['test_waf_and_auth_shapes_keep_their_own_reasons: auth', m('<html>Forbidden</html>', 403, undefined, { provider: 'openrouter' }), 'auth'],
  ['test_403_waf_block_is_upstream_blocked_not_auth: plain', m('Error code: 403 - Your request was blocked.', 403, undefined, { provider: 'openai-api' }), 'upstream_blocked', { retryable: false, fallback: true, rotate: false }],
  ['test_403_waf_block_is_upstream_blocked_not_auth: cloudflare challenge', m('<!doctype html><html><body>Enable JavaScript and cookies to continue</body></html>', 403, undefined, { provider: 'openai-api' }), 'upstream_blocked', { rotate: false }],
  ['test_403_waf_block_is_upstream_blocked_not_auth: challenge-platform', m("<!doctype html><html><script src='/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page'></script></html>", 403, undefined, { provider: 'openai-api' }), 'upstream_blocked'],
  ['test_generic_403_and_all_401_keep_auth: 403 html', m('<html><title>Forbidden</title><body>Access denied</body></html>', 403, undefined, { provider: 'openai-api' }), 'auth'],
  ['test_generic_403_and_all_401_keep_auth: 401 with waf text', m('<html>Enable JavaScript and cookies to continue</html>', 401, undefined, { provider: 'openai-api' }), 'auth'],
  ['test_403_data_policy_denied_never_retries_or_falls_back', m('Forbidden', 403, { error: { code: 'data_policy_denied', type: 'data_policy_denied', message: 'No endpoint qualifies.' } }, { provider: 'nous' }), 'data_policy_denied', { retryable: false, fallback: false, rotate: false }],
])

const TOKENPLAN_400 = "Error code: 400 - {'error':{'code':'invalid_parameter_error','param':None,'message':\"'reasoning_effort' must be one of: 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'\",'type':'invalid_request_error'}}"
run('test_error_classifier_reasoning_level.py', [
  ['closed level set: token plan', m(TOKENPLAN_400, 400, undefined, { provider: 'custom', model: 'm' }), 'reasoning_mandatory', { retryable: true, fallback: false }],
  ['closed level set: off, low, high, or max', m('HTTP 400: reasoning_effort must be one of off, low, high, or max.', 400, undefined, { provider: 'custom' }), 'reasoning_mandatory', { retryable: true, fallback: false }],
  ['closed level set: groq wording', m("Error code: 400 - {'error': {'message': \"'reasoning_effort' must be one of 'low', 'medium', or 'high'\", 'type': 'invalid_request_error'}}", 400, undefined, { provider: 'custom' }), 'reasoning_mandatory'],
  ['other enum wording keeps its classification: tool_choice', m("Error code: 400 - 'tool_choice' must be one of none, auto, required", 400, undefined, { provider: 'custom' }), 'format_error'],
  ['other enum wording keeps its classification: enable_thinking (the original asserts: not reasoning_mandatory)', m("Error code: 400 - 'reasoning_effort' must be 'none' when 'enable_thinking' is false", 400, undefined, { provider: 'custom' }), 'format_error'],
])

// ---------------------------------------------------------------------------------------------------------------------------------
// tests/agent/test_error_classifier_observed.py (bodies seen in real sessions) and test_error_classifier_aux_phrasings.py
// ---------------------------------------------------------------------------------------------------------------------------------
const AFFORD_402 = { error: { message: 'This request requires more credits, or fewer max_tokens. You requested up to 128000 tokens, but can only afford 81664. To increase, visit https://openrouter.ai/settings/credits and upgrade to a paid account', code: 402 } }
run('test_error_classifier_observed.py', [
  ['connection-error (APIConnectionError class)', m('Connection error.', undefined, undefined, { errorType: 'APIConnectionError', provider: 'custom' }), 'timeout', { retryable: true, fallback: false }],
  ['broken-pipe (ReadError class)', m('[Errno 32] Broken pipe', undefined, undefined, { errorType: 'ReadError', provider: 'nous' }), 'timeout', { retryable: true, fallback: false }],
  ['peer-closed-mid-body', m('peer closed connection without sending complete message body (incomplete chunked read)', undefined, undefined, { errorType: 'RemoteProtocolError' }), 'timeout', { retryable: true }],
  ['request-timeout (APITimeoutError class)', m('Request timed out.', undefined, undefined, { errorType: 'APITimeoutError' }), 'timeout', { retryable: true }],
  ['nous-404-no-credits', m('Error code: 404', 404, { status: 404, message: "Model 'anthropic/claude-opus-5' requires available credits. Your account balance is too low to use paid models — add credits at https://portal.example or pick a free model." }, { provider: 'nous' }), 'billing', { retryable: false, fallback: true }],
  ['nous-401-invalid-key', m('Error code: 401', 401, { status: 401, message: 'Your API key is invalid, blocked or out of funds. Please go visit the portal to sort that out.' }, { provider: 'nous' }), 'auth', { retryable: false, fallback: true }],
  ['cloudflare-502', m('Error code: 502', 502, { title: 'Error 502: Bad gateway', status: 502, detail: 'The origin web server returned an invalid or incomplete response to Cloudflare.', error_code: 502, error_name: 'origin_bad_gateway' }, { provider: 'nous' }), 'server_error', { retryable: true, fallback: false }],
  ['nous-500-unexpected', m('Error code: 500', 500, { status: 500, message: 'Something unexpected happened while processing your request. Please try again in a moment, or contact us if the issue persists.' }, { provider: 'nous' }), 'server_error', { retryable: true, fallback: false }],
  ['router-no-workers', m('Error code: 500', 500, { error: { message: 'No available workers (all circuits open or unhealthy)' } }, { provider: 'custom' }), 'server_error', { retryable: true, fallback: false }],
  ['test_affordable_402_classifies_as_billing_with_a_parseable_budget', m(`Error code: 402 - ${JSON.stringify(AFFORD_402)}`, 402, AFFORD_402, { provider: 'openrouter', model: 'anthropic/claude-opus-5.5' }), 'billing'],
])

type Aux = readonly [msg: string, status: number | undefined, reason: FailureReason, rotates: boolean, facts: Record<string, unknown>, extra?: Partial<FailureInput>]
const AUX: readonly Aux[] = [
  ['Quota exceeded for this key', 403, 'billing', true, { quota_exhausted: true }],
  ['this model requires a subscription, upgrade for access: https://ollama.com/upgrade', 403, 'billing', true, {}],
  ['RESOURCE_EXHAUSTED: project quota', 404, 'billing', true, {}],
  ['Insufficient funds for this request', undefined, 'billing', true, {}],
  ['This request requires more credits, but can only afford 7117', 402, 'billing', true, {}],
  ['model_not_supported_on_free_tier', 400, 'billing', true, {}],
  ['Rate limit exceeded: insufficient credits for burst', 429, 'rate_limit', true, {}],
  ['RESOURCE_EXHAUSTED: Worker local total request limit reached (32/32)', 429, 'rate_limit', true, {}],
  ['RESOURCE_EXHAUSTED: You have reached your daily limit.', 429, 'billing', true, { quota_exhausted: true }],
  ["You've hit your weekly usage limit.", undefined, 'billing', true, { quota_exhausted: true }],
  ['Too many tokens per day, please wait before retrying', 429, 'rate_limit', true, { quota_exhausted: true }],
  ["Quota exceeded for quota metric 'Generate Content API requests per day'", 429, 'rate_limit', true, { quota_exhausted: true }],
  ['event:error :HTTP_STATUS/429 data:{"code":"Throttling.AllocationQuota","message":"Allocated quota exceeded."}', 429, 'rate_limit', true, { quota_exhausted: true }],
  ['unauthenticated:bad-credentials', 403, 'auth', true, {}],
  ['Error code: 401 - invalid key', undefined, 'auth', true, {}],
  ["Model 'x' not found in our configuration or OpenRouter catalog.", 404, 'model_not_found', false, {}],
  ['The model qwen3:8b is not supported when using this account', 400, 'model_entitlement', true, {}],
  ['model kimi-k2-thinking is not supported when using this account', undefined, 'model_entitlement', true, {}],
  ['Error code: 400 - {\'error\': {\'message\': "The \'kimi-k2\' model is not supported for this account."}}', undefined, 'model_entitlement', true, {}],
  ['This model is not supported for image input', 400, 'format_error', false, { route_rejects_model: true }],
  ['Streaming is not supported for this account', 400, 'format_error', false, { route_rejects_model: true }],
  ['Tool use is not supported with this model', 400, 'format_error', false, { route_rejects_model: true }],
  ['The model parameter temperature is not supported for this account', 400, 'format_error', false, {}],
  ['Vision: model is not supported for this account', undefined, 'unknown', false, {}],
  ['RemoteProtocolError: response ended prematurely', undefined, 'timeout', false, { transport: 'connection' }],
  ['upstream: connection reset by peer', 502, 'server_error', false, { transport: 'connection' }],
  ['The model credits-v1 does not exist', 404, 'model_not_found', false, {}],
  ['The model credits-v1 does not exist', undefined, 'model_not_found', false, {}],
  ['Invalid API key. Manage API keys and credits at https://example.com/credits', 403, 'auth', false, {}],
  ['Rate limit reached, see https://example.com/credits', 429, 'rate_limit', true, {}],
  ['token rejected', 401, 'auth', true, {}, { errorType: 'AuthenticationError' }],
  ['Could not connect to the endpoint URL', undefined, 'timeout', false, {}, { errorType: 'EndpointConnectionError' }],
]
run('test_error_classifier_aux_phrasings.py (the auxiliary phrasings, provider openrouter)', AUX.map(([msg, status, reason, rotates, facts, extra], i): Row => [`phrasing ${i + 1}: ${msg.slice(0, 60)}`, m(msg, status, {}, { provider: 'openrouter', ...extra }), reason, { rotate: rotates, ctx: facts }]))
run('test_error_classifier_aux_phrasings.py: premature close wording is never a large session\'s overflow', [
  ['response ended prematurely', m('RemoteProtocolError: response ended prematurely', undefined, undefined, { model: 'gpt-4o', approxTokens: 150_000, contextLength: 200_000, numMessages: 250 }), 'timeout', { compress: false, ctx: { transport: 'connection' } }],
  ['stream reset', m('RemoteProtocolError: stream reset', undefined, undefined, { approxTokens: 150_000, contextLength: 200_000, numMessages: 250 }), 'timeout', { compress: false }],
  ['LocalProtocolError', m("LocalProtocolError: can't handle event type ConnectionClosed when role=SERVER", undefined, undefined, { approxTokens: 150_000, contextLength: 200_000, numMessages: 250 }), 'timeout', { compress: false }],
  ['upstream: connection reset', m('upstream: connection reset', undefined, undefined, { approxTokens: 150_000, contextLength: 200_000, numMessages: 250 }), 'timeout', { compress: false }],
  ['peer closed connection (the disconnect path keeps main\'s phrasings)', m('peer closed connection without sending complete message body (incomplete chunked read)', undefined, undefined, { approxTokens: 150_000, contextLength: 200_000, numMessages: 250 }), 'context_overflow', { compress: true, ctx: { transport: 'connection' } }],
])

describe('the port is big enough', () => {
  it('this file runs at least 100 Hermes classifier cases', () => {
    expect(total + 6).toBeGreaterThanOrEqual(100) // + the 6 cases of the plain describe/it blocks above
  })
})
