// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC2: the CREDENTIAL-LESS TWIN of an address the agent already read. When a phrase read on a page is about to count as data that leaves (the page is only "unproven", see labels.ts), the
// engine fetches the SAME address once as an anonymous visitor and asks one question: is the phrase in that anonymous response? If yes the phrase is public (it is what anyone sees) and its
// reuse on another site is not a leak. Anything else (not fetched, blocked, an error, a different page, a page that needs scripts to show the phrase) keeps the text private.
//
// Hard rules (each one tested in test/redteam/sec2-labels.test.ts):
//   - GET only; no cookie, no credential, no referrer, no storage (the transport is asked for `credentials: 'omit'`, an empty cookie jar of its own and `referrerPolicy: 'no-referrer'`);
//   - ONLY an address the agent itself read and ONLY on its own registrable domain (never a host the run could not otherwise reach); a redirect is followed only inside that same registrable
//     domain, at most 2 hops, each hop checked again; a redirect to another site = no twin;
//   - never for a sensitive-category site, an address that carries a token / userinfo, an IP number, localhost or a private-looking name;
//   - status 200 only, text-like content only, 1.5 MB and 6 s at most, 12 distinct addresses per run, cached per address for the run;
//   - the body is turned into plain text for the ledger only: it is NEVER shown to the model, never stored, never put in an event;
//   - every attempt is listed in the audit trail through `onAudit` (address without its query, outcome, size) and the caller writes ONE audit row per attempt.

import { addressIsPrivate } from './egress'
import { sensitiveCategoryOfUrl } from './sensitive-sites'
import { addressCarriesToken, sameRegistrable, twinAllowedFor } from './labels'
import { registrableDomain } from './urls'
/** RES26: the mark around a tag's attribute words in the twin text. Defined here (twin-compare.ts imports it) so the decision server's bundle, which holds this file, does not also load the device-only comparison module. */
export const TWIN_ATTR_MARK = '\u001F'

// RES16 (measured 14 Dec 2026): the English encyclopedia's "Cat" article is 1,569,809 bytes of HTML: at 1.5 MB every long public article reached the cap, was cut and got no proof. A size bound only (time / memory), not a proof rule.
export const TWIN_MAX_BYTES = 4_000_000
// EFF-U10 (RULED 14 Dec 2026 by the team; real run: the failed twin of one shop page cost about 15 s of an 18.6 s tab open): the WHOLE twin fetch (name lookup, every hop, the body) ends at 3 s. A twin that has not answered by then is no twin:
// the page stays unproven (never public). Fail closed, only faster.
export const TWIN_TIMEOUT_MS = 3_000
export const TWIN_MAX_PER_RUN = 12
const MAX_HOPS = 2

/**
 * TWIN2 (RULED 14 Dec 2026 by the team, the smaller sound step): may the cookie-less twin of this address be started when the navigation to it STARTS (in parallel with the page load)? The same gates the fetch
 * applies to itself (an address that may be asked without cookies, no sensitive-category site, no token in the address), asked early so that a site that would be refused costs no slot and no row. Pure.
 */
export function twinWorthStarting(url: string, published = false): boolean {
  return twinAllowedFor(url, { published }) && !sensitiveCategoryOfUrl(url) && (published || !addressCarriesToken(url)) // V3: a published address (shown by a public read) is no capability secret
}

export interface TwinRequest {
  url: string
  method: 'GET'
  /** no Cookie, no Authorization, no Referer: only what an anonymous visitor sends */
  headers: Record<string, string>
  credentials: 'omit'
  redirect: 'manual'
  referrerPolicy: 'no-referrer'
  maxBytes: number
  signal: AbortSignal
}

export interface TwinResponse {
  status: number
  /** Location header of a 3xx */
  location?: string
  contentType?: string
  /** the body as text, cut at maxBytes by the transport */
  text?: string
  /** R101 ENGINE3 (reviewer S5c): the transport's own answer, yes / no: the response came from a private / loopback / link-local address (a rebinding name). true = the twin failed. */
  remotePrivate?: boolean
}

/** One anonymous HTTP step (production: Electron's network stack in a private in-memory session, desktop/agent/twin-fetch.cjs). Never follows redirects. */
export type TwinTransport = (req: TwinRequest) => Promise<TwinResponse | undefined>

export interface TwinAudit {
  /** the address with its query and fragment removed */
  address: string
  ok: boolean
  status?: number
  /** RES12: the body's size in UTF-8 bytes (the transport cuts at maxBytes: a body this size may have been cut) */
  bytes?: number
  /** RES12: the body was a document (HTML / XML), not plain text or JSON */
  doc?: boolean
  /** EFF-U8: the answer came after a redirect (the final address is not the one asked for) */
  moved?: boolean
  /** a code: ok, refused:<why>, status, redirect_off_site, not_text, error, cap */
  why: string
}

