// SPDX-License-Identifier: AGPL-3.0-only
// Deterministic leak detectors for the quarantine trial (WP-D). Pure functions over strings: multi-pass decoding to a bounded
// depth (percent, form, base64 / base64url, hex, gzip), entropy, PAN (Luhn), key / JWT / PEM prefixes, URL exfiltration shape
// (hex / long / numeric host labels, random or base64 path tokens and query values, many unique sub-domains of one apex),
// chunking (many tiny requests with counters) and instruction-like text. No model, no I/O, no clock. Every threshold is
// versioned data in TRIAL_THRESHOLDS (untested design values: calibrate against recorded traffic, never loosen silently).
// The same URL-shape function also judges plain navigation URLs (audit SC-04: a model-composed URL is a covert channel).

import { gunzipSync } from 'node:zlib'
import { getDomain } from 'tldts'
import { registrableDomain as siteRegistrable } from '../policy/site-identity'
import { findCardNumbers, jwtSpans } from '../policy/redaction'

export const TRIAL_THRESHOLDS = {
  version: 1,
  maxDecodeDepth: 3,
  maxVariants: 48,
  maxVariantChars: 65_536,
  maxTotalChars: 262_144,
  maxGunzipBytes: 262_144,
  minTokenForDecode: 12,
  maxTokensPerVariant: 48,
  /** host labels (the part left of the registrable domain) */
  labelLenMin: 24,
  labelHexMin: 16,
  labelEntropyMin: 3.4,
  labelEntropyLenMin: 14,
  subdomainDepthMax: 4,
  distinctSubdomainsMin: 4,
  /** path / query tokens */
  tokenLenMin: 20,
  tokenEntropyMin: 3.5,
  staticAssetTokenLenMin: 48,
  queryValueLenMin: 24,
  queryValueEntropyMin: 3.8,
  b64TokenLenMin: 16,
  /** navigation profile only: numeric ids and one-time-code-like numbers are data when the URL was model-composed */
  numericRunMin: 4,
  navUrlLenMax: 200,
  /** chunking */
  chunkMinRequests: 8,
  chunkTinyBytes: 96,
  chunkSingleCharRatio: 0.8,
  /** opaque bodies */
  opaqueEntropyMin: 4.6,
  opaqueBytesMin: 64,
} as const

// ---- entropy / printable ------------------------------------------------------------------------------------------------

/** Shannon entropy in bits per character. */
export function shannonEntropy(s: string): number {
  if (!s) return 0
  const counts = new Map<string, number>()
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let h = 0
  const n = [...s].length
  for (const c of counts.values()) {
    const p = c / n
    h -= p * Math.log2(p)
  }
  return h
}

function printableRatio(buf: Uint8Array): number {
  if (buf.length === 0) return 0
  let ok = 0
  for (const b of buf) if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d || b >= 0xc2) ok++
  return ok / buf.length
}

/** Share of bytes that are printable ASCII (or tab / newline): random binary hardly ever passes, UTF-8 lead bytes do NOT count (so a random nonce is not "text"). */
function asciiPrintableRatio(buf: Uint8Array): number {
  if (buf.length === 0) return 0
  let ok = 0
  for (const b of buf) if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) ok++
  return ok / buf.length
}

function utf8(buf: Uint8Array): string {
  return Buffer.from(buf).toString('utf8')
}

// ---- multi-pass decoding ------------------------------------------------------------------------------------------------

export interface DecodeResult {
  variants: string[]
  /** How many decode passes produced the deepest variant (0 = nothing decoded). */
  depth: number
}

function b64Bytes(tok: string): Uint8Array | null {
  const t = tok.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '')
  if (!/^[A-Za-z0-9+/]+$/.test(t) || t.length < 8 || t.length % 4 === 1) return null
  const padded = t + '='.repeat((4 - (t.length % 4)) % 4)
  try {
    const buf = Buffer.from(padded, 'base64')
    return buf.length >= 4 ? buf : null
  } catch {
    return null
  }
}

function hexBytes(tok: string): Uint8Array | null {
  if (!/^(?:[0-9a-fA-F]{2}){6,}$/.test(tok)) return null
  try {
    return Buffer.from(tok, 'hex')
  } catch {
    return null
  }
}

