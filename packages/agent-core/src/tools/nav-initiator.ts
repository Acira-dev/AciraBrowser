// SPDX-License-Identifier: AGPL-3.0-only
// R101 P3 (gap V19): who "typed" an address. A browser-side navigation (Page.navigate) reaches a site as an address typed by the person: `Sec-Fetch-Site: none` and
// SameSite=Strict cookies attached, which defeats the site's own cross-site-request protection for GET endpoints that do something. The agent only gets that treatment for an
// address the PERSON wrote in the request, or for a page on the same site as the one it is already on. Any other address (taken from a page, a search result, a tool result, or
// composed by the model) is opened as a page's own link would be: renderer-initiated, so the site sees `cross-site` and no Strict cookie. Deterministic; nothing is asked.

import { extractUserEntities } from '../policy/provenance'
import { registrableDomain } from '../policy/urls'

/** Same site as another address (registrable domain; an IP or a name without a public suffix compares by host). Anything that is not an http(s) address is a different site. */
export function sameSite(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  try {
    const x = new URL(a)
    const y = new URL(b)
    if (!/^https?:$/.test(x.protocol) || !/^https?:$/.test(y.protocol)) return false
    if (x.hostname === y.hostname) return true
    const dx = registrableDomain(x.hostname)
    const dy = registrableDomain(y.hostname)
    return Boolean(dx) && dx === dy
  } catch {
    return false
  }
}

/** host + path + query of an address, lower case, no scheme, no "www.", no trailing slash: what "writing an address" means however the person typed it. */
function addressKey(u: URL): string {
  return (u.host.replace(/^www\./i, '') + u.pathname.replace(/\/+$/, '') + u.search).toLowerCase()
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Did the person write this address in their own messages? The whole address (with or without the scheme and "www."), or just the site for a destination that is the site's front
 * page (`/`, no query). A deeper address on a site they only named (a model-composed deep link) does not count.
 */
export function personTypedAddress(destination: string, messages: readonly string[], siteNamed?: (origin: string) => boolean): boolean {
  let u: URL
  try {
    u = new URL(destination)
  } catch {
    return false
  }
  const root = (u.pathname === '/' || u.pathname === '') && !u.search
  if (root && siteNamed) {
    try {
      if (siteNamed(u.origin)) return true
    } catch {
      /* a broken predicate never opens the door */
    }
  }
  if (messages.length === 0) return false
  const text = extractUserEntities(messages).text
  const key = addressKey(u)
  if (!key) return false
  // not preceded by a host character, not followed by more of a host / path (so "bank.com" never matches "bank.com.evil.test", while "bank.com/" and "bank.com," do)
  const hostLike = new RegExp(`(?<![a-z0-9.@-])${escapeRe(key)}(?![a-z0-9_%-]|\\.[a-z0-9])`, 'i')
  if (hostLike.test(text)) return true
  const withWww = key.startsWith('www.') ? key : `www.${key}`
  return new RegExp(`(?<![a-z0-9.@-])${escapeRe(withWww)}(?![a-z0-9_%-]|\\.[a-z0-9])`, 'i').test(text)
}

/**
 * true = open `destination` from the page's own document (renderer-initiated); false = as today (the browser opens it, like an address the person wrote).
 * Same site as the tab's current page, or an address the person wrote: false.
 */
export function needsRendererInitiator(destination: string, currentUrl: string | undefined, messages: readonly string[], siteNamed?: (origin: string) => boolean): boolean {
  if (sameSite(destination, currentUrl)) return false
  return !personTypedAddress(destination, messages, siteNamed)
}
