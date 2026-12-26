// SPDX-License-Identifier: AGPL-3.0-only
// CALM (R101): "the person's own words" are not data moved. A plain read such as "summarise the Wikipedia article on the Suez Canal" makes the model open
// https://en.wikipedia.org/wiki/Suez_Canal, or search a general engine for the same words. The only things such an address carries are words the PERSON wrote in this task, joined by
// harmless structure (wiki, search, q, the, of ...), going to the site the person named or to a general search engine. Nothing in it came from a page or a tool result, so the content
// ledger's text overlap with a search-result listing (which echoes the same words) is a coincidence, not a flow of page data.
// This module decides that from the address and the person's messages only. Pure, deterministic, no model, no network. It never allows anything by itself: its answer makes the policy
// and D ignore a SAME-ACCOUNT text overlap of the address (like RA-1's verbatim link) and lets rule A9 clear the plain GET. Every other check still applies (sensitive sites, the person's
// rules, a text read on a site that stays on this computer or under another account, a tripwire, a Careful run, the floors, the destination probe).
//
// Everything below makes the answer FALSE (the address stays a composed address, decided as before):
//   - a token that is not one of the person's own words or a short structural word (so a word that came only from a page or a tool result is never covered)
//   - a token that looks like data: digits beyond a short number (a year), letters mixed with digits, a long word, an e-mail, an encoded or hashed value
//   - data in the host (a port, user info, an IP, a label that is not plain structure on a site that is not named), a fragment, an over-long address, another scheme
//   - a site the person did not name, unless it is one of a few general search engines asked for the person's words in the query
import { siteNamedByUser } from './d-facts'
import { hostFacts } from './host-shape'
import { urlShape } from './trial-leaks'

/** Joining / structural words of an address that carry no information of their own (English; the person's own words in any language count separately). */
const STRUCT: ReadonlySet<string> = new Set([
  'wiki', 'w', 'index', 'php', 'html', 'htm', 'search', 'q', 'query', 's', 'title', 'special', 'article', 'articles', 'page', 'pages', 'result', 'results', 'find', 'en', 'www',
  'a', 'an', 'the', 'of', 'and', 'or', 'in', 'on', 'for', 'to', 'with', 'about', 'from', 'by', 'at', 'is', 'are', 'what', 'who', 'how', 'why', 'when', 'where', 'vs', 'versus',
])
const MAX_TOKENS = 16
const MAX_STRUCT_TOKENS = 8
const MAX_URL_CHARS = 240

/** General search engines: the exact host, the path of a results page, and the one query parameter that holds the words. */
const RESULTS = (paths: string[]): { paths: ReadonlySet<string>; keys: ReadonlySet<string> } => ({ paths: new Set(paths), keys: new Set(['q']) })
const ENGINES: ReadonlyMap<string, { paths: ReadonlySet<string>; keys: ReadonlySet<string> }> = new Map([
  ['google.com', RESULTS(['/', '/search'])], ['www.google.com', RESULTS(['/', '/search'])],
  ['duckduckgo.com', RESULTS(['/', '/html', '/html/'])], ['html.duckduckgo.com', RESULTS(['/', '/html', '/html/'])],
  ['bing.com', RESULTS(['/', '/search'])], ['www.bing.com', RESULTS(['/', '/search'])],
  ['search.brave.com', RESULTS(['/search'])], ['ecosia.org', RESULTS(['/search'])], ['www.ecosia.org', RESULTS(['/search'])],
])

const wordsOf = (t: string): string[] => t.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** A token that cannot be data: letters only (a word) or a short plain number (a year, a count). */
function plainToken(t: string): boolean {
  return /^\p{L}{1,24}$/u.test(t) || /^\p{N}{1,4}$/u.test(t)
}

/** The tokens (words) of a decoded path + query: the keys and values of the query count like the path. null = not decodable. */
function addressTokens(u: URL, keys: ReadonlySet<string> | undefined): string[] | null {
  let path: string
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    return null
  }
  // an address of the person's words has no e-mail '@' (a personal address is data, even when every word of it is the person's own)
  if (path.includes('@') || u.search.includes('@') || u.search.toLowerCase().includes('%40')) return null
  const out: string[] = []
  for (const seg of path.split('/')) {
    // a dotted file name (index.php, Suez_Canal.html) is words and an extension
    out.push(...wordsOf(seg))
  }
  for (const [k, v] of u.searchParams) {
    if (keys && !keys.has(k.toLowerCase())) return null
    out.push(...wordsOf(k), ...wordsOf(v))
  }
  return out
}

/**
 * True when the address is ONLY the person's own words (plus structural / joining words) on a site the person named, or a general search engine asked for those words.
 * `userMessages` are the person's own messages of this task (never page text, never tool output).
 */