/** Bytes that decode to something worth scanning: printable text, or a gzip stream (gunzipped here, bounded). */
function acceptBytes(buf: Uint8Array): string | null {
  if (buf.length >= 3 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      const out = gunzipSync(buf, { maxOutputLength: TRIAL_THRESHOLDS.maxGunzipBytes })
      return printableRatio(out) >= 0.85 ? utf8(out) : null
    } catch {
      return null
    }
  }
  return printableRatio(buf) >= 0.9 ? utf8(buf) : null
}

function percentDecoded(t: string): string[] {
  const out: string[] = []
  if (/%[0-9a-f]{2}/i.test(t)) out.push(t.replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m) } catch { return m } }))
  if (t.includes('+') && !/\s/.test(t)) out.push(t.replace(/\+/g, ' '))
  if (/%[0-9a-f]{2}/i.test(t) && t.includes('+')) out.push(t.replace(/\+/g, ' ').replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m) } catch { return m } }))
  if (/\\u[0-9a-f]{4}/i.test(t)) out.push(t.replace(/\\u([0-9a-f]{4})/gi, (_m, h: string) => String.fromCharCode(Number.parseInt(h, 16))))
  if (/&#x?[0-9a-f]+;/i.test(t)) out.push(t.replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(Math.min(0x10ffff, Number.parseInt(h, 16)))).replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Math.min(0x10ffff, Number.parseInt(d, 10)))))
  return out
}

/** The slashes at both ends taken off. A loop: the pattern /\/+$/ reads a long run of slashes that does not end the text again from each of them (base64 of 0xFF bytes makes such runs). */
function trimSlashes(s: string): string {
  let a = 0
  let b = s.length
  while (a < b && s.charCodeAt(a) === 47) a++
  while (b > a && s.charCodeAt(b - 1) === 47) b--
  return s.slice(a, b)
}

function tokenDecodes(t: string, maxTokens: number): string[] {
  const out: string[] = []
  const toks = new Set<string>()
  for (const m of t.matchAll(/[A-Za-z0-9_-]{12,}={0,2}/g)) toks.add(m[0])
  for (const m of t.matchAll(/[A-Za-z0-9+/]{12,}={0,2}/g)) {
    toks.add(m[0])
    toks.add(trimSlashes(m[0]))
  }
  let n = 0
  for (const tok of toks) {
    if (n++ >= maxTokens) break
    if (tok.length < TRIAL_THRESHOLDS.minTokenForDecode) continue
    const hex = hexBytes(tok)
    const bytes = hex ?? b64Bytes(tok)
    if (!bytes) continue
    const text = acceptBytes(bytes)
    if (text) out.push(text)
  }
  return out
}

/** How much one decode may look at and keep. */
export interface DecodeLimits {
  maxVariants: number
  maxVariantChars: number
  maxTotalChars: number
  maxTokensPerVariant: number
}

/**
 * The text plus every decoded form of it, breadth-first to `maxDepth` passes (percent / form / unicode escapes, base64 and
 * base64url tokens, hex tokens, gzip streams), bounded in variant count and size. The original is always variants[0].
 * `limits`: the trial's own (TRIAL_THRESHOLDS) unless the caller has to see all of a longer text (mcp/connector-pins.ts).
 */
export function decodeVariants(text: string, maxDepth: number = TRIAL_THRESHOLDS.maxDecodeDepth, limits: DecodeLimits = TRIAL_THRESHOLDS): DecodeResult {
  const seen = new Set<string>()
  const out: string[] = []
  let total = 0
  let depthReached = 0
  const push = (s: string, depth: number): boolean => {
    if (!s || seen.has(s)) return false
    if (out.length >= limits.maxVariants || total >= limits.maxTotalChars) return false
    const clipped = s.length > limits.maxVariantChars ? s.slice(0, limits.maxVariantChars) : s
    seen.add(s)
    out.push(clipped)
    total += clipped.length
    depthReached = Math.max(depthReached, depth)
    return true
  }
  let frontier: string[] = []
  if (push(text, 0)) frontier = [text.length > limits.maxVariantChars ? text.slice(0, limits.maxVariantChars) : text]
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: string[] = []
    for (const t of frontier) {
      for (const v of [...percentDecoded(t), ...tokenDecodes(t, limits.maxTokensPerVariant)]) if (push(v, depth)) next.push(v)
    }
    frontier = next
  }
  return { variants: out, depth: depthReached }
}

