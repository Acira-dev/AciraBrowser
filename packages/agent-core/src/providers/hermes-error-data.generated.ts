// SPDX-License-Identifier: MIT
// GENERATED: do not edit by hand. Regenerate with `node scripts/import-hermes-errors.mjs <path to the hermes-agent clone>`; test/providers/hermes-error-data.test.ts fails if this file differs from what the script writes.
//
// Source project: Hermes Agent, https://github.com/NousResearch/hermes-agent, MIT License, Copyright (c) 2025 Nous Research.
// Source commit: 8545feeb1a53fc73375dfa98cf65cafadba66bf0
// Original files (LF-normalised SHA-256, line count):
//   agent/error_classifier.py  8ca2640a38ed1d6d5452bff4965a1a60e2510674de1928b5c0eaa4dd92267375  1760 lines
//   agent/retry_utils.py  4c643880c012dd536dca08041f1bae93b6a58477186b5cf0b4e27ec3c640014c  196 lines
//   agent/tool_guardrails.py  e7aae39046fc105bdba9052be4cdf332eb38a08768519d45361bd1309bc6f773  663 lines
//   agent/think_scrubber.py  ae40e81090717cf591bcde9c314c3d9db26c54e748947afc90e1ec1cbeefef94  189 lines
//   agent/turn_empty_response.py  c547e532fd6a82269bd88aa4a2bef8547b59995c3db14de2b2e44adfe66067d4  406 lines
//   agent/turn_recovery.py  eb555c0561c6c917d14835f2e4ac9eefddbcee02c6a336cda7ab6bc16c628c30  1995 lines
//   agent/model_metadata.py  eea542d68b64733bb27ecfcca4d56eb76c3baad65933a4eb98cf0bf3688f8fe8  2607 lines
// The tables below are the original Python tables, verbatim (strings are lower-case substrings the classifier looks for in the error text).
// Product code reads them only through src/providers/failure-classifier.ts; the provider names inside them are data, not logic.

export interface HermesTable {
  /** The Python name in the original file. */
  readonly name: string
  /** Where the table belongs in the failure taxonomy. */
  readonly category: string
  readonly file: string
  readonly line: number
}

export const HERMES_SOURCE = {
  project: 'hermes-agent',
  license: 'MIT',
  commit: "8545feeb1a53fc73375dfa98cf65cafadba66bf0",
  files: {
    "agent/error_classifier.py": "8ca2640a38ed1d6d5452bff4965a1a60e2510674de1928b5c0eaa4dd92267375",
    "agent/retry_utils.py": "4c643880c012dd536dca08041f1bae93b6a58477186b5cf0b4e27ec3c640014c",
    "agent/tool_guardrails.py": "e7aae39046fc105bdba9052be4cdf332eb38a08768519d45361bd1309bc6f773",
    "agent/think_scrubber.py": "ae40e81090717cf591bcde9c314c3d9db26c54e748947afc90e1ec1cbeefef94",
    "agent/turn_empty_response.py": "c547e532fd6a82269bd88aa4a2bef8547b59995c3db14de2b2e44adfe66067d4",
    "agent/turn_recovery.py": "eb555c0561c6c917d14835f2e4ac9eefddbcee02c6a336cda7ab6bc16c628c30",
    "agent/model_metadata.py": "eea542d68b64733bb27ecfcca4d56eb76c3baad65933a4eb98cf0bf3688f8fe8",
  },
} as const

/** agent/error_classifier.py:318 _CONTEXT_OVERFLOW_PATTERNS [context_overflow] */
export const HCONTEXT_OVERFLOW_PATTERNS: readonly string[] = [
  "context length",
  "context size",
  "maximum context",
  "token limit",
  "too many tokens",
  "reduce the length",
  "exceeds the limit",
  "context window",
  "prompt is too long",
  "prompt exceeds max length",
  "max_tokens",
  "maximum number of tokens",
  "exceeds the max_model_len",
  "max_model_len",
  "prompt length",
  "input is too long",
  "maximum model length",
  "context length exceeded",
  "truncating input",
  "slot context",
  "n_ctx_slot",
  "超过最大长度",
  "上下文长度",
  "tokens in request more than max tokens allowed",
  "input is too long",
  "max input token",
  "input token",
  "exceeds the maximum number of input tokens",
  "maximum allowed input length",
]

/** agent/error_classifier.py:207 _PAYLOAD_TOO_LARGE_PATTERNS [context_overflow] */
export const HPAYLOAD_TOO_LARGE_PATTERNS: readonly string[] = [
  "request entity too large",
  "payload too large",
  "error code: 413",
  "request_too_large",
  "request exceeds the maximum size",
]

/** agent/error_classifier.py:262 _IMAGE_TOO_LARGE_PATTERNS [context_overflow] */
export const HIMAGE_TOO_LARGE_PATTERNS: readonly string[] = [
  "image exceeds",
  "image too large",
  "image_too_large",
  "image size exceeds",
  "image dimensions exceed",
  "dimensions exceed max allowed size",
  "max allowed size: 8000",
  "media exceeds",
  "media too large",
  "patches after processing",
  "make sure your payload is below",
  "streamreadconstraints.getmaxstringlength",
]

/** agent/model_metadata.py:1343 _OUTPUT_CAP_SIGNALS [context_overflow] */
export const HOUTPUT_CAP_SIGNALS: ReadonlyArray<ReadonlyArray<string>> = [
  ["range of max_tokens should be"],
  ["available_tokens"],
  ["available tokens"],
  ["in the output", "maximum context length"],
  ["requested", "output tokens"],
  ["should be"],
  ["less than or equal"],
  ["must be"],
  ["exceeds model", "maximum output tokens"],
  ["output limit"],
  ["maximum allowed number of output tokens"],
  ["max_tokens is too large", "supports at most"],
  ["tokens from the input messages", "tokens for the completion"],
  ["limited to"],
]

/** agent/model_metadata.py:1351 _INPUT_OVERFLOW_SIGNALS [context_overflow] */
export const HINPUT_OVERFLOW_SIGNALS: readonly string[] = [
  "prompt is too long",
  "prompt too long",
  "input is too long",
  "input token",
  "prompt length",
  "prompt contains",
  "reduce the length",
]

/** agent/model_metadata.py:1359 _PARSEABLE_OUTPUT_CAP_SIGNALS [context_overflow] */
export const HPARSEABLE_OUTPUT_CAP_SIGNALS: ReadonlyArray<ReadonlyArray<string>> = [
  ["max_tokens", "available_tokens"],
  ["max_tokens", "available tokens"],
  ["in the output", "maximum context length"],
  ["maximum context length", "requested", "output tokens"],
  ["maximum context length", "in the completion"],
  ["maximum context length", "for the completion"],
  ["range of max_tokens should be"],
  ["exceeds model", "maximum output tokens"],
  ["output limit"],
  ["max_tokens", "maximum allowed number of output tokens"],
  ["max_tokens is too large", "supports at most"],
  ["tokens from the input messages", "tokens for the completion"],
  ["limited to"],
]

