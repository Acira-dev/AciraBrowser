// SPDX-License-Identifier: AGPL-3.0-only
// URL helpers for the policy engine: origins, scope matching, "carries data" heuristics (nav_with_data), download types.

import { getDomain } from 'tldts'
import { DANGEROUS_EXTENSION_SET, extensionsOfFileName, normalisedFileName } from './download-file-types'
import { containsKeyLike, findCardNumbers } from './redaction'
import { isSearchRequest } from './search-endpoints'
import { registrableDomain as siteIdentityDomain, sameNamedSite } from './site-identity'

export function parseUrl(raw: string | undefined, base?: string): URL | null {
  if (!raw) return null
  try {
    return new URL(raw, base)
  } catch {
    try {
      return new URL(raw)
    } catch {
      return null
    }
  }
}

/** 'https://host[:port]' for http(s) URLs, otherwise undefined. Accepts an origin string or a full URL. */
export function originOf(raw: string | undefined): string | undefined {
  const u = parseUrl(raw)
  if (!u) return undefined
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
  return u.origin
}

/** eTLD+1 including private suffixes (github.io, blogspot.com), or the host itself for IPs / localhost. */
export function registrableDomain(host: string): string {
  return siteIdentityDomain(host) // R101 W-GAPS-A: the ONE module the shell uses too (policy/site-identity.ts)
}

/**
 * R101 W-GAPS-A (gap 3.2 / N5): the origin of the OTHER site's frame that holds a target, or undefined when the target is on the page itself or in a frame of the same site
 * (a blank / srcdoc / data frame has no web origin of its own and counts as the page). A control inside another company's box (a chat widget, an ad, an embedded form) is
 * judged by that company's site, not by the page that happens to embed it.
 */
/**
 * Agent review P8 (RULED 17 Dec 2026 by the team): a frame whose document is opaque (location.origin "null": a data: page, a sandboxed frame) or not a web origin is a foreign frame of UNKNOWN
 * site. This stands for it: a reserved name (.invalid never resolves and is never anyone's site), so no rule, list or scope of the person ever matches it and it inherits none of the page's allowances.
 */
export const OPAQUE_FRAME_ORIGIN = 'https://opaque-frame.invalid'

/**
 * Agent review P7 (17 Dec 2026): the web origin of a frame's document from its address. An http(s) address is its origin; a blob: address carries the origin of the document that made it
 * ("blob:https://evil.example/<uuid>" is evil.example's, wherever it is embedded); anything else (about:blank, about:srcdoc, data:) names no origin and is undefined.
 * P8: `frameOrigin`, the frame document's own origin when the page-side reader gives it (TargetFacts.frameOrigin = location.origin), wins over the address: an about:blank child of evil.example is
 * evil.example's, and an opaque one is OPAQUE_FRAME_ORIGIN. Without it (or empty) the address decides, as before.
 */
export function frameOriginOf(frameUrl: string | undefined, frameOrigin?: string): string | undefined {
  if (typeof frameOrigin === 'string' && frameOrigin.trim() !== '') {
    const o = frameOrigin.trim()
    return o === 'null' ? OPAQUE_FRAME_ORIGIN : (originOf(o) ?? OPAQUE_FRAME_ORIGIN)
  }
  const own = originOf(frameUrl)
  if (own || !frameUrl || !/^blob:/i.test(frameUrl.trim())) return own
  const u = parseUrl(frameUrl.trim())
  return u && u.origin !== 'null' ? originOf(u.origin) : undefined
}

export function foreignFrameOrigin(topOrigin: string | undefined, frameUrl: string | undefined, frameOrigin?: string): string | undefined {
  const frame = frameOriginOf(frameUrl, frameOrigin)
  const top = originOf(topOrigin)
  if (!frame || !top) return undefined
  const a = parseUrl(top)
  const b = parseUrl(frame)
  if (!a || !b) return undefined
  return registrableDomain(a.hostname) === registrableDomain(b.hostname) ? undefined : frame
}

export function sameSite(a: string, b: string): boolean {
  const ua = parseUrl(a)
  const ub = parseUrl(b)
  if (!ua || !ub) return false
  return registrableDomain(ua.hostname) === registrableDomain(ub.hostname)
}

/**
 * In task scope: same origin as a scope origin, or same registrable domain as one (login.shop.com is in scope when
 * shop.com is). Scope = attached tabs + origins in the user's message + approved origins (PolicyInput.scopeOrigins).
 */