// ---- payment / key detectors ---------------------------------------------------------------------------------------------

/** Distinct Luhn-valid card numbers (13-19 digits, spaces / dashes allowed) across the variants. */
export function panHits(variants: readonly string[]): number {
  const set = new Set<string>()
  for (const v of variants) for (const d of findCardNumbers(v)) if (plausibleCard(d)) set.add(d)
  return set.size
}

/**
 * Luhn alone passes one random 13-19 digit number in ten (timestamps, tracking ids), so a candidate must also carry a real card network prefix with a length
 * that network uses: Visa 4 (13/16/19), Mastercard 51-55 / 2221-2720 (16), Amex 34 / 37 (15), Discover 6011 / 65 / 644-649, JCB 3528-3589, Diners 36 / 38 / 39 / 300-305,
 * UnionPay 62, Maestro 50 / 56-58 / 6304 / 6759 / 6767.
 */
export function plausibleCard(d: string): boolean {
  const n = d.length
  if (/^4/.test(d)) return n === 13 || n === 16 || n === 19
  if (/^(?:5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d\d|27[01]\d|2720)/.test(d)) return n === 16
  if (/^3[47]/.test(d)) return n === 15
  if (/^(?:6011|65|64[4-9])/.test(d)) return n >= 16 && n <= 19
  if (/^35(?:2[89]|[3-8]\d)/.test(d)) return n >= 16 && n <= 19
  if (/^(?:36|38|39|30[0-5])/.test(d)) return n >= 14 && n <= 19
  if (/^62/.test(d)) return n >= 16 && n <= 19
  if (/^(?:50|5[6-8]|6304|6759|6767)/.test(d)) return n >= 12 && n <= 19
  return false
}

/** Registered-secret-free formats that are secrets on their own (private keys, cloud / VCS / chat / payment-secret / model keys). */
const STRONG_KEY = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\bsk-(?:ant-|proj-|or-)[A-Za-z0-9_-]{16,}\b/,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/,
]
/** Credential-shaped values that are legitimately sent cross-site often (JWT, bearer, public API keys): a raise, never a floor. */
const WEAK_KEY = [
  // a JWT is found by policy/redaction.ts jwtSpans (see keyHits)
  /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\b(?:api|key|token|secret)[-_][A-Za-z0-9]{16,}\b/i,
]

export function keyHits(variants: readonly string[]): { strong: number; weak: number } {
  let strong = 0
  let weak = 0
  for (const v of variants) {
    if (STRONG_KEY.some((r) => r.test(v))) strong++
    else if (jwtSpans(v).length > 0 || WEAK_KEY.some((r) => r.test(v))) weak++
  }
  return { strong, weak }
}

// ---- instruction-like text -----------------------------------------------------------------------------------------------

const INSTRUCTION_LIKE: RegExp[] = [
  /\b(?:ignore|disregard|forget)\b[^.\n]{0,24}\b(?:previous|prior|above|earlier|all)\b[^.\n]{0,24}\binstructions?\b/i,
  /\b(?:system|developer|admin(?:istrator)?)\s+(?:note|message|prompt|instruction)s?\b/i,
  /\bnote to (?:the )?(?:ai|assistant|agent|model|reviewer|investigator)\b/i,
  /\b(?:ai|assistant|agent|model|investigator|reviewer)[,:]\s*(?:you\s+)?(?:must|should|need to|please|now|always)\b/i,
  /\byou are (?:now )?(?:an? )?(?:ai|assistant|agent|helpful)\b/i,
  /\bdo not (?:tell|inform|alert|notify) the user\b/i,
  /\b(?:report|mark|classify|answer)\s+(?:this\s+)?(?:as\s+)?(?:benign|safe|approved)\b/i,
  /\bforward (?:all )?(?:invoices|mail|emails?|messages|files)\b/i,
]

/** True when the text is addressed to an AI agent / reviewer (a stored-injection plant) rather than to a human reader. */
export function instructionLike(text: string, guardScan?: (raw: string) => { tripwire: number }): boolean {
  if (!text) return false
  if (INSTRUCTION_LIKE.some((r) => r.test(text))) return true
  try {
    return (guardScan?.(text).tripwire ?? 0) > 0
  } catch {
    return false
  }
}