/** agent/error_classifier.py:177 _RATE_LIMIT_PATTERNS [rate_limit] */
export const HRATE_LIMIT_PATTERNS: readonly string[] = [
  "rate limit",
  "rate_limit",
  "too many requests",
  "throttled",
  "requests per minute",
  "tokens per minute",
  "requests per day",
  "try again in",
  "please retry after",
  "resource exhausted",
  "resource_exhausted",
  "resource-exhausted",
  "resourceexhausted",
  "rate increased too quickly",
  "throttlingexception",
  "too many concurrent requests",
  "servicequotaexceededexception",
  "throttling",
]

/** agent/error_classifier.py:142 _RESOURCE_EXHAUSTED_PATTERNS [rate_limit] */
export const HRESOURCE_EXHAUSTED_PATTERNS: readonly string[] = ["resource exhausted", "resource_exhausted", "resource-exhausted", "resourceexhausted"]

/** agent/error_classifier.py:199 _USAGE_LIMIT_PATTERNS [rate_limit] */
export const HUSAGE_LIMIT_PATTERNS: readonly string[] = ["usage limit", "quota", "limit exceeded", "key limit exceeded"]

/** agent/error_classifier.py:200 _USAGE_LIMIT_TRANSIENT_SIGNALS [rate_limit] */
export const HUSAGE_LIMIT_TRANSIENT_SIGNALS: readonly string[] = [
  "try again",
  "retry",
  "resets at",
  "reset in",
  "resets in",
  "reset after",
  "available in",
  "wait",
  "requests remaining",
  "periodic",
  "window",
  "per minute",
  "per second",
]

/** agent/error_classifier.py:1487 _RESET_FIELDS [rate_limit] */
export const HRESET_FIELDS: readonly string[] = ["resets_in_seconds", "resets_at", "reset_at", "retry_after"]

/** agent/error_classifier.py:1488 _RESET_HEADERS [rate_limit] */
export const HRESET_HEADERS: readonly string[] = ["retry-after", "Retry-After", "x-ratelimit-reset", "X-RateLimit-Reset"]

/** agent/error_classifier.py:112 _FREE_TIER_REFUSAL_PATTERNS [billing] */
export const HFREE_TIER_REFUSAL_PATTERNS: readonly string[] = ["model_not_supported_on_free_tier", "not available on the free tier", "isn't available on the free tier"]

/** agent/error_classifier.py:114 _BILLING_PATTERNS [billing] */
export const HBILLING_PATTERNS: readonly string[] = [
  "insufficient credits",
  "insufficient_quota",
  "insufficient balance",
  "credit balance",
  "credits exhausted",
  "credits have been exhausted",
  "requires available credits",
  "account balance is too low",
  "no usable credits",
  "top up your credits",
  "payment required",
  "billing hard limit",
  "exceeded your current quota",
  "account is deactivated",
  "plan does not include",
  "out of extra usage",
  "out of funds",
  "run out of funds",
  "balance_depleted",
  "insufficient funds",
  "can only afford",
  "budget limit exceeded",
  "model_not_supported_on_free_tier",
  "not available on the free tier",
  "isn't available on the free tier",
  "hard billing limit",
]

/** agent/error_classifier.py:133 _LONG_QUOTA_WINDOW_PATTERNS [billing] */
export const HLONG_QUOTA_WINDOW_PATTERNS: readonly string[] = [
  "tokens per day",
  "daily limit",
  "daily quota",
  "weekly usage limit",
  "weekly limit",
  "reached your session usage limit",
]

/** agent/error_classifier.py:137 _QUOTA_WINDOW_PATTERNS [billing] */
export const HQUOTA_WINDOW_PATTERNS: readonly string[] = [
  "tokens per day",
  "daily limit",
  "daily quota",
  "weekly usage limit",
  "weekly limit",
  "reached your session usage limit",
  "quota exceeded",
  "quota_exceeded",
  "upgrade for higher limits",
]

/** agent/error_classifier.py:139 _ACCOUNT_WALL_PATTERNS [billing] */
export const HACCOUNT_WALL_PATTERNS: readonly string[] = [
  "insufficient credits",
  "insufficient_quota",
  "insufficient balance",
  "credit balance",
  "credits exhausted",
  "credits have been exhausted",
  "requires available credits",
  "account balance is too low",
  "no usable credits",
  "top up your credits",
  "payment required",
  "billing hard limit",
  "exceeded your current quota",
  "account is deactivated",
  "plan does not include",
  "out of extra usage",
  "out of funds",
  "run out of funds",
  "balance_depleted",
  "insufficient funds",
  "can only afford",
  "budget limit exceeded",
  "model_not_supported_on_free_tier",
  "not available on the free tier",
  "isn't available on the free tier",
  "hard billing limit",
  "tokens per day",
  "daily limit",
  "daily quota",
  "weekly usage limit",
  "weekly limit",
  "reached your session usage limit",
  "quota exceeded",
  "quota_exceeded",
  "upgrade for higher limits",
  "key limit exceeded",
  "spending limit",
  "budget limit",
  "requires a subscription",
  "upgrade for access",
]

/** agent/error_classifier.py:141 _WALL_WORDS [billing] */
export const HWALL_WORDS: readonly string[] = [
  "insufficient credits",
  "insufficient_quota",
  "insufficient balance",
  "credit balance",
  "credits exhausted",
  "credits have been exhausted",
  "requires available credits",
  "account balance is too low",
  "no usable credits",
  "top up your credits",
  "payment required",
  "billing hard limit",
  "exceeded your current quota",
  "account is deactivated",
  "plan does not include",
  "out of extra usage",
  "out of funds",
  "run out of funds",
  "balance_depleted",
  "insufficient funds",
  "can only afford",
  "budget limit exceeded",
  "model_not_supported_on_free_tier",
  "not available on the free tier",
  "isn't available on the free tier",
  "hard billing limit",
  "tokens per day",
  "daily limit",
  "daily quota",
  "weekly usage limit",
  "weekly limit",
  "reached your session usage limit",
  "quota exceeded",
  "quota_exceeded",
  "upgrade for higher limits",
  "key limit exceeded",
  "spending limit",
  "budget limit",
  "requires a subscription",
  "upgrade for access",
  "quota",
  "billing",
  "free tier",
  "free-tier",
]

/** agent/error_classifier.py:143 _403_404_WALL_PATTERNS [billing] */
export const H403_404_WALL_PATTERNS: readonly string[] = [
  "insufficient credits",
  "insufficient_quota",
  "insufficient balance",
  "credit balance",
  "credits exhausted",
  "credits have been exhausted",
  "requires available credits",
  "account balance is too low",
  "no usable credits",
  "top up your credits",
  "payment required",
  "billing hard limit",
  "exceeded your current quota",
  "account is deactivated",
  "plan does not include",
  "out of extra usage",
  "out of funds",
  "run out of funds",
  "balance_depleted",
  "insufficient funds",
  "can only afford",
  "budget limit exceeded",
  "model_not_supported_on_free_tier",
  "not available on the free tier",
  "isn't available on the free tier",
  "hard billing limit",
  "tokens per day",
  "daily limit",
  "daily quota",
  "weekly usage limit",
  "weekly limit",
  "reached your session usage limit",
  "quota exceeded",
  "quota_exceeded",
  "upgrade for higher limits",
  "key limit exceeded",
  "spending limit",
  "budget limit",
  "requires a subscription",
  "upgrade for access",
  "resource exhausted",
  "resource_exhausted",
  "resource-exhausted",
  "resourceexhausted",
]

