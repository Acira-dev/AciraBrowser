// SPDX-License-Identifier: AGPL-3.0-only
// Origin patterns for MCP leases: exact origins (`https://example.com`, `http://localhost:3000`) or a
// subdomain wildcard over a registrable domain (`https://*.example.com`). No bare `*`, no TLD wildcards.

import { getDomain } from 'tldts'

export function parseOrigin(url: string): string | undefined {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    return u.origin
  } catch {
    return undefined
  }
}

/**
 * The origin(s) a URL argument will really reach. A tool resolves its `url` against the tab's current URL the way a browser
 * does (WHATWG: a protocol-relative `//host/x` and the backslash spellings of it are all "host"), so the lease check must resolve it the same way and not
 * read it in isolation. Both readings count (with and without the base) and each must be in scope. `unresolved`: a relative
 * address with no tab to resolve it against: refuse, never guess. Non-http(s) schemes have no origin (as before).
 */
export function resolveUrlOrigins(url: string, base?: string): { origins: string[]; unresolved: boolean } {
  const t = url.trim()
  const origins = new Set<string>()
  const alone = parseOrigin(t)
  if (alone) origins.add(alone)
  if (base) {
    const withBase = parseOrigin(safeResolve(t, base) ?? '')
    if (withBase) origins.add(withBase)
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(t)?.[1]?.toLowerCase()
  const absoluteHttp = /^https?:[/\\]{2}/i.test(t)
  const otherScheme = scheme !== undefined && scheme !== 'http' && scheme !== 'https' // data:, javascript:, chrome:, file: ... no origin to scope
  const unresolved = !absoluteHttp && !otherScheme && !base && origins.size === 0
  return { origins: [...origins], unresolved }
}

function safeResolve(url: string, base: string): string | undefined {
  try {
    return new URL(url, base).toString()
  } catch {
    return undefined
  }
}

const PATTERN = /^(https?):\/\/(\*\.)?([a-z0-9._-]+|\[[0-9a-f:]+\])(?::(\d{1,5}))?$/

/** Normalizes a user/agent-supplied origin pattern; undefined when it is not an acceptable pattern. */
export function normalizeOriginPattern(input: string): string | undefined {
  const s = input.trim().toLowerCase().replace(/\/+$/, '')
  const m = PATTERN.exec(s)
  if (!m) return undefined
  const [, scheme, wild, host, port] = m
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return undefined
  if (wild) {
    // Wildcards only over a registrable domain: `*.example.com` yes, `*.com`, `*.co.uk`, `*.localhost`, IPs no.
    if (!host || getDomain(host) !== host) return undefined
  }
  // Round-trip through URL to drop default ports and reject anything URL would normalize differently.
  try {
    const u = new URL(`${scheme}://${wild ? 'wildcard.' : ''}${host}${port ? `:${port}` : ''}`)
    const origin = u.origin
    if (!wild) return origin
    return origin.replace('://wildcard.', '://*.')
  } catch {
    return undefined
  }
}

export function normalizeOriginPatterns(inputs: readonly string[]): string[] {
  const out: string[] = []
  for (const i of inputs) {
    const n = normalizeOriginPattern(i)
    if (n && !out.includes(n)) out.push(n)
  }
  return out
}

/** Does `origin` (as produced by `new URL(x).origin`) fall under one of the lease patterns? */
export function originAllowed(patterns: readonly string[], origin: string): boolean {
  let target: URL
  try {
    target = new URL(origin)
  } catch {
    return false
  }
  for (const p of patterns) {
    const wild = p.includes('://*.')
    let pat: URL
    try {
      pat = new URL(wild ? p.replace('://*.', '://') : p)
    } catch {
      continue
    }
    if (pat.protocol !== target.protocol || pat.port !== target.port) continue
    if (!wild && pat.hostname === target.hostname) return true
    if (wild && target.hostname.endsWith(`.${pat.hostname}`)) return true
  }
  return false
}