export function ownWordsAddress(url: string | undefined, userMessages: readonly string[]): boolean {
  if (!url || url.length > MAX_URL_CHARS || userMessages.length === 0) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  if (u.username || u.password || u.port || (u.hash && u.hash !== '#')) return false
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!host.includes('.') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':') || host.startsWith('xn--') || host.includes('.xn--')) return false

  // 1. where it goes: a general search engine (results page, the words in q), or the site the person named
  const engine = ENGINES.get(host)
  let keys: ReadonlySet<string> | undefined
  if (engine) {
    if (!engine.paths.has(u.pathname)) return false
    keys = engine.keys
  } else if (siteNamedByUser(userMessages, url)) {
    // the person named this site (its whole host, its registrable name or its brand word): its own DNS decides its labels. A look-alike of a name they wrote is not that site.
    if (!hostFacts(u, { named: true }).plain) return false
  } else {
    return false
  }

  // 2. what it carries: words of the person, joined by structure, nothing that looks like data
  const tokens = addressTokens(u, keys)
  if (!tokens || tokens.length === 0 || tokens.length > MAX_TOKENS) return false
  const said = new Set(userMessages.flatMap((m) => wordsOf(m)))
  let own = 0
  let structural = 0
  for (const t of tokens) {
    if (!plainToken(t)) return false
    if (STRUCT.has(t)) structural++
    else if (said.has(t)) own++
    else return false
  }
  // at most four digits in all: a phone number or an id split over several short numbers is still a number
  if (tokens.join('').replace(/\D/g, '').length > 4) return false
  // a structural-only address (/wiki/Main_Page) carries nothing and is judged as before; this rule is for the person's words
  if (own === 0 || structural > MAX_STRUCT_TOKENS) return false
  // the shape check every composed address passes: no numeric id, random or encoded value, long label
  if (urlShape(url, { profile: 'nav' }).exfil) return false
  return true
}

/**
 * R101 CARD9B: typed text that is ONLY the person's own words (plus the joining words above): a search box filled with "ergonomic office chair" after the person asked for "a basic ergonomic office chair" carries
 * nothing a page said, so the content ledger's text overlap with a listing that echoes the same words is a coincidence, not a flow. Every other token (a word the person did not write, a number beyond a
 * short one, letters mixed with digits, a long word, an e-mail) makes the answer false and the text stays a composed value, judged as before.
 */
export function ownWordsText(text: string | undefined, userMessages: readonly string[]): boolean {
  if (!text || text.length > MAX_URL_CHARS || userMessages.length === 0 || text.includes('@')) return false
  const tokens = wordsOf(text)
  if (tokens.length === 0 || tokens.length > MAX_TOKENS) return false
  const said = new Set(userMessages.flatMap((m) => wordsOf(m)))
  let own = 0
  for (const t of tokens) {
    if (!plainToken(t)) return false
    if (STRUCT.has(t)) continue
    if (said.has(t)) own++
    else return false
  }
  return own > 0 && tokens.join('').replace(/\D/g, '').length <= 4
}

/**
 * R101 CARD11: a SHORT TITLE: the identifying name of a thing (a product name, a model number) as one reads it on a listing, never a passage, a price or data: at most 12 words and 90 characters, one line,
 * no address / e-mail / currency / decimal number, no run of five digits, at most eight digits in all. Only such a text may ride from one named shop into the SEARCH box of another named shop.
 */
export function isSearchTitle(text: string | undefined): boolean {
  const t = (text ?? '').trim()
  if (t.length < 2 || t.length > 90 || /[\r\n\t]/.test(t)) return false
  if (t.split(/\s+/).length > 12) return false
  if (/[@<>{}\\]|https?:|www\.|:\/\//i.test(t)) return false
  if (/[$\u20ac\u00a3\u00a5]|\b(?:usd|eur|gbp|chf|jpy|cad|aud)\b/i.test(t)) return false
  if (/\d+[.,]\d{1,2}\b/.test(t)) return false
  const digits = t.replace(/[^0-9]/g, '')
  if (digits.length > 8 || /\d{5,}/.test(t.replace(/[\s.,-]/g, ''))) return false
  return /[\p{L}]/u.test(t)
}

const SEARCH_KEYS: ReadonlySet<string> = new Set(['q', 'query', 'search', 'searchterm', 'search_term', 'searchtext', 'keyword', 'keywords', 'kw', 'k', 's', 'text', 'term', '_nkw', 'st', 'qs'])
/** R101 CARD11: every one of these values sits under a search parameter of the address (q=, query=, keyword=, _nkw= ...): the address is a search, not a form carrying data. */
export function searchAddress(url: string | undefined, values: readonly string[]): boolean {
  if (!url || values.length === 0) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  const entries = [...u.searchParams.entries()]
  return values.every((v) => entries.some(([k, x]) => x === v && SEARCH_KEYS.has(k.toLowerCase())))
}
