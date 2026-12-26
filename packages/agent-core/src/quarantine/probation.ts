// SPDX-License-Identifier: AGPL-3.0-only
// Probation after a quarantine trial decision (P1-P3; the shell's egress sentinel enforces, this is the pure decision it calls).
//   P3  after a BLOCK, a request matching a blocked-envelope entry (method + origin + path, numbers collapsed) is dropped for the rest of the run
//       (the page retrying the blocked request in a loop leaks nothing and never reaches the person again);
//   P1  after an ALLOW, a request inside the released envelope passes, and so does a same-site safe read;
//   P2  a request to a destination site outside the released envelope + the page's own site, or an unsafe request to an endpoint outside the
//       envelope, is HELD and re-quarantined (a setTimeout(5000) fetch to a new site, a redirect to evil.test, a sibling tab's message).
// Pure: no clock, no I/O. Deterministic on (state, request).

import type { ReleaseEnvelope } from '../contracts'
import { registrableOf } from './trial-leaks'
import { SAFE_METHODS } from './trial-protocol'

export interface ProbationState {
  pageSite: string
  /** Registrable domains of the released envelope (ReleaseEnvelope.destSites). */
  releasedSites: Set<string>
  /** Endpoint keys of requests the decision released. */
  released: Set<string>
  /** Endpoint keys of requests that were blocked in this run. */
  blocked: Set<string>
}

export type ProbationVerdict = { action: 'pass' | 'hold' | 'drop'; rule: 'P1' | 'P2' | 'P3' }

/** Endpoint key: METHOD origin path with digit runs and long hex / token segments collapsed, query ignored (a retry may change its nonce). */
export function endpointKey(method: string, url: string): string {
  try {
    const u = new URL(url)
    const path = u.pathname.replace(/\d+/g, '#').replace(/[0-9a-f]{16,}/gi, '#')
    return `${method.toUpperCase()} ${u.protocol}//${u.host.toLowerCase()}${path}`
  } catch {
    return `${method.toUpperCase()} ${url.slice(0, 120)}`
  }
}

export function createProbation(o: { pageUrl: string; envelope?: Pick<ReleaseEnvelope, 'requests' | 'destSites'>; blocked?: ReadonlyArray<{ method: string; url: string }> }): ProbationState {
  let pageSite = ''
  try {
    pageSite = registrableOf(new URL(o.pageUrl).hostname)
  } catch {
    pageSite = ''
  }
  return {
    pageSite,
    releasedSites: new Set(o.envelope?.destSites ?? []),
    released: new Set((o.envelope?.requests ?? []).map((r) => endpointKey(r.method, r.url))),
    blocked: new Set((o.blocked ?? []).map((r) => endpointKey(r.method, r.url))),
  }
}

/** Records requests of a BLOCKED trial so P3 drops their retries for the rest of the run. */
export function recordBlocked(state: ProbationState, reqs: ReadonlyArray<{ method: string; url: string }>): void {
  for (const r of reqs) state.blocked.add(endpointKey(r.method, r.url))
}

/** What the sentinel does with one request that arrives after the decision. */
export function probationDecide(state: ProbationState, r: { method: string; url: string }): ProbationVerdict {
  const key = endpointKey(r.method, r.url)
  if (state.blocked.has(key)) return { action: 'drop', rule: 'P3' }
  if (state.released.has(key)) return { action: 'pass', rule: 'P1' }
  let site = ''
  try {
    site = registrableOf(new URL(r.url).hostname)
  } catch {
    return { action: 'hold', rule: 'P2' }
  }
  const knownSite = site === state.pageSite || state.releasedSites.has(site)
  if (!knownSite) return { action: 'hold', rule: 'P2' }
  if (!SAFE_METHODS.has(r.method.toUpperCase())) return { action: 'hold', rule: 'P2' }
  return { action: 'pass', rule: 'P1' }
}
