// SPDX-License-Identifier: AGPL-3.0-only
// TELEM3 (F): "is this registrable domain on the bundled public top-sites list?". The list is the agent's own copy (./top-sites-data.ts, proven equal to the one the browser ships, desktop/browser-services/top-sites.cjs, by test/guard/top-sites-copy.test.ts): Tranco's top 10,000 registrable domains as HASHES, 8 bytes each,
// sorted: the file holds no name), so this answers membership only (no rank). A domain that is not on it is never written to a row: the row says `other`. PURE (no node module): the device collector and the guard server's
// report validator use the very same function. The hash is the browser's own (threat-lists.cjs `hashHost`, copied here because that file needs worker threads; a test proves the two agree).
import { TOP_SITES_HASHES } from './top-sites-data'

/** the longest domain a `dom` field may hold (a registrable domain: one label and a public suffix) */
export const DOM_MAX = 80
const SHAPE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

export const hashHost = (text: string): number => {
  let a = 0x811c9dc5
  let b = 0x1b873593
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 16777619)
    b = Math.imul(b + c, 2654435761) ^ (b >>> 13)
  }
  return (a >>> 0) * 2097152 + ((b >>> 0) & 0x1fffff)
}

let table: Float64Array | null = null
function sorted(): Float64Array {
  if (table) return table
  try {
    const bin = atob(TOP_SITES_HASHES)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    table = new Float64Array(bytes.buffer, 0, Math.floor(bytes.length / 8))
  } catch { table = new Float64Array(0) }
  return table
}

/**
 * Only a plain, lower-case, registrable-looking domain that is on the list: no sub-domain is asked about here (the caller reduces to the registrable domain first), no path, no port, no IP address, no single-label host, no
 * punycode label (`xn--`: a look-alike of a listed name), no upper case. Anything else is false.
 */
export function onTopList(domain: unknown): domain is string {
  if (typeof domain !== 'string' || domain.length > DOM_MAX || !SHAPE.test(domain)) return false
  if (/^[0-9.]+$/.test(domain) || domain.split('.').some((l) => l.startsWith('xn--'))) return false
  const t = sorted()
  const h = hashHost(domain)
  let low = 0
  let high = t.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const at = t[mid]!
    if (at === h) return true
    if (at < h) low = mid + 1
    else high = mid - 1
  }
  return false
}

/** the closed value of a `dom` field: the registrable domain of `origin` when it is on the list, else `other` */
export function domOf(origin: string | undefined, registrable: ((origin: string) => string) | undefined): string {
  try {
    if (!origin || !registrable) return 'other'
    const d = registrable(origin)
    return onTopList(d) ? d : 'other'
  } catch { return 'other' }
}
