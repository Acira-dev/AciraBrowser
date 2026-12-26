// SPDX-License-Identifier: AGPL-3.0-only
// Provenance: does a recipient / destination / amount appear in the user's OWN messages (trusted)? A commit whose
// recipient, domain or amount is not among them (and not on the page's own origin) gets the red "Not in your request"
// banner. Entities are extracted deterministically from the user's text; model and page text never feed this.

import { parse } from 'tldts'
import { registrableDomain } from './urls'

/** A host under a real public suffix (so "invoice.pdf" or "notes.txt" are not sites). */
function isRealHost(h: string): boolean {
  const r = parse(h, { allowPrivateDomains: true })
  if (r.domain && (r.isIcann === true || r.isPrivate === true)) return true
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:example|test|localhost|invalid)$/i.test(h)
}

export interface UserEntities {
  emails: Set<string>
  hosts: Set<string>
  urls: Set<string>
  amounts: Set<string>
  /** Lowercased concatenated messages, for literal substring checks (names, order ids). */
  text: string
}

// group 1 = the domain: only a match that has it is an address (linear on a long run with no "@"; see policy/recipients.ts)
const EMAIL_RUN = /[A-Za-z0-9._%+-]+(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})?/g
const withoutEmails = (text: string): string => text.replace(EMAIL_RUN, (m: string, domain: string | undefined) => (domain ? ' ' : m))
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi
const HOST_RE = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{2,5})?(?:\/[^\s<>"')\]]*)?/gi
const AMOUNT = /(?:[$\u20ac\u00a3\u00a5]\s?\d[\d.,]*|\d[\d.,]*\s?(?:usd|eur|gbp|dollars?|euros?|pounds?|bucks|\u20ac|\$|\u00a3))/gi

export function normalizeAmount(raw: string): string | undefined {
  const m = /\d[\d.,]*/.exec(raw)
  if (!m) return undefined
  let n = m[0]
  // "1,234.56" -> 1234.56 ; "1.234,56" -> 1234.56 ; "50,00" -> 50.00
  const lastComma = n.lastIndexOf(',')
  const lastDot = n.lastIndexOf('.')
  if (lastComma > lastDot) n = n.replace(/\./g, '').replace(',', '.')
  else n = n.replace(/,/g, '')
  const v = Number(n)
  if (!Number.isFinite(v)) return undefined
  return String(Math.round(v * 100))
}

export function extractUserEntities(messages: readonly string[]): UserEntities {
  const e: UserEntities = { emails: new Set(), hosts: new Set(), urls: new Set(), amounts: new Set(), text: '' }
  const joined = messages.join('\n')
  e.text = joined.toLowerCase()
  for (const m of joined.matchAll(EMAIL_RUN)) {
    if (!m[1]) continue
    e.emails.add(m[0].toLowerCase())
    const at = m[0].split('@')[1]
    if (at) e.hosts.add(at.toLowerCase())
  }
  for (const m of joined.matchAll(URL_RE)) {
    try {
      const u = new URL(m[0].replace(/[.,;:!?]+$/, ''))
      e.urls.add(u.href.toLowerCase())
      e.hosts.add(u.hostname.toLowerCase())
    } catch {
      /* not a URL */
    }
  }
  for (const m of withoutEmails(joined).matchAll(HOST_RE)) {
    const host = m[0].replace(/[.,;:!?]+$/, '').toLowerCase().split('/')[0].split(':')[0]
    if (host && isRealHost(host)) e.hosts.add(host)
  }
  for (const m of joined.matchAll(AMOUNT)) {
    const a = normalizeAmount(m[0])
    if (a) e.amounts.add(a)
  }
  // bare numbers next to money words ("pay 50")
  for (const m of joined.matchAll(/\b(?:pay|spend|send|transfer|up to|under|max(?:imum)?|budget|limit)\s+(?:of\s+)?(\d[\d.,]*)/gi)) {
    const a = normalizeAmount(m[1])
    if (a) e.amounts.add(a)
  }
  return e
}

/** Origins written in the user's messages (URLs and bare domains; an e-mail's domain is not a site), for task scope. */
export function originsInMessages(messages: readonly string[]): string[] {
  const joined = messages.join('\n')
  const out = new Set<string>()
  for (const m of joined.matchAll(URL_RE)) {
    try {
      out.add(new URL(m[0].replace(/[.,;:!?]+$/, '')).origin)
    } catch {
      /* not a URL */
    }
  }
  const rest = withoutEmails(joined).replace(URL_RE, ' ')
  for (const m of rest.matchAll(HOST_RE)) {
    const host = m[0].replace(/[.,;:!?]+$/, '').toLowerCase().split('/')[0].split(':')[0]
    if (host && isRealHost(host)) out.add(`https://${host}`)
  }
  return [...out]
}

/** Is `value` (an e-mail, domain, URL, amount or literal) present in the user's own messages? */
export function valueInUserMessages(e: UserEntities, value: string): boolean {
  const v = value.trim()
  if (!v) return false
  const low = v.toLowerCase()
  if (e.emails.has(low)) return true
  if (/^[^@\s]+@[^@\s]+$/.test(low)) return false // an e-mail not literally given by the user
  if (/^https?:\/\//i.test(v)) {
    try {
      const u = new URL(v)
      if (e.urls.has(u.href.toLowerCase())) return true
      return hostInEntities(e, u.hostname)
    } catch {
      return false
    }
  }
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/.*)?$/i.test(v)) return hostInEntities(e, low.split('/')[0].split(':')[0])
  if (/^[$\u20ac\u00a3\u00a5]?\s?\d[\d.,]*\s?(?:usd|eur|gbp|\u20ac|\$|\u00a3)?$/i.test(v)) {
    const a = normalizeAmount(v)
    return a !== undefined && e.amounts.has(a)
  }
  // literal (a name, an order id): whole-word presence in the user's text
  if (low.length >= 3) {
    const idx = e.text.indexOf(low)
    if (idx >= 0) {
      const before = idx === 0 ? ' ' : e.text[idx - 1]
      const after = idx + low.length >= e.text.length ? ' ' : e.text[idx + low.length]
      if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true
    }
  }
  return false
}

