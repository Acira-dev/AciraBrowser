// SPDX-License-Identifier: AGPL-3.0-only
// Site patterns for grants (21 section 2.2): exact origins or `https://*.site.tld`. No bare '*', no wildcard over a
// public suffix (`https://*.com`, `https://*.co.uk`, `https://*.blogspot.com`), no userinfo, http(s) only.
// A wildcard covers sub-domains of the registrable domain, not the registrable domain itself (the user lists both
// when both are meant). Everything here is pure and total: bad input returns null/false, never throws.

import { parse } from 'tldts'

/** 'https://mail.google.com' for any http(s) URL, else null. Host lower-cased, default port dropped. */
export function originOf(url: string | undefined | null): string | null {
  if (!url || typeof url !== 'string') return null
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.username || u.password) return null
    if (!u.hostname) return null
    return u.origin
  } catch {
    return null
  }
}

const WILDCARD_RE = /^https:\/\/\*\.([^/*?#\s]+)$/i

function registrableDomainOf(host: string): string | null {
  const r = parse(host, { allowPrivateDomains: true })
  if (!r.domain || r.isIp) return null
  return r.domain === host.toLowerCase() ? r.domain : null
}

/**
 * Normalises one user/model supplied site to either an exact origin or `https://*.example.com`.
 * Accepts bare hosts ("mail.google.com") and full URLs (the path is dropped). Returns null when invalid.
 */
export function normalizeSite(input: string): string | null {
  if (typeof input !== 'string') return null
  const raw = input.trim()
  if (!raw || raw.length > 300 || raw === '*' || /\s/.test(raw)) return null
  const wild = WILDCARD_RE.exec(raw) ?? (/^\*\.[^/*?#\s]+$/.test(raw) ? WILDCARD_RE.exec('https://' + raw) : null)
  if (wild) {
    const base = wild[1].toLowerCase()
    if (base.includes('*')) return null
    // The base must itself be a registrable domain (eTLD+1) so `*.com`, `*.co.uk`, `*.blogspot.com` are refused.
    return registrableDomainOf(base) === base ? `https://*.${base}` : null
  }
  if (raw.includes('*')) return null
  if (/^(javascript|data|file|about|chrome|devtools|blob|vbscript|ftp|mailto|view-source|ws|wss|acira|chrome-extension):/i.test(raw)) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
  return originOf(withScheme)
}

export function isValidSite(site: string): boolean {
  return normalizeSite(site) === site
}

/** Does one stored (normalised) site cover this origin? */
export function siteCovers(site: string, origin: string | null | undefined): boolean {
  if (!origin) return false
  const o = originOf(origin)
  if (!o) return false
  const wild = WILDCARD_RE.exec(site)
  if (wild) {
    const base = wild[1].toLowerCase()
    let host: string, protocol: string
    try {
      const u = new URL(o)
      host = u.hostname.toLowerCase()
      protocol = u.protocol
    } catch {
      return false
    }
    return protocol === 'https:' && host !== base && host.endsWith('.' + base)
  }
  return o === site
}

/** Is the requested site (exact origin or wildcard) wholly inside one of the granted sites? A wildcard is only inside the same wildcard. */
export function siteSubsumed(grantSites: readonly string[], requested: string): boolean {
  if (WILDCARD_RE.test(requested)) return grantSites.includes(requested)
  return anySiteCovers(grantSites, requested)
}

export function anySiteCovers(sites: readonly string[], origin: string | null | undefined): boolean {
  return sites.some(s => siteCovers(s, origin))
}

/** A host where clear-text http is ordinary (this computer, a private network address, the QA / dev names): the only place an https address may be corrected down to a granted http one. */
export function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.test') || h === '::1') return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

/** Origin of any URL for display ("mail.google.com"). */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** "Sites" cell in cards and the prompt: hosts only, wildcard kept as `*.example.com`. */
export function displaySite(site: string): string {
  const w = WILDCARD_RE.exec(site)
  if (w) return `*.${w[1].toLowerCase()}`
  return hostOf(site) || site
}

/** Write-lock key from the plan: `(profileId, eTLD+1)`. */
export function siteKey(profileId: string, url: string): string {
  const o = originOf(url)
  if (!o) return `${profileId}|`
  const host = new URL(o).hostname
  const r = parse(host, { allowPrivateDomains: false })
  return `${profileId}|${r.domain ?? host}`
}