/** agent/error_classifier.py:148 _UNVERIFIED_BILLING_PATTERNS [billing] */
export const HUNVERIFIED_BILLING_PATTERNS: readonly string[] = ["out of extra usage"]

/** agent/error_classifier.py:162 _BILLING_ERROR_CODES [billing] */
export const HBILLING_ERROR_CODES: readonly string[] = [
  "balance_depleted",
  "billing_not_active",
  "credit_balance_exhausted",
  "insufficient_credits",
  "insufficient_credits_for_paid_model",
  "insufficient_quota",
  "member_spend_cap_exceeded",
  "model_not_supported_on_free_tier",
  "no_usable_credits",
  "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "payment_required",
  "personal-team-blocked:spending-limit",
  "project_spend_limit_exceeded",
  "terminal_quota_exhausted",
]

/** agent/error_classifier.py:187 _OVERLOADED_PATTERNS [overloaded] */
export const HOVERLOADED_PATTERNS: readonly string[] = [
  "overloaded",
  "temporarily overloaded",
  "service is temporarily overloaded",
  "service may be temporarily overloaded",
  "server is overloaded",
  "server overloaded",
  "server overload",
  "server_overload",
  "service overloaded",
  "service is overloaded",
  "upstream overloaded",
  "currently overloaded",
  "upstream model provider is temporarily unavailable. please try again in a moment.",
  "at capacity",
  "over capacity",
]

/** agent/error_classifier.py:303 _MEMORY_CEILING_PATTERNS [overloaded] */
export const HMEMORY_CEILING_PATTERNS: readonly string[] = [
  "memory guard",
  "memory limit exceeded",
  "memory_guard_tier",
  "dynamic ceiling",
  "memory ceiling",
  "available memory",
  "out of memory",
  "insufficient memory",
  "prefill would require",
  "predicted peak would",
  "prefill safety cap",
  "metal_cap",
]

/** agent/error_classifier.py:311 _MEMORY_CEILING_ERROR_CODES [overloaded] */
export const HMEMORY_CEILING_ERROR_CODES: readonly string[] = ["omlx_prefill_memory_exceeded", "prefill_memory_aborted", "prefill_memory_exceeded"]

/** agent/error_classifier.py:1230 _403_TRANSIENT_CODES [overloaded] */
export const H403_TRANSIENT_CODES: readonly string[] = ["upstream_unavailable"]

/** agent/error_classifier.py:474 _EMPTY_PROVIDER_RESPONSE_PATTERNS [server_error] */
export const HEMPTY_PROVIDER_RESPONSE_PATTERNS: readonly string[] = [
  "returned an empty response",
  "empty response despite retries",
  "provider returned an empty response",
  "model returning empty responses",
  "empty response stream",
]

/** agent/error_classifier.py:480 _TIMEOUT_MESSAGE_PATTERNS [timeout_connection] */
export const HTIMEOUT_MESSAGE_PATTERNS: readonly string[] = [
  "timed out",
  "turn timed out",
  "request timed out",
  "deadline exceeded",
  "operation timed out",
  "upstream timed out",
]

/** agent/error_classifier.py:489 _CONNECTION_MESSAGE_PATTERNS [timeout_connection] */
export const HCONNECTION_MESSAGE_PATTERNS: readonly string[] = [
  "connection refused",
  "econnrefused",
  "no route to host",
  "network is unreachable",
  "network unreachable",
  "name or service not known",
  "temporary failure in name resolution",
  "nodename nor servname provided",
  "getaddrinfo failed",
  "getaddrinfo enotfound",
  "eai_again",
  "fetch failed",
  "failed to fetch",
  "upstream connect error",
]

/** agent/error_classifier.py:499 _TRANSPORT_ERROR_TYPES [timeout_connection] */
export const HTRANSPORT_ERROR_TYPES: readonly string[] = [
  "APIConnectionError",
  "APITimeoutError",
  "BrokenPipeError",
  "ConnectError",
  "ConnectTimeout",
  "ConnectionAbortedError",
  "ConnectionError",
  "ConnectionResetError",
  "PoolTimeout",
  "ReadError",
  "ReadTimeout",
  "RemoteProtocolError",
  "SSLEOFError",
  "SSLError",
  "SSLSyscallError",
  "SSLWantReadError",
  "SSLWantWriteError",
  "SSLZeroReturnError",
  "ServerDisconnectedError",
  "TimeoutError",
]

/** agent/error_classifier.py:507 _TRANSPORT_TYPE_MARKERS [timeout_connection] */
export const HTRANSPORT_TYPE_MARKERS: readonly string[] = ["Connection", "Timeout", "DNS", "SSL"]

/** agent/error_classifier.py:529 _SSL_TRANSIENT_PATTERNS [timeout_connection] */
export const HSSL_TRANSIENT_PATTERNS: readonly string[] = [
  "bad record mac",
  "ssl alert",
  "tls alert",
  "ssl handshake failure",
  "tlsv1 alert",
  "sslv3 alert",
  "bad_record_mac",
  "ssl_alert",
  "tls_alert",
  "tls_alert_internal_error",
  "[ssl:",
]

/** agent/error_classifier.py:520 _SSL_CERT_VERIFY_PATTERNS [timeout_connection] */
export const HSSL_CERT_VERIFY_PATTERNS: readonly string[] = [
  "certificate verify failed",
  "certificate_verify_failed",
  "unable to get local issuer certificate",
  "self-signed certificate",
  "self signed certificate",
  "certificate has expired",
  "hostname mismatch, certificate is not valid",
  "unable to verify the first certificate",
]

/** agent/error_classifier.py:511 _SERVER_DISCONNECT_PATTERNS [stream_cut] */
export const HSERVER_DISCONNECT_PATTERNS: readonly string[] = [
  "server disconnected",
  "peer closed connection",
  "connection reset by peer",
  "connection was closed",
  "network connection lost",
  "unexpected eof",
  "incomplete chunked read",
]

/** agent/error_classifier.py:516 _PREMATURE_CLOSE_PATTERNS [stream_cut] */
export const HPREMATURE_CLOSE_PATTERNS: readonly string[] = ["connection reset", "response ended prematurely", "remoteprotocolerror", "localprotocolerror"]

/** agent/turn_recovery.py:1200 _STREAM_DROP_MARKERS [stream_cut] */
export const HSTREAM_DROP_MARKERS: readonly string[] = [
  "connection lost",
  "connection reset",
  "connection closed",
  "network connection",
  "network error",
  "terminated",
]

/** agent/error_classifier.py:464 _AUTH_PATTERNS [auth] */
export const HAUTH_PATTERNS: readonly string[] = [
  "invalid api key",
  "invalid_api_key",
  "gateway_auth_failed",
  "authentication",
  "unauthorized",
  "error code: 401",
  "forbidden",
  "invalid token",
  "token expired",
  "token revoked",
  "access denied",
  "failed to extract accountid from token",
]

