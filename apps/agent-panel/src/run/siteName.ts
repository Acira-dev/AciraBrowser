// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10 3 (the team, 15 Dec 2026): the head of a working run says a verb and a PLAIN site name on one line: never a port, never a full address. "http://shop.test:62105/list?x=1" is "shop.test";
// "www." goes, and a name that is too long for the line is shortened in the middle ("very-long-subdomai…ample.co.uk"), so the end of it (what the site IS) stays readable.
// 14.11 live-line-safe (security review, 20 Dec 2026): the middle cut could still read as another site ("accounts.goog…evil.example"), and a look-alike host in another script passed as the
// real one. A long host is now cut from the LEFT at a whole label, its registrable domain always kept whole ("…evil.example"), and a non-ASCII host is shown in punycode as safeText does.

/** The longest site name the head draws before it shortens it in the middle (characters). */
export const SITE_NAME_MAX = 26

/** `text` shortened in the middle to at most `max` characters (an ellipsis counts one): the start and the end of it stay. */
export function shortenMiddle(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  const keep = Math.max(2, max - 1)
  const head = Math.ceil(keep * 0.5)
  const tail = keep - head
  return chars.slice(0, head).join('') + '…' + chars.slice(chars.length - tail).join('')
}

/** Country domains whose second level is a public suffix too ("co.uk", "com.au", "ne.jp"): the registrable domain there is three labels. A guess for display only. */
const SECOND_LEVEL = /^(?:co|com|net|org|gov|edu|ac|ne|or|go|gob|mil|nic|ltd|plc|sch|nom|gen|biz|info)$/

/** The registrable domain of a host, as far as the line needs it: the last two labels, three under a country's second-level suffix; an IP address or a one-label host is itself. */
export function registrableDomain(host: string): string {
  if (host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return host
  const parts = host.split('.')
  const take = parts.length >= 3 && parts[parts.length - 1].length === 2 && SECOND_LEVEL.test(parts[parts.length - 2]) ? 3 : 2
  return parts.length <= take ? host : parts.slice(-take).join('.')
}

/** `host` at most `max` characters, cut from the LEFT at a whole label ("…verify-session.evil.example"): the part a look-alike controls goes, the registrable domain is never cut
 *  (a registrable domain longer than the limit is shown whole). */
export function shortenHost(host: string, max: number): string {
  const chars = Array.from(host)
  if (chars.length <= max) return host
  const reg = registrableDomain(host)
  if (reg === host) return host
  let tail = chars.slice(chars.length - Math.max(Array.from(reg).length, max - 1)).join('')
  // started inside a label: drop what is left of it, so the line never begins with half a name
  if (chars[chars.length - Array.from(tail).length - 1] !== '.') tail = tail.slice(tail.indexOf('.') + 1)
  return '…' + tail
}

/** The plain name of a site from an origin or an address: no scheme, no login, no "www.", no port, no path, query or fragment. Empty when there is nothing that looks like a site. */
export function plainSiteName(raw: string | undefined, max: number = SITE_NAME_MAX): string {
  if (!raw) return ''
  let s = raw.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/?#]*@/, '').replace(/[/?#].*$/, '')
  s = s.startsWith('[') ? s.replace(/^(\[[^\]]*\]).*$/, '$1') : s.replace(/:\d*$/, '')
  s = s.replace(/^www\./i, '').replace(/\.$/, '')
  // 14.11 run-outcome: a connector's own origin ("mcp:notes") is the connector's name, never the inner prefix
  if (/^mcp:/i.test(s)) return shortenMiddle(s.replace(/^mcp:/i, ''), max)
  // the host as the browser reads it: punycode for a name in another script, so "pаypal.com" (a Cyrillic "а") never passes as the real one; nothing for what is not a host
  if (/[^\x00-\x7f]/.test(s)) {
    try { s = new URL(`http://${s}`).hostname.replace(/^www\./, '') } catch { return '' }
  }
  return shortenHost(s, max)
}

/** True when page text looks like an address or holds one: a scheme, "www.", a host name ("paypal.com", "pаypal.com", "paypal。com") or an IP address. A link's label is the page's
 *  own words: one that names a site may not be the site the link goes to. */
export function holdsAddress(text: string): boolean {
  return /[a-z][a-z0-9+.-]*:\/\/|\b(?:javascript|data|mailto|file|blob|vbscript):|\bwww[.。．｡]|(?:^|[^\p{L}\p{N}_-])(?:[\p{L}\p{N}-]+[.。．｡])+(?:[a-z]{2,63}|xn--[a-z0-9-]+|\p{L}{2,})(?![\p{L}\p{N}-])|\b\d{1,3}(?:\.\d{1,3}){3}\b/iu.test(text)
}

/** A sentence with every address in it replaced by its plain site name ("Opening http://shop.test:62105/list now" is "Opening shop.test now"). */
export function withPlainSites(sentence: string): string {
  return sentence
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)\]}>"']+/gi, m => plainSiteName(m) || m)
    // 14.11 run-outcome: an address written without its scheme but with a path ("reddit.com/r/lyon/comments/t1") is the site too
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s)\]}>"']*/gi, m => plainSiteName(m) || m)
}