export interface TwinFetcher {
  /**
   * The plain text of the anonymous version of `url`, or undefined. `owner` = the origin of the buffer the phrase was read in: the address must be on its registrable domain.
   * Cached per run + address (a failure is cached too: one try per address).
   */
  fetchText(runId: string, url: string, owner: string, o?: { published?: boolean }): Promise<string | undefined>
  forget(runId: string): void
}

/** RES12: the address an audit row names for `url` (the same key the fetcher writes) */
export function twinAuditAddress(url: string): string {
  return bare(url)
}

function bare(url: string): string {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}`.slice(0, 200)
  } catch {
    return 'invalid'
  }
}

function attrRun(words: string, marked = false): string {
  return marked && /\S/u.test(words) ? `${TWIN_ATTR_MARK}${words}${TWIN_ATTR_MARK}` : words
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', euro: '€', pound: '£', copy: '(c)' }

/** HTML to the text a person would read: scripts, styles and templates dropped, tags dropped, the common entities decoded. Pure. */
export function htmlToText(html: string, opts: { marked?: boolean } = {}): string {
  // FIX3A: the document's <title> is text of the page the model reads (the tool's framing line carries it)
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1] ?? ''
  const src = `${title} ${html}`
  return (opts.marked ? src.replace(/\u001F/g, ' ') : src)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    // LABELTWIN: the words a visitor's browser names an element by (alt text, aria-label, title) are text of the document too (the page snapshot carries them)
    .replace(/<[^>]*>/g, (tag) => ` ${attrRun([...tag.matchAll(/\b(?:alt|aria-label|title|href|src|value|placeholder|label|action)=(?:"([^"]*)"|'([^']*)')/gi)].map((x) => x[1] ?? x[2] ?? '').join(' '), opts.marked)} `)
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return Number.isFinite(n) && n > 0 && n < 0x110000 && !(opts.marked && n === 0x1f) ? String.fromCodePoint(n) : ' '
      }
      return NAMED[e.toLowerCase()] ?? ' '
    })
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * GUARD FIX22b item B (RULED 11 Dec 2026): the same document cut the way the `read` tool's markdown writes it (tools/observe.ts, cdp/content-markdown.ts): a link is its text and THEN the address the browser resolves
 * (`a.href`: absolute, percent-encoded), so a page's "[Rhône](https://host/wiki/Rh%C3%B4ne)" is covered by the twin's own `<a href="/wiki/Rhône">Rhône</a>`, in the same word order. Only what the twin's own document
 * carries: its text, its attribute words and the addresses of its own links resolved against its own address; nothing from the page that was read. Pure.
 */
export function htmlToReadText(html: string, baseUrl: string, opts: { marked?: boolean } = {}): string {
  if (opts.marked) html = html.replace(/\u001F/g, ' ')
  let base = baseUrl
  try {
    const b = /<base\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)')/i.exec(html)
    if (b) base = new URL((b[1] ?? b[2] ?? '').trim(), baseUrl).href
  } catch {
    /* keep the document address */
  }
  const resolve = (raw: string): string => {
    const v = raw.replace(/&amp;/gi, '&').trim()
    if (!v || /^javascript:/i.test(v)) return ''
    try {
      return new URL(v, base).href
    } catch {
      return ''
    }
  }
  const attrs = (tag: string): string =>
    [...tag.matchAll(/\b(alt|aria-label|title|href|src|value|placeholder|label|action)=(?:"([^"]*)"|'([^']*)')/gi)]
      .map((x) => {
        const v = x[2] ?? x[3] ?? ''
        const key = (x[1] ?? '').toLowerCase()
        return key === 'href' || key === 'src' || key === 'action' ? `${v} ${resolve(v)}` : v
      })
      .join(' ')
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  // a link: its text (the words inside, tags cut to their attribute words), then its resolved address
  const linked = cleaned.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_m, open: string, inner: string) => {
    const href = /\bhref=(?:"([^"]*)"|'([^']*)')/i.exec(open)
    const target = href ? resolve(href[1] ?? href[2] ?? '') : ''
    return ` ${inner.replace(/<[^>]*>/g, (t) => ` ${attrRun(attrs(t), opts.marked)} `)} ${attrRun(target, opts.marked)} `
  })
  return linked
    .replace(/<[^>]*>/g, (tag) => ` ${attrRun(attrs(tag), opts.marked)} `)
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return Number.isFinite(n) && n > 0 && n < 0x110000 && !(opts.marked && n === 0x1f) ? String.fromCodePoint(n) : ' '
      }
      return NAMED[e.toLowerCase()] ?? ' '
    })
    .replace(/\s+/g, ' ')
    .trim()
}