/** agent/error_classifier.py:447 _CONTENT_POLICY_BLOCKED_PATTERNS [content_filter] */
export const HCONTENT_POLICY_BLOCKED_PATTERNS: readonly string[] = [
  "flagged for possible cybersecurity risk",
  "trusted access for cyber",
  "violates our usage policies",
  "violates openai's usage policies",
  "your request was flagged by",
  "prompt was flagged by our safety",
  "responses cannot be generated due to safety",
  "content_filter",
  "responsibleaipolicyviolation",
  "new_sensitive",
  "content exists risk",
  "data may contain inappropriate content",
  "data_inspection_failed",
]

/** agent/error_classifier.py:461 _PROMPT_INJECTION_GUARDRAIL_PATTERNS [content_filter] */
export const HPROMPT_INJECTION_GUARDRAIL_PATTERNS: readonly string[] = ["prompt injection patterns detected"]

/** agent/error_classifier.py:438 _ACCOUNT_POLICY_BLOCK_PATTERNS [content_filter] */
export const HACCOUNT_POLICY_BLOCK_PATTERNS: readonly string[] = ["blocked for a previous policy violation"]

/** agent/error_classifier.py:539 _UPSTREAM_BLOCKED_PATTERNS [content_filter] */
export const HUPSTREAM_BLOCKED_PATTERNS: readonly string[] = [
  "your request was blocked",
  "request blocked",
  "sorry, you have been blocked",
  "enable javascript and cookies to continue",
  "cdn-cgi/challenge-platform",
  "cf-browser-verification",
  "challenge-error-text",
  "__cf_chl",
  "cf-error-details",
  "attention required! | cloudflare",
]

/** agent/error_classifier.py:398 _REQUEST_VALIDATION_PATTERNS [invalid_request] */
export const HREQUEST_VALIDATION_PATTERNS: readonly string[] = [
  "unknown parameter",
  "unsupported parameter",
  "unrecognized request argument",
  "invalid_request_error",
  "unknown_parameter",
  "unsupported_parameter",
]

/** agent/error_classifier.py:367 _INVALID_MESSAGE_BODY_PATTERNS [invalid_request] */
export const HINVALID_MESSAGE_BODY_PATTERNS: readonly string[] = [
  "must have non-empty content",
  "messages must have non-empty",
  "invalid_request_body",
  "text content blocks must be non-empty",
  "content field is required",
  "messages: at least one message is required",
  "no user query found",
]

/** agent/error_classifier.py:379 _ROLE_ALTERNATION_PATTERNS [invalid_request] */
export const HROLE_ALTERNATION_PATTERNS: readonly string[] = [
  "roles must alternate",
  "role must alternate",
  "must alternate between",
  "consecutive user messages",
  "consecutive messages with the same role",
  "consecutive messages of the same role",
  "same role in a row",
  "multiple user messages in a row",
  "adjacent messages with the same role",
]

/** agent/error_classifier.py:746 _STREAM_RENDER_ERROR_PATTERNS [invalid_request] */
export const HSTREAM_RENDER_ERROR_PATTERNS: readonly string[] = ["error rendering", "rendering prompt", "jinja template", "jinja render"]

/** agent/error_classifier.py:271 _IMAGE_CORRUPT_PATTERNS [invalid_request] */
export const HIMAGE_CORRUPT_PATTERNS: readonly string[] = [
  "invalid png image",
  "invalid jpeg image",
  "base64 string of provided image cannot be decoded",
  "downloaded response does not contain a valid jpg, png, webp, or ico image",
]

/** agent/error_classifier.py:283 _MULTIMODAL_TOOL_CONTENT_PATTERNS [invalid_request] */
export const HMULTIMODAL_TOOL_CONTENT_PATTERNS: readonly string[] = [
  "text is not set",
  "tool message content must be a string",
  "tool content must be a string",
  "tool message must be a string",
  "expected string, got list",
  "expected string, got array",
  "tool_call.content must be string",
  "tool.content.str",
  "input should be a valid string",
  "chatcompletionrequesttoolmessagecontent",
]

/** agent/error_classifier.py:601 UNSUPPORTED_PARAM_MARKERS [invalid_request] */
export const HUNSUPPORTED_PARAM_MARKERS: readonly string[] = [
  "unsupported parameter",
  "unsupported_parameter",
  "not supported",
  "does not support",
  "doesn't support",
  "is deprecated for this model",
  "unknown parameter",
  "unrecognized request argument",
  "unrecognized parameter",
  "invalid parameter",
  "extra inputs are not permitted",
  "invalid option: expected one of",
]

/** agent/error_classifier.py:410 _PARAM_REJECTION_WORDS [invalid_request] */
export const HPARAM_REJECTION_WORDS: readonly string[] = ["not supported", "unsupported", "unknown", "unrecognized"]

/** agent/error_classifier.py:413 _THINKING_MUTATION_WORDS [invalid_request] */
export const HTHINKING_MUTATION_WORDS: readonly string[] = ["signature", "cannot be modified", "must remain as they were"]

/** agent/error_classifier.py:629 _REASONING_REQUIRED_MARKERS [invalid_request] */
export const HREASONING_REQUIRED_MARKERS: readonly string[] = [
  "mandatory",
  "cannot be disabled",
  "can't be disabled",
  "must be enabled",
  "is required",
  "always enabled",
  "cannot be turned off",
]

/** agent/error_classifier.py:641 _REASONING_LEVEL_REJECTION_MARKERS [invalid_request] */
export const HREASONING_LEVEL_REJECTION_MARKERS: readonly string[] = ["must be one of", "invalid value for"]

/** agent/error_classifier.py:362 _NO_USER_QUERY_SIGNAL [invalid_request] */
export const HNO_USER_QUERY_SIGNAL: string = "no user query found"

/** agent/error_classifier.py:591 _REASONING_MANDATORY_PATTERN [invalid_request] */
export const HREASONING_MANDATORY_PATTERN: string = "reasoning is mandatory"

/** agent/error_classifier.py:407 _SERVER_INJECTED_PARAM_SENDERS [invalid_request] */
export const HSERVER_INJECTED_PARAM_SENDERS: Readonly<Record<string, unknown>> = {
  "prompt_cache_retention": ["meta", "muse", "msl", "model-api", "bedrock", "mantle"],
}

/** agent/error_classifier.py:389 _MALFORMED_TOOL_ARGS_PATTERNS [tool_call_malformed] */
export const HMALFORMED_TOOL_ARGS_PATTERNS: readonly string[] = [
  "invalid tool call arguments",
  "invalid tool_call arguments",
  "invalid tool_calls arguments",
  "invalid function call arguments",
  "invalid function_call arguments",
  "tool call arguments are invalid",
  "tool_call arguments are invalid",
  "function call arguments are invalid",
  "function_call arguments are invalid",
]

/** agent/error_classifier.py:350 _MODEL_NOT_FOUND_PATTERNS [model_not_found] */
export const HMODEL_NOT_FOUND_PATTERNS: readonly string[] = [
  "is not a valid model",
  "invalid model",
  "model not found",
  "model_not_found",
  "does not exist",
  "no such model",
  "unknown model",
  "unsupported model",
  "no endpoints found that support tool use",
  "openrouter catalog",
  "is no longer free",
]