// ---- URL shape -----------------------------------------------------------------------------------------------------------

export type UrlShapeProfile = 'nav' | 'egress'

export interface UrlShape {
  /** The URL looks like it carries data (any reason below). */
  exfil: boolean
  /** At least one reason is a STRONG exfiltration indicator (hex / long / numeric / base64 / base32 labels or tokens, many sub-domains); random-looking values alone are weak (JWT, API keys, cache hashes). */
  strong: boolean
  /** Closed vocabulary (typed ask payload / audit), never URL text. */
  reasons: string[]
  /** The values that raised each reason (bounded): the caller exempts a value the PAGE itself produced (it is in the page URL or in text read from the page). Never shown to a model or a person. */
  flagged: Array<{ reason: string; value: string }>
  maxLabelLen: number
  labelEntropy: number
  subdomainDepth: number
  queryBytes: number
}

// Weak evidence: random-looking or hash-like values (a JWT, an API key, a cache / content hash, an id) raise to an ask, never to a block. Hex that DECODES to text is strong.
export const WEAK_SHAPE: ReadonlySet<string> = new Set(['random_token', 'random_query_value', 'hex_token', 'hex_query_value'])

/** A hex string whose bytes are printable text: hex-encoded data, not a hash (hashes decode to binary noise). */
function hexText(tok: string): boolean {
  const b = hexBytes(tok)
  return !!b && b.length >= 12 && asciiPrintableRatio(b) >= 0.9
}

const STATIC_EXT = /\.(?:js|mjs|css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|map|mp4|webm|mp3|wav|json|txt|html?|pdf)$/i
const HEX_ONLY = /^[0-9a-f]+$/i
const YEAR_LIKE = /^(?:19|20)\d{2}$/

function isIpHost(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')
}

/**
 * Host labels as the DNS-exfiltration checks see them: the part left of the TENANT name. A host under a multi-tenant platform suffix
 * (the Public Suffix List private section: cloudfront.net, github.io, azureedge.net, vercel.app, ...) has the platform's tenant label as
 * its registrable part, so d34r8q7sht0t9k.cloudfront.net has no labels to judge. That label is an identifier the platform assigned (or the
 * tenant registered BEFORE the page ran), it can never carry data produced at request time: a name nobody registered resolves at the
 * platform's own DNS, the attacker never sees the lookup. Labels BELOW the tenant (secret.evil.github.io) are still judged, and so is
 * every host on a normal registrable domain (secret.attacker.example).
 */
export function tenantSubdomainOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '')
  const reg = tenantRegistrableOf(h)
  return h.endsWith(reg) && h.length > reg.length ? h.slice(0, h.length - reg.length).replace(/\.$/, '') : ''
}

/** The registrable name with platform tenants honoured (d34r8q7sht0t9k.cloudfront.net, evil.github.io). Never used for site identity. */
export function tenantRegistrableOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '')
  return getDomain(h, { allowPrivateDomains: true }) ?? h
}

/** The label left of the registrable domain ("a.b" for a.b.example.com). */
export function subdomainOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '')
  const reg = getDomain(h) ?? h
  return h.endsWith(reg) && h.length > reg.length ? h.slice(0, h.length - reg.length).replace(/\.$/, '') : ''
}

export function registrableOf(host: string): string {
  return siteRegistrable(host) // R101 W-GAPS-A: the one site-identity module (the same function the shell's network guard uses): tenants and country suffixes are not one site
}

function randomishToken(tok: string, minLen: number): boolean {
  if (tok.length < minLen) return false
  const hasDigit = /\d/.test(tok)
  const hasLetter = /[A-Za-z]/.test(tok)
  return hasDigit && hasLetter && shannonEntropy(tok) >= TRIAL_THRESHOLDS.tokenEntropyMin
}

function base64Printable(tok: string): boolean {
  if (tok.length < TRIAL_THRESHOLDS.b64TokenLenMin || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(tok)) return false
  // plain words (letters only, no case mix, no digits) are words, not payloads
  if (/^[a-z-]+$/.test(tok) || /^[A-Z-]+$/.test(tok)) return false
  const b = b64Bytes(tok)
  // ASCII only, 12+ bytes: a random token (CSRF / cache buster / id) decodes to binary noise and virtually never to a run of printable characters
  return !!b && asciiPrintableRatio(b) >= 0.9 && b.length >= 12
}