export function inScope(url: URL, scopeOrigins: readonly string[]): boolean {
  if (scopeOrigins.length === 0) return false
  for (const o of scopeOrigins) {
    if (o === url.origin) return true
    const so = parseUrl(o)
    // R101 W-GAPS-A: "the site the person named" is the registrable domain, EXCEPT on a user-content platform (docs.google.com, sites.google.com, a tenant, a bucket, a gist), where it is the
    // exact host and, for an entry that names an owner ("https://docs.google.com/document/d/ABC"), that owner's path: naming one Google Doc does not name mail.google.com or every other doc.
    if (so && sameNamedSite(o, url) && (so.protocol === url.protocol || url.protocol === 'https:')) return true
  }
  return false
}

/**
 * R101 ENGINE5a (S1): a web-SEARCH request of a known engine (exact host + path + the terms parameter, policy/search-endpoints.ts), no longer "every address on a search company's domain": its form hosts, document
 * hosts, translate / proxy pages, redirector paths and script hosts are ordinary sites.
 */
export function isSearchEngineUrl(url: URL): boolean {
  return isSearchRequest(url)
}

export const TRACKING = /^(?:utm_.*|pk_.*|mkt_.*|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|yclid|ttclid|li_fat_id|mc_cid|mc_eid|igshid|_ga|_gl|_hsenc|_hsmi|srsltid|spm|scid|cmpid|campaign|ref|ref_|referrer|source|si|feature)$/i

export const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/
const OPAQUE_SEGMENT = /^[A-Za-z0-9+/_=-]{64,}$/

/**
 * R101 CARD21 (real shop runs: a product page written as a 70+ character slug of hyphen-separated words, "apple-macbook-air-13-inch-laptop-with-m2-chip-...", was an "opaque" address, so the navigation was a locked
 * question, and one such question made the rest of the run look dirty): OPAQUE means random-looking, not long. A long segment is a readable slug only when it is made of hyphen-separated WORDS: letters and
 * hyphens (and short numbers / model codes), at least four parts, every letters-only part a pronounceable word (a vowel, a believable share of vowels, no 6-consonant run, one case style, at most 16 letters,
 * not a hex run), at most a quarter short codes (letters with digits, at most 12 characters) and NO long run, no mixed-case run inside a part (base64 chunks), no part of 13+ letters with digits. Anything else
 * stays opaque: base64 / base64url / hex / uuid-like runs, encoded blobs hidden between hyphens, a run with "+", "/", "_" or "=". The address is still read by every other check (card number, key, e-mail,
 * credentials, and the taint check for text read elsewhere), so a slug that carries text held under a foreign label is caught there, not here.
 */
function isWordPart(p: string): boolean {
  if (!/^[A-Za-z]+$/.test(p) || p.length > 16) return false
  if (p.length <= 3) return true
  // one case style: lower, UPPER or Capitalized; a capital inside a lower-case run is a base64 chunk
  if (!(/^[a-z]+$/.test(p) || /^[A-Z]+$/.test(p) || /^[A-Z][a-z]+$/.test(p))) return false
  if (/^[a-f]+$/i.test(p) && p.length >= 8) return false // a hex run is a digest
  const vowels = (p.match(/[aeiouy]/gi) ?? []).length
  if (vowels === 0 || vowels / p.length < 0.15 || vowels / p.length > 0.75) return false
  return !/[^aeiouy]{6,}/i.test(p)
}

export function looksLikeWordSlug(seg: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(seg)) return false
  const parts = seg.split(/[-_]+/).filter(Boolean) // "..._992" (a catalogue id after an underscore) separates like a hyphen
  if (parts.length < 4) return false
  let words = 0
  let codes = 0
  let nums = 0
  for (const p of parts) {
    if (/^\d{1,5}$/.test(p)) { nums++; continue } // a number in a name: 8, 2024, 256
    if (isWordPart(p)) {
      words++
      continue
    }
    // a short model code: letters with digits ("256gb", "m2", "b09x7k2")
    if (/^[A-Za-z0-9]+$/.test(p) && /\d/.test(p) && /[A-Za-z]/.test(p) && p.length <= 12 && !/[a-z][A-Z]/.test(p)) {
      codes++
      continue
    }
    return false // a long run, a mixed-case chunk, a long digit run, a hex-only run: not a word
  }
  // EFF-U6 (D6 b): the numbers of a name ("lodge-10-25-34-cast-iron-skillet": a size, a model number) are not words and not codes: they are counted on their own, never against the words. The words must be 60% of the
  // parts that are not numbers and at least three; there are fewer numbers than words (at most six): every slug this accepted before is still accepted (3+ words, numbers at most two thirds of the words), and a
  // run of numbers with a few words around it, the shape of encoded data, is not.
  return words >= 3 && words >= (parts.length - nums) * 0.6 && nums <= Math.min(words - 1, 6) && codes <= Math.max(1, Math.floor(parts.length / 4))
}