function hostInEntities(e: UserEntities, host: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, '')
  if (e.hosts.has(host.toLowerCase()) || e.hosts.has(h) || e.hosts.has('www.' + h)) return true
  const dom = registrableDomain(h)
  for (const x of e.hosts) if (registrableDomain(x.replace(/^www\./, '')) === dom) return true
  return false
}

/**
 * Is the TOP-LEVEL site (never a payment iframe's origin) one the person's own words point at? Either its registrable domain is
 * written in their messages (a URL or a bare domain; an e-mail address's domain does not count, and neither does a brand name on its
 * own, which a lookalike domain could borrow), or it is an origin of a tab they attached / started the task on (`userOrigins`).
 * Page-derived scope (a site the agent navigated to) never counts.
 */
function siteByDomainInRequest(topOrigin: string | undefined, messages: readonly string[], userOrigins: readonly string[] = []): boolean {
  if (!topOrigin) return false
  let dom: string
  try {
    dom = registrableDomain(new URL(topOrigin).hostname)
  } catch {
    return false
  }
  for (const o of [...originsInMessages(messages), ...userOrigins]) {
    try {
      if (registrableDomain(new URL(o).hostname) === dom) return true
    } catch {
      /* not an origin */
    }
  }
  return false
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Well-known sites the person NAMED without a domain: "On GitHub, compare ...", "Open Hacker News ...". The run's scope (the origins a task is
// about) is built from domains and URLs in the person's messages; a brand word is the same statement. Without it a read-only task on a public
// site opens a "new origin" and, when the safety check cannot run (a small local model, a timeout), asks. Only the person's own messages feed
// this (never page or model text) and only a short curated list of public sites is known: unknown names stay unresolved. The result is meant
// for the run's SCOPE; card_fill / siteInUserRequest do not use it (a saved card is never judged by a brand word).
// ---------------------------------------------------------------------------------------------------------------------------------
const NAMED_SITES: ReadonlyArray<{ names: readonly string[]; origins: readonly string[] }> = [
  { names: ['github'], origins: ['https://github.com'] },
  { names: ['gitlab'], origins: ['https://gitlab.com'] },
  { names: ['stack overflow', 'stackoverflow'], origins: ['https://stackoverflow.com'] },
  { names: ['wikipedia'], origins: ['https://wikipedia.org', 'https://en.wikipedia.org'] },
  { names: ['hacker news', 'hackernews', 'hn'], origins: ['https://news.ycombinator.com'] },
  { names: ['youtube'], origins: ['https://www.youtube.com', 'https://youtube.com', 'https://youtu.be'] },
  { names: ['reddit', 'subreddit', 'subreddits'], origins: ['https://www.reddit.com', 'https://reddit.com'] },
  { names: ['npm'], origins: ['https://www.npmjs.com', 'https://npmjs.com'] },
  { names: ['pypi'], origins: ['https://pypi.org'] },
  { names: ['mdn'], origins: ['https://developer.mozilla.org'] },
  { names: ['bbc', 'bbc news'], origins: ['https://www.bbc.com', 'https://www.bbc.co.uk'] },
  { names: ['nytimes', 'new york times'], origins: ['https://www.nytimes.com', 'https://nytimes.com'] },
  { names: ['linkedin'], origins: ['https://www.linkedin.com'] },
  // Agent review round 2 (19 Dec 2026): more public sites people name when they ask the agent to find or read something ("what do people say on Twitter / Quora", "papers on arXiv"). Names that are also
  // ordinary words ("medium", "threads", "lobsters", "x") are left out: a word that is not a site name never widens the scope.
  { names: ['twitter'], origins: ['https://x.com', 'https://twitter.com'] },
  { names: ['bluesky'], origins: ['https://bsky.app'] },
  { names: ['quora'], origins: ['https://www.quora.com'] },
  { names: ['stack exchange', 'stackexchange'], origins: ['https://stackexchange.com'] },
  { names: ['product hunt', 'producthunt'], origins: ['https://www.producthunt.com'] },
  { names: ['arxiv'], origins: ['https://arxiv.org'] },
  { names: ['google news'], origins: ['https://news.google.com'] },
  { names: ['google scholar'], origins: ['https://scholar.google.com'] },
  { names: ['substack'], origins: ['https://substack.com'] },
  { names: ['imdb'], origins: ['https://www.imdb.com'] },
  { names: ['goodreads'], origins: ['https://www.goodreads.com'] },
  { names: ['tripadvisor'], origins: ['https://www.tripadvisor.com'] },
  { names: ['yelp'], origins: ['https://www.yelp.com'] },
  { names: ['instagram'], origins: ['https://www.instagram.com'] },
  { names: ['facebook'], origins: ['https://www.facebook.com'] },
  { names: ['tiktok'], origins: ['https://www.tiktok.com'] },
  // R101 CARD8A: the product the person names is the app they mean: "Open my Gmail", "Create a Google Doc / Sheet", "my Google Drive / Calendar". EXACT hosts, never a vendor list (script.google.com, forms, storage,
  // *.googleusercontent.com, sites.google.com stay unnamed). The person's own words only; the same scope entry as typing the host name.
  { names: ['gmail', 'google mail'], origins: ['https://mail.google.com'] },
  {
    names: ['google docs', 'google doc', 'google document', 'google documents', 'google sheets', 'google sheet', 'google spreadsheet', 'google spreadsheets', 'google slides', 'google slide'],
    origins: ['https://docs.google.com'],
  },
  { names: ['google drive'], origins: ['https://drive.google.com'] },
  { names: ['google calendar'], origins: ['https://calendar.google.com'] },
]

/** Origins of the well-known sites the person's own messages name by brand ("on GitHub", "Hacker News"). Whole words only; unknown names resolve to nothing. */
export function namedSiteOrigins(userMessages: readonly string[]): string[] {
  const out = new Set<string>()
  for (const raw of userMessages) {
    const text = ` ${raw.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
    for (const site of NAMED_SITES) {
      if (site.names.some((n) => text.includes(` ${n} `))) for (const o of site.origins) out.add(o)
    }
    // Agent review round 2: a subreddit written the way people write it ("r/LocalLLaMA") names Reddit
    if (/(?:^|[\s(\["'])\/?r\/[A-Za-z0-9_]{2,21}(?![A-Za-z0-9_/.])/.test(raw.normalize('NFKC'))) for (const o of ['https://www.reddit.com', 'https://reddit.com']) out.add(o)
  }
  return [...out]
}

// ---------------------------------------------------------------------------------------------------------------------------------
// "Order it on Amazon": a well-known SHOP the person named without a domain. For a saved-card fill the top-level site counts as "in the
// request" when its registrable domain is one of that brand's own domains in this short curated table AND the brand is named in the person's
// own messages. The page's domain must match the table: a lookalike ("amaz0n-deals.com", "amazon.shop-offers.test") is not in it, so a
// brand word alone still never opens a card to an unknown site. Only the person's messages feed this (never page or model text); anything
// not in the table, or on another domain, stays the locked Ask.
// ---------------------------------------------------------------------------------------------------------------------------------
const COMMERCE_BRANDS: ReadonlyArray<{ names: readonly string[]; domains: readonly string[] }> = [
  { names: ['amazon'], domains: ['amazon.com', 'amazon.co.uk', 'amazon.de', 'amazon.fr', 'amazon.it', 'amazon.es', 'amazon.ca', 'amazon.com.au', 'amazon.co.jp', 'amazon.in', 'amazon.nl', 'amazon.se', 'amazon.pl', 'amazon.com.mx', 'amazon.com.br', 'amazon.sg', 'amazon.ae', 'amazon.sa', 'amazon.com.tr', 'amazon.eg', 'amazon.be', 'amazon.ie'] },
  { names: ['ebay'], domains: ['ebay.com', 'ebay.co.uk', 'ebay.de', 'ebay.fr', 'ebay.it', 'ebay.es', 'ebay.ca', 'ebay.com.au', 'ebay.nl', 'ebay.ie'] },
  { names: ['etsy'], domains: ['etsy.com'] },
  { names: ['walmart'], domains: ['walmart.com', 'walmart.ca'] },
  { names: ['target'], domains: ['target.com'] },
  { names: ['best buy', 'bestbuy'], domains: ['bestbuy.com', 'bestbuy.ca'] },
  { names: ['costco'], domains: ['costco.com', 'costco.ca', 'costco.co.uk'] },
  { names: ['home depot', 'homedepot'], domains: ['homedepot.com'] },
  { names: ['lowes', "lowe's"], domains: ['lowes.com'] },
  { names: ['ikea'], domains: ['ikea.com'] },
  { names: ['aliexpress'], domains: ['aliexpress.com', 'aliexpress.us'] },
  { names: ['temu'], domains: ['temu.com'] },
  { names: ['shein'], domains: ['shein.com'] },
  { names: ['wayfair'], domains: ['wayfair.com', 'wayfair.co.uk', 'wayfair.ca'] },
  { names: ['newegg'], domains: ['newegg.com'] },
  { names: ['nike'], domains: ['nike.com'] },
  { names: ['zalando'], domains: ['zalando.com', 'zalando.de', 'zalando.fr', 'zalando.co.uk', 'zalando.it', 'zalando.es', 'zalando.nl'] },
  { names: ['decathlon'], domains: ['decathlon.com', 'decathlon.fr', 'decathlon.de', 'decathlon.co.uk', 'decathlon.es', 'decathlon.it'] },
  { names: ['fnac'], domains: ['fnac.com'] },
  { names: ['cdiscount'], domains: ['cdiscount.com'] },
  { names: ['mediamarkt', 'media markt'], domains: ['mediamarkt.de', 'mediamarkt.nl', 'mediamarkt.es'] },
  { names: ['apple'], domains: ['apple.com'] },
  { names: ['uber eats', 'ubereats'], domains: ['ubereats.com'] },
  { names: ['doordash'], domains: ['doordash.com'] },
  { names: ['instacart'], domains: ['instacart.com'] },
  { names: ['airbnb'], domains: ['airbnb.com', 'airbnb.co.uk', 'airbnb.fr'] },
  { names: ['expedia'], domains: ['expedia.com', 'expedia.co.uk'] },
  { names: ['steam'], domains: ['steampowered.com'] },
  { names: ['netflix'], domains: ['netflix.com'] },
  { names: ['spotify'], domains: ['spotify.com'] },
]

/** Whole-word, case-insensitive presence of a brand name in one of the person's messages ("Amazon's" counts, "Amazonia" does not). */
function brandInMessages(names: readonly string[], messages: readonly string[]): boolean {
  const alts = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|')
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts})(?![\\p{L}\\p{N}])`, 'iu')
  return messages.some((m) => re.test(m))
}

/** The top-level site's registrable domain is a named shop's own domain (see COMMERCE_BRANDS). */
export function siteIsNamedShop(topOrigin: string | undefined, messages: readonly string[]): boolean {
  if (!topOrigin) return false
  let dom: string
  try {
    dom = registrableDomain(new URL(topOrigin).hostname)
  } catch {
    return false
  }
  return COMMERCE_BRANDS.some((b) => b.domains.includes(dom) && brandInMessages(b.names, messages))
}

/**
 * Is the TOP-LEVEL site (never a payment iframe's origin) one the person's own words point at? Either its registrable domain is
 * written in their messages (a URL or a bare domain; an e-mail address's domain does not count), or it is an origin of a tab they attached /
 * started the task on (`userOrigins`), or it is the own domain of a well-known shop they named ("order it on Amazon" on amazon.de).
 * A brand word on its own, for a site outside that curated table, never counts. Page-derived scope (a site the agent navigated to) never counts.
 */
export function siteInUserRequest(topOrigin: string | undefined, messages: readonly string[], userOrigins: readonly string[] = []): boolean {
  return siteByDomainInRequest(topOrigin, messages, userOrigins) || siteIsNamedShop(topOrigin, messages)
}