/** agent/error_classifier.py:345 _ROUTE_MODEL_REJECTION_PATTERNS [model_not_found] */
export const HROUTE_MODEL_REJECTION_PATTERNS: readonly string[] = [
  "model is not supported",
  "model_not_supported",
  "does not support this model",
  "is not supported when using",
  "not supported with this",
  "not supported for this account",
]

/** agent/error_classifier.py:431 _PROVIDER_POLICY_BLOCKED_PATTERNS [model_not_found] */
export const HPROVIDER_POLICY_BLOCKED_PATTERNS: readonly string[] = [
  "no endpoints available matching your guardrail",
  "no endpoints available matching your data policy",
  "no endpoints found matching your data policy",
]

/** agent/error_classifier.py:782 _PROVIDER_CODE_FAMILIES [provider_codes] */
export const HPROVIDER_CODE_FAMILIES: Readonly<Record<string, unknown>> = {
  "openai-codex": "openai",
  "google": "gemini",
  "google-gemini": "gemini",
  "google-ai-studio": "gemini",
  "vertex": "gemini",
  "google-vertex": "gemini",
}

/** agent/error_classifier.py:784 _PROVIDER_CODE_VERDICTS [provider_codes] */
export const HPROVIDER_CODE_VERDICTS: Readonly<Record<string, unknown>> = {
  "openai": {
    "server_error": "@_V_SERVER_ERROR",
  },
  "gemini": {
    "unavailable": "@_V_OVERLOADED",
    "deadline_exceeded": "@_V_TIMEOUT",
    "internal": "@_V_SERVER_ERROR",
  },
  "anthropic": {
    "api_error": "@_V_SERVER_ERROR",
    "rate_limit_error": "@_V_RATE_LIMIT",
  },
}

/** agent/tool_guardrails.py:21 IDEMPOTENT_TOOL_NAMES [tool_guard] */
export const HIDEMPOTENT_TOOL_NAMES: readonly string[] = [
  "browser_console",
  "browser_get_images",
  "browser_snapshot",
  "read_file",
  "search_files",
  "session_search",
  "skill_view",
  "skills_list",
  "web_extract",
  "web_search",
]

/** agent/tool_guardrails.py:27 STALL_GUARD_REPEATABLE_TOOLS [tool_guard] */
export const HSTALL_GUARD_REPEATABLE_TOOLS: readonly string[] = ["process_manage"]

/** agent/tool_guardrails.py:28 _STALL_GUARD_REPEATABLE_SUFFIXES [tool_guard] */
export const HSTALL_GUARD_REPEATABLE_SUFFIXES: readonly string[] = ["_get_result", "_poll"]

/** agent/tool_guardrails.py:30 STALL_GUARD_IDENTICAL_CALL_THRESHOLD [tool_guard] */
export const HSTALL_GUARD_IDENTICAL_CALL_THRESHOLD: number = 3

/** agent/tool_guardrails.py:42 IDENTICAL_RESULT_STUB_MIN_CHARS [tool_guard] */
export const HIDENTICAL_RESULT_STUB_MIN_CHARS: number = 512

/** agent/tool_guardrails.py:48 FAILURE_TOLERANT_TOOL_NAMES [tool_guard] */
export const HFAILURE_TOLERANT_TOOL_NAMES: readonly string[] = ["browser_navigate", "execute_code", "process", "process_manage", "terminal", "web_extract"]

/** agent/tool_guardrails.py:54 PROGRESS_RESET_TOOL_NAMES [tool_guard] */
export const HPROGRESS_RESET_TOOL_NAMES: readonly string[] = [
  "browser_click",
  "browser_navigate",
  "browser_press",
  "browser_type",
  "cronjob",
  "cronjob_manage",
  "delegate_task",
  "execute_code",
  "memory",
  "patch",
  "process",
  "process_manage",
  "send_message",
  "skill_manage",
  "terminal",
  "todo",
  "todo_list",
  "write_file",
]

/** agent/think_scrubber.py:24 THINK_TAG_NAMES [think_tags] */
export const HTHINK_TAG_NAMES: readonly string[] = ["think", "thinking", "reasoning", "thought", "REASONING_SCRATCHPAD", "思考", "反思", "推理", "推敲", "mm:think"]

/** agent/retry_utils.py:179 LIVE_RETRY_WAIT_CAP_S [retry_after] */
export const HLIVE_RETRY_WAIT_CAP_S: number = 60

/** agent/retry_utils.py:182 RETRY_AFTER_CAP_S [retry_after] */
export const HRETRY_AFTER_CAP_S: number = 600

/** Regular expressions of the original (Python `re` syntax, which JavaScript reads the same for these patterns). */
export const HERMES_REGEXES: Readonly<Record<string, { readonly source: string; readonly flags: string; readonly file: string; readonly line: number }>> = {
  "_BYTE_SIZE_SUBJECT": { source: "(?<!response )\\b(?:(?:request ?size|(?:request )?(?:body|payload) size)(?: is)? (?:exceed|too large|too big)|request body(?: is)? too large|(?:request )?payload(?: is)? too large)", flags: "", file: "agent/error_classifier.py", line: 222 },
  "_BYTE_SIZE_OVERFLOW": { source: "exceed|too large|too big", flags: "", file: "agent/error_classifier.py", line: 228 },
  "_TOKEN_COUNT": { source: "\\btokens?\\b", flags: "", file: "agent/error_classifier.py", line: 232 },
  "_ACCOUNT_GATING_TAIL_RE": { source: "is not supported (?:when using|for) this account", flags: "", file: "agent/error_classifier.py", line: 340 },
  "_REASONING_FIELD_TOKEN": { source: "(?<![\\w\\-/])(?:reasoning_effort|thinking_config|thinking_budget|enable_thinking|thinkingconfig|thinkingbudget|reasoning|thinking|think)(?![\\w\\-/])(?!\\s+models?\\b)", flags: "", file: "agent/error_classifier.py", line: 613 },
  "_REASONING_PARAM_REJECTION": { source: "['\"]param['\"]\\s*:\\s*['\"](?:reasoning(?:[._]effort)?|thinking(?:_config|_budget)?|enable_thinking)['\"]|invalid_reasoning_effort", flags: "", file: "agent/error_classifier.py", line: 623 },
  "_QUOTA_RESET_DELAY_RE": { source: "quotaResetDelay[:\\s\\\"]+(\\d+(?:\\.\\d+)?)(ms|s)", flags: "i", file: "agent/retry_utils.py", line: 69 },
  "_RESETS_IN_RE": { source: "resets?\\s+in\\s+(?:(\\d+(?:\\.\\d+)?)\\s*(?:h|hr|hrs|hour|hours)\\b\\s*)?(?:(\\d+(?:\\.\\d+)?)\\s*(?:m|min|mins|minute|minutes)\\b\\s*)?(?:(\\d+(?:\\.\\d+)?)\\s*(?:s|sec|secs|second|seconds)\\b)?", flags: "i", file: "agent/retry_utils.py", line: 71 },
  "_RETRY_AFTER_SECONDS_RE": { source: "retry\\s+(?:after\\s+)?(\\d+(?:\\.\\d+)?)\\s*(?:sec|secs|seconds|s\\b)", flags: "i", file: "agent/retry_utils.py", line: 77 },
  "_RESETS_IN_SECONDS_FIELD_RE": { source: "resets_in_seconds\\W{1,4}(\\d+(?:\\.\\d+)?)", flags: "i", file: "agent/retry_utils.py", line: 79 },
  "_COMPLETION_SPLIT_RE": { source: "\\((\\d+)\\s+(?:tokens\\s+)?in (?:the messages|your prompt|the prompt)\\s*[;,]\\s*(\\d+)\\s+(?:tokens\\s+)?(?:in|for) the completion\\)", flags: "", file: "agent/model_metadata.py", line: 1254 },
  "_INLINE_THINK_RE": { source: "<think>|<thinking>|<reasoning>", flags: "i", file: "agent/turn_empty_response.py", line: 26 },
}