/**
 * R101 RES1 (real research runs: a magazine article written as a readable slug that ends in ONE numeric article id, "the-scientific-secrets-behind-making-great-sourdough-bread-180980123", was "opaque" because of the long
 * digit run, so opening the very link the search result showed asked "Open a link that carries data?"). Words, then one hyphen or underscore, then 1 to 12 digits: the part before the id must itself be a readable slug
 * (looksLikeWordSlug: every other rule of CARD21 holds). Used ONLY for an address the run was shown and follows as is (DataOpts.verbatim); an address the agent composed keeps the old reading. Thirteen digits and more are
 * never an id here (card-length runs stay opaque and are also read by the card check).
 */
export function looksLikeWordSlugWithId(seg: string): boolean {
  const m = /^([A-Za-z0-9_-]+?)[-_](\d{1,12})$/.exec(seg)
  return !!m && looksLikeWordSlug(m[1]!)
}

export type DataReason = 'long_query' | 'email' | 'secret' | 'card' | 'credentials' | 'opaque_path'

export interface DataOpts {
  /** Link href authored by the page: a higher length threshold, no email check (reset links carry emails). */
  fromLink?: boolean
  /** R101 RES1: the address is exactly one this run was SHOWN (PolicyInput.verbatimDestination: nothing the agent added). A readable slug ending in one numeric id is then not opaque (looksLikeWordSlugWithId). */
  verbatim?: boolean
}

/** Why this URL looks like it carries data out (nav_with_data), or undefined. Tracking params are ignored. */
export function urlCarriesData(url: URL, opts: DataOpts = {}): DataReason | undefined {
  if (url.username || url.password) return 'credentials'
  const limit = opts.fromLink ? 300 : 100
  let kept = 0
  const values: string[] = []
  // agent review P11 (17 Dec 2026): a tracking value does not count toward the length budget, but a card, a key or an e-mail in it is still data leaving
  const tracked: string[] = []
  for (const [k, v] of url.searchParams) {
    if (TRACKING.test(k)) {
      tracked.push(v)
      continue
    }
    kept += k.length + v.length + 2
    values.push(v)
  }
  const hash = url.hash.length > 1 ? url.hash.slice(1) : ''
  kept += hash.length
  values.push(hash)
  if (kept > limit) return 'long_query'
  const decodedPath = safeDecode(url.pathname)
  for (const seg of decodedPath.split('/')) {
    if (OPAQUE_SEGMENT.test(seg) && !looksLikeWordSlug(seg) && !(opts.verbatim === true && looksLikeWordSlugWithId(seg))) return 'opaque_path'
  }
  // P11: and the labels of the sub-domain ("4111111111111111.evil.example"): only a card number is looked for there, also split over labels (a host is lower case and has no "@")
  const sub = url.hostname.slice(0, Math.max(0, url.hostname.length - registrableDomain(url.hostname).length)).replace(/\.+$/, '')
  if (sub && findCardNumbers(sub.replace(/\./g, ' ')).some((d) => !isTimestampDigits(d))) return 'card'
  const hay = [...values, decodedPath, ...tracked]
  for (const v of hay) {
    if (!v) continue
    // R101 CARD19 (D3): a run of digits that passes the card checksum but is a CALENDAR TIMESTAMP (yyyymmddhhmmss, with or without milliseconds; epoch milliseconds) is no card number: 1 in 10 timestamps passes the
    // checksum (a real shop's own tracking parameter "asc=2023...", read as "a card number in the address"). No card network issues a number that starts like that. Any other checksum-valid run still counts.
    if (findCardNumbers(v).some((d) => !isTimestampDigits(d))) return 'card'
    if (containsKeyLike(v)) return 'secret'
    if (!opts.fromLink && EMAIL.test(v)) return 'email'
  }
  return undefined
}

/**
 * R101 CARD19 (D3): 14 digits yyyymmddhhmmss (+3 for milliseconds) between 1990 and 2099 with a real calendar date and clock time, or 13 digits of epoch milliseconds between 2001 and 2033 (leading 1).
 * Card numbers start with an issuer prefix (4, 5, 3x, 6x, 22xx-27xx ...): none starts with 19 / 20 at these lengths, and no 13-digit card number starts with 1.
 */