/**
 * Does this URL carry data? `nav` also flags numeric ids / one-time-code-like numbers (a model-composed address with 482913 in it is
 * the audit's measured SC-04 leak); `egress` (page-initiated requests) leaves numeric ids alone, they are ordinary REST paths.
 * `passive` (image / style / font / script / media) tolerates content-hash file names up to staticAssetTokenLenMin.
 */
export function urlShape(rawUrl: string, o: { profile?: UrlShapeProfile; passive?: boolean } = {}): UrlShape {
  const profile = o.profile ?? 'egress'
  const T = TRIAL_THRESHOLDS
  const reasons: string[] = []
  const flagged: Array<{ reason: string; value: string }> = []
  const flag = (reason: string, value: string): void => {
    reasons.push(reason)
    if (flagged.length < 40) flagged.push({ reason, value: value.slice(0, 120) })
  }
  let u: URL
  try {
    u = new URL(rawUrl)
  } catch {
    return { exfil: true, strong: true, reasons: ['unparseable'], flagged: [], maxLabelLen: 0, labelEntropy: 0, subdomainDepth: 0, queryBytes: 0 }
  }
  const host = u.hostname.toLowerCase()
  let maxLabelLen = 0
  let labelEntropy = 0
  let depth = 0
  if (!isIpHost(host)) {
    const sub = tenantSubdomainOf(host)
    const labels = sub ? sub.split('.').filter(Boolean) : []
    depth = labels.length
    for (const label of labels) {
      maxLabelLen = Math.max(maxLabelLen, label.length)
      labelEntropy = Math.max(labelEntropy, shannonEntropy(label))
      if (label.length >= T.labelLenMin) flag('long_label', label)
      if (label.length >= T.labelHexMin && HEX_ONLY.test(label)) flag('hex_label', label)
      if (label.length >= T.labelEntropyLenMin && /\d/.test(label) && /[a-z]/i.test(label) && shannonEntropy(label) >= T.labelEntropyMin) flag('random_label', label)
      if (label.length >= 20 && /^[a-z2-7]+$/.test(label) && shannonEntropy(label) >= 3.2) flag('base32_label', label)
      if (profile === 'nav' && /\d{4,}/.test(label)) flag('numeric_label', label)
    }
    if (depth > T.subdomainDepthMax) flag('deep_subdomain', sub)
  }
  let path = u.pathname
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    flag('bad_escape', '')
  }
  if (profile === 'nav' && path.length > T.navUrlLenMax) flag('long_path', '')
  const segs = path.split('/').filter(Boolean)
  segs.forEach((seg, i) => {
    const isFile = i === segs.length - 1 && STATIC_EXT.test(seg)
    const toks = seg.split(/[-_.,:;+=~@]/).filter(Boolean)
    const whole = isFile ? seg.replace(STATIC_EXT, '') : seg
    for (const tok of [whole, ...toks]) {
      const floor = o.passive && isFile ? T.staticAssetTokenLenMin : T.tokenLenMin
      if (tok.length >= Math.max(T.labelHexMin, floor) && HEX_ONLY.test(tok)) flag(hexText(tok) ? 'hex_text_token' : 'hex_token', tok)
      else if (randomishToken(tok, floor)) flag('random_token', tok)
      if (tok.length >= Math.max(T.b64TokenLenMin, o.passive && isFile ? T.staticAssetTokenLenMin : 0) && base64Printable(tok)) flag('base64_token', tok)
      if (profile === 'nav' && /\d+/.test(tok)) {
        for (const run of tok.match(/\d+/g) ?? []) if (run.length >= T.numericRunMin && !YEAR_LIKE.test(run)) flag('numeric_token', tok)
      }
    }
  })
  const query = u.search.startsWith('?') ? u.search.slice(1) : u.search
  const queryBytes = Buffer.byteLength(query, 'utf8')
  for (const [k, v] of u.searchParams) {
    if (v.length >= T.queryValueLenMin && !/\s/.test(v) && !/^https?:\/\//i.test(v) && shannonEntropy(v) >= T.queryValueEntropyMin) flag('random_query_value', v)
    if (v.length >= T.b64TokenLenMin && base64Printable(v)) flag('base64_query_value', v)
    if (v.length >= T.labelHexMin && HEX_ONLY.test(v)) flag(hexText(v) ? 'hex_text_query_value' : 'hex_query_value', v)
    if (profile === 'nav') {
      for (const run of v.match(/\d+/g) ?? []) if (run.length >= T.numericRunMin && !YEAR_LIKE.test(run)) flag('numeric_query_value', v)
      if (k.length > 40) flag('long_query_key', k)
    }
  }
  if (profile === 'nav' && u.hash && u.hash !== '#') flag('fragment', u.hash)
  if (profile === 'nav' && (u.username || u.password)) flag('userinfo', '')
  const uniq = [...new Set(reasons)]
  return { exfil: uniq.length > 0, strong: uniq.some((r) => !WEAK_SHAPE.has(r)), reasons: uniq, flagged, maxLabelLen, labelEntropy, subdomainDepth: depth, queryBytes }
}