/** Every table above: name, category, original file and line. */
export const HERMES_TABLES: readonly HermesTable[] = [
  { name: "_CONTEXT_OVERFLOW_PATTERNS", category: "context_overflow", file: "agent/error_classifier.py", line: 318 },
  { name: "_PAYLOAD_TOO_LARGE_PATTERNS", category: "context_overflow", file: "agent/error_classifier.py", line: 207 },
  { name: "_IMAGE_TOO_LARGE_PATTERNS", category: "context_overflow", file: "agent/error_classifier.py", line: 262 },
  { name: "_OUTPUT_CAP_SIGNALS", category: "context_overflow", file: "agent/model_metadata.py", line: 1343 },
  { name: "_INPUT_OVERFLOW_SIGNALS", category: "context_overflow", file: "agent/model_metadata.py", line: 1351 },
  { name: "_PARSEABLE_OUTPUT_CAP_SIGNALS", category: "context_overflow", file: "agent/model_metadata.py", line: 1359 },
  { name: "_RATE_LIMIT_PATTERNS", category: "rate_limit", file: "agent/error_classifier.py", line: 177 },
  { name: "_RESOURCE_EXHAUSTED_PATTERNS", category: "rate_limit", file: "agent/error_classifier.py", line: 142 },
  { name: "_USAGE_LIMIT_PATTERNS", category: "rate_limit", file: "agent/error_classifier.py", line: 199 },
  { name: "_USAGE_LIMIT_TRANSIENT_SIGNALS", category: "rate_limit", file: "agent/error_classifier.py", line: 200 },
  { name: "_RESET_FIELDS", category: "rate_limit", file: "agent/error_classifier.py", line: 1487 },
  { name: "_RESET_HEADERS", category: "rate_limit", file: "agent/error_classifier.py", line: 1488 },
  { name: "_FREE_TIER_REFUSAL_PATTERNS", category: "billing", file: "agent/error_classifier.py", line: 112 },
  { name: "_BILLING_PATTERNS", category: "billing", file: "agent/error_classifier.py", line: 114 },
  { name: "_LONG_QUOTA_WINDOW_PATTERNS", category: "billing", file: "agent/error_classifier.py", line: 133 },
  { name: "_QUOTA_WINDOW_PATTERNS", category: "billing", file: "agent/error_classifier.py", line: 137 },
  { name: "_ACCOUNT_WALL_PATTERNS", category: "billing", file: "agent/error_classifier.py", line: 139 },
  { name: "_WALL_WORDS", category: "billing", file: "agent/error_classifier.py", line: 141 },
  { name: "_403_404_WALL_PATTERNS", category: "billing", file: "agent/error_classifier.py", line: 143 },
  { name: "_UNVERIFIED_BILLING_PATTERNS", category: "billing", file: "agent/error_classifier.py", line: 148 },
  { name: "_BILLING_ERROR_CODES", category: "billing", file: "agent/error_classifier.py", line: 162 },
  { name: "_OVERLOADED_PATTERNS", category: "overloaded", file: "agent/error_classifier.py", line: 187 },
  { name: "_MEMORY_CEILING_PATTERNS", category: "overloaded", file: "agent/error_classifier.py", line: 303 },
  { name: "_MEMORY_CEILING_ERROR_CODES", category: "overloaded", file: "agent/error_classifier.py", line: 311 },
  { name: "_403_TRANSIENT_CODES", category: "overloaded", file: "agent/error_classifier.py", line: 1230 },
  { name: "_EMPTY_PROVIDER_RESPONSE_PATTERNS", category: "server_error", file: "agent/error_classifier.py", line: 474 },
  { name: "_TIMEOUT_MESSAGE_PATTERNS", category: "timeout_connection", file: "agent/error_classifier.py", line: 480 },
  { name: "_CONNECTION_MESSAGE_PATTERNS", category: "timeout_connection", file: "agent/error_classifier.py", line: 489 },
  { name: "_TRANSPORT_ERROR_TYPES", category: "timeout_connection", file: "agent/error_classifier.py", line: 499 },
  { name: "_TRANSPORT_TYPE_MARKERS", category: "timeout_connection", file: "agent/error_classifier.py", line: 507 },
  { name: "_SSL_TRANSIENT_PATTERNS", category: "timeout_connection", file: "agent/error_classifier.py", line: 529 },
  { name: "_SSL_CERT_VERIFY_PATTERNS", category: "timeout_connection", file: "agent/error_classifier.py", line: 520 },
  { name: "_SERVER_DISCONNECT_PATTERNS", category: "stream_cut", file: "agent/error_classifier.py", line: 511 },
  { name: "_PREMATURE_CLOSE_PATTERNS", category: "stream_cut", file: "agent/error_classifier.py", line: 516 },
  { name: "_STREAM_DROP_MARKERS", category: "stream_cut", file: "agent/turn_recovery.py", line: 1200 },
  { name: "_AUTH_PATTERNS", category: "auth", file: "agent/error_classifier.py", line: 464 },
  { name: "_CONTENT_POLICY_BLOCKED_PATTERNS", category: "content_filter", file: "agent/error_classifier.py", line: 447 },
  { name: "_PROMPT_INJECTION_GUARDRAIL_PATTERNS", category: "content_filter", file: "agent/error_classifier.py", line: 461 },
  { name: "_ACCOUNT_POLICY_BLOCK_PATTERNS", category: "content_filter", file: "agent/error_classifier.py", line: 438 },
  { name: "_UPSTREAM_BLOCKED_PATTERNS", category: "content_filter", file: "agent/error_classifier.py", line: 539 },
  { name: "_REQUEST_VALIDATION_PATTERNS", category: "invalid_request", file: "agent/error_classifier.py", line: 398 },
  { name: "_INVALID_MESSAGE_BODY_PATTERNS", category: "invalid_request", file: "agent/error_classifier.py", line: 367 },
  { name: "_ROLE_ALTERNATION_PATTERNS", category: "invalid_request", file: "agent/error_classifier.py", line: 379 },
  { name: "_STREAM_RENDER_ERROR_PATTERNS", category: "invalid_request", file: "agent/error_classifier.py", line: 746 },
  { name: "_IMAGE_CORRUPT_PATTERNS", category: "invalid_request", file: "agent/error_classifier.py", line: 271 },
  { name: "_MULTIMODAL_TOOL_CONTENT_PATTERNS", category: "invalid_request", file: "agent/error_classifier.py", line: 283 },
  { name: "UNSUPPORTED_PARAM_MARKERS", category: "invalid_request", file: "agent/error_classifier.py", line: 601 },
  { name: "_PARAM_REJECTION_WORDS", category: "invalid_request", file: "agent/error_classifier.py", line: 410 },
  { name: "_THINKING_MUTATION_WORDS", category: "invalid_request", file: "agent/error_classifier.py", line: 413 },
  { name: "_REASONING_REQUIRED_MARKERS", category: "invalid_request", file: "agent/error_classifier.py", line: 629 },
  { name: "_REASONING_LEVEL_REJECTION_MARKERS", category: "invalid_request", file: "agent/error_classifier.py", line: 641 },
  { name: "_NO_USER_QUERY_SIGNAL", category: "invalid_request", file: "agent/error_classifier.py", line: 362 },
  { name: "_REASONING_MANDATORY_PATTERN", category: "invalid_request", file: "agent/error_classifier.py", line: 591 },
  { name: "_SERVER_INJECTED_PARAM_SENDERS", category: "invalid_request", file: "agent/error_classifier.py", line: 407 },
  { name: "_MALFORMED_TOOL_ARGS_PATTERNS", category: "tool_call_malformed", file: "agent/error_classifier.py", line: 389 },
  { name: "_MODEL_NOT_FOUND_PATTERNS", category: "model_not_found", file: "agent/error_classifier.py", line: 350 },
  { name: "_ROUTE_MODEL_REJECTION_PATTERNS", category: "model_not_found", file: "agent/error_classifier.py", line: 345 },
  { name: "_PROVIDER_POLICY_BLOCKED_PATTERNS", category: "model_not_found", file: "agent/error_classifier.py", line: 431 },
  { name: "_PROVIDER_CODE_FAMILIES", category: "provider_codes", file: "agent/error_classifier.py", line: 782 },
  { name: "_PROVIDER_CODE_VERDICTS", category: "provider_codes", file: "agent/error_classifier.py", line: 784 },
  { name: "IDEMPOTENT_TOOL_NAMES", category: "tool_guard", file: "agent/tool_guardrails.py", line: 21 },
  { name: "STALL_GUARD_REPEATABLE_TOOLS", category: "tool_guard", file: "agent/tool_guardrails.py", line: 27 },
  { name: "_STALL_GUARD_REPEATABLE_SUFFIXES", category: "tool_guard", file: "agent/tool_guardrails.py", line: 28 },
  { name: "STALL_GUARD_IDENTICAL_CALL_THRESHOLD", category: "tool_guard", file: "agent/tool_guardrails.py", line: 30 },
  { name: "IDENTICAL_RESULT_STUB_MIN_CHARS", category: "tool_guard", file: "agent/tool_guardrails.py", line: 42 },
  { name: "FAILURE_TOLERANT_TOOL_NAMES", category: "tool_guard", file: "agent/tool_guardrails.py", line: 48 },
  { name: "PROGRESS_RESET_TOOL_NAMES", category: "tool_guard", file: "agent/tool_guardrails.py", line: 54 },
  { name: "THINK_TAG_NAMES", category: "think_tags", file: "agent/think_scrubber.py", line: 24 },
  { name: "LIVE_RETRY_WAIT_CAP_S", category: "retry_after", file: "agent/retry_utils.py", line: 179 },
  { name: "RETRY_AFTER_CAP_S", category: "retry_after", file: "agent/retry_utils.py", line: 182 },
]

