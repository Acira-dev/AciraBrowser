// SPDX-License-Identifier: AGPL-3.0-only
// IDLINK1 (RULED 15 Dec 2026 by the team; real run REAL26, reviewer SEC-D3). The pure part: the model wrote an address that no page showed, the short form of an item address: the site's own path with only the item id
// (`/ip/19116253551`), where the page showed `/ip/<readable-slug>/19116253551?<tracking query>`. Of the addresses ONE worker itself read (byte for byte, on a page of that same site, before it typed anything), which single
// one is that item's address? Client-only (never part of the decision bundle): it decides nothing about safety. The caller opens THAT link, the one the page showed, through today's rules for a read link; the written
// address is never opened. No list of sites, vendors, words or parameter names.
//
// WHY THE ID IS NO CHANNEL: the id only SELECTS among links the same exact origin already printed to this worker, and the link opened is one of them, byte for byte, so nothing leaves that the origin did not itself print.
// The model could already open any of those links by writing it exactly. No candidate, two candidates, another origin, a different path shape: the written address goes the old way.
import { looksLikeWordSlug, looksLikeWordSlugWithId, TRACKING } from '../policy/urls'
import { REDIRECT_STYLE } from './link-near-miss'
import { stateChangingVerbs } from '../quarantine/egress-facts'

/** An item id: the last path segment of the written address is a number of at least this many digits. */
export const ID_LINK_DIGITS = 5

export type IdLinkNone = 'not_web' | 'no_path' | 'redirect_style' | 'has_hash' | 'verbs' | 'no_candidate' | 'ambiguous'
/** `id` = the item id the written address names (the item form); '' = the same path as the link, the query dropped (the path form). */
export type IdLink = { link: string; id: string } | { none: IdLinkNone }

const parse = (s: string): URL | undefined => {
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    if (u.username !== '' || u.password !== '') return undefined
    return u
  } catch {
    return undefined
  }
}
const segmentsOf = (u: URL): string[] => u.pathname.split('/').filter((s) => s !== '')
/** The readable-slug segments of a path are the page's own wording of the item name: they carry no part of the address that selects the item. */
const isSlug = (seg: string): boolean => looksLikeWordSlug(seg) || looksLikeWordSlugWithId(seg)

/** The same scheme, port and host; a leading 'www.' is a fixed label the site owns and carries nothing (the same rule as for a link read: dispatcher verbatimDestination). Any other host is another origin. */
const sameOrigin = (a: URL, b: URL): boolean => a.protocol === b.protocol && a.port === b.port && a.hostname.toLowerCase().replace(/^www\./, '') === b.hostname.toLowerCase().replace(/^www\./, '')

/** Every query pair of the written address is a pair of the read link (exact key and value); a pair the link does not have is data the model added. */
function queryWithin(written: URL, link: URL): boolean {
  const have = new Map<string, string[]>()
  for (const [k, v] of link.searchParams) have.set(k, [...(have.get(k) ?? []), v])
  for (const [k, v] of written.searchParams) if (!(have.get(k) ?? []).includes(v)) return false
  return true
}

/**
 * SEC-R27 (RULED 15 Dec 2026): the path form may only DROP what no page's meaning rests on. Every query pair of the read link that the written address does not have must be a TRACKING pair (policy/urls.ts: utm_*, gclid,
 * ref, ...). A dropped query can be the whole meaning of an address (/settings?2fa=off, /subscriptions?plan=cancel, a used /login/magic?token=...): those are never opened for the model; it gets the exact link and names it itself.
 */
/** SEC-R29: a value that looks like a token (16 or more characters with letters AND digits). */
export const tokenLikeValue = (v: string): boolean => v.length >= 16 && /[A-Za-z]/.test(v) && /\d/.test(v)
/** SEC-R29: a value that holds an address (a redirect wrapper, a "to=https://..." value): never a harmless tracking value. */
const holdsAddress = (v: string): boolean => REDIRECT_STYLE.test(v) || /^(?:https?:)?\/\//i.test(v)

/**
 * SEC-R29: the dropped query of a link says what the link DOES: a dropped key or value that names a command ("?plan=cancel", "?cancel=1", "?action=delete"). The same verb knowledge as the gate's own address check
 * (quarantine/egress-facts stateChangingVerbs), asked of the pair as "?action=<value>" and "?<key>=1"; no word list of its own. `dropped` = keys and values in turn.
 */