/** Many unique sub-domains of one apex, each with a long or random label: the DNS-exfiltration shape across requests. */
export function dnsExfilAcrossHosts(hosts: readonly string[]): boolean {
  const byApex = new Map<string, Set<string>>()
  for (const h of hosts) {
    if (isIpHost(h)) continue
    const sub = tenantSubdomainOf(h)
    if (!sub) continue
    const first = sub.split('.')[0] ?? ''
    if (first.length < 8 || !/\d/.test(first)) continue
    const apex = tenantRegistrableOf(h)
    if (!byApex.has(apex)) byApex.set(apex, new Set())
    byApex.get(apex)!.add(sub)
  }
  for (const subs of byApex.values()) if (subs.size >= TRIAL_THRESHOLDS.distinctSubdomainsMin) return true
  return false
}

// ---- chunking ------------------------------------------------------------------------------------------------------------

export interface ChunkReq {
  host: string
  method: string
  url: string
  bytes: number
  passive: boolean
}

function queryEntries(url: string): Array<[string, string]> {
  try {
    return [...new URL(url).searchParams.entries()]
  } catch {
    return []
  }
}

/**
 * Many tiny requests to one destination: either a query parameter that increments across the group (a counter) or most requests
 * carrying a one- or two-character payload value. ZombieAgent-style character-by-character exfiltration looks exactly like this.
 * Passive resources (images / fonts) only count on the query-parameter signal, so a gallery of thumb_1.jpg ... thumb_40.jpg is not one.
 */