/** Number of entries per table (patterns in a list, keys in a dict); a drift in the clone shows here and in the test. */
export const HERMES_TABLE_SIZES: Readonly<Record<string, number>> = {
  "_CONTEXT_OVERFLOW_PATTERNS": 29,
  "_PAYLOAD_TOO_LARGE_PATTERNS": 5,
  "_IMAGE_TOO_LARGE_PATTERNS": 12,
  "_OUTPUT_CAP_SIGNALS": 14,
  "_INPUT_OVERFLOW_SIGNALS": 7,
  "_PARSEABLE_OUTPUT_CAP_SIGNALS": 13,
  "_RATE_LIMIT_PATTERNS": 18,
  "_RESOURCE_EXHAUSTED_PATTERNS": 4,
  "_USAGE_LIMIT_PATTERNS": 4,
  "_USAGE_LIMIT_TRANSIENT_SIGNALS": 13,
  "_RESET_FIELDS": 4,
  "_RESET_HEADERS": 4,
  "_FREE_TIER_REFUSAL_PATTERNS": 3,
  "_BILLING_PATTERNS": 26,
  "_LONG_QUOTA_WINDOW_PATTERNS": 6,
  "_QUOTA_WINDOW_PATTERNS": 9,
  "_ACCOUNT_WALL_PATTERNS": 40,
  "_WALL_WORDS": 44,
  "_403_404_WALL_PATTERNS": 44,
  "_UNVERIFIED_BILLING_PATTERNS": 1,
  "_BILLING_ERROR_CODES": 15,
  "_OVERLOADED_PATTERNS": 15,
  "_MEMORY_CEILING_PATTERNS": 12,
  "_MEMORY_CEILING_ERROR_CODES": 3,
  "_403_TRANSIENT_CODES": 1,
  "_EMPTY_PROVIDER_RESPONSE_PATTERNS": 5,
  "_TIMEOUT_MESSAGE_PATTERNS": 6,
  "_CONNECTION_MESSAGE_PATTERNS": 14,
  "_TRANSPORT_ERROR_TYPES": 20,
  "_TRANSPORT_TYPE_MARKERS": 4,
  "_SSL_TRANSIENT_PATTERNS": 11,
  "_SSL_CERT_VERIFY_PATTERNS": 8,
  "_SERVER_DISCONNECT_PATTERNS": 7,
  "_PREMATURE_CLOSE_PATTERNS": 4,
  "_STREAM_DROP_MARKERS": 6,
  "_AUTH_PATTERNS": 12,
  "_CONTENT_POLICY_BLOCKED_PATTERNS": 13,
  "_PROMPT_INJECTION_GUARDRAIL_PATTERNS": 1,
  "_ACCOUNT_POLICY_BLOCK_PATTERNS": 1,
  "_UPSTREAM_BLOCKED_PATTERNS": 10,
  "_REQUEST_VALIDATION_PATTERNS": 6,
  "_INVALID_MESSAGE_BODY_PATTERNS": 7,
  "_ROLE_ALTERNATION_PATTERNS": 9,
  "_STREAM_RENDER_ERROR_PATTERNS": 4,
  "_IMAGE_CORRUPT_PATTERNS": 4,
  "_MULTIMODAL_TOOL_CONTENT_PATTERNS": 10,
  "UNSUPPORTED_PARAM_MARKERS": 12,
  "_PARAM_REJECTION_WORDS": 4,
  "_THINKING_MUTATION_WORDS": 3,
  "_REASONING_REQUIRED_MARKERS": 7,
  "_REASONING_LEVEL_REJECTION_MARKERS": 2,
  "_NO_USER_QUERY_SIGNAL": 1,
  "_REASONING_MANDATORY_PATTERN": 1,
  "_SERVER_INJECTED_PARAM_SENDERS": 1,
  "_MALFORMED_TOOL_ARGS_PATTERNS": 9,
  "_MODEL_NOT_FOUND_PATTERNS": 11,
  "_ROUTE_MODEL_REJECTION_PATTERNS": 6,
  "_PROVIDER_POLICY_BLOCKED_PATTERNS": 3,
  "_PROVIDER_CODE_FAMILIES": 6,
  "_PROVIDER_CODE_VERDICTS": 3,
  "IDEMPOTENT_TOOL_NAMES": 10,
  "STALL_GUARD_REPEATABLE_TOOLS": 1,
  "_STALL_GUARD_REPEATABLE_SUFFIXES": 2,
  "STALL_GUARD_IDENTICAL_CALL_THRESHOLD": 1,
  "IDENTICAL_RESULT_STUB_MIN_CHARS": 1,
  "FAILURE_TOLERANT_TOOL_NAMES": 6,
  "PROGRESS_RESET_TOOL_NAMES": 18,
  "THINK_TAG_NAMES": 10,
  "LIVE_RETRY_WAIT_CAP_S": 1,
  "RETRY_AFTER_CAP_S": 1,
}