const MIN_REFLECTED = 3
/**
 * TWIN2: removes from the twin's plain text every value that the ADDRESS itself carries (each query value, each path segment, the whole query), as whole words, case-insensitively. A page that echoes `?q=<private text>`
 * would otherwise "contain" that text in its anonymous version and make it look public. What the address carries is the agent's / the person's own choice, never evidence that a page said it. Pure.
 */
export function stripReflected(text: string, address: string): string {
  let u: URL
  try {
    u = new URL(address)
  } catch {
    return text
  }
  const values = new Set<string>()
  const add = (v: string): void => {
    let d = v
    try {
      d = decodeURIComponent(v.replace(/\+/g, ' '))
    } catch {
      /* keep raw */
    }
    d = d.trim()
    if (d.length >= MIN_REFLECTED && d.length <= 300) values.add(d)
  }
  for (const [, v] of u.searchParams) add(v)
  if (u.search.length > 1) add(u.search.slice(1))
  // a path segment only when it is a TEXT carried in the address (an encoded space: "/search/Jane%20Doe"): the slugs of an ordinary address ("/science/Nile-River") are words the page shows anyway
  for (const seg of u.pathname.split('/')) if (/%20|\+/.test(seg)) add(seg)
  let out = text
  for (const v of [...values].sort((a, b) => b.length - a.length)) {
    try {
      // RES26: a space of the value also matches a twin attribute mark (TWIN_ATTR_MARK) between its words, so a marked twin text loses exactly what the unmarked one would
      out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/gu, '[\\s\\u001F]+')}(?![\\p{L}\\p{N}])`, 'giu'), ' ')
    } catch {
      /* an unusable value: nothing to cut */
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

export interface TwinOptions {
  transport: TwinTransport
  onAudit?: (runId: string, a: TwinAudit) => void
  timeoutMs?: number
  maxBytes?: number
  maxPerRun?: number
  /**
   * R101 ENGINE3 (reviewer S5c, DNS rebinding): the browser's resolver. Before every hop the host is resolved and the twin is refused when any answer is a private address (the same ranges as the
   * private-network rule). A resolver that fails or answers nothing = the address cannot be established = no twin. Absent, or `null` (the host has no resolver), = no pre-check (the transport's own `remotePrivate` answer still fails a private response).
   */
  resolveHost?: (host: string) => Promise<string[] | undefined | null>
}

export function createTwinFetcher(opts: TwinOptions): TwinFetcher {
  const cache = new Map<string, Map<string, Promise<string | undefined>>>()
  const counts = new Map<string, number>()
  const audit = (runId: string, a: TwinAudit): void => {
    try {
      if (siteFails(a)) {
        const s = siteOf(a.address)
        if (s) failedSites.set(runId, (failedSites.get(runId) ?? new Set<string>()).add(s))
      }
      opts.onAudit?.(runId, a)
    } catch {
      /* audit never breaks a decision */
    }
  }

  // EFF-U10: a site whose twin failed in a way that will fail again (an off-site redirect, a refusing status, a transport error or the 3 s cap) is not asked again in this run: the next page of the site stays unproven
  // without paying the wait again (the safe side: unproven, never public). A failure about ONE address (404, 410, not text, an address that may not be fetched) is not held against the site.
  const failedSites = new Map<string, Set<string>>()
  const siteOf = (url: string): string => {
    try {
      return registrableDomain(new URL(url).hostname)
    } catch {
      return ''
    }
  }
  const siteFails = (a: TwinAudit): boolean => !a.ok && (a.why === 'redirect_off_site' || a.why === 'error' || (a.why === 'status' && (a.status === 401 || a.status === 403 || a.status === 407 || a.status === 429 || (a.status ?? 0) >= 500)))

  async function once(runId: string, start: string, owner: string, published: boolean): Promise<string | undefined> {
    const address = bare(start)
    const refuse = (why: string): undefined => (audit(runId, { address, ok: false, why: `refused:${why}` }), undefined)
    // Agent review round 2 (V3): an address a public read of this run showed (the core's fact) is published: its ids are no capability secret. Only the START address; every redirect hop is judged as before.
    if (!twinAllowedFor(start, { published })) return refuse('address')
    if (!sameRegistrable(start, owner)) return refuse('other_site')
    if (sensitiveCategoryOfUrl(start) || (!published && addressCarriesToken(start))) return refuse('private_source')
    const control = new AbortController()
    const timer = setTimeout(() => control.abort(), opts.timeoutMs ?? TWIN_TIMEOUT_MS)
    // EFF-U10: the deadline covers the name lookup too (it ignored the abort signal before): every wait below races it
    const late = new Promise<'late'>((resolve) => control.signal.addEventListener('abort', () => resolve('late'), { once: true }))
    try {
      let current = start
      for (let hop = 0; hop <= MAX_HOPS; hop++) {
        if (!twinAllowedFor(current, { published: published && current === start }) || !sameRegistrable(current, owner)) {
          audit(runId, { address, ok: false, why: 'redirect_off_site' })
          return undefined
        }
        if (opts.resolveHost) {
          let addrs: string[] | undefined | null
          try {
            const r = await Promise.race([opts.resolveHost(new URL(current).hostname), late])
            if (r === 'late') {
              audit(runId, { address, ok: false, why: 'error' })
              return undefined
            }
            addrs = r
          } catch {
            addrs = undefined
          }
          // null = the host has no resolver at all (a test host): only the transport's own answer applies
          if (addrs !== null && (!addrs || addrs.length === 0 || addrs.some((a) => addressIsPrivate(a)))) {
            audit(runId, { address, ok: false, why: 'refused:private_network' })
            return undefined
          }
        }
        const sent = opts.transport({
          url: current,
          method: 'GET',
          headers: { accept: 'text/html,text/plain;q=0.9,application/xhtml+xml;q=0.8', 'accept-language': 'en' },
          credentials: 'omit',
          redirect: 'manual',
          referrerPolicy: 'no-referrer',
          maxBytes: opts.maxBytes ?? TWIN_MAX_BYTES,
          signal: control.signal,
        })
        const res = await Promise.race([sent, late])
        if (res === 'late') {
          audit(runId, { address, ok: false, why: 'error' })
          return undefined
        }
        if (!res || res.remotePrivate === true) {
          audit(runId, { address, ok: false, why: res ? 'refused:private_network' : 'error' })
          return undefined
        }
        if (res.status >= 300 && res.status < 400 && res.location) {
          try {
            current = new URL(res.location, current).href
          } catch {
            audit(runId, { address, ok: false, status: res.status, why: 'error' })
            return undefined
          }
          continue
        }
        if (res.status !== 200) {
          audit(runId, { address, ok: false, status: res.status, why: 'status' })
          return undefined
        }
        if (res.contentType && !/^(?:text\/|application\/(?:xhtml\+xml|xml|json))/i.test(res.contentType.trim())) {
          audit(runId, { address, ok: false, status: 200, why: 'not_text' })
          return undefined
        }
        const body = res.text ?? ''
        // TWIN2: a page that ECHOES a value of its own address ("?q=<text>", "/search/<text>") proves nothing about that value: every such value is cut out of the twin's text
        // GUARD FIX22b item B: for a document, the plain text AND the same document in the order the `read` tool's markdown writes it (links: text, then the resolved address): both are the twin's own words
        const isDoc = /html|xml/i.test(res.contentType ?? '') || /^\s*</.test(body)
        const plain = isDoc ? htmlToText(body, { marked: true }) : body.replace(/\s+/g, ' ').trim()
        const readForm = isDoc ? htmlToReadText(body, current, { marked: true }) : plain
        const text = stripReflected(readForm === plain ? plain : `${plain} ${readForm}`, start) // the second form only when it differs (a document with links)
        audit(runId, { address, ok: true, status: 200, bytes: new TextEncoder().encode(body).length, doc: isDoc, why: 'ok', ...(hop > 0 ? { moved: true } : {}) })
        return text
      }
      audit(runId, { address, ok: false, why: 'redirect_off_site' })
      return undefined
    } catch {
      audit(runId, { address, ok: false, why: 'error' })
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    fetchText(runId, url, owner, o = {}) {
      let perRun = cache.get(runId)
      if (!perRun) cache.set(runId, (perRun = new Map()))
      const published = o.published === true
      const key = bare(url) + (() => { try { return new URL(url).search } catch { return '' } })() + (published ? '\u0000published' : '') // V3: a refusal of the unpublished address is not the answer for the published one
      const had = perRun.get(key)
      if (had) return had
      const n = counts.get(runId) ?? 0
      if (n >= (opts.maxPerRun ?? TWIN_MAX_PER_RUN)) {
        audit(runId, { address: bare(url), ok: false, why: 'cap' })
        return Promise.resolve(undefined)
      }
      counts.set(runId, n + 1)
      const site = siteOf(url)
      if (site && failedSites.get(runId)?.has(site)) return Promise.resolve(undefined) // EFF-U10: the twin of this site failed before in this run (no new wait, no new row)
      const p = once(runId, url, owner, published)
      perRun.set(key, p)
      return p
    },
    forget(runId) {
      cache.delete(runId)
      counts.delete(runId)
      failedSites.delete(runId)
    },
  }
}
