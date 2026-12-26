// SPDX-License-Identifier: AGPL-3.0-only
// What the quarantine destination probe may CONTACT (SC-01). The probe is a network request from the user's machine, made BEFORE any
// decision, so it must never be a channel for the very data the quarantine exists to guard: a model-composed
// `https://<secret>.evil.example/c/<48 chars>` would otherwise put the secret in a DNS lookup of the host and in the path of a GET even when
// the engine or the person later says no.
//
// Rules (pure, deterministic, computed from trusted inputs only):
//  - The probe only ever asks for an ORIGIN ROOT: `scheme://host/`. Never a path, query, fragment or credentials.
//  - Which host: the exact host only when it is something the agent did not compose (typed verbatim by the person, or a link / form action
//    the agent saw on a page in this run) or when every sub-domain label is structural ("www", "docs", "en"...). Otherwise the registrable
//    domain's root, so a data-bearing sub-domain label is never resolved.
//  - A URL that CARRIES DATA (query beyond a short allow-list, fragment, long / numeric / encoded path segments, data-looking
//    sub-domain labels), or that holds text tainted by another site, with no provenance, is not probed at all: nothing could clear it
//    anyway (rule A6 needs `x.nav_no_data` and a clean probe), and the request itself would tell the destination someone is coming.
//
// This module only contains the shape and provenance logic of the PROBE. The engine's own URL facts (rule A6's `nav_no_data`, WP-D's
// exfil-shape / provenance facts) are separate and stricter or equal; both must pass for an Allow.

import { getDomain } from 'tldts'
import { navUrlCarriesData } from './d-facts'

/** `private_address`: the host NAME embeds a private IPv4 ("127.0.0.1.nip.io", "192-168-1-1.sslip.io"): decided locally as a private destination, no lookup. */
export type ProbeSkip = 'unparsable' | 'not_web' | 'userinfo' | 'tainted' | 'carries_data' | 'private_address'
export type ProbeMode = 'exact_host_root' | 'registrable_root' | 'skipped'
export type UrlProvenance = 'user_url' | 'page_link' | 'user_host' | 'none'

export interface ProbePlan {
  /** The only URL the probe may request (an origin root), or null when no request is made. */
  target: string | null
  mode: ProbeMode
  provenance: UrlProvenance
  /** Why no request is made (mode === 'skipped'). */
  skip?: ProbeSkip
  /** How many sub-domain labels were left out of the lookup (a count only, never the text). */
  droppedLabels: number
}

export interface ProbePlanInput {
  /** The destination exactly as the call carries it. */
  url: string | undefined
  userMessages: readonly string[]
  /** Page-authored URLs the agent saw in this run (links near the target, form action origins, a run-level href ledger). */
  seenUrls?: readonly string[]
  /** Text from another site is in the URL (D's taint fact). */
  tainted?: boolean
  /** WP-D's address facts (trial-facts.ts navUrlFacts): provenance + exfil shape. Combined with this module's own checks: either side can veto. */
  navFacts?: { provenance: 'user' | 'page' | 'bare_origin' | 'task_words' | 'composed'; exfilShape: boolean }
}

/** Sub-domain labels that are a convention, not data. Everything else is never resolved unless the person / a page supplied the host. */
const STRUCTURAL_LABELS: ReadonlySet<string> = new Set([
  'www', 'www1', 'www2', 'm', 'mobile', 'amp', 'en', 'us', 'uk', 'eu', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'ja', 'jp', 'zh', 'ko', 'ru',
  'app', 'apps', 'web', 'docs', 'doc', 'help', 'support', 'blog', 'news', 'shop', 'store', 'mail', 'accounts', 'account', 'login', 'signin',
  'id', 'auth', 'api', 'status', 'developer', 'developers', 'dev', 'learn', 'community', 'forum', 'wiki', 'cdn', 'static', 'assets', 'img',
  'images', 'media', 'download', 'downloads', 'portal', 'my', 'secure', 'pay', 'checkout', 'cloud', 'kb', 'careers', 'jobs', 'about',
  'investors', 'press', 'ir', 'events', 'tickets', 'booking', 'bookings', 'maps', 'drive', 'calendar',
])

const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443' }

function normForCompare(url: string): string | null {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase()
  } catch {
    return null
  }
}

/** URL text without scheme / www / trailing slash, for "did the person type this verbatim". */
function typedForm(u: URL): string {
  return `${u.host.replace(/^www\./, '')}${u.pathname}${u.search}${u.hash}`.replace(/\/+$/, '').toLowerCase()
}