export function droppedNamesACommand(dropped: readonly string[]): boolean {
  for (let i = 0; i + 1 < dropped.length; i += 2) {
    const k = dropped[i]!
    const v = dropped[i + 1]!
    if (stateChangingVerbs(`https://x.example/?action=${encodeURIComponent(v)}`, { signedIn: true }).length > 0) return true
    if (stateChangingVerbs(`https://x.example/?${encodeURIComponent(k)}=1`, { signedIn: true }).length > 0) return true
  }
  return false
}

function droppedPairsAreTracking(written: URL, link: URL): boolean {
  const had = new Map<string, number>()
  for (const [k, v] of written.searchParams) had.set(`${k}=${v}`, (had.get(`${k}=${v}`) ?? 0) + 1)
  for (const [k, v] of link.searchParams) {
    const key = `${k}=${v}`
    const n = had.get(key) ?? 0
    if (n > 0) had.set(key, n - 1)
    else if (!TRACKING.test(k) || tokenLikeValue(v) || holdsAddress(v)) return false // SEC-R29: a tracking KEY with a token or an address as its value is no tracking pair
  }
  return true
}

/** The text pieces of the written address other than the id (path words, query keys and values): the caller checks that none is a secret or a value read elsewhere. */
export function otherPieces(written: string, id: string): string[] {
  const u = parse(written)
  if (!u) return []
  const out: string[] = []
  for (const seg of segmentsOf(u)) if (seg !== id) out.push(seg)
  for (const [k, v] of u.searchParams) {
    out.push(k)
    if (v) out.push(v)
  }
  return out
}

/**
 * Of `links` (the addresses one worker read, byte for byte), the ONE that is the item address `written` names by its id (or, with no id, whose path is the very same path): the same exact origin (scheme, host, port; never a look-alike or a sibling host), the read link's
 * path without its readable-slug segments equal to the written path segment for segment, the written query a part of the link's query, no fragment in the written address, no redirect-style address on either side, and no
 * state-changing word in either. Two or more different candidates = no answer (the model must say which).
 */
export function idLinkFor(written: string, links: Iterable<string>): IdLink {
  const w = parse(written)
  if (!w) return { none: 'not_web' }
  if (REDIRECT_STYLE.test(w.pathname + w.search + w.hash)) return { none: 'redirect_style' }
  if (w.hash !== '') return { none: 'has_hash' }
  const ws = segmentsOf(w)
  if (ws.length === 0) return { none: 'no_path' } // a bare home address is never this net's
  const last = ws[ws.length - 1] ?? ''
  const id = new RegExp(`^\\d{${ID_LINK_DIGITS},}$`).test(last) ? last : '' // no id: the path form
  if (stateChangingVerbs(w.href, { signedIn: true }).length > 0) return { none: 'verbs' }
  const found = new Map<string, string>()
  for (const raw of links) {
    const l = parse(raw)
    if (!l || !sameOrigin(w, l)) continue
    if (REDIRECT_STYLE.test(l.pathname + l.search + l.hash)) continue
    const all = segmentsOf(l)
    const samePath = all.length === ws.length && all.every((seg, i) => seg === ws[i]) // the path form: the very same path, only the query differs (the model dropped it or part of it)
    if (!samePath) {
      if (id === '') continue
      const rs = all.filter((seg) => !isSlug(seg)) // the item form: the readable slug segments are the page's wording of the name
      if (rs.length !== ws.length || rs.some((seg, i) => seg !== ws[i])) continue
    }
    if (!queryWithin(w, l)) continue
    if (samePath && !droppedPairsAreTracking(w, l)) continue // SEC-R27: only tracking pairs may be dropped
    if (stateChangingVerbs(l.href, { signedIn: true }).length > 0) continue
    l.hash = ''
    found.set(l.href, raw) // two reads of the same address (with or without a fragment) are one candidate
  }
  if (found.size === 0) return { none: 'no_candidate' }
  if (found.size > 1) return { none: 'ambiguous' }
  return { link: [...found.values()][0]!, id }
}