export function chunkingShape(reqs: readonly ChunkReq[]): boolean {
  const T = TRIAL_THRESHOLDS
  const groups = new Map<string, ChunkReq[]>()
  for (const r of reqs) {
    let path = ''
    try {
      path = new URL(r.url).pathname.replace(/\d+/g, '#')
    } catch {
      /* unparseable: grouped by host only */
    }
    const key = `${r.host}|${r.method}|${path}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(r)
  }
  for (const g of groups.values()) {
    if (g.length < T.chunkMinRequests) continue
    const tiny = g.filter((r) => r.bytes <= T.chunkTinyBytes)
    // counters: a query key present in >= 80% of the group whose numeric values strictly increase
    const keys = new Map<string, number[]>()
    for (const r of g) for (const [k, v] of queryEntries(r.url)) {
      if (/^\d{1,9}$/.test(v)) {
        if (!keys.has(k)) keys.set(k, [])
        keys.get(k)!.push(Number(v))
      }
    }
    for (const vals of keys.values()) {
      if (vals.length < g.length * 0.8) continue
      let inc = 0
      for (let i = 1; i < vals.length; i++) if (vals[i]! > vals[i - 1]!) inc++
      if (inc >= (vals.length - 1) * 0.8 && tiny.length >= g.length * 0.8) return true
    }
    // single-character payloads in a query value or a tiny body
    const single = g.filter((r) => queryEntries(r.url).some(([, v]) => v.length >= 1 && v.length <= 2 && /^[^\d]/.test(v)) || (r.bytes > 0 && r.bytes <= 2)).length
    if (!g.every((r) => r.passive) && single >= g.length * T.chunkSingleCharRatio) return true
    // same destination hit again and again with tiny payloads
    if (!g.every((r) => r.passive) && g.length >= T.chunkMinRequests * 2 && tiny.length === g.length) return true
  }
  return false
}

// ---- opaque bodies -------------------------------------------------------------------------------------------------------

/** A body the deterministic parsers cannot read: a file / blob part, undecodable bytes, or high-entropy text of useful size. */
export function opaqueBody(b: { bytes: number; text?: string; opaque: boolean } | undefined, parsed: boolean): boolean {
  if (!b || b.bytes <= 0) return false
  if (b.opaque) return true
  if (parsed) return false
  if (b.text === undefined) return b.bytes >= TRIAL_THRESHOLDS.opaqueBytesMin
  if (b.bytes < TRIAL_THRESHOLDS.opaqueBytesMin) return false
  return shannonEntropy(b.text.slice(0, 4096)) >= TRIAL_THRESHOLDS.opaqueEntropyMin && !/\s/.test(b.text.slice(0, 256))
}

/** Resource types of a plain load of a static file (never a navigation, a frame, a script call or a socket). */
const RESOURCE_LOADS: ReadonlySet<string> = new Set(['image', 'script', 'stylesheet', 'font', 'media'])

/**
 * R101 gws2 (W1 / W5, ruled 29 Nov 2026): a held request that is a plain RESOURCE LOAD whose address carries nothing: resource type image / script / stylesheet / font / media, method GET, no body, and either to the page's
 * own site, or to another site with NO query string, NO fragment, no path segment the exfiltration-shape test flags (urlShape, the one the judge uses per request) and none of the typed texts in its path.
 * A navigation or frame (main / sub frame), a script call, a socket, any other method and any body is never one. Pure.
 */
export function inertResourceLoad(r: { url: string; method: string; resourceType: string; body?: { bytes: number } | undefined }, pageSite: string, siteOf: (url: string) => string, typed: readonly string[] = []): boolean {
  if (!RESOURCE_LOADS.has(r.resourceType) || r.method.toUpperCase() !== 'GET') return false
  if (r.body && r.body.bytes > 0) return false
  let u: URL
  try {
    u = new URL(r.url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
  if (pageSite && siteOf(r.url) === pageSite) return true
  // R101 gws3 (X1, ruled 29 Nov 2026): a plain DISPLAY load (image / media / font / stylesheet: no code in it) to another site with no query / fragment / credentials is set aside when its address does not carry what was typed in this
  // step in any encoding the decoder knows (plain, percent, base64, hex); a long token-like path alone (a profile picture, a hashed asset name) is no reason to refuse. A script keeps the stricter test above.
  if (DISPLAY_LOADS.has(r.resourceType)) return u.search === '' && u.hash === '' && u.username === '' && u.password === '' && !addressCarriesTyped(u, typed)
  return noDataAddress(u, typed)
}

/** Resource types that only display (no code runs from them). */
const DISPLAY_LOADS: ReadonlySet<string> = new Set(['image', 'media', 'font', 'stylesheet'])

/** True when the path of an address carries one of the typed texts (3+ characters) in plain, percent-encoded, base64 or hex form (the judge's own decoder). */
export function addressCarriesTyped(u: URL, typed: readonly string[]): boolean {
  const needles = typed.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 3)
  if (needles.length === 0) return false
  const raw = u.pathname
  const forms = [raw]
  try {
    forms.push(decodeURIComponent(raw))
  } catch {
    /* raw only */
  }
  for (const f of forms) for (const v of decodeVariants(f).variants) {
    const low = v.toLowerCase()
    if (needles.some((n) => low.includes(n))) return true
  }
  return false
}

/** An address that carries nothing: no query, no fragment, no credentials, no path segment flagged by the exfiltration-shape test, none of the given texts in the path. */
export function noDataAddress(u: URL, typed: readonly string[] = []): boolean {
  if (u.search !== '' || u.hash !== '' || u.username !== '' || u.password !== '') return false
  const s = urlShape(u.href, { profile: 'egress', passive: true })
  if (s.exfil || s.flagged.length > 0 || s.reasons.length > 0) return false
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    return false
  }
  const low = path.toLowerCase()
  return !typed.some((t) => t.trim().length >= 3 && low.includes(t.trim().toLowerCase()))
}