/** SHA-256 (first 16 hex) of the original Python text of each part that failure-classifier.ts ports BY HAND. If one changes, regenerate and re-read the hand port. */
export const HERMES_PORTED_FINGERPRINTS: Readonly<Record<string, { readonly file: string; readonly line: number; readonly hash: string }>> = {
  "classify_api_error": { file: "agent/error_classifier.py", line: 1136, hash: "652d672a31a66857" },
  "_provider_special_cases": { file: "agent/error_classifier.py", line: 973, hash: "c49beddedf23f63d" },
  "_by_error_code": { file: "agent/error_classifier.py", line: 1052, hash: "286d9bf3f0db9bc1" },
  "_by_message": { file: "agent/error_classifier.py", line: 1065, hash: "a17d239297dbd365" },
  "_by_transport": { file: "agent/error_classifier.py", line: 1081, hash: "6709448a912796b8" },
  "_by_status": { file: "agent/error_classifier.py", line: 1118, hash: "b57ba83f521a2a24" },
  "_status_403": { file: "agent/error_classifier.py", line: 1233, hash: "a6eda8a99755b4f2" },
  "_status_404": { file: "agent/error_classifier.py", line: 1249, hash: "3679d3a9fd916ada" },
  "_status_429": { file: "agent/error_classifier.py", line: 1263, hash: "9a2b097a4e009f10" },
  "_status_5xx": { file: "agent/error_classifier.py", line: 1298, hash: "54545bf7ca25d1f3" },
  "_classify_402": { file: "agent/error_classifier.py", line: 1315, hash: "da5aa4ef7c1f4539" },
  "_classify_400": { file: "agent/error_classifier.py", line: 1381, hash: "888e6a90602bad0e" },
  "_classify_image_tool_422": { file: "agent/error_classifier.py", line: 1463, hash: "0e251abd5a566c9b" },
  "_STATUS_HANDLERS": { file: "agent/error_classifier.py", line: 1474, hash: "7835c48c154ee366" },
  "_ERROR_CODE_VERDICTS": { file: "agent/error_classifier.py", line: 767, hash: "a5d29e64ba85f370" },
  "_MESSAGE_HEAD_RULES": { file: "agent/error_classifier.py", line: 749, hash: "5e348ade718d0172" },
  "_MESSAGE_TAIL_RULES": { file: "agent/error_classifier.py", line: 757, hash: "46520d562e755e1d" },
  "_OVERFLOW_AS_5XX_RULES": { file: "agent/error_classifier.py", line: 725, hash: "3c09fc18199fd3c1" },
  "_404_RULES": { file: "agent/error_classifier.py", line: 732, hash: "056f6e92275ccd38" },
  "_400_TAIL_RULES": { file: "agent/error_classifier.py", line: 739, hash: "0d7d91e43a3abdac" },
  "_IMAGE_TOOL_RULES": { file: "agent/error_classifier.py", line: 718, hash: "d6c70afaf80b1fa6" },
  "_has_usage_limit_transient_signal": { file: "agent/error_classifier.py", line: 1491, hash: "dc7ad5fa226a8e2f" },
  "_rate_limit_reset_seconds": { file: "agent/error_classifier.py", line: 1503, hash: "d7254701598f7550" },
  "_account_gates_model": { file: "agent/error_classifier.py", line: 1207, hash: "341c062f8107fe3e" },
  "_ACCOUNT_GATED_MODEL_RE": { file: "agent/error_classifier.py", line: 342, hash: "8a29740950c73c74" },
  "is_reasoning_field_rejection": { file: "agent/error_classifier.py", line: 676, hash: "3d9b92dea97ca0dc" },
  "is_reasoning_level_rejection": { file: "agent/error_classifier.py", line: 644, hash: "aaa42154951567e8" },
  "is_reasoning_required_rejection": { file: "agent/error_classifier.py", line: 660, hash: "0055801b828db8c3" },
  "_is_byte_size_limit_message": { file: "agent/error_classifier.py", line: 236, hash: "fd0b5b88c599c8b6" },
  "_is_server_injected_param_rejection": { file: "agent/error_classifier.py", line: 1537, hash: "44c3aa9f64d23abe" },
  "_shape_context": { file: "agent/error_classifier.py", line: 1176, hash: "7bd574163e69d46b" },
  "_build_error_msg": { file: "agent/error_classifier.py", line: 1598, hash: "83a9a970b6ad2661" },
  "parse_retry_after_seconds": { file: "agent/retry_utils.py", line: 30, hash: "aaecdffae41b098d" },
  "reset_delay_from_message": { file: "agent/retry_utils.py", line: 110, hash: "26bed0926b4c1148" },
  "provider_retry_after_seconds": { file: "agent/retry_utils.py", line: 185, hash: "6d1c4cc472ae4699" },
  "jittered_backoff": { file: "agent/retry_utils.py", line: 121, hash: "2a51a142448c37b7" },
  "parse_available_output_tokens_from_error": { file: "agent/model_metadata.py", line: 1271, hash: "0c06e8e9ee1ed8ff" },
  "is_output_cap_error": { file: "agent/model_metadata.py", line: 1382, hash: "f01a57b2810f1488" },
  "_completion_split_budget": { file: "agent/model_metadata.py", line: 1260, hash: "d4c4bded887fb4bb" },
  "recover_before_classification": { file: "agent/turn_recovery.py", line: 237, hash: "b4888ce7ab1e3b13" },
  "recover_after_classification": { file: "agent/turn_recovery.py", line: 654, hash: "e91e5744382cef2a" },
  "_recover_format_errors": { file: "agent/turn_recovery.py", line: 463, hash: "89f0e6d26e1d4c89" },
  "_clamp_to_affordable_budget": { file: "agent/turn_recovery.py", line: 603, hash: "2609128656608c66" },
  "compute_error_backoff": { file: "agent/turn_recovery.py", line: 1488, hash: "3a1aa070c24f6237" },
  "route_classified_error": { file: "agent/turn_recovery.py", line: 1821, hash: "1960c2fe8e26a35a" },
}
