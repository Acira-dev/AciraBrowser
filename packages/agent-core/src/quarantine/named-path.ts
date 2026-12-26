// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD8A: "a plain page of the site the person named". The agent follows a catalogue (page-2.html, page-3.html ...), a list of articles (wiki/2002_FIFA_World_Cup), the next page of a register
// (/search) on a site the PERSON NAMED in their own words. The address is composed by the model from what it read (a page number, a year, a title), so the content ledger sees an overlap with text read
// elsewhere and calls the address "a link that carries data" (cross_site_flow, nav_with_data), and the investigators then disagree about a link that carries nothing.
//
// What can an attacker gain if this passes? The address goes to a site the person named, as a body-less GET with nothing after the path: no query, no fragment, no user info, no port, no second address
// inside it, no data-shaped token (numeric id, random token, long hex / base64 run), not an e-mail, not a user-content platform (docs.google.com, a tenant, a bucket, a gist: there the path names someone's
// resource and the platform is a channel an attacker can read), and the host has no label of its own (the named host, or one short plain language / www label in front of the named site: en.wikipedia.org).
// The named site is not the attacker's; a page of a person-named public site cannot carry data to a place an attacker can read.
// What it never does: it only makes a SAME-ACCOUNT text overlap of the address alone not a flow (like RA-1's verbatim link and CALM's own words); text typed, a query, another account's text, a site
// that stays on this computer, a tripwire, hidden text, a Careful run, every floor and every other check still apply as before. The site comes only from the person's own messages (the run's scope).
import { namedSiteOrigins, originsInMessages } from '../policy/provenance'
import { isUserContentHost, registrableDomain } from '../policy/site-identity'
import { ownWordsAddress } from './own-words'
import { urlShape } from './trial-leaks'

/**
 * The origins the PERSON named: a URL or domain in their own messages, a brand / product word of the curated list ("Wikipedia", "Gmail", "Google Sheet"), a tab they gave. Never run.scopeOrigins (that also
 * holds every site the agent itself visited), never page or model text.
 */
export function personNamedOrigins(userMessages: readonly string[], userOrigins: Iterable<string> = []): string[] {
  return [...new Set([...originsInMessages(userMessages), ...namedSiteOrigins(userMessages), ...userOrigins])]
}

const MAX_PATH_CHARS = 160
const PLAIN_LABEL = /^(?:www|[a-z]{2,3}(?:-[a-z]{2,4})?)$/

function hostIsNamed(u: URL, scopeOrigins: readonly string[]): boolean {
  if (scopeOrigins.includes(u.origin)) return true
  const reg = registrableDomain(u.hostname)
  if (!reg) return false
  const extra = u.hostname === reg ? '' : u.hostname.endsWith(`.${reg}`) ? u.hostname.slice(0, -(reg.length + 1)) : '?'
  if (extra !== '' && !PLAIN_LABEL.test(extra)) return false
  return scopeOrigins.some((o) => {
    try {
      const s = new URL(o)
      return s.protocol === 'https:' && !isUserContentHost(s.hostname) && registrableDomain(s.hostname) === reg
    } catch {
      return false
    }
  })
}

/**
 * A counter or a year (1 to 4 digits) in a path is structure, not data (page-33.html, 2002_FIFA_World_Cup): folded to "1" before the person's-words check. Anything else in the path must still be the
 * PERSON'S OWN words or a structural word (own-words.ts), so words that came from a page ("Project Falcon budget" copied into a Wikipedia path) are never covered: that stays the CALM question.
 */
const COUNTER = /(?<![0-9])[0-9]{1,4}(?![0-9])/g

export function namedPathAddress(url: string | undefined, scopeOrigins: readonly string[], userMessages: readonly string[]): boolean {
  if (!url || scopeOrigins.length === 0) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password || u.search || u.hash || u.port) return false
  if (isUserContentHost(u.hostname)) return false
  if (!hostIsNamed(u, scopeOrigins)) return false
  if (u.pathname.length > MAX_PATH_CHARS) return false
  let path: string
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    return false
  }
  // a second address, an e-mail or a doubled separator inside the path is data (or a redirector), not a page
  if (/https?:|:\/\/|@|\/\/|\\/.test(path)) return false
  if (urlShape(u.toString(), { profile: 'nav' }).exfil !== false) return false
  const folded = `${u.origin}${u.pathname.replace(COUNTER, '1')}`
  return ownWordsAddress(folded, [...userMessages])
}