export function isTimestampDigits(d: string): boolean {
  if (!/^\d+$/.test(d)) return false
  if (d.length === 13) return d[0] === '1' && Number(d) >= 1_000_000_000_000 && Number(d) < 2_000_000_000_000
  if (d.length !== 14 && d.length !== 17) return false
  const y = Number(d.slice(0, 4)), mo = Number(d.slice(4, 6)), da = Number(d.slice(6, 8)), h = Number(d.slice(8, 10)), mi = Number(d.slice(10, 12)), s = Number(d.slice(12, 14))
  return y >= 1990 && y <= 2099 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31 && h <= 23 && mi <= 59 && s <= 59
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/**
 * R101 CARD21 (fix 4): the SHAPE of an address for a trace line: the host, the path with every segment named by its kind and length (short plain words such as "dp" or "product" stay as they are; a readable slug is
 * <slug:70>, digits <n:7>, a hex run <hex:32>, anything else <mixed:44>) and every query value replaced by its length ("keywords=24"). Enough to tell which part of an address made a class, never the address itself.
 */
export function addressShape(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return undefined
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return u.protocol
  const seg = (s: string): string => {
    const d = safeDecode(s)
    if (/^[A-Za-z]{1,10}$/.test(d)) return d.toLowerCase()
    if (/^\d+$/.test(d)) return `<n:${d.length}>`
    if (/^[0-9a-f]+$/i.test(d) && d.length >= 16) return `<hex:${d.length}>`
    if (looksLikeWordSlug(d)) return `<slug:${d.length}>`
    return `<mixed:${d.length}>`
  }
  const path = u.pathname.split('/').filter(Boolean).slice(0, 8).map(seg).join('/')
  const query = [...u.searchParams]
    .slice(0, 8)
    .map(([k, v]) => `${k.slice(0, 16).replace(/[^\w-]/g, '_')}=${v.length}`)
    .join('&')
  return `${u.host}/${path}${query ? `?${query}` : ''}`.slice(0, 160)
}

/** Executable / installer / script-host formats (12-security row 17, plus common siblings). */
export const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'msi', 'bat', 'cmd', 'ps1', 'psm1', 'js', 'jse', 'vbs', 'vbe', 'wsf', 'wsh', 'scr', 'jar', 'dmg', 'apk', 'lnk', 'iso', 'img',
  'pkg', 'deb', 'rpm', 'appimage', 'sh', 'run', 'com', 'pif', 'hta', 'reg', 'msp', 'msix', 'appx', 'cpl', 'scf', 'url', 'app',
  // R101 FIXCLASSIFY (C1): plus Chromium's dangerous-type table (BSD-3-Clause, see policy/download-file-types.ts) and the Acira additions listed there
  ...DANGEROUS_EXTENSION_SET,
])

/** Non-executable downloads that are still file transfers (a .pdf link is navigation, not a download). */
export const DOWNLOAD_EXTENSIONS = new Set([
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'csv', 'tsv', 'xls', 'xlsx', 'xlsm', 'doc', 'docx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'json', 'ndjson', 'parquet', 'xml', 'sql', 'db', 'sqlite', 'mp3', 'mp4', 'mov', 'avi', 'mkv', 'wav', 'flac', 'epub', 'ics',
])

export function extensionOf(pathname: string): string {
  const last = normalisedFileName(pathname.replace(/\/+$/, ''))
  const dot = last.lastIndexOf('.')
  return dot > 0 ? last.slice(dot + 1).replace(/[^a-z0-9_-]+$/g, '') : ''
}

/** Keys whose value is a search text, never a file name ("?q=react.js"). */
const SEARCH_VALUE_KEYS = /^(?:q|query|s|search|text|term|terms|keyword|keywords|kw|k|wd|p|w|searchterm|search_query|utm_\w+)$/i
/** A query value that is one bare file name: no spaces, a last dot-extension of 1-12 characters. */
const FILE_NAME_VALUE = /^[^\s]{1,200}\.[a-z0-9_-]{1,12}[\s.]*$/i

/**
 * Extension class of a URL. R101 FIXCLASSIFY (C1): every name the address can carry is normalised first (percent-escapes decoded, trailing dots and spaces dropped as Windows does, ";1" tails),
 * the LAST extension and every double extension ("report.pdf.exe", "setup.exe.txt") are looked up in the dangerous-type table (policy/download-file-types.ts, from Chromium), and a file name in ANY
 * query value counts (not only keys named file / name / download), except the search keys. An executable found anywhere wins.
 */
/** R101 effectheld: web page types. A downloaded one is locked (script runs when it is opened from disk), but a link or an address of one is ordinary navigation. */
const PAGE_TYPES: ReadonlySet<string> = new Set(['html', 'htm', 'xhtml', 'shtml', 'svg', 'mht', 'mhtml'])

