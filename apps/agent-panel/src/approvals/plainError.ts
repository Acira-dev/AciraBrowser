// SPDX-License-Identifier: AGPL-3.0-only
// What a card says when an answer could not be sent: the core's own sentence when it is one a person can read, otherwise the card's fixed words.
// A thrown error from the channel can be anything (a socket code, a stack line, a file path, JSON): that is never put in front of a person (agent UI pass, C6).

/** True for text that is a code, a stack line, a path, JSON or other plumbing instead of a sentence. */
export function looksRaw(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 200) return true
  if (/^[[{<]/.test(t)) return true                                  // JSON, XML
  if (/\b[A-Z][A-Z0-9_]{3,}\b/.test(t.replace(/\b(?:HTTPS?|OK|AI|URL|PDF|CSV|PIN|SMS|VPN|SSO|MFA)\b/g, ''))) return true // ECONNRESET, ERR_ABORTED
  if (/\bat\s+\S+\s+\(|\bat\s+\S+:\d+/.test(t)) return true         // a stack line
  if (/[\\/][\w.-]+\.(?:c?js|mjs|tsx?|json|node)\b/i.test(t)) return true // a source path
  if (/\b\w*(?:Error|Exception)\b\s*:/.test(t)) return true         // TypeError: ...
  if (/\b(?:undefined|null|NaN|\[object)\b/.test(t)) return true
  return false
}

/** The thrown value's own sentence when it reads like one, else `fallback`. */
export function plainError(e: unknown, fallback: string): string {
  const message = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  return message && !looksRaw(message) ? message : fallback
}
