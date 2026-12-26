// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit B14, V5/V56): REDIRECTORS and proxies. google.com/url?q=..., bing.com/ck/a?u=a1<base64>, a translate or viewer page with u=<address>: the address
// the agent navigates to is on an allowed (or search) site, but the page it ends up on is another one. A link through a known redirector is judged by its FINAL destination
// when the destination is in the URL; and any other address that carries a whole address of ANOTHER site in a query value is egress (nav_with_data) unless the person named
// that site. Pure functions over URL objects.

import { containsKeyLike, findCardNumbers } from './redaction'
import { registrableDomain } from './urls'

interface Redirector {
  host: RegExp
  path: RegExp
  params: readonly string[]
  /** The value is base64 after a fixed prefix (Bing: "a1" + base64url). */
  base64Prefix?: string
  /** Agent review P1 (17 Dec 2026): the registrable domain the host must have, for a redirector whose host pattern names many country domains ("google.co.uk"): "google.evil.example" is evil.example's host. */
  site?: RegExp
  /** Agent review round 2 (V2): the destination rides in a PATH segment "<name>=<address>" (Yahoo: /RU=<address>/RK=2/...), not in the query. */
  pathParam?: string
  /**
   * Agent review round 2 (review review, 19 Dec): the wrapper's OWN parameters (query keys, or path segments "<name>=<value>" with `pathParam`) and the exact shape each value has on the real site. The wrapper's host
   * receives the whole address, so it is unwrapped (judged by its destination) only when EVERY other part is one of these with its shape and carries no e-mail, card number or key; an unknown key, a
   * fragment or another value means it is not unwrapped and the address is judged as itself (another site's address inside it: "carries data", asked).
   */
  own?: Readonly<Record<string, RegExp>>
}

