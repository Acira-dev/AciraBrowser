// SPDX-License-Identifier: AGPL-3.0-only
// Pre-flight origin check for saved logins, mirrored in TypeScript so fill_saved_login can refuse a mismatch in
// facts() (before the person is asked to approve anything). The authoritative check runs again inside the
// trusted channel (desktop/agent/vault-fill.cjs with desktop/passwords/origin-match.cjs) after Windows Hello.
// Stricter than the browser's own autofill on purpose: only an exact origin, or an http login offered on the
// https page of the same host (default ports). Never a same-site (other subdomain) match.

export function normalizeHttpOrigin(value: string | undefined): string | null {
  if (typeof value !== 'string' || value.length > 4096) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password || !url.hostname) return null
    return url.origin
  } catch {
    return null
  }
}

function parts(origin: string): { scheme: string; host: string; port: string } {
  const url = new URL(origin)
  return {
    scheme: url.protocol,
    host: url.hostname.toLowerCase(),
    port: url.port || (url.protocol === 'https:' ? '443' : '80'),
  }
}

export type LoginMatch = 'exact' | 'upgrade'

export function loginOriginMatch(savedOrigin: string | undefined, pageUrl: string | undefined): LoginMatch | null {
  const saved = normalizeHttpOrigin(savedOrigin)
  const page = normalizeHttpOrigin(pageUrl)
  if (!saved || !page) return null
  const a = parts(saved)
  const b = parts(page)
  if (a.scheme === b.scheme && a.host === b.host && a.port === b.port) return 'exact'
  if (a.scheme === 'http:' && b.scheme === 'https:' && a.host === b.host && a.port === '80' && b.port === '443') {
    return 'upgrade'
  }
  return null
}

/** Hostname for display; empty when not a URL. */
export function hostOf(urlOrOrigin: string | undefined): string {
  try {
    return new URL(urlOrOrigin ?? '').host
  } catch {
    return ''
  }
}