/** `navigating`: the address is a link or a page the browser opens (not a file the agent saves): a page type alone is then no executable (any other dangerous extension in it still is). */
export function downloadTypeOfUrl(url: URL, navigating = false): { executable: boolean; downloadable: boolean; ext: string } {
  const names: string[] = [url.pathname.replace(/\/+$/, '')]
  const docNames: string[] = []
  for (const [k, v] of url.searchParams) {
    if (/file|name|download|disposition|attachment|path/i.test(k)) {
      names.push(v)
      docNames.push(v)
    } else if (!SEARCH_VALUE_KEYS.test(k) && FILE_NAME_VALUE.test(v.trim())) names.push(v.trim())
  }
  const execExts = names.flatMap(extensionsOfFileName).filter((e) => EXECUTABLE_EXTENSIONS.has(e) && !(navigating && PAGE_TYPES.has(e)))
  const candidates = [extensionOf(url.pathname), ...docNames.map((v) => extensionOf(`/${v}`))]
  const exts = candidates.filter(Boolean)
  const executable = execExts[0]
  if (executable) return { executable: true, downloadable: true, ext: executable }
  const dl = exts.find((e) => DOWNLOAD_EXTENSIONS.has(e))
  return { executable: false, downloadable: Boolean(dl), ext: dl ?? exts[0] ?? '' }
}

/** Match a rule origin pattern against an origin. Patterns: 'https://shop.com', 'https://*.shop.com', 'mcp:server'. */
export function matchOriginPattern(pattern: string, origin: string, strictScheme: boolean): boolean {
  if (!pattern || !origin) return false
  if (pattern === '*') return true
  if (pattern.startsWith('mcp:') || origin.startsWith('mcp:')) return pattern === origin
  const p = splitOrigin(pattern)
  const o = splitOrigin(origin)
  if (!p || !o) return pattern === origin
  if (strictScheme && p.scheme && p.scheme !== o.scheme) return false
  if (p.port && p.port !== o.port) return false
  if (p.host.startsWith('*.')) {
    const base = p.host.slice(2)
    return o.host === base || o.host.endsWith('.' + base)
  }
  // www.shop.example and shop.example are the same site for rules
  return p.host.replace(/^www\./, '') === o.host.replace(/^www\./, '')
}

function splitOrigin(s: string): { scheme?: string; host: string; port?: string } | null {
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/:?#]+|\[[^\]]+\])(?::(\d+))?(?:[/?#].*)?$/i.exec(s.trim())
  if (!m) return null
  // S2 (RU-3): "shop.com." (fully-qualified, trailing dot) is the same host as "shop.com": a rule must not be dodged by the dot
  const scheme = m[1]?.toLowerCase()
  // agent review P12 (17 Dec 2026): the scheme's default port is no port (a page origin never carries it): a rule saved as "shop.example:443" is shop.example's
  const port = (scheme === 'https' && m[3] === '443') || (scheme === 'http' && m[3] === '80') ? undefined : m[3]
  return { scheme, host: m[2].toLowerCase().replace(/\.+$/, ''), port }
}

/**
 * S2 (RU-3): a website rule's optional path prefix ("/checkout"). True when the URL's path starts with it (segment-aware: "/checkout"
 * covers "/checkout" and "/checkout/pay", not "/checkouts"), compared decoded and case-insensitively.
 */
export function pathHasPrefix(url: string | undefined, prefix: string): boolean {
  const u = parseUrl(url)
  if (!u) return false
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    /* raw */
  }
  const p = prefix.replace(/\/+$/, '').toLowerCase()
  const s = path.replace(/\/{2,}/g, '/').toLowerCase()
  if (!p || p === '/') return true
  return s === p || s.startsWith(`${p}/`)
}

/** S2 (RU-3): "https://*.shop.com" for a host (registrable domain + every subdomain); exact for IPs and single-label hosts. */
export function subdomainPattern(origin: string): string {
  const m = /^(https?):\/\/(?:\*\.)?([^/:?#]+|\[[^\]]+\])(?::(\d+))?$/i.exec(origin.trim())
  if (!m) return origin
  const host = m[2].toLowerCase().replace(/\.+$/, '')
  if (/^\[|^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || !host.includes('.')) return origin
  // never a public suffix ("*.co.uk", "*.github.io"): tldts (with private suffixes) must name a registrable domain
  const base = getDomain(host, { allowPrivateDomains: true })
  if (!base || !base.includes('.')) return origin
  return `${m[1].toLowerCase()}://*.${base}${m[3] ? `:${m[3]}` : ''}`
}
