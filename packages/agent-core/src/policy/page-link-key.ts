// SPDX-License-Identifier: AGPL-3.0-only
// DEVICE ONLY. EFF-U5 (D5, RULED 14 Dec 2026 by the team): the two readings of an address the dispatcher needs to collect the provenance fact `addrSecretPageLink` (quarantine/egress-facts.ts
// keyIsPageOwn). Pure, no lists of sites, vendors or parameter names: the shapes are the ones policy/redaction.ts already hides.

import { redactPatterns } from './redaction'
import { EMAIL } from './urls'

/** The pattern kinds that are a key SHAPE (a JWT, an API-key format, a credential parameter of a link). A card, a one-time code, an IBAN, a recovery code or a PEM block is never one. */
const KEY_SHAPED: ReadonlySet<string> = new Set(['jwt', 'key', 'link'])

/** True when something in `text` is secret-shaped and EVERY such thing is a key shape (never a card, a one-time code, an IBAN, a recovery code or a PEM block). */
export function keyShapedOnly(text: string): boolean {
  const hits = redactPatterns(text).hits
  return hits.length > 0 && hits.every((h) => KEY_SHAPED.has(h))
}

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/**
 * True when what makes this address look like it carries a secret is key-shaped values and nothing else: no credentials in front of the host, no card number, no one-time code, no IBAN, no
 * recovery code, no PEM block (every pattern hit of the whole address is a key shape) and no e-mail address in a value, the path or the fragment.
 */
export function urlCarriesOnlyKeyShape(url: URL): boolean {
  if (url.username || url.password) return false
  if (!keyShapedOnly(url.href)) return false
  const hay = [...[...url.searchParams].map(([, v]) => v), url.hash.length > 1 ? url.hash.slice(1) : '', safeDecode(url.pathname)]
  return !hay.some((v) => v.length > 0 && EMAIL.test(v))
}

/**
 * The secret-shaped pieces of an address, as the text a page would show them: each query value, the fragment and each path segment that the pattern redaction changes on its own (a value is read with its
 * `name=` in front, so a credential parameter is seen the way the redaction sees it). Decoded and as written. Used to ask the run's text ledger whether any of them was READ on another origin or account.
 */
export function secretShapedPieces(url: URL): string[] {
  const out = new Set<string>()
  const add = (piece: string, probe: string): void => {
    if (piece.length >= 8 && redactPatterns(probe).text !== probe) {
      out.add(piece)
      out.add(encodeURIComponent(piece))
    }
  }
  for (const [k, v] of url.searchParams) add(v, `?${k}=${v}`)
  if (url.hash.length > 1) add(url.hash.slice(1), url.hash)
  for (const seg of safeDecode(url.pathname).split('/')) add(seg, seg)
  return [...out]
}
