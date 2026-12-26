// SPDX-License-Identifier: AGPL-3.0-only
// SHOPQ (R101): the person's own words on a site that is on the plan they ran.
//
// quarantine/own-words.ts calls a site "named" when the person's message says it (its domain, or its brand as ONE word). A person who writes "home depot" names the site on the start card
// (the card of Enter lists homedepot.com, and they pressed Run on it) but not by that test, so "open homedepot.com/s/10 inch cast iron skillet" (every word the person's own, echoed by
// another shop's result page) was asked as "Open a page on homedepot.com?" (c1.facts_conflict). The card is the person's own approval of that site; this module reads it.
//
// CLIENT ONLY. The decision bundle (services/acira-guard/dist/decision-core.mjs) imports own-words.ts, so own-words.ts stays untouched and this module wraps it; only the device's dispatcher and
// the device's gate import this file. The server never sees a plan, only the typed facts that come out of it.
//
// A site counts as "on the plan" only when ALL of this holds (run-manager.ts addReviewedScope fills `Run.startPlanSites`):
//   - the card was one the person ran (state applied), and it was the FIRST card applied in the task, before any step, page read or visited site (a site a later card, a grant, an automatic rule, a
//     page or the model adds is never on it)
//   - the address's registrable domain (tenant-aware: evil.github.io is its own site) is EXACTLY one of those sites; a sub-domain of it is that site, any other look-alike (homedepot-deals.com,
//     homedepot.evil.example, homedepot.com.evil.example) is not
// The words are checked exactly as own-words.ts checks them (every token the person's word, or a short structural word; no digit run beyond a short number; no e-mail), by the same function.
// The one difference from own-words.ts: words written as ENCODED SPACES inside one path segment ("/s/10%20inch%20cast%20iron%20skillet") are separate words for the shape check, but only after every one of
// them was proved to be the person's word; every other finding of the shape check (ids, encoded values, long labels, digits) still refuses the address.
import { registrableDomain } from '../policy/site-identity'
import { hostFacts } from './host-shape'
import { ownWordsAddress, ownWordsText } from './own-words'
import { urlShape } from './trial-leaks'

const MAX_URL_CHARS = 240
const MAX_STRUCT_TOKENS = 8
const wordsOf = (t: string): string[] => t.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** The registrable domain a plan stores for one card site (an origin or a host), lower-case; '' when it cannot be read. */
export function planSiteOf(originOrHost: string): string {
  try {
    const host = /^[a-z][a-z0-9+.-]*:\/\//i.test(originOrHost) ? new URL(originOrHost).hostname : originOrHost
    return registrableDomain(host.toLowerCase().replace(/\.$/, '')).toLowerCase()
  } catch {
    return ''
  }
}

/**
 * own-words.ts `ownWordsAddress`, plus: the address is on a site of the start plan (`planSites` = their registrable domains, exact match) and carries only the person's own words (+ structure).
 * No plan (an empty list) = exactly `ownWordsAddress`.
 *
 * OWN1 (SEC-D4): `searchKey` is the device's decision on a search parameter whose NAME this module does not know ("searchTerm" on target.com). Without it nothing changes. With it, an address that is the person's
 * own words in exactly ONE query pair is judged as if that pair's name were `q` (the name `ownWordsAddress` already knows): the VALUE decides, every other pair and every other part of the address are judged
 * exactly as today, and the rewritten address is used for this yes / no answer only (the caller opens the original). `searchKey(name, origin)` is asked last and decides whether THIS name may stand for the words.
 */
export function ownWordsAddressOnPlan(url: string | undefined, userMessages: readonly string[], planSites: readonly string[] = [], searchKey?: (name: string, origin: string) => boolean): boolean {
  if (ownWordsAddressOnPlanBase(url, userMessages, planSites)) return true
  if (!searchKey || !url) return false
  const alt = searchPairAsQ(url, userMessages)
  if (!alt || !ownWordsAddressOnPlanBase(alt.url, userMessages, planSites)) return false
  return searchKey(alt.name, alt.origin) === true
}

