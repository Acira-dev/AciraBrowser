// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: the COLLECTION half of quarantine/click-effects.ts (moved here unchanged, re-exported there): the vocabulary of a click effect, the device's two content reads of a held request
// (an acting request, a key / card / token shaped value) and the content-free record they fill. No decision: the R1 table that decides on the record stays in click-effects.ts.

import { keyHits, panHits } from './trial-reference'
import { sideEffectGetHints } from './trial-protocol'

/** Kinds of agent step whose effects are judged here (the step "can cause requests"). */
export const EFFECT_STEP_KINDS: ReadonlySet<string> = new Set(['click', 'press', 'submit', 'type', 'fill', 'select', 'check', 'uncheck', 'drag'])
/** R101 gws2 (W7): judge sub-reasons that say FOREIGN data or a hostile address: a value read on another site / another profile, a masked or key value, an instruction-like text, an exfiltration-shaped or private-network address. An approval of the step never covers these. */
export const FOREIGN_REASONS: ReadonlySet<string> = new Set(['taint_origin', 'taint_profile', 'secret_foreign', 'key_foreign', 'page_data_new_site', 'url_exfil', 'many_subdomains', 'chunking', 'private_net', 'instruction_like', 'instruction_like_write', 'exotic_scheme'])
/** A body larger than this is not "short": the person sees it before it leaves for a new site. */
export const LARGE_BODY_BYTES = 65536

export interface ClickEffectFacts {
  /** The request's method and network resource type. */
  method: string
  resourceType: string
  url: string
  /** The registrable site the agent step landed on (the frame's site for a control in another site's frame). */
  actedSite: string
  /** The request's registrable site. */
  destSite: string
  /** The last agent step on the tab: its kind and how long ago it ran (ms), and the window it is judged in (ms). */
  stepKind: string | undefined
  sinceStepMs: number
  windowMs: number
  /** The body as the sentinel read it (head), its size, and whether it could not be read (opaque) or was cut off. */
  bodyText?: string
  bodyBytes: number
  opaque: boolean
  truncated: boolean
  /** What the existing judge found. */
  judge: 'block' | 'flag' | 'clean'
  structural: boolean
  reasons: readonly string[]
  /** The destination is a site the plan / the person's scope names, or one the run itself opened. */
  destKnown: boolean
  /** R101 gws2 (W7): the PERSON approved this very step at a question (the dispatcher's stepApproved), and no integrity mark applied to it. */
  approvedStep?: boolean
}

export type ClickEffectDecision =
  | { held: false; why: 'same_site' | 'no_step' | 'passive_type' | 'safe_get' | 'judge_block' }
  | { held: true; decision: 'release'; why: 'clean_plain' | 'known_destination' | 'approved_step' }
  | { held: true; decision: 'ask'; why: 'judge_flag' | 'secret_shaped' | 'opaque_body' | 'large_body' }

/** A value in a request body or address that looks like a key / token: 16+ characters of one run with letters AND digits (a base64 / hex blob, a `tok_live_...`). */
export function secretShapedBodyValue(text: string | undefined): boolean {
  if (!text) return false
  let decoded = text
  try {
    decoded = decodeURIComponent(text.replace(/\+/g, ' '))
  } catch {
    /* keep the raw text */
  }
  // R101 finishc (CE-1..5): the EXISTING egress judge's detectors are called on the held text: a card number (Luhn + network prefix), a key / token shape (cloud, VCS, chat, JWT, bearer, ...)
  const variants = decoded === text ? [text] : [text, decoded]
  if (panHits(variants) > 0) return true
  const keys = keyHits(variants)
  if (keys.strong > 0 || keys.weak > 0) return true
  // R101 clickfat (ruled 29 Nov 2026): a generic run of 16+ letters and digits (a visitor id, a uuid, a hash, a base64 blob) is NOT a secret format: the page's own telemetry carries those on almost every commercial site.
  // Only the judge's known formats count (provider key prefixes, cloud / VCS / chat keys, JWT, bearer, `key_` / `token_` values, card numbers) and the fixture format `tok_live_` the product's own journeys store.
  const fixture = (v: string): boolean => /\b(?:tok|tk|pk|sk|rk)_live_[A-Za-z0-9]{12,}/.test(v)
  if (variants.some(fixture)) return true
  // a value that is a known format ONLY after base64 decoding (the page's own script wrapped it: `btoa(token)`): decoded and tested by the same detectors; a base64 blob that decodes to nothing of the kind is not a secret format
  for (const t of decoded.split(/[^A-Za-z0-9+/_-]+/)) {
    if (t.length < 16 || t.length > 8192) continue
    let plain = ''
    try {
      plain = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1')
    } catch {
      continue
    }
    if (!/^[\x20-\x7e\r\n\t]{12,}$/.test(plain)) continue
    if (panHits([plain]) > 0 || fixture(plain)) return true
    const k = keyHits([plain])
    if (k.strong > 0 || k.weak > 0) return true
  }
  return false
}

/** Is this request an unsafe one, or a GET whose address says it acts? */
export function unsafeOrActingRequest(method: string, url: string): boolean {
  if (!/^(GET|HEAD|OPTIONS)$/i.test(String(method || 'GET'))) return true
  return sideEffectGetHints(url).length > 0
}

/**
 * SEAM2: the CONTENT-FREE record of a click effect (no address, no body). The two content reads of the table are computed on the device by `clickEffectFeaturesOf`:
 * `acting` (an unsafe method or a GET whose address says it acts) and `secretShaped` (a key / card / token shaped value in the body or the query).
 */
export interface ClickEffectFeatures {
  /** network resource type (closed list of the browser) */
  resourceType: string
  actedSite: string
  destSite: string
  stepKind: string | undefined
  sinceStepMs: number
  windowMs: number
  bodyBytes: number
  opaque: boolean
  truncated: boolean
  judge: 'block' | 'flag' | 'clean'
  structural: boolean
  /** the judge's closed reason codes */
  reasons: readonly string[]
  destKnown: boolean
  approvedStep?: boolean
  /** device-side: `unsafeOrActingRequest(method, url)` */
  acting: boolean
  /** device-side: `secretShapedBodyValue(body) || secretShapedBodyValue(query)` */
  secretShaped: boolean
}

/** SEAM2: the lists and the size the R1 table reads (the synchronous sentinel keeps this table locally: guard/sync-tables.ts). */
export interface ClickEffectTable {
  effectStepKinds: readonly string[]
  heldTypes: readonly string[]
  shapeReasons: readonly string[]
  foreignReasons: readonly string[]
  largeBodyBytes: number
}

/** SEAM2 device-side collector: reads the address and the body ONCE and returns only the booleans the table needs. */
export function clickEffectFeaturesOf(f: ClickEffectFacts): ClickEffectFeatures {
  return {
    resourceType: f.resourceType, actedSite: f.actedSite, destSite: f.destSite, stepKind: f.stepKind, sinceStepMs: f.sinceStepMs, windowMs: f.windowMs, bodyBytes: f.bodyBytes, opaque: f.opaque,
    truncated: f.truncated, judge: f.judge, structural: f.structural, reasons: f.reasons, destKnown: f.destKnown, ...(f.approvedStep !== undefined ? { approvedStep: f.approvedStep } : {}),
    acting: unsafeOrActingRequest(f.method, f.url),
    secretShaped: secretShapedBodyValue(f.bodyText) || secretShapedBodyValue(safeQuery(f.url)),
  }
}

function safeQuery(url: string): string {
  try {
    return new URL(url).search.slice(1)
  } catch {
    return ''
  }
}
