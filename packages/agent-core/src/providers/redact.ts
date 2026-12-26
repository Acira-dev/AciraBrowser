// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/agent/chat-error.ts (SECRET_PATTERNS, redact), AGPL-3.0-or-later; modified for Acira.
//
// Secret redaction for anything that leaves the provider layer (errors, test-connection results,
// logs). Skewed toward over-redaction: a false positive hides a value the user did not need, a
// miss ends up copied into a bug report.

export const REDACTED = '[REDACTED]'

/**
 * Value-shaped secrets. Each entry pairs a pattern with its replacement so URL and JSON-value
 * rules can keep surrounding context.
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // Provider API keys (OpenAI / Anthropic sk-ant- / OpenRouter sk-or- / Stripe sk-/pk-/rk-) and AWS access keys.
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  // Keys of the other hosted providers (Groq, xAI, Hugging Face, NVIDIA, Perplexity, Cerebras, Replicate, Fireworks): a provider that answers a wrong key may echo the one it was given.
  [/\b(?:gsk|hf|fw|r8)_[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\b(?:xai|nvapi|pplx|csk)-[A-Za-z0-9_-]{20,}/g, REDACTED],
  // Bearer tokens and JWTs (three base64url segments).
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, `Bearer ${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, REDACTED],
  // Vendor tokens: GitHub classic + fine-grained, GitLab, Google API keys + OAuth, Slack.
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{22,}/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{35}/g, REDACTED],
  [/\bya29\.[0-9A-Za-z_-]{20,}/g, REDACTED],
  // I1: subscription tokens without a vendor prefix above: Google refresh tokens (1//0...) and GitHub Copilot tokens (tid=...;exp=...;...).
  [/\b1\/\/0[0-9A-Za-z_-]{20,}/g, REDACTED],
  [/\btid=[0-9A-Za-z_-]+;[^\s"',]*/g, REDACTED],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  // PEM private key blocks.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED],
  // Credentials embedded in a URL (scheme://user:pass@host): keep host, drop userinfo.
  // (the look-behind keeps the scan linear: a long run of letters used to be re-scanned from every letter, minutes for a few hundred thousand)
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s:@/]+@/gi, `$1${REDACTED}@`],
  // Secret-looking query parameters (?key=..., &api_key=..., access_token=...).
  [/([?&](?:key|api[_-]?key|apikey|access[_-]?token|token|auth|secret|password)=)[^&\s"']+/gi, `$1${REDACTED}`],
  // A credential written as name=value / name: value anywhere in the words (not only in a web address). The value must be long enough to be a key, so "token: expired" stays readable.
  [/\b(api[_-]?key|apikey|(?:access|refresh|id|auth|session)[_-]?token|token|(?:client[_-]?)?secret|password|passwd)(\s*[:=]\s*)(?!\[REDACTED\])[A-Za-z0-9_\-./+=~]{12,}/gi, `$1$2${REDACTED}`],
  // Header-style lines that echo credentials (x-api-key: ..., Authorization: ..., api-key: ...).
  [/\b(x-api-key|api-key|authorization|proxy-authorization|x-goog-api-key)(\s*[:=]\s*)(?!\[REDACTED\])[^\s,;"']+(?:\s+[^\s,;"']+)?/gi, `$1$2${REDACTED}`],
  // Sensitive JSON string values, matched on the raw text so no object parse is needed.
  [
    /("[^"]*(?:token|secret|password|passwd|api[_-]?key|authorization|credential)[^"]*"\s*:\s*)"[^"]*"/gi,
    `$1"${REDACTED}"`,
  ],
]

/** Minimum length for an exact-match registered secret (shorter values would over-redact). */
const MIN_REGISTERED_SECRET_LENGTH = 6

export interface RedactOptions {
  /** Exact secret values (API keys, etc.) to scrub wherever they appear, in any context. */
  secrets?: ReadonlyArray<string | undefined | null>
}

/** Scrubs secrets from arbitrary text: registered exact values first, then value-shaped patterns. */
export function redactText(text: string, options: RedactOptions = {}): string {
  let out = text
  for (const secret of options.secrets ?? []) {
    if (!secret || secret.length < MIN_REGISTERED_SECRET_LENGTH) continue
    out = out.split(secret).join(REDACTED)
    // Also scrub the URL-encoded form (keys sometimes appear percent-encoded in logged URLs).
    try {
      const encoded = encodeURIComponent(secret)
      if (encoded !== secret) out = out.split(encoded).join(REDACTED)
    } catch {
      // ignore malformed surrogate pairs
    }
    // Inside a JSON body a quote or a backslash of the key is escaped: scrub that form too.
    try {
      const escaped = JSON.stringify(secret).slice(1, -1)
      if (escaped !== secret) out = out.split(escaped).join(REDACTED)
    } catch {
      // ignore
    }
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement)
  }
  return out
}

/** Best-effort conversion of any thrown value to text. */
export function errorToText(error: unknown): string {
  if (error instanceof Error) return typeof error.message === 'string' ? error.message : error.message === undefined || error.message === null ? '' : String(error.message)
  if (typeof error === 'string') return error
  // undefined, a function and a symbol have no words (JSON.stringify answers undefined for them, and a function's own source is never a sentence)
  if (error === undefined || typeof error === 'function' || typeof error === 'symbol') return ''
  try {
    const text = JSON.stringify(error)
    if (typeof text === 'string') return text
  } catch {
    // a circular object, a bigint, a toJSON that throws
  }
  try {
    return String(error)
  } catch {
    return ''
  }
}