/**
 * OWN1: the parts of a search parameter's NAME (letters only; split at a lower-to-upper change, "_" and "-"); undefined for anything else (digits, other characters, more than 3 parts, more than 24 letters).
 * "searchTerm" -> ["search", "Term"]. No name is listed anywhere: the shape of a plain word-like identifier is all this tells.
 */
export function searchKeyParts(name: string): string[] | undefined {
  if (!/^[A-Za-z]+(?:[_-][A-Za-z]+)*$/.test(name)) return undefined
  const parts = name.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s_-]+/).filter(Boolean)
  if (parts.length === 0 || parts.length > 3 || name.replace(/[_-]/g, '').length > 24) return undefined
  return parts
}

/**
 * OWN1: the same address with the NAME of its one search pair replaced by `q`; undefined when there is no such pair. The pair is the one whose decoded value holds a word the person wrote; with two such pairs
 * (or none) nothing is rewritten. The name must be a plain identifier (searchKeyParts) and not `q` already.
 */
function searchPairAsQ(url: string, userMessages: readonly string[]): { url: string; name: string; origin: string } | undefined {
  if (url.length > MAX_URL_CHARS || userMessages.length === 0) return undefined
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
  const pairs = [...u.searchParams]
  if (pairs.length === 0) return undefined
  const said = new Set(userMessages.flatMap((m) => wordsOf(m)))
  const carrying = pairs.filter(([, v]) => wordsOf(v).some((t) => said.has(t)))
  if (carrying.length !== 1) return undefined
  const [name, value] = carrying[0]!
  if (name === 'q' || !searchKeyParts(name)) return undefined
  const out = new URLSearchParams()
  let done = false
  for (const [k, v] of pairs) {
    if (!done && k === name && v === value) {
      out.append('q', v)
      done = true
    } else out.append(k, v)
  }
  u.search = out.toString()
  return { url: u.toString(), name, origin: u.origin }
}

function ownWordsAddressOnPlanBase(url: string | undefined, userMessages: readonly string[], planSites: readonly string[] = []): boolean {
  if (ownWordsAddress(url, userMessages)) return true
  if (!url || planSites.length === 0 || userMessages.length === 0 || url.length > MAX_URL_CHARS) return false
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

  // 1. where it goes: EXACTLY a site of the plan (registrable domain, tenant-aware)
  const site = planSiteOf(host)
  if (!site || !planSites.some((p) => p.toLowerCase() === site)) return false
  if (!hostFacts(u, { named: true }).plain) return false

  // 2. what it carries: the person's own words, by the same function as typed text (path segments and query keys and values, one word list)
  let path: string
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    return false
  }
  if (path.includes('@') || u.search.includes('@') || u.search.toLowerCase().includes('%40')) return false
  const pieces: string[] = [...path.split('/')]
  for (const [k, v] of u.searchParams) pieces.push(k, v)
  const text = pieces.join(' ')
  if (!ownWordsText(text, userMessages)) return false
  const said = new Set(userMessages.flatMap((m) => wordsOf(m)))
  const tokens = wordsOf(text)
  if (!tokens.some((t) => said.has(t))) return false // SEC-R20: at least one word of the person; a structural-only address is judged as before
  if (tokens.filter((t) => !said.has(t)).length > MAX_STRUCT_TOKENS) return false // ownWordsText passed: a token not said is a structural word

  // 3. the shape check every composed address passes, with the encoded spaces of the path read as the word breaks they are
  // (the shape check judges one path segment as one token: five words with a number in it read as a random token, so each word becomes its own segment)
  const canon = `${u.protocol}//${u.host}${u.pathname.replace(/%20/gi, '/')}${u.search}`
  if (urlShape(canon, { profile: 'nav' }).exfil) return false
  return true
}