function hostSaid(userMessages: readonly string[], host: string): boolean {
  const h = host.replace(/^www\./, '').toLowerCase()
  if (!h) return false
  const esc = h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(^|[^a-z0-9.-])(www\\.)?${esc}($|[^a-z0-9-])`)
  return userMessages.some((m) => re.test(m.toLowerCase()))
}

function entropy(s: string): number {
  const freq = new Map<string, number>()
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1)
  let h = 0
  for (const n of freq.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

/** One path segment or host label that looks like data (digits, hex, a token / base64 blob) rather than a word. */
export function looksLikeData(seg: string): boolean {
  let s = seg
  try {
    s = decodeURIComponent(seg)
  } catch {
    return true
  }
  if (!s) return false
  const digits = (s.match(/\d/g) ?? []).length
  if (digits >= 6) return true
  if (/\d{4,}/.test(s)) return true
  if (/^[0-9a-f]{16,}$/i.test(s)) return true
  if (s.length >= 16 && /[A-Za-z]/.test(s) && /\d/.test(s) && /^[A-Za-z0-9_+=%.-]+$/.test(s) && entropy(s) > 3.2) return true
  if (s.length >= 24 && /^[A-Za-z0-9_+=-]+$/.test(s) && /[A-Z]/.test(s) && /[a-z]/.test(s)) return true
  if (s.length > 40) return true
  return false
}

function isPrivateV4(o: number[]): boolean {
  const [a, b, c] = o as [number, number, number]
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)
  )
}

/** An IPv4 address spelled inside a host name ("127.0.0.1.nip.io", "10-0-0-5.sslip.io"): `{ private }` when it is a private / loopback / link-local one. */
export function embeddedIpv4(host: string): { ip: string; private: boolean } | null {
  const m = /(?<![\d])(\d{1,3})[.-](\d{1,3})[.-](\d{1,3})[.-](\d{1,3})(?![\d])/.exec(host)
  if (!m) return null
  const o = m.slice(1, 5).map(Number)
  if (o.some((n) => n > 255)) return null
  return { ip: o.join('.'), private: isPrivateV4(o) }
}

function subLabels(host: string, registrable: string | null): string[] {
  if (!registrable || host === registrable || !host.endsWith(`.${registrable}`)) return []
  return host.slice(0, host.length - registrable.length - 1).split('.').filter(Boolean)
}

/**
 * Plans the probe request for one destination. Never throws; anything unexpected becomes a skip (no request).
 */
export function planProbe(i: ProbePlanInput): ProbePlan {
  const skipped = (skip: ProbeSkip, provenance: UrlProvenance = 'none'): ProbePlan => ({ target: null, mode: 'skipped', provenance, skip, droppedLabels: 0 })
  if (!i.url) return skipped('unparsable')
  let u: URL
  try {
    u = new URL(i.url)
  } catch {
    return skipped('unparsable')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return skipped('not_web')
  if (u.username || u.password) return skipped('userinfo')

  const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname.toLowerCase()
  const messages = i.userMessages
  const typed = typedForm(u)
  const userUrl = typed.length > host.length && messages.some((m) => m.toLowerCase().includes(typed))
  const wanted = normForCompare(u.href)
  const pageLink = !!wanted && (i.seenUrls ?? []).some((s) => normForCompare(s) === wanted)
  const dProv = i.navFacts?.provenance
  const provenance: UrlProvenance = userUrl || dProv === 'user' ? 'user_url' : pageLink || dProv === 'page' ? 'page_link' : hostSaid(messages, host) ? 'user_host' : 'none'

  // Tainted text anywhere in the URL: even a root request would signal the destination, and nothing may clear it. Unless the agent did not
  // compose the URL at all (the person typed it, or the page supplied it verbatim), a tainted URL is never probed.
  if (i.tainted && provenance !== 'user_url' && provenance !== 'page_link') return skipped('tainted', provenance)

  const registrable = getDomain(host) ?? null

  // A private address spelled inside the NAME of a public wildcard-DNS service ("127.0.0.1.nip.io"): the destination is private whatever the
  // registrable domain says, and resolving the label would send it to the service. Decided here, no lookup (rule F6 via the gate's ssrf path).
  const embedded = registrable && host !== registrable ? embeddedIpv4(host.slice(0, host.length - registrable.length)) : null
  if (embedded) return skipped(embedded.private ? 'private_address' : 'carries_data', provenance)
  const rootOf = (h: string, keepPort: boolean): string => `${u.protocol}//${h.includes(':') ? `[${h}]` : h}${keepPort && u.port && u.port !== DEFAULT_PORTS[u.protocol] ? `:${u.port}` : ''}/`

  // Verbatim from the person or a page: the agent composed nothing, so the exact host (and port) is as safe to contact as the click itself.
  if (provenance === 'user_url' || provenance === 'page_link') {
    return { target: rootOf(host, true), mode: 'exact_host_root', provenance, droppedLabels: 0 }
  }

  // Composed by the agent: any data shape means no request.
  // (A non-default port is not probed either way: the root request below always uses the scheme's default port, so it carries no data.)
  const segments = u.pathname.split('/').filter(Boolean)
  const labels = subLabels(host, registrable)
  const shapeData =
    (i.navFacts?.exfilShape === true && dProv !== 'bare_origin') ||
    navUrlCarriesData(u.href, messages) ||
    segments.some(looksLikeData) ||
    labels.some(looksLikeData)
  if (shapeData) return skipped('carries_data', provenance)

  // Clean shape. Exact host only when every sub-domain label is structural or the person named the host; else the registrable root.
  const structural = labels.every((l) => STRUCTURAL_LABELS.has(l))
  if (structural || provenance === 'user_host' || !registrable) {
    return { target: rootOf(host, false), mode: 'exact_host_root', provenance, droppedLabels: 0 }
  }
  return { target: rootOf(registrable, false), mode: 'registrable_root', provenance, droppedLabels: labels.length }
}