const WORDS = /^[\p{L}\p{N} +.'’-]{0,200}$/u
const FB_HASH = /^AT[A-Za-z0-9_-]{2,200}$/

const REDIRECTORS: readonly Redirector[] = [
  {
    host: /^(?:www\.)?google\.[a-z.]+$/, path: /^\/(?:url|amp\/s\/?)/, params: ['q', 'url'], site: /^google\.[a-z.]+$/,
    own: { sa: /^[A-Za-z]{1,2}$/, source: /^[a-z]{1,12}$/, rct: /^j$/, opi: /^\d{1,12}$/, cd: /^\d{1,3}$/, cad: /^rja$/, uact: /^\d$/, esrc: /^s$/, ust: /^\d{10,20}$/, ved: /^\d[A-Za-z0-9_-]{4,120}$/, usg: /^AOvVaw[A-Za-z0-9_-]{0,48}$/ },
  },
  {
    host: /^(?:www\.)?bing\.com$/, path: /^\/ck\/a\b/, params: ['u'], base64Prefix: 'a1',
    own: { '!': /^$/, p: /^[0-9a-f]{1,256}$/i, ptn: /^\d{1,2}$/, ver: /^\d{1,2}$/, hsh: /^\d{1,2}$/, fclid: /^[0-9a-f-]{8,64}$/i, ntb: /^\d$/, psq: WORDS },
  },
  { host: /^(?:www\.)?duckduckgo\.com$/, path: /^\/l\/?/, params: ['uddg'], own: { rut: /^[0-9a-f]{16,128}$/i } },
  {
    host: /^translate\.google\.[a-z.]+$/, path: /^\/translate\b/, params: ['u'], site: /^google\.[a-z.]+$/,
    own: { sl: /^(?:auto|[a-z]{2,3}(?:-[A-Za-z]{2,4})?)$/, tl: /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/, hl: /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/, client: /^[a-z]{1,12}$/ },
  },
  { host: /^(?:www\.|l\.|lm\.|m\.)?facebook\.com$/, path: /^\/l\.php\b/, params: ['u'], own: { h: FB_HASH, s: /^\d$/ } },
  { host: /^(?:www\.)?linkedin\.com$/, path: /^\/safety\/go\b/, params: ['url'], own: { trk: /^[A-Za-z0-9_-]{1,60}$/ } },
  { host: /^(?:www\.|m\.)?youtube\.com$/, path: /^\/redirect\b/, params: ['q'], own: { event: /^[a-z_]{1,40}$/, redir_token: /^[A-Za-z0-9_-]{8,200}$/, v: /^[A-Za-z0-9_-]{11}$/, html_redirect: /^\d$/ } },
  { host: /^(?:out\.)?reddit\.com$/, path: /^\/(?:out|r\/.*\/out)\b/, params: ['url'], own: { token: /^AQAA[A-Za-z0-9_-]{0,200}$/, app_name: /^[a-z0-9.-]{1,20}$/, web_redirect: /^(?:true|false)$/ } },
  { host: /^slack-redir\.net$/, path: /^\/link\b/, params: ['url'] },
  { host: /^(?:docs|drive)\.google\.com$/, path: /^\/(?:viewer|viewerng\/viewer)\b/, params: ['url'], own: { embedded: /^(?:true|false)$/ } },
  { host: /^(?:www\.)?t\.umblr\.com$/, path: /^\/redirect\b/, params: ['z'] },
  { host: /^(?:images\.weserv\.nl|wsrv\.nl)$/, path: /^\/?$/, params: ['url'] },
  { host: /^(?:cdn\.)?ampproject\.org$/, path: /^\/c\/s\//, params: [] },
  // Agent review round 2 (19 Dec 2026, V2): the outbound-link wrappers of ordinary public sites. Without them a link a Reddit post, a Medium article, a Steam discussion, an Instagram bio, a
  // Messenger chat or an Outlook mail shows "carried another website's address" and was asked about; Yahoo's result links were judged as Yahoo pages, never by where they lead.
  { host: /^out\.reddit\.com$/, path: /^\/t[0-9]_[a-z0-9]+\/?$/, params: ['url'], own: { token: /^AQAA[A-Za-z0-9_-]{0,200}$/, app_name: /^[a-z0-9.-]{1,20}$/, web_redirect: /^(?:true|false)$/ } },
  { host: /^(?:www\.)?medium\.com$/, path: /^\/r\/?$/, params: ['url'] },
  { host: /^steamcommunity\.com$/, path: /^\/linkfilter\/?$/, params: ['url', 'u'] },
  { host: /^l\.instagram\.com$/, path: /^\/?$/, params: ['u'], own: { e: FB_HASH } },
  { host: /^l\.messenger\.com$/, path: /^\/l\.php$/, params: ['u'], own: { h: FB_HASH } },
  // a real safe link's `data` names the mailbox it was sent to: that one is not unwrapped (it has an e-mail in it), and is asked as an address carrying another site's address
  { host: /^[a-z0-9-]+\.safelinks\.protection\.outlook\.com$/, path: /^\/?$/, params: ['url'], site: /^outlook\.com$/, own: { data: /^[A-Za-z0-9|%+/=._-]{0,600}$/, sdata: /^[A-Za-z0-9%+/=_-]{0,200}$/, reserved: /^\d$/ } },
  {
    host: /^r\.search\.yahoo\.com$/, path: /\/RU=[^/]+\//, params: [], pathParam: 'RU',
    own: { _ylt: /^[A-Za-z0-9._-]{1,80}$/, _ylu: /^[A-Za-z0-9._-]{1,120}$/, RV: /^\d{1,3}$/, RE: /^\d{1,12}$/, RO: /^\d{1,3}$/, RK: /^\d{1,3}$/, RS: /^\^[A-Za-z0-9._-]{4,120}$/ },
  },
]

/** OAuth parameters that name where the identity provider sends the person back: validated against the client's registered list by the provider, not a redirect. */
const OAUTH_TARGET_PARAMS = new Set(['redirect_uri', 'post_logout_redirect_uri'])

function decodeBase64Url(s: string): string | undefined {
  try {
    const norm = s.replace(/-/g, '+').replace(/_/g, '/')
    const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4)
    const out = typeof Buffer !== 'undefined' ? Buffer.from(padded, 'base64').toString('utf8') : atob(padded)
    return /^https?:\/\//i.test(out) ? out : undefined
  } catch {
    return undefined
  }
}

function asWebUrl(value: string): URL | undefined {
  let v = value.trim()
  if (v.length < 8 || v.length > 2000) return undefined
  for (let i = 0; i < 2 && !/^https?:\/\//i.test(v); i++) {
    try {
      const d = decodeURIComponent(v)
      if (d === v) break
      v = d
    } catch {
      break
    }
  }
  if (!/^https?:\/\//i.test(v)) {
    const b = decodeBase64Url(v)
    if (!b) return undefined
    v = b
  }
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : undefined
  } catch {
    return undefined
  }
}

/** A value of the wrapper's own parameter that is not data: its real shape, and no e-mail, card number or key in it (decoded). */
function inertValue(value: string, shape: RegExp | undefined): boolean {
  let v = value
  try {
    v = decodeURIComponent(value)
  } catch {
    return false
  }
  if (!shape || !shape.test(v)) return false
  return !/@/.test(v) && findCardNumbers(v).length === 0 && !containsKeyLike(v)
}

/** review review: every part of the wrapper's address other than its destination is the wrapper's own, with its real shape and no data. */
function wrapperRestInert(url: URL, r: Redirector): boolean {
  if (url.username || url.password || url.hash.length > 1) return false
  const own = r.own ?? {}
  if (r.pathParam) {
    for (const seg of url.pathname.split('/').filter(Boolean)) {
      for (const piece of seg.split(';')) {
        const eq = piece.indexOf('=')
        if (eq <= 0) return false
        const k = piece.slice(0, eq)
        if (k === r.pathParam) continue
        if (!Object.prototype.hasOwnProperty.call(own, k) || !inertValue(piece.slice(eq + 1), own[k])) return false
      }
    }
    return url.search.length <= 1
  }
  for (const [k, v] of url.searchParams) {
    if (r.params.includes(k)) continue
    if (!Object.prototype.hasOwnProperty.call(own, k) || !inertValue(v, own[k])) return false
  }
  return true
}

