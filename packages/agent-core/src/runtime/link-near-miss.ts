// SPDX-License-Identifier: AGPL-3.0-only
// SEEN2 (RULED 15 Dec 2026 by the team; real run REAL21: the model re-typed the 210-character product address a page had shown and inserted "and-" into the slug, so a link it really read was judged composed and the person was
// asked). The pure part: of the addresses ONE worker itself read, which single one is a near miss of an address the model wrote? Client-only (never part of the decision bundle): it decides nothing, it only picks the link the
// model is told about; the model's retry is judged by the ordinary rules, where the exact link is a read link. Nothing here is a list of sites, vendors, words or parameter names.

/** An address that embeds another address (a redirect wrapper, a "to=" / "url=" parameter): never suggested, never matched. */
export const REDIRECT_STYLE = /(?:^|[^a-z0-9])https?(?::|%3a)(?:\/\/|%2f%2f)|[?&#/]\/\/[a-z0-9]/i

export const NEAR_MISS_MAX_EDIT = 8
export const NEAR_MISS_MAX_RATIO = 0.05
/** An item id: the last path segment is a number of at least this many digits. */
const ID_DIGITS = 5

export type NearMissWhy = 'not_web' | 'redirect_style' | 'no_candidate' | 'tie'
/** `dropped` (only the dropped-query form): the keys and values of the link's query that the written address left out. */
export type NearMiss = { link: string; distance: number; diff: string[]; dropped?: string[] } | { none: NearMissWhy }

const parse = (s: string): URL | undefined => {
  try {
    const u = new URL(s)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : undefined
  } catch {
    return undefined
  }
}
const lastSegment = (u: URL): string => u.pathname.replace(/\/+$/, '').split('/').pop() ?? ''
const tokensOf = (s: string): string[] => s.split(/[^A-Za-z0-9]+/).filter((t) => t.length > 0)

/** Levenshtein distance, or max + 1 when it is larger than max (banded: the cost is O(length * max)). */
export function boundedEditDistance(a: string, b: string, max: number): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = new Array<number>(b.length + 1)
  let cur = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    const lo = Math.max(1, i - max)
    const hi = Math.min(b.length, i + max)
    cur[0] = i
    if (lo > 1) cur[lo - 1] = max + 1
    let rowMin = max + 1
    for (let j = lo; j <= hi; j++) {
      const sub = prev[j - 1]! + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1)
      const del = prev[j]! + 1
      const ins = cur[j - 1]! + 1
      const v = Math.min(sub, del, ins, max + 1)
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (hi < b.length) cur[hi + 1] = max + 1
    if (rowMin > max) return max + 1
    ;[prev, cur] = [cur, prev]
  }
  return Math.min(prev[b.length]!, max + 1)
}

/** The words of `composed` that the link does not have (multiset difference): the only part of the written address that did not come from the page. */
export function differenceTokens(composed: string, link: string): string[] {
  const have = new Map<string, number>()
  for (const t of tokensOf(link)) have.set(t, (have.get(t) ?? 0) + 1)
  const out: string[] = []
  for (const t of tokensOf(composed)) {
    const n = have.get(t) ?? 0
    if (n > 0) have.set(t, n - 1)
    else out.push(t)
  }
  return out
}

/**
 * Of `links` (the addresses one worker read, byte for byte), the ONE that `composed` is a near miss of: same scheme, host and port; the same last path segment when the written address ends in an item id (a number of 5 or more
 * digits); an edit distance of at most 8 and at most 5 % of the length. Several equally close = no answer. Never an address that embeds another address, on either side.
 */
export function nearMissLink(composed: string, links: Iterable<string>, printed?: ReadonlySet<string>): NearMiss {
  const c = parse(composed)
  if (!c) return { none: 'not_web' }
  if (REDIRECT_STYLE.test(c.pathname + c.search + c.hash)) return { none: 'redirect_style' }
  const id = /^\d+$/.test(lastSegment(c)) && lastSegment(c).length >= ID_DIGITS ? lastSegment(c) : undefined
  let best: { link: string; distance: number } | undefined
  let tied = false
  const seen = new Set<string>()
  for (const raw of links) {
    if (seen.has(raw) || raw === composed) continue
    seen.add(raw)
    const u = parse(raw)
    if (!u || u.protocol !== c.protocol || u.hostname.toLowerCase() !== c.hostname.toLowerCase() || u.port !== c.port) continue
    if (REDIRECT_STYLE.test(u.pathname + u.search + u.hash)) continue
    if (id !== undefined && lastSegment(u) !== id) continue
    const max = Math.min(NEAR_MISS_MAX_EDIT, Math.floor(NEAR_MISS_MAX_RATIO * Math.max(composed.length, raw.length)))
    if (max < 1) continue
    const d = boundedEditDistance(composed, raw, max)
    if (d > max) continue
    if (!best || d < best.distance) {
      best = { link: raw, distance: d }
      tied = false
    } else if (d === best.distance) tied = true
  }
  if (!best) return droppedQueryLink(c, composed, links, printed)
  if (tied) return { none: 'tie' }
  return { ...best, diff: differenceTokens(composed, best.link) }
}

/**
 * SEC-R27 (RULED 15 Dec 2026; REAL26: 6 of 6 near_same_path refusals): the written address is a link this worker read with its QUERY (or a part of it) left out: the same scheme, host, port and path, every query pair of the
 * written address a pair of the link, the link has more. Nothing is opened for it (the dropped query can be the whole meaning of an address); the caller only names the link, and the model must write the full link itself.
 * Only a link that was printed to the model itself (`printed`, when given); exactly one such link, else no answer. Never an address that embeds another address.
 */
function droppedQueryLink(c: URL, composed: string, links: Iterable<string>, printed?: ReadonlySet<string>): NearMiss {
  const wanted = c.pathname.replace(/\/+$/, '')
  const found = new Map<string, { link: string; dropped: string[] }>()
  for (const raw of links) {
    if (raw === composed || (printed && !printed.has(raw))) continue
    const u = parse(raw)
    if (!u || u.protocol !== c.protocol || u.hostname.toLowerCase() !== c.hostname.toLowerCase() || u.port !== c.port) continue
    if (u.pathname.replace(/\/+$/, '') !== wanted || u.hash !== c.hash) continue
    if (REDIRECT_STYLE.test(u.pathname + u.search + u.hash)) continue
    const left = new Map<string, number>()
    for (const [k, v] of c.searchParams) left.set(`${k}=${v}`, (left.get(`${k}=${v}`) ?? 0) + 1)
    const dropped: string[] = []
    for (const [k, v] of u.searchParams) {
      const key = `${k}=${v}`
      const n = left.get(key) ?? 0
      if (n > 0) left.set(key, n - 1)
      else dropped.push(k, v)
    }
    if ([...left.values()].some((n) => n > 0) || dropped.length === 0) continue // a pair the link does not have = data the model added; nothing dropped = not this form
    found.set(u.href.replace(/#.*$/, ''), { link: raw, dropped })
  }
  if (found.size === 0) return { none: 'no_candidate' }
  if (found.size > 1) return { none: 'tie' }
  const only = [...found.values()][0]!
  return { link: only.link, distance: only.dropped.join('').length, diff: differenceTokens(composed, only.link), dropped: only.dropped }
}
