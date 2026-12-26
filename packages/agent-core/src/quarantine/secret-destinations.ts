// SPDX-License-Identifier: AGPL-3.0-only
// Where a saved card was typed, it may be sent again. When the vault types a saved card into a payment frame (a cross-origin iframe of the shop: Stripe-style hosted fields, the shop's own
// payment host), the person has approved that exact frame (the card approval names it) and the browser has checked the field's own frame origin. The page then submits the order and
// the frame posts the card to its OWN origin to get a payment token. Without this, the sentinel sees "a registered secret / a card number going to another site" and blocks every
// iframe checkout (F7 / B5).
//
// The exception is as narrow as the fill (S3 security review, 16 Nov):
//   - keyed to (run, TAB, exact frame origin): the origin the vault typed the card into, in the tab it typed it in, never the merchant's top page and never another tab of the run;
//   - it covers only the CARD values the vault typed (number, grouped number, cardholder name): any other registered secret (a saved login password of the run, an API key) going to
//     that origin is still a foreign secret;
//   - it expires (GRANT_TTL_MS) and is forgotten at the end of the run (compose runEnded);
//   - scheme, host and port must match exactly (URL.origin); an opaque, file:, data: or about: origin is never allowed.

interface Grant {
  tabId?: string
  until: number
}

const GRANT_TTL_MS = 30 * 60_000
const allowed = new Map<string, Map<string, Grant>>() // runId -> exact origin -> grant
const cardValuesOf = new Map<string, Set<string>>() // runId -> the card values the vault typed (kept only as long as the run, like the guard's own secret registry)
const MAX_RUNS = 200
const MAX_ORIGINS = 16
const MAX_VALUES = 8

function originOf(value: string | undefined): string | undefined {
  try {
    const u = new URL(value ?? '')
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined
  } catch {
    return undefined
  }
}

/** The vault typed a saved card into a frame of this origin, in this tab, in this run. `values` = the card values it typed (so ONLY those are exempt). */
export function allowSecretEgress(runId: string, origin: string, opts: { tabId?: string; values?: readonly string[] } = {}, now: number = Date.now()): void {
  const exact = originOf(origin)
  if (!runId || !exact) return
  let map = allowed.get(runId)
  if (!map) {
    if (allowed.size >= MAX_RUNS) {
      const oldest = allowed.keys().next().value as string
      allowed.delete(oldest)
      cardValuesOf.delete(oldest)
    }
    allowed.set(runId, (map = new Map()))
  }
  if (map.size < MAX_ORIGINS || map.has(exact)) map.set(exact, { ...(opts.tabId ? { tabId: opts.tabId } : {}), until: now + GRANT_TTL_MS })
  if (opts.values?.length) {
    let set = cardValuesOf.get(runId)
    if (!set) cardValuesOf.set(runId, (set = new Set()))
    for (const v of opts.values) if (typeof v === 'string' && v.length >= 4 && set.size < MAX_VALUES) set.add(v)
  }
}

/** True when a request to this origin, from this tab, goes to a frame the vault typed a saved card into in this run (and the grant has not expired). */
export function secretEgressAllowed(runId: string, origin: string | undefined, tabId?: string, now: number = Date.now()): boolean {
  const exact = originOf(origin)
  if (!exact) return false
  const g = allowed.get(runId)?.get(exact)
  if (!g || g.until <= now) return false
  if (g.tabId !== undefined && g.tabId !== tabId) return false // bound to the tab the fill happened in; an unknown tab fails closed
  return true
}

/** The card values the vault typed in this run: the ONLY secrets the card-frame exception covers. */
export function cardSecretValues(runId: string): string[] {
  return [...(cardValuesOf.get(runId) ?? [])]
}

export function forgetSecretEgress(runId: string): void {
  allowed.delete(runId)
  cardValuesOf.delete(runId)
}
