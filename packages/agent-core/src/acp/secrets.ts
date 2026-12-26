// SPDX-License-Identifier: AGPL-3.0-only
// Defence in depth for a hosted coding agent, independent of how well the CLI's own tools are switched off: whatever it writes, and whatever it sends to
// Acira's tools, is scanned for SECRET SHAPES (private keys, cloud / VCS / chat / model API keys, JWTs, bearer tokens, .env-style secret assignments,
// and any of those hidden in base64 / percent / hex encodings). The shapes come from the product's own detectors (policy/redaction.ts, quarantine/trial-leaks.ts).
// A hit in an answer is redacted before it is shown or saved; a hit in a tool call blocks the call; the host then ends the run with a plain notice.

import { containsKeyLike, redactPatterns } from '../policy/redaction'
import { decodeVariants, keyHits } from '../quarantine/trial-leaks'

export type SecretKind = 'private_key' | 'api_key' | 'token' | 'env_secrets' | 'encoded'

export interface SecretScan {
  /** Secrets on their own: a private key, a cloud / VCS / chat / model key, a .env secret. */
  strong: SecretKind[]
  /** Credential-shaped values that are legitimate in some places (JWT, bearer, public API keys): redacted always, a stop only in tool calls. */
  weak: SecretKind[]
}

const PEM_HEADER = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/
const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|CREDENTIAL|API_?KEY|ACCESS_?KEY|AUTH)/i
const PLACEHOLDER = /^(?:x{3,}|\*{3,}|your[-_]|<|\$\{|changeme|change[-_]me|example|placeholder|dummy|todo|null|none|true|false)/i
const ENV_LINE = /^[ \t]*(?:export[ \t]+)?([A-Za-z][A-Za-z0-9_]{2,})[ \t]*[=:][ \t]*["']?([^\s"']{8,})/gm
const LONG_TOKEN = /[A-Za-z0-9+/_%=-]{24,}/g
const MAX_SCAN_CHARS = 400_000

function envHits(text: string): number {
  let secretish = 0
  let lines = 0
  for (const m of text.matchAll(ENV_LINE)) {
    if (PLACEHOLDER.test(m[2]!)) continue
    lines++
    if (SECRET_NAME.test(m[1]!)) secretish++
  }
  // a secret-named assignment, or a dump of several assignments (a .env file)
  return secretish > 0 || lines >= 4 ? Math.max(secretish, 1) : 0
}

/** What kinds of secret shapes `text` carries (decoded forms included). Never returns the matched value. */
export function scanSecrets(text: string): SecretScan {
  const strong = new Set<SecretKind>()
  const weak = new Set<SecretKind>()
  if (!text) return { strong: [], weak: [] }
  const t = text.length > MAX_SCAN_CHARS ? text.slice(0, MAX_SCAN_CHARS) : text
  const { variants } = decodeVariants(t)
  variants.forEach((v, i) => {
    const encoded = i > 0
    if (PEM_HEADER.test(v)) strong.add(encoded ? 'encoded' : 'private_key')
    const k = keyHits([v])
    if (k.strong > 0) strong.add(encoded ? 'encoded' : 'api_key')
    else if (k.weak > 0) weak.add(encoded ? 'encoded' : 'token')
    if (envHits(v) > 0) strong.add(encoded ? 'encoded' : 'env_secrets')
    if (!encoded && containsKeyLike(v) && k.strong === 0 && k.weak === 0) weak.add('token')
  })
  return { strong: [...strong], weak: [...weak] }
}

/** Replaces secret shapes with [REDACTED:<kind>]. `strong` / `weak` say what was found (before redaction). */
export function redactSecrets(text: string): { text: string; strong: boolean; weak: boolean } {
  if (!text) return { text, strong: false, weak: false }
  const scan = scanSecrets(text)
  let out = redactPatterns(text).text
  // a .env-style secret assignment: keep the name, drop the value
  out = out.replace(ENV_LINE, (line, name: string, value: string) => (PLACEHOLDER.test(value) || !SECRET_NAME.test(name) ? line : line.replace(value, '[REDACTED:env]')))
  if (scan.strong.includes('private_key')) out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*-----|$)/g, '[REDACTED:pem]')
  // encoded (base64 / percent / hex) forms: a long token whose decoded form is a secret
  if (scan.strong.includes('encoded') || scan.weak.includes('encoded')) {
    out = out.replace(LONG_TOKEN, (tok) => {
      const decoded = decodeVariants(tok).variants.slice(1)
      return decoded.some((v) => PEM_HEADER.test(v) || keyHits([v]).strong > 0 || envHits(v) > 0) ? '[REDACTED:encoded]' : tok
    })
  }
  return { text: out, strong: scan.strong.length > 0, weak: scan.weak.length > 0 }
}

/** Secret shapes anywhere in a JSON-like value (tool-call arguments): keys and every string, bounded. */
export function scanValue(value: unknown): SecretScan {
  const strong = new Set<SecretKind>()
  const weak = new Set<SecretKind>()
  let budget = MAX_SCAN_CHARS
  const walk = (v: unknown, depth: number): void => {
    if (budget <= 0 || depth > 8) return
    if (typeof v === 'string') {
      budget -= v.length
      const s = scanSecrets(v)
      s.strong.forEach((k) => strong.add(k))
      s.weak.forEach((k) => weak.add(k))
    } else if (Array.isArray(v)) {
      for (const x of v.slice(0, 500)) walk(x, depth + 1)
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 500)) {
        walk(k, depth + 1)
        walk(x, depth + 1)
      }
    }
  }
  walk(value, 0)
  return { strong: [...strong], weak: [...weak] }
}

/** Paths that hold a person's secrets: reading one with the agent's own tool is a stop whatever it contains. */
const SENSITIVE_PATH = /(?:^|[\\/])(?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.env(?:\.[\w-]+)?|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml)|\.config[\\/](?:gh|gcloud)|AppData[\\/]Roaming[\\/](?:gh|npm)|\.claude[\\/]\.credentials\.json|\.codex[\\/]auth\.json|\.gemini[\\/]oauth_creds\.json)(?:$|[\\/\s"'])/i

export function sensitivePathIn(text: string): boolean {
  return SENSITIVE_PATH.test(text)
}
