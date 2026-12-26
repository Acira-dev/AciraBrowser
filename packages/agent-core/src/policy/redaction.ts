// SPDX-License-Identifier: AGPL-3.0-only
// Pattern redaction: card numbers (Luhn-checked), API keys (sk-, AKIA, ...), JWTs, PEM blocks, OTP-like codes.
// Adapted from vendor/legacy/acira_cdp_proxy/redaction.py (Acira): TOKEN_LIKE_RE / CARD_LIKE_RE / OTP_LIKE_RE, plus Luhn.
// Used on page text headed to the model, on audit/replay payloads, and by the classifier to spot secret-like values
// typed by a model. Redaction never throws and never returns the matched value.

import { redactDisplayed } from './displayed-secrets'
import { redactAuthParams } from './device-code'

export type RedactionKind = 'card' | 'key' | 'jwt' | 'pem' | 'otp' | 'iban' | 'recovery' | 'link'

export interface RedactionResult {
  text: string
  hits: RedactionKind[]
}

/** Luhn checksum over a digit string. */
export function luhnValid(digits: string): boolean {
  if (!/^\d{12,19}$/.test(digits)) return false
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

const CARD_CANDIDATE = /(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/g

/** Luhn-valid 13-19 digit runs (spaces/dashes allowed). Returns the digit strings. */
export function findCardNumbers(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(CARD_CANDIDATE)) {
    const digits = m[0].replace(/[ -]/g, '')
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) out.push(digits)
  }
  return out
}

const KEY_PATTERNS: RegExp[] = [
  /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bASIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(?:rk|sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/g,
  // legacy TOKEN_LIKE_RE: sk|pk|api|key|token|secret + 12+ alnum
  /\b(?:api|key|token|secret)[-_][A-Za-z0-9]{16,}\b/gi,
]
/** An ASCII word character at `i` (what `\b` looks at); false outside the text. */
function wordCharAt(s: string, i: number): boolean {
  const c = s.charCodeAt(i)
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
}

/**
 * Every JWT in `text`, as [start, end). The same matches as /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, with no length limit on any part, in linear time: that pattern tries every
 * "eyJ" of a long run again, and each try reads the rest of the run ("eyJ-" repeated froze the app). Here each run is looked at once, and the first "eyJ" of the first part that can start a token is the one.
 */
export function jwtSpans(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  if (!text.includes('eyJ')) return out
  const runs: Array<[number, number]> = []
  for (const m of text.matchAll(/[A-Za-z0-9_-]+/g)) runs.push([m.index ?? 0, (m.index ?? 0) + m[0].length])
  let from = 0
  for (let i = 0; i + 2 < runs.length; i++) {
    const [aStart, aEnd] = runs[i]!
    const [bStart, bEnd] = runs[i + 1]!
    const [cStart, cEnd] = runs[i + 2]!
    if (aEnd <= from) continue
    if (text[aEnd] !== '.' || bStart !== aEnd + 1 || bEnd - bStart < 8 || text[bEnd] !== '.' || cStart !== bEnd + 1) continue
    let end = cEnd
    while (end - cStart >= 8 && wordCharAt(text, end - 1) === wordCharAt(text, end)) end--
    if (end - cStart < 8) continue
    const head = text.slice(aStart, aEnd)
    for (let k = head.indexOf('eyJ', Math.max(0, from - aStart)); k >= 0 && head.length - (k + 3) >= 8; k = head.indexOf('eyJ', k + 1)) {
      if (wordCharAt(text, aStart + k - 1)) continue
      out.push([aStart + k, end])
      from = end
      break
    }
  }
  return out
}
const PEM = /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE|PGP PRIVATE KEY BLOCK)-----[\s\S]*?(?:-----END [A-Z0-9 ]*-----|$)/g
// A bare "code" (zip code, promo code) is not an OTP; it needs an auth-flavoured word or an OTP keyword.
const OTP_CONTEXT = /\b((?:(?:one[- ]time|verification|security|authentication|confirmation|login|sign[- ]?in|auth)\s+(?:code|pin|passcode)|otp|totp|2fa|mfa|passcode)\b[^\n\d]{0,32}?)(\d{4,8})\b/gi

export function containsKeyLike(text: string): boolean {
  KEY_PATTERNS.forEach((r) => (r.lastIndex = 0))
  PEM.lastIndex = 0
  return KEY_PATTERNS.some((r) => new RegExp(r.source, r.flags).test(text)) || jwtSpans(text).length > 0 || new RegExp(PEM.source).test(text)
}

/** Replace secret-looking spans with [REDACTED:<kind>]. */
export function redactPatterns(input: string): RedactionResult {
  if (!input) return { text: input, hits: [] }
  const hits = new Set<RedactionKind>()
  let text = input
  text = text.replace(new RegExp(PEM.source, PEM.flags), () => {
    hits.add('pem')
    return '[REDACTED:pem]'
  })
  const tokens = jwtSpans(text)
  if (tokens.length > 0) {
    hits.add('jwt')
    let out = ''
    let cursor = 0
    for (const [start, end] of tokens) {
      out += `${text.slice(cursor, start)}[REDACTED:jwt]`
      cursor = end
    }
    text = out + text.slice(cursor)
  }
  for (const r of KEY_PATTERNS) {
    text = text.replace(new RegExp(r.source, r.flags), () => {
      hits.add('key')
      return '[REDACTED:key]'
    })
  }
  text = text.replace(CARD_CANDIDATE, (m) => {
    const digits = m.replace(/[ -]/g, '')
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) {
      hits.add('card')
      return '[REDACTED:card]'
    }
    return m
  })
  text = text.replace(OTP_CONTEXT, (_m, lead: string) => {
    hits.add('otp')
    return `${lead}[REDACTED:otp]`
  })
  // W-GAPS-C (4.2): recovery codes, IBANs, one-time / magic links
  const shown = redactDisplayed(text)
  text = shown.text
  for (const h of shown.hits) hits.add(h)
  // R101 P2 (item 5): an address that carries a sign-in code or token (code=, access_token=, id_token= ...) is a secret wherever it is shown: logs, prompts, tab URLs
  const auth = redactAuthParams(text)
  if (auth.hit) {
    text = auth.text
    hits.add('key')
  }
  return { text, hits: [...hits] }
}

/** True for a value that looks like a secret the model should never type: Luhn card, API key, JWT, PEM. */
export function looksLikeSecretValue(value: string): 'card' | 'key' | undefined {
  if (!value) return undefined
  if (findCardNumbers(value).length > 0) return 'card'
  if (containsKeyLike(value)) return 'key'
  return undefined
}