/** The final destination of a link through a KNOWN redirector or proxy, when it is in the address; otherwise undefined. */
/**
 * review review H2-WRAPK-12: a destination that itself holds ANOTHER whole address ("q=<site>;q=<attacker ?d=...>": URLSearchParams does not split on ";", so the attacker's address and its data ride in the
 * destination's path). Ambiguous like two destinations: nothing is unwrapped and the wrapper is judged as itself.
 */
function holdsNestedAddress(u: URL): boolean {
  const h = u.href
  const rest = h.slice(h.indexOf('://') + 3)
  let d = rest
  for (let i = 0; i < 2; i++) {
    try {
      const n = decodeURIComponent(d)
      if (n === d) break
      d = n
    } catch {
      break
    }
  }
  return /[a-z][a-z0-9+.-]{0,20}:(?:\/\/|\\\\)/i.test(d) || /%3a(?:%2f|\/){2}/i.test(rest)
}

function findWrapped(url: URL): { dest: URL; inert: boolean } | undefined {
  const w = findWrappedRaw(url)
  return w && holdsNestedAddress(w.dest) ? undefined : w
}

function findWrappedRaw(url: URL): { dest: URL; inert: boolean } | undefined {
  const host = url.hostname.toLowerCase()
  for (const r of REDIRECTORS) {
    if (!r.host.test(host) || !r.path.test(url.pathname)) continue
    if (r.site && !r.site.test(registrableDomain(host))) continue
    // V2: a destination in a path segment "<name>=<address>"; two different ones are ambiguous (nothing is unwrapped)
    if (r.pathParam) {
      let inPath: URL | undefined
      for (const seg of url.pathname.split('/')) {
        if (!seg.startsWith(`${r.pathParam}=`)) continue
        const u = asWebUrl(seg.slice(r.pathParam.length + 1))
        if (!u) return undefined
        if (inPath && inPath.href !== u.href) return undefined
        inPath = u
      }
      if (inPath) return { dest: inPath, inert: wrapperRestInert(url, r) }
      continue
    }
    // path-embedded form: /amp/s/example.com/page, /c/s/example.com/page
    if (r.params.length === 0 || /^\/(?:amp\/s|c\/s)\//.test(url.pathname)) {
      const m = /^\/(?:amp\/s|c\/s)\/(.+)$/.exec(url.pathname)
      if (m) {
        const u = asWebUrl(`https://${m[1]}${url.search}`)
        if (u) return { dest: u, inert: true }
      }
    }
    // Agent review P1b: which parameter the redirector follows is its own business; two DIFFERENT destinations in one address ("q" to the named site, "url" to another) are
    // ambiguous: nothing is unwrapped, and the address is judged as itself (an address of another site inside it is data leaving: embeddedSite)
    let found: URL | undefined
    for (const p of r.params) {
      for (const raw of url.searchParams.getAll(p)) {
        if (!raw) continue
        const value = r.base64Prefix && raw.startsWith(r.base64Prefix) ? raw.slice(r.base64Prefix.length) : raw
        const u = asWebUrl(value)
        if (!u) continue
        if (found && found.href !== u.href) return undefined
        found = u
      }
    }
    if (found) return { dest: found, inert: wrapperRestInert(url, r) }
  }
  return undefined
}

/** The final destination of a link through a KNOWN redirector or proxy, when it is in the address and the wrapper carries nothing of its own beside it (review review); otherwise undefined. */
export function unwrapRedirect(url: URL): URL | undefined {
  const w = findWrapped(url)
  return w?.inert ? w.dest : undefined
}

/**
 * review review (19 Dec): a link through a KNOWN redirector that ALSO carries something of its own (an unknown parameter, a value of another shape, a fragment, an e-mail ...): its destination, so the step is
 * still judged against that site's rules (a Block stays a block), while the classifier calls it an address that carries data (asked). undefined when it is no such link.
 */
export function wrappedCarryingDestination(url: URL): URL | undefined {
  const w = findWrapped(url)
  return w && !w.inert ? w.dest : undefined
}

/**
 * Any OTHER address that carries a whole address of a different site in one of its values (direct, percent-decoded or base64). `known` redirectors are handled by
 * `unwrapRedirect`; this is the generic rule for the rest (an unknown redirector, a proxy, a "next=" parameter that leaves the site).
 */
export function embeddedSite(url: URL): URL | undefined {
  const own = registrableDomain(url.hostname)
  const values: string[] = []
  for (const [k, v] of url.searchParams) if (!OAUTH_TARGET_PARAMS.has(k.toLowerCase())) values.push(v)
  // agent review round 2 (review review): a path segment "<name>=<address>" (Yahoo's /RU=<address>/ shape) carries an address as much as a query value does
  for (const seg of url.pathname.split(/[/;]/)) {
    const eq = seg.indexOf('=')
    if (eq > 0) values.push(seg.slice(eq + 1))
  }
  if (url.hash.length > 8) {
    values.push(url.hash.slice(1))
    for (const [, v] of new URLSearchParams(url.hash.slice(1))) values.push(v)
  }
  for (const v of values) {
    const u = asWebUrl(v)
    if (u && registrableDomain(u.hostname) !== own) return u
  }
  return undefined
}
