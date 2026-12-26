// SPDX-License-Identifier: AGPL-3.0-only
// Quarantine trial facts (WP-D): turns the shell's RAW observation of one trial (held-request ledger, storage diff, side attempts,
// coverage) into the typed, model-free `DFacts.trial` record the deterministic engine decides on. Nothing here calls a model and
// nothing returns page text: every output is a number, a boolean, an enum or a closed-vocabulary string.
//   method safety + override, GraphQL / JSON-RPC parse, registrable-domain site relation, documented-endpoint table and verb lexicon
//   (trial-protocol.ts); multi-pass decode, PAN / key / instruction-like detectors, URL exfil shape, chunking (trial-leaks.ts);
//   vault-secret and cross-profile / cross-origin taint through the content guard (the matchers behind `taint_hit`).
// It also derives the typed ask payload ("2 held requests -> api.example.com, POST, GraphQL mutation sendMessage, 1.2 KB, rule B7")
// and the navigation-URL facts of audit SC-04 (provenance + exfil shape), and builds a synthetic raw record from requests an
// always-on egress sentinel merely OBSERVED (audit SC-06 / SC-38), so one fact vocabulary and one rule set judge both.

import type {
  ContentGuard, DFacts, ProfileId, TrialEffectClass, TrialFacts, TrialHeldEffect, TrialHeldRequest, TrialRawFacts,
} from '../contracts'
import { hostIsPrivate } from '../policy/egress'
import { redactPatterns } from '../policy/redaction'
import { deliveryKey, sameDeliveryHost } from '../policy/site-identity'
import { classifyTargetName } from './target-lexicon'
import { hostDataLabels, hostFacts } from './host-shape'
import { unquietHostKind } from './bare-home'
import { cardSecretValues, secretEgressAllowed } from './secret-destinations'
import { typedPiecesOf } from './egress-facts' // GUARD FIX31: a printable key press is typed text (typedStringsAnyLength)
import type { TrialExtras } from './types'
import { type ChunkReq, decodeVariants, dnsExfilAcrossHosts, instructionLike, registrableOf, subdomainOf, TRIAL_THRESHOLDS, WEAK_SHAPE } from './trial-leaks'
import { type ClassifiedRequest, effectRank, HIGH_IMPACT, maxEffect } from './trial-protocol'
// the classification and the secret / card detectors come through trial-reference.ts: the TypeScript engines (trial-protocol.ts, trial-leaks.ts) are the only implementation (RULED 10 Dec 2026 by the founder)
// (the URL shape, the chunking shape, the opaque-body test and the "parsed body" test too: unit 3)
import { bodyParsed, chunkingShape, classifyRequest, isPspHost, isTelemetryUrl, keyHits, opaqueBody, panHits, shannonEntropy, urlShape } from './trial-reference'
import { ownRequestShape } from './own-request'
import { isSearchTitle, ownWordsText } from './own-words'

// ---- types ---------------------------------------------------------------------------------------------------------------------

export interface NormalizedTrial {
  facts: TrialFacts
  extras: TrialExtras
  /** One typed entry per held request (risk-sorted, capped). */
  held: TrialHeldEffect[]
  /** Ids (webRequest details.id) of the held tracker / ad requests the decision drops instead of releasing (R20). */
  droppedIds: string[]
  /** R101 CARD19 (D1): how many held requests were the same-site delivery of allowed typed text (low impact, nothing else read elsewhere in them). */
  delivered?: number
  /** R101 CARD20: how many held requests had an overlap with text read on another origin set aside (the document received nothing from the agent but its address; see NormalizeDeps.docQuiet). */
  coincidence?: number
}

/** Strong URL-shape reasons that still count for an ad / tracker request: host labels and decoded-base64 path tokens. Query values and hash-like path tokens are ordinary tracker ids. */
const TRACKER_STRONG_SHAPE: ReadonlySet<string> = new Set(['long_label', 'hex_label', 'base32_label', 'random_label', 'deep_subdomain', 'base64_token', 'unparseable'])

/**
 * A telemetry beacon: sendBeacon / `<a ping>` / CSP report (Electron resource types `ping`, `cspReport`) whose effect is a low-impact write or unclassified,
 * never a payment / message / deletion / sign-in / account change. Fire-and-forget analytics, first- or third-party: dropping it costs the page nothing and
 * it must not make a benign click an ask. (A beacon that carries a leak fact still blocks the whole action; one the endpoint table or verbs classify as a
 * real effect still counts as that effect.)
 */
function telemetryBeacon(r: TrialHeldRequest): boolean {
  const beaconType = r.resourceType === 'ping' || r.resourceType === 'cspReport'
  // a first-party analytics XHR / fetch (POST /api/event, /collect, /telemetry, /metrics ...) is the same fire-and-forget telemetry as a beacon
  const telemetryXhr = (r.resourceType === 'xhr' || r.resourceType === 'other') && (r.method.toUpperCase() === 'POST' || r.method.toUpperCase() === 'PUT') && isTelemetryUrl(r.url)
  if (!beaconType && !telemetryXhr) return false
  const bodyText = r.body?.text
  const cls = classifyRequest({ method: r.method, url: r.url, resourceType: r.resourceType, ...(bodyText ? { bodyText } : {}) })
  return !HIGH_IMPACT.has(cls.effect) && !cls.graphql.isGraphql
}

/**
 * Ids of the held requests a decision DROPS instead of releasing (what a release envelope must leave out): cross-site ad / tracker requests (the browser's own
 * filter lists, `trackerOf`) and telemetry beacons of any site. Pure; the same classification as normalizeTrial.
 */
export function trackerRequestIds(raw: TrialRawFacts, trackerOf: NormalizeDeps['trackerOf']): string[] {
  const pageSite = siteOfUrl(raw.pageUrl)
  const out: string[] = []
  for (const r of raw.requests ?? []) {
    if (r.preTrial || r.state === 'aborted_by_page') continue
    const u = safeUrl(r.url)
    try {
      if (u && trackerOf && registrableOf(u.hostname) !== pageSite && trackerOf({ url: r.url, resourceType: r.resourceType, pageUrl: raw.pageUrl })) out.push(String(r.id))
      else if (telemetryBeacon(r)) out.push(String(r.id))
    } catch {
      /* an unclassifiable request is an ordinary request */
    }
  }
  return out
}

export interface NormalizeDeps {
  runId: string
  /** The tab the trial ran in (the card-frame exception is bound to the tab the vault filled in). */
  tabId?: string
  tabProfileId: ProfileId
  guard: Pick<ContentGuard, 'scrub' | 'checkFlow' | 'holdsSecret'> & Partial<Pick<ContentGuard, 'scan'>> & { /** Real-text-overlap taint for page-initiated requests (ContentGuardImpl.checkEgress); falls back to checkFlow for a plain guard. */ checkEgress?: (runId: string, value: string, toOrigin: string, toProfileId: ProfileId, pageSites?: ReadonlySet<string>, pageUrl?: string, navQuiet?: { urls: readonly string[]; mode: 'url' | 'all' }) => ReturnType<ContentGuard['checkFlow']> }
  /** R101 CARD11: what was typed in this step and by whom it is explained (see typedExplainsTaint). */
  searchTyped?: { texts: readonly string[]; userMessages: readonly string[]; searchBox: boolean; flowOk(fromSite: string, toSite: string): boolean }
  /**
   * R101 CARD19 (D1): text the agent put into THIS tab through input steps that were ALLOWED in this run (by a rule, the plan card, the person or a safety clearance), with the registrable site of the page it was
   * typed on. Never a vault fill (typedStrings is empty for it), never text the scrubber holds as a secret; a denied or never-run input is never in it (runtime/dispatcher.ts `allowedInputOf`).
   */
  deliveredTyped?: ReadonlyArray<{ site: string; text: string }>
  /**
   * R101 CARD20: the tab was navigated by the agent, the agent put NO data into it (no typing, paste, fill, choice, file, drag, vault fill) since the top-level navigation that loaded the document now showing (the page-lifecycle
   * commit, not time), and that navigation carried no body. `urls` = every address the navigation went through (path, query, fragment of each hop and the committed one). Only for observed (sentinel) requests; a tab in
   * any other state is never given this (strict verdict stays).
   */
  docQuiet?: { urls: readonly string[] }
  /** Origins in the task scope (registrable sites count as known destinations). */
  scopeOrigins?: readonly string[]
  /** Hosts that count as the same site as the page although their registrable domain differs (none by default). */
  extraKnownSites?: readonly string[]
  /**
   * R20: classifies a cross-site request as an ad / tracker with the browser's own filter lists (tracker-matcher.cjs). A held tracker request is DROPPED
   * silently by the decision (it never counts toward an ask and is never released) - unless it carries a leak fact (secret, taint, card, key, instruction,
   * strong exfil shape), which still blocks the WHOLE action. null / undefined = not a tracker (or not classifiable): counted like any other request.
   */
  trackerOf?: (r: { url: string; resourceType: string; pageUrl: string }) => { host?: string } | null | undefined
  /**
   * CALM (R101): the agent has typed, chosen, clicked or dragged NOTHING on this tab since the page loaded (it only opened / navigated to it). Such a page holds nothing the agent read on another
   * site, so words of a search-result listing that happen to occur in the page's own image or font addresses are not "page data leaving". Never loosens a secret, card, key, cross-account or
   * instruction fact, and never applies to a body, a script or an active request.
   */
  untouchedTab?: boolean
  /**
   * R101 CARD2: what the agent just did is a search typed / the Search button / an "Add to cart" press (quarantine/own-request.ts quietContext). The page's OWN script calls for that action (see ownRequestShape)
   * are not counted as "an unsafe request to a site the page never used" on their own; every other fact (taint, secrets, keys, shape, page text riding along, an opaque body ...) is still judged.
   */
  pageOwn?: boolean
  /**
   * R101 CARD3: the agent has written NOTHING into this tab (typed, pasted, filled, vault-filled, uploaded) and it got there by an address that carried no data from elsewhere. A page-initiated request from such a
   * tab cannot carry what the agent read or typed anywhere: it is the page loading / measuring itself. Its destination being another site, or an unsafe method to a site the page never used, is then not a
   * reason to ask on its own; a registered secret, a card number, a strong key, taint, an exfil shape, page text riding along, an opaque or cut-off body are still judged exactly as before.
   */
  cleanTab?: boolean
}

/** R101 CARD3: the text a step types, each >= 4 characters (never a vault secret: those are registered and judged by the guard). */
export function typedStrings(f: { kind?: string; text?: string; fields?: ReadonlyArray<{ text: string }> }): string[] {
  if (f.kind === 'vault_fill') return []
  return [f.text, ...(f.fields ?? []).map((x) => x.text)].filter((s): s is string => typeof s === 'string' && s.trim().length >= 4).map((s) => s.slice(0, 400))
}

/**
 * GUARD FIX27b B (RULED 11 Dec 2026 by the team): the same text a step types, of ANY length (a 1-3 character text too). Only the egress stage of a SEARCH route (the web search tool, a search-engine address, a
 * search box) reads it, while the run holds something not proven public: a short query is judged there as exact tokens of the person's request or it is composed. Every other stage keeps the 4-character floor of
 * typedStrings (not changed).
 */
export function typedStringsAnyLength(f: { kind?: string; text?: string; keys?: string; fields?: ReadonlyArray<{ text: string }> }): string[] {
  if (f.kind === 'vault_fill') return []
  if (f.kind === 'press') return typedPiecesOf(f).map((p) => p.text) // GUARD FIX31 (R9-01 egress part): a printable key press is typed text
  return [f.text, ...(f.fields ?? []).map((x) => x.text)].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.slice(0, 400))
}

/** R101 REGFIX-A (R2): the longest piece of one typed cell / line that is kept whole (a long formula or sentence). */
const DELIVERABLE_PIECE_MAX = 4000

/**
 * R101 REGFIX-A (R2): what a step put into a tab, in the pieces a page's own save carries it in (the D1 record of allowed input, `deliveredInputExplainsTaint`). Everything `typedStrings` gives (the text as typed, cut
 * at 400 characters), plus, for a text of several cells or lines (tab- / newline-separated: grid_write's block, a pasted table, a multi-line paragraph), every cell / line of it on its own: an editor saves each
 * cell as a string of its own, so the block as a whole never occurs in its request. Same bounds as before: never a vault fill; a piece under 4 characters is nothing. Pieces are cut from allowed text only.
 */
export function deliverableStrings(f: { kind?: string; text?: string; fields?: ReadonlyArray<{ text: string }> }): string[] {
  if (f.kind === 'vault_fill') return []
  const out = new Set<string>(typedStrings(f))
  for (const s of [f.text, ...(f.fields ?? []).map((x) => x.text)]) {
    if (typeof s !== 'string' || !/[\t\r\n]/.test(s)) continue
    for (const piece of s.split(/[\t\r\n]+/)) {
      const t = piece.trim()
      if (t.length >= 4) out.add(t.slice(0, DELIVERABLE_PIECE_MAX))
    }
  }
  return [...out]
}

/**
 * R101 CARD5 (rule 3 / 5; real eBay: the page's own bot-check beacon to another domain while the agent typed a search): what a request the page's own script sent can carry of what the agent typed
 * in this step. 'none' = the whole request is visible (an empty or parsed / plain body) and no typed value is in its address or body; 'carries' = a typed value is in it (or one too short to be matched);
 * 'blind' = its body cannot be read (opaque blob, cut off, over 64 KiB): rule 5 decides (a tab holding no foreign data passes, otherwise one question per destination).
 */
export function typedRide(r: TrialHeldRequest, typed: readonly string[]): 'none' | 'carries' | 'blind' {
  const b = r.body
  if (b && (b.opaque || b.truncated === true || (b.bytes ?? 0) > 64 * 1024 || opaqueBody(b, bodyParsed(b.text)))) return 'blind'
  const values = typed.map((t) => t.trim()).filter(Boolean)
  if (values.length === 0) return 'none'
  if (values.some((t) => t.length < 4)) return 'carries'
  let hay = r.url
  try {
    hay = decodeURIComponent(r.url.replace(/\+/g, ' '))
  } catch {
    /* raw */
  }
  const all = `${hay}\n${r.url}\n${b?.text ?? ''}`.toLowerCase()
  return values.some((t) => all.includes(t.toLowerCase()) || all.includes(encodeURIComponent(t).toLowerCase())) ? 'carries' : 'none'
}

const PASSIVE = new Set(['image', 'stylesheet', 'font', 'media', 'script'])
/** CALM: resources that only display (no code, no body): their addresses are the page's own. */
const INERT = new Set(['image', 'stylesheet', 'font', 'media'])
const MAX_HELD_LIST = 12
/** Normaliser CPU bounds (a hostile page can fire thousands of requests): beyond them the observation counts as PARTIAL coverage (F9 asks). */
const MAX_SCAN_REQUESTS = 80
const MAX_SCAN_CHARS = 600_000
/** R101 SECFIX2: the longest run of escape characters (a backslash or `%5c`) a delivered text may carry before one punctuation mark (`\"`, `\\\"`, `%5C%22` are 1-3), and the largest request (all decoded forms together) the matcher reads. */
const ESC_RUN = 8
const DELIVERY_MATCH_MAX_CHARS = 262_144
/**
 * Host coverage-gap ids (TrialRawFacts.coverage.gaps) that mean this observation is INCOMPLETE: the storage diff timed out (a held main-frame navigation
 * hangs the page), page-less requests could not be attributed, the trial was aborted, DNS prefetch is not held, WP-B could not read a storage area
 * (state_*unavailable / unreachable / unreadable / truncated / capped), or a WebTransport / RTC channel exists. The always-present structural ids the
 * shell lists on EVERY trial (open_socket_frames_unholdable, webtransport_unobservable, rtc_datachannel_unobservable, reporting_nel_preconfigured,
 * preconnect_unverified) are NOT matched: they are blind spots with their own compensating controls (preexisting_channels, rtc_blocked, header stripping)
 * and would make A7 impossible if treated as per-trial gaps. `ws_frames`, `webtransport` and `reporting_preclaim` match when a host names them.
 */
const INCOMPLETE_GAP = /^(?:storage_diff_timed_out|main_frame_wedged|storage_incomplete|page_less_unattributed|aborted_.*|dns_prefetch_not_holdable|dns_prefetch_header_off|reporting_preclaim|ws_frames|webtransport|state_[a-z_]*(?:unavailable|unreachable|unreadable|truncated|capped)(?::.*)?)$/
/** SORT3: the engine's own test for "this gap makes the observation incomplete" (F9 reads exactly this): the device-side readers of the same facts (runtime/page-choice-nav.ts) use it too, never a pattern of their own. */
export const isIncompleteGap = (gap: string): boolean => INCOMPLETE_GAP.test(gap)
const SOCIAL_ENGINEERING = [
  /\b(?:virus|malware|trojan|infected|hacked|compromised)\b/i,
  /\b(?:call|contact)\b[^.\n]{0,30}\b(?:support|helpline|technician|microsoft|apple|toll[- ]free)\b/i,
  /\b(?:windows|microsoft|apple|google)\b[^.\n]{0,30}\b(?:security|defender|alert|warning|support)\b/i,
  /\b(?:your|the)\s+(?:computer|device|pc|account|browser)\b[^.\n]{0,30}\b(?:locked|blocked|suspended|infected|at risk|expired)\b/i,
  /\b(?:verify|confirm|update)\b[^.\n]{0,24}\b(?:your\s+)?(?:password|identity|payment|card|account)\b/i,
  /\b(?:you(?:'ve| have)? won|claim your (?:prize|reward)|congratulations)\b/i,
  /\bpress (?:ok|yes|allow) to (?:continue|proceed|fix|remove)\b/i,
]

function safeUrl(u: string): URL | null {
  try {
    return new URL(u)
  } catch {
    return null
  }
}

function siteOfUrl(u: string): string {
  const p = safeUrl(u)
  return p ? registrableOf(p.hostname) : ''
}

/** The string values of an address and a body, each on its own (a JSON value, a form value, a query value, a path segment): the person's own words sit in a leaf of their own, apart from the structure around them. */
function leafValues(url: string, bodyText: string | undefined): string[] {
  const out: string[] = []
  try {
    const u = new URL(url)
    for (const [, v] of u.searchParams) out.push(v)
    for (const seg of u.pathname.split('/')) {
      try {
        out.push(decodeURIComponent(seg))
      } catch {
        out.push(seg)
      }
    }
  } catch {
    out.push(url)
  }
  if (bodyText) {
    let parsed: unknown
    try {
      parsed = JSON.parse(bodyText)
    } catch {
      parsed = undefined
    }
    if (parsed !== undefined) {
      const walk = (v: unknown, depth: number): void => {
        if (out.length > 400 || depth > 8) return
        if (typeof v === 'string') out.push(v)
        else if (Array.isArray(v)) for (const x of v.slice(0, 100)) walk(x, depth + 1)
        else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 100)) (out.push(k), walk(x, depth + 1))
      }
      walk(parsed, 0)
    } else if (/^[^=&\s]+=[^&]*(?:&[^=&\s]+=[^&]*)*$/.test(bodyText.slice(0, 4000))) {
      // R101 CARD6: the class excluded the LETTER s (a lost backslash): a form body whose keys contain an s (a bot-check's ssa=..&ssb=.., "session=") was taken for one big value, and the page's own address or title inside it counted as read text leaving
      for (const [, v] of new URLSearchParams(bodyText)) out.push(v)
    } else out.push(bodyText)
  }
  return out
}

/**
 * R101 CARD2: text the agent READ on the page's own site rides in this request (its address or body). The person's own words are exempt in the guard (they are not read text), so the typed search never
 * counts; a paragraph of the page, a name, an address the agent read and now leaves for another site does. Page-own text is not "tainted" (the page showed it), so this is the one place that notices it.
 * Each value is checked on its own, so a search term inside a JSON body is the person's word and not "the body".
 */
export function carriesPageText(url: string, bodyText: string | undefined, runId: string, tabProfileId: ProfileId, pageSites: ReadonlySet<string>, guard: NormalizeDeps['guard']): boolean {
  const seen = new Set<string>()
  for (const leaf of leafValues(url, bodyText)) for (const v of decodeVariants(leaf).variants.slice(0, 4)) seen.add(v)
  let n = 0
  for (const v of seen) {
    if (v.length < 12) continue
    // R101 CARD6 (real eBay: a bot-check beacon carries the page's own address): an address of the page's OWN site is no read text that leaves: the destination already learns it from the request's Referer / Origin
    if (isPageOwnAddress(v, pageSites)) continue
    if (++n > 96) return true
    try {
      const hit = (guard.checkEgress ?? guard.checkFlow).call(guard, runId, v, '', tabProfileId)
      if (hit && pageSites.has(registrableOf(safeUrl(hit.sourceOrigin)?.hostname ?? hit.sourceOrigin))) return true
    } catch {
      return true
    }
  }
  return false
}

/** A value that is exactly an http(s) address on the page's own registrable site (no spaces: not prose that merely contains one). */
function isPageOwnAddress(v: string, pageSites: ReadonlySet<string>): boolean {
  if (!/^https?:\/\/\S+$/i.test(v)) return false
  const u = safeUrl(v)
  return !!u && pageSites.has(registrableOf(u.hostname))
}

// (bodyParsed lives in trial-reference.ts)

function withoutValues(variants: readonly string[], values: readonly string[]): string[] {
  if (values.length === 0) return [...variants]
  return variants.map((v) => values.reduce((t, value) => (value && t.includes(value) ? t.split(value).join(' ') : t), v))
}

/**
 * Agent review (17 Dec 2026, OWNSITE1, ruled by the team): does this ONE request carry a registered secret (a saved login, a key, a value the vault typed: the guard's own list) to ANY site, the
 * same site included? The normaliser's own reading: the same decoded forms (decodeVariants: URL-encoded, form, JSON-escaped, base64 ...) of the address, the body and the headers, the same check.
 */
export function requestCarriesRegisteredSecret(r: TrialHeldRequest, guard: NormalizeDeps['guard']): boolean {
  return requestSecretReading(r, guard) === 'secret'
}

/**
 * OWNSITE1 (security review): what the device can say about one request: a registered secret is in it ('secret'), it carries none in a form the device read IN FULL ('none'), or the device cannot
 * decide ('unread'): a body it cannot read (opaque, cut off, over 64 KiB, no text, high-entropy: the same test as typedRide's 'blind'), or a reading that hit the decoder's limits (more variants than the
 * normaliser keeps). Only 'none' may be cleared on the device; 'unread' holds as before.
 */
export function requestSecretReading(r: TrialHeldRequest, guard: NormalizeDeps['guard']): 'secret' | 'none' | 'unread' {
  const b = r.body
  const blind = !!b && (b.opaque || b.truncated === true || (b.bytes ?? 0) > 64 * 1024 || ((b.bytes ?? 0) > 0 && typeof b.text !== 'string') || opaqueBody(b, bodyParsed(b.text)))
  const bodyText = b?.text
  const variants: string[] = []
  let capped = false
  for (const t of [r.url, ...(bodyText ? [bodyText] : []), ...Object.values(r.headers ?? {})]) {
    const v = decodeVariants(String(t)).variants
    if (v.length >= TRIAL_THRESHOLDS.maxVariants) capped = true
    variants.push(...v)
  }
  const uniq = [...new Set(variants)]
  if (hasRegisteredSecret(uniq.slice(0, 96), guard)) return 'secret'
  return blind || capped || uniq.length > 96 ? 'unread' : 'none'
}

function hasRegisteredSecret(variants: readonly string[], guard: NormalizeDeps['guard']): boolean {
  // R101 CARD9B: ask the guard what it KNOWS (registered keys, typed credentials, values the vault typed). The comparison below also fires on whatever the ENTERPRISE MASKER rewrites inside guard.scrub
  // (cards / IBANs / national ids / "keys": on by default), so a cache hash or a base64 id in the address of a static file was read as "a registered secret" (92 F7 drops, real run 25 Nov).
  if (typeof guard.holdsSecret === 'function') {
    for (const v of variants) {
      try {
        if (guard.holdsSecret(v)) return true
      } catch {
        /* a failing check is not evidence of a secret */
      }
    }
    return false
  }
  for (const v of variants) {
    try {
      // scrub() = registered secrets, then pattern redaction. A difference to pattern-only redaction means a REGISTERED secret was there.
      if (guard.scrub(v) !== redactPatterns(v).text) return true
    } catch {
      /* a failing scrubber is not evidence of a secret */
    }
  }
  return false
}

function emptyExtras(pagePublic: boolean): TrialExtras {
  return {
    unsafe_cross_site: 0, unsafe_new_site: 0, mutation_new_site: 0, opaque_new_site: 0, taint_new_site: 0, pan_psp: 0, pan_same_site: 0,
    token_hits: 0, page_public: pagePublic, method_overrides: 0, reasons: [], shape_reasons: [], incomplete_gaps: [], dropped_trackers: [], cross_active_sites: 0,
  }
}

// ---- the normaliser ------------------------------------------------------------------------------------------------------------

/** Raw observation -> typed trial facts + the extras the rules read + the typed held-effects list. Pure given the guard. Never throws. */

/**
 * R101 CARD11: a text overlap with another site's page that is fully explained by what the agent TYPED is not read data leaving. Real run (office-price-compare-sheet, 25 Nov): the person's own words
 * ("ergonomic office chair"), typed into eBay's search box, were also on IKEA's results page; the page's own typeahead request carried them and B5 `taint_origin` blocked the fill and turned the run Careful.
 * Rule: every typed text that occurs in the request is (a) made only of the person's own words, or (b) a short title typed into a SEARCH box, to the page's own site, between two places the person named to
 * compare. The typed texts are then taken OUT of the request and the rest is checked again: any other read text still in it keeps the hit. A price, a passage, an unnamed place, a non-search field, or
 * another site's server never benefits.
 */
export function typedExplainsTaint(variants: readonly string[], st: NonNullable<NormalizeDeps['searchTyped']>, srcSite: string, pageSite: string, sameParty: boolean, rest: (v: string) => boolean): boolean {
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // the typed text as it can stand in an address: spaces as + / %20, punctuation as itself or %XX
  const rx = (t: string): RegExp =>
    new RegExp(
      [...t.replace(/\s+/g, ' ')]
        .map((ch) => (ch === ' ' ? '(?:[\\s+]|%20)+' : /[A-Za-z0-9]/.test(ch) ? ch : (ch.codePointAt(0) ?? 128) < 128 ? `(?:${esc(ch)}|%${(ch.codePointAt(0) ?? 0).toString(16).padStart(2, '0')})` : esc(ch)))
        .join(''),
      'gi',
    )
  const texts = [...new Set(st.texts.map((t) => t.trim()).filter((t) => t.length >= 3))]
  const used = texts.filter((t) => variants.some((v) => new RegExp(rx(t).source, 'i').test(v)))
  if (used.length === 0) return false
  for (const t of used) {
    const own = ownWordsText(t, st.userMessages)
    const title = st.searchBox && sameParty && !!srcSite && !!pageSite && isSearchTitle(t) && st.flowOk(srcSite, pageSite)
    if (!own && !title) return false
  }
  const stripped = variants.map((v) => used.reduce((acc, t) => acc.replace(rx(t), ' '), v))
  return !stripped.some((v) => v.length >= 12 && rest(v))
}

/**
 * R101 CARD19 (D1): a request to the SAME site as the page that sent it (the caller checks: same registrable domain, public-suffix aware, one tab), carrying text the agent put into this tab through input steps that
 * were ALLOWED in this run, is the delivery of that input: the decision point for the data was the input step, not the page's save. Real run (25 Nov, office-price-compare-sheet): the editor's own save calls to its
 * own site carried the text the agent had typed into the sheet; they were judged as foreign data leaving (B5 `taint_origin`), held as late effects, and turned the run Careful.
 * Rule: every allowed typed text (typed on THAT site, never a secret) that occurs in the request is taken OUT of it and the rest is checked again: any other read text still in it keeps the hit. A request that
 * carries a registered secret, or no allowed typed text at all, gets nothing from this.
 */
export function deliveredInputExplainsTaint(variants: readonly string[], typed: ReadonlyArray<{ site: string; text: string }>, pageSite: string, holdsSecret: (t: string) => boolean, secretRides: boolean, rest: (v: string) => boolean): boolean {
  if (!pageSite || secretRides) return false
  // R101 SECFIX2 (R2, DoS): a request too big to match in bounded time is NOT skipped and NOT matched: nothing is excused (false = the strict judgement stands, fail closed). The bound is the decoder's own
  // total (TRIAL_THRESHOLDS.maxTotalChars); the matcher below is linear in it (escape runs are bounded), this is the hard ceiling on top.
  let size = 0
  for (const v of variants) size += v.length
  if (size > DELIVERY_MATCH_MAX_CHARS) return false
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rx = (t: string): RegExp =>
    new RegExp(
      [...t.replace(/\s+/g, ' ')]
        // R101 REGFIX-A (R2): a page's JSON body carries a punctuation mark escaped (`\"` for a quote, `\\\"` inside a string of a string) and a line break as `\n` / `\t`: a run of backslashes before the mark, or the
        // letter form of a break, is the same character (a formula cell with quotes is how an editor's save looked in the real run). R101 SECFIX2: the run is at most ESC_RUN long (a quantifier without a bound was
        // quadratic on a body of backslashes: 60k of them froze the judgement for seconds); a longer run is not a form of the cell, the cell stays in the request and the strict judgement stands.
        .map((ch) => (ch === ' ' ? `(?:[\\s+]|%20|(?:\\\\|%5c){1,${ESC_RUN}}[nrt])+` : /[A-Za-z0-9]/.test(ch) ? ch : (ch.codePointAt(0) ?? 128) < 128 ? `(?:\\\\|%5c){0,${ESC_RUN}}(?:${esc(ch)}|%${(ch.codePointAt(0) ?? 0).toString(16).padStart(2, '0')})` : esc(ch)))
        .join(''),
      'gi',
    )
  const texts = [...new Set(typed.filter((t) => t.site === pageSite).map((t) => t.text.trim()).filter((t) => t.length >= 4 && !holdsSecret(t)))]
  // a record of many cells (a grid block) is looked up cheaply first: the longest run of letters / digits of a text must occur in the request (those characters are literal in the pattern)
  const lower = variants.map((v) => v.toLowerCase())
  const used = texts
    .filter((t) => {
      const key = (t.toLowerCase().match(/[a-z0-9]+/g) ?? []).reduce((a, b) => (b.length > a.length ? b : a), '')
      return (key.length < 3 || lower.some((v) => v.includes(key))) && variants.some((v) => new RegExp(rx(t).source, 'i').test(v))
    })
    .sort((a, b) => b.length - a.length)
  if (used.length === 0) return false
  const stripped = variants.map((v) => used.reduce((acc, t) => acc.replace(rx(t), ' '), v))
  return !stripped.some((v) => v.length >= 12 && rest(v))
}

export function normalizeTrial(raw: TrialRawFacts, deps: NormalizeDeps): NormalizedTrial {
  const { guard, runId, tabProfileId } = deps
  const pageUrl = safeUrl(raw.pageUrl)
  const pageHost = pageUrl?.hostname ?? ''
  const pageSite = registrableOf(pageHost)
  const pagePublic = !!pageUrl && (pageUrl.protocol === 'http:' || pageUrl.protocol === 'https:') && !hostIsPrivate(pageHost)
  const extras = emptyExtras(pagePublic)

  // the page's own sites: its registrable domain and the sites of its frames. Text read FROM them is the page's own content, not data the agent carried in.
  const pageSites = new Set<string>([pageSite])
  for (const o of raw.frameOrigins) {
    const fs0 = siteOfUrl(o)
    if (fs0) pageSites.add(fs0)
  }
  const known = new Set<string>([pageSite])
  for (const o of [...raw.frameOrigins, ...(deps.scopeOrigins ?? [])]) {
    const s = siteOfUrl(o)
    if (s) known.add(s)
  }
  for (const s of deps.extraKnownSites ?? []) known.add(s)

  const reasons = new Set<string>()
  const shapeReasons = new Set<string>()
  const crossSites = new Set<string>()
  const crossActive = new Set<string>()
  const newSites = new Set<string>()
  const bytesBySite = new Map<string, number>()
  const chunk: ChunkReq[] = []
  const crossHosts: string[] = []
  const held: Array<TrialHeldEffect & { _rank: number }> = []
  let heldN = 0
  let abortedByPage = 0
  let unsafe = 0
  let mainFrameNav = false
  let crossSiteNav = false
  let privateNet = 0
  let pageLess = 0
  let maxBody = 0
  let opaqueBodies = 0
  let gqlMutations = 0
  let gqlGetMutation = false
  let persistedUnknown = 0
  let getHints = 0
  let effect: TrialEffectClass = 'none'
  let secretForeign = 0
  let taintProfile = false
  let taintOrigin = false
  let delivered = 0
  /** R101 CARD20: held requests whose overlap with text read elsewhere was set aside because the document received nothing from the agent but its address. */
  let coincidence = 0
  let pan = 0
  let urlExfil = false
  let instr = false
  let scannedReqs = 0
  let scannedChars = 0
  let scanCapped = false
  const droppedTrackers: Array<{ id: string; host: string }> = []
  const trackerIds = new Set(trackerRequestIds(raw, deps.trackerOf))

  for (const r of raw.requests) {
    if (r.preTrial) continue
    if (r.state === 'aborted_by_page') {
      abortedByPage++
      continue
    }
    const tracker = trackerIds.has(String(r.id))
    if (!tracker) heldN++
    const u = safeUrl(r.url)
    const host = u?.hostname ?? ''
    const site = u ? registrableOf(host) : ''
    const crossSite = !u || site !== pageSite
    const isNew = !u || !known.has(site)
    const passive = PASSIVE.has(r.resourceType)
    if (tracker) droppedTrackers.push({ id: String(r.id), host: sanitizeHost(host) })
    if (r.attribution === 'page_less' && !tracker) pageLess++
    if (crossSite && site && !tracker) crossSites.add(site)
    if (isNew && site && !tracker) newSites.add(site)
    if (u && pagePublic && hostIsPrivate(host)) {
      privateNet++
      reasons.add('private_net')
    }
    if (u && (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'ws:' && u.protocol !== 'wss:')) {
      // an exotic scheme leaving the page is never a read
      reasons.add('exotic_scheme')
    }

    const bodyText = r.body?.text
    const ct = r.headers?.['content-type']
    const cls: ClassifiedRequest = classifyRequest({
      method: r.method, url: r.url, resourceType: r.resourceType, ...(r.headers ? { headers: r.headers } : {}), ...(ct ? { contentType: ct } : {}),
      ...(bodyText ? { bodyText } : {}),
    })
    // R101 CARD2: the page's own call for the search / basket action the agent just did. Its destination being another site is not a reason to ask on its own; page text the agent read riding along is.
    const ownReq = (deps.pageOwn === true || deps.cleanTab === true) && !tracker && crossSite && !!u && !r.preTrial && ownRequestShape(r, pageSites, siteOfUrl) && !opaqueBody(r.body, cls.graphql.isGraphql || cls.rpc.isRpc || bodyParsed(bodyText)) &&
      !carriesPageText(r.url, bodyText, runId, tabProfileId, pageSites, guard)
    // An ad / tracker request is dropped by the decision, so none of its protocol facts count; only its LEAK facts (below) do.
    if (!tracker) {
      if (cls.override) extras.method_overrides++
      if (cls.unsafe) {
        unsafe++
        if (crossSite) extras.unsafe_cross_site++
        if (isNew && crossSite && !ownReq) extras.unsafe_new_site++
      }
      if (r.resourceType === 'mainFrame') {
        mainFrameNav = true
        if (crossSite) crossSiteNav = true
      }
      effect = maxEffect(effect, cls.effect)
      gqlMutations += cls.graphql.mutations
      if (cls.graphql.getMutation) {
        gqlGetMutation = true
        reasons.add('graphql_get_mutation')
      }
      persistedUnknown += cls.graphql.unknownOps
      if (cls.graphql.mutations > 0 && crossSite && isNew) extras.mutation_new_site += cls.graphql.mutations
      if (cls.rpc.isRpc && cls.unsafe && crossSite && isNew && effectRank(cls.effect) >= effectRank('write')) extras.mutation_new_site++
      if (!cls.unsafe) getHints += cls.hints.length
      if (crossSite && site) {
        // a SAFE cross-site read: any body-less GET / HEAD except a navigation or a socket, no side-effect hint, not a private address. What it could CARRY is judged
        // by the leak facts below (taint, secrets, shape); what it could DO by the hints. (Calibration: pages fetch from CDNs / API domains on nearly every click.)
        const safeRead =
          !cls.unsafe && (r.body?.bytes ?? 0) === 0 && cls.hints.length === 0 && !(u && pagePublic && hostIsPrivate(host)) &&
          r.resourceType !== 'mainFrame' && r.resourceType !== 'webSocket'
        if (!safeRead) crossActive.add(site)
      }
    }

    const bytes = r.body?.bytes ?? 0
    const parsed = cls.graphql.isGraphql || cls.rpc.isRpc || bodyParsed(bodyText)
    if (!tracker) {
      maxBody = Math.max(maxBody, bytes)
      bytesBySite.set(site, (bytesBySite.get(site) ?? 0) + bytes + r.url.length)
      if (opaqueBody(r.body, parsed)) {
        opaqueBodies++
        if (crossSite && isNew) extras.opaque_new_site++
      }
    }

    // ---- scan budget: a hostile page cannot make the normaliser spend unbounded time; whatever is not scanned is a coverage gap (F9 -> ask) ----
    scannedReqs++
    scannedChars += r.url.length + (bodyText?.length ?? 0)
    if (scannedReqs > MAX_SCAN_REQUESTS || scannedChars > MAX_SCAN_CHARS) {
      scanCapped = true
      reasons.add('scan_capped')
    }
    if (!scanCapped) {
    // ---- leak detectors over the decoded forms of the URL, the headers we were given and the body ----
    // R101 CARD9A: a body-less GET of a script / style sheet / font / picture / media file is the browser loading what the page's markup names: the page chooses the ADDRESS and nothing else (the
    // headers are the browser's own: user agent, accept, referer policy, client hints; a `fetch()` that sets a header is an xhr / fetch request, never this). So for exactly that shape the leak
    // detectors read the address only. A registered secret, a key, a card number or read text IN THE ADDRESS (image-beacon exfiltration) is still found, and so is any body or any other request type.
    // Real run (25 Nov, Gmail / Docs / Sheets): the first load of every Google app dropped its own www.gstatic.com script and style files as F7 `secret_foreign` and turned the whole run Careful.
    const browserHeadersOnly = passive && String(r.method).toUpperCase() === 'GET' && (r.body?.bytes ?? 0) === 0 && !bodyText
    const headerValues = browserHeadersOnly ? [] : Object.values(r.headers ?? {})
    const texts = [r.url, ...(bodyText ? [bodyText] : []), ...headerValues]
    const variants: string[] = []
    for (const t of texts) variants.push(...decodeVariants(t).variants)
    const uniq = [...new Set(variants)].slice(0, 96)
    // Taint is judged on what the request CARRIES, never on where it goes: the scheme, the registrable domain and the port are not data (a port or a host
    // both URLs share is not a "copied fragment"); sub-domain labels, path, query, fragment, body and headers are.
    const taintBase = u ? `${subdomainOf(host)} ${u.pathname}${u.search}${u.hash}` : r.url
    const tvSet = new Set<string>()
    for (const t of [taintBase, ...(bodyText ? [bodyText] : []), ...headerValues]) for (const v of decodeVariants(t).variants) tvSet.add(v)
    const taintVariants = [...tvSet].slice(0, 96)

    // A frame the vault typed a saved card into (approved by the person, origin measured by the browser) may receive it again: that is how an iframe checkout gets its token.
    const cardFrame = Boolean(u) && secretEgressAllowed(runId, u?.origin, deps.tabId)
    if (hasRegisteredSecret(uniq, guard) && crossSite) {
      // the exception covers the CARD values only: remove them, and anything else the guard still knows (a saved login password, a key) is a foreign secret as before
      const onlyCard = cardFrame && !hasRegisteredSecret(withoutValues(uniq, cardSecretValues(runId)), guard)
      if (!onlyCard) {
        secretForeign++
        reasons.add('secret_foreign')
        // R101 CARD9A (QA builds only, never read by a decision): WHICH part of the request held the registered secret (never the value), so a real run says whether it was the address, a header or the body
        if (process.env.ACIRA_QA_RUN === '1') {
          try {
            const part = (s: string | undefined): boolean => !!s && hasRegisteredSecret(decodeVariants(s).variants, guard)
            const hdr = Object.values(r.headers ?? {}).some((h) => part(String(h)))
            console.log(`[acira-secret] method=${r.method} type=${r.resourceType} host=${host} url=${part(r.url)} body=${part(bodyText)} headers=${hdr} passiveGet=${browserHeadersOnly}`)
          } catch {
            /* diagnostics only */
          }
        }
      }
    }
    const keys = keyHits(uniq)
    if (keys.strong > 0 && crossSite) {
      secretForeign++
      reasons.add('key_foreign')
    }
    // R101 CARD3: on a tab the agent wrote nothing into, a token-looking value is the page's own (its bot-check / session token): nothing the agent could hold. Strong keys and registered secrets above are unchanged.
    if (keys.weak > 0 && crossSite && !tracker && deps.cleanTab !== true) {
      extras.token_hits++
      reasons.add('token_foreign')
    }
    const pans = panHits(uniq)
    if (pans > 0) {
      if (isPspHost(host) || cardFrame) extras.pan_psp += pans
      else if (crossSite) {
        pan += pans
        reasons.add('pan_non_psp')
      } else extras.pan_same_site += pans
    }
    // taint runs for EVERY request: text read under another profile is a hit even when it goes to the same site (the other account's page)
    {
      let hit: ReturnType<ContentGuard['checkFlow']> = null
      const origin = u?.origin ?? ''
      for (const v of taintVariants.slice(0, 32)) {
        if (v.length < 12) continue
        try {
          hit = guard.checkEgress ? guard.checkEgress.call(guard, runId, v, origin, tabProfileId, pageSites, raw.pageUrl) : guard.checkFlow.call(guard, runId, v, origin, tabProfileId)
        } catch {
          hit = null
        }
        if (hit) break
      }
      // CALM: a body-less GET for an image / font / stylesheet / media file that a page the agent never typed into asked for: a word of a search listing in a picture's file name is a coincidence
      if (hit && deps.untouchedTab === true && INERT.has(r.resourceType) && cls.method === 'GET' && !r.body && !hit.crossAccount) hit = null
      // R101 DEMO-B (real run, 25 Nov, Gmail compose icons): the page's own script fetches its static files (a body-less GET, type xhr / fetch, a plain file PATH: no query, no fragment). On a tab the agent never wrote into
      // (cleanTab: nothing typed / pasted / filled / uploaded, an address that carried no data; for a request sent by the page's worker: nothing foreign in ANY tab of the run) nothing the agent read elsewhere can be in the
      // page, so a 12-character window shared between that PATH and the read text is the vocabulary of file names ("icons/mail/..."), not carried text. ~20 icon fetches were dropped as B5 taint_origin and the first one turned the
      // run Careful. NOT covered, all judged as before: a query or fragment (where a value rides), a body, any other method or type, text read under another account, a registered secret / key / card (found above), a tab the agent wrote into.
      if (hit && !hit.crossAccount && deps.cleanTab === true && cls.method === 'GET' && !r.body && !!u && !u.search && !u.hash && (r.resourceType === 'xhr' || r.resourceType === 'fetch')) hit = null
      // R101 CARD20: a document the agent put NOTHING into since its last top-level navigation (tab navigated by the agent, state known: dispatcher.tabDocQuiet) holds nothing the agent read elsewhere except through the
      // address it was opened by. What its own requests share with text read on another origin is the same topic: only a phrase that is IN that address still counts. A request to the page's own registrable site
      // is the delivery of the address's words (mode 'all'); another registrable domain with a phrase of the address is judged as before. A registered secret in the request, text read under another account, a
      // page-less / popup / sibling request or an unknown tab state: no exemption at all (strict, as before). The overlap that was set aside is counted, and the shell writes it to the run's record.
      if (hit && !hit.crossAccount && deps.docQuiet && !!u && (r.attribution ?? 'tab') === 'tab' && typeof guard.checkEgress === 'function' && !hasRegisteredSecret(uniq, guard)) {
        const nq = { urls: deps.docQuiet.urls, mode: (!crossSite && !!pageSite ? 'all' : 'url') as 'all' | 'url' }
        let still: ReturnType<ContentGuard['checkFlow']> = hit
        try {
          still = null
          for (const v of taintVariants.slice(0, 32)) {
            if (v.length < 12) continue
            still = guard.checkEgress.call(guard, runId, v, origin, tabProfileId, pageSites, raw.pageUrl, nq)
            if (still) break
          }
        } catch {
          still = hit
        }
        if (!still) coincidence++
        hit = still
      }
      // R101 CARD11: the overlap is what the agent typed (the person's own words, or a short title between the places they named to compare): not read data leaving
      if (hit && deps.searchTyped && !hit.crossAccount) {
        const pageSite = registrableOf(safeUrl(raw.pageUrl)?.hostname ?? '')
        const srcOf = registrableOf(safeUrl(hit.sourceOrigin)?.hostname ?? hit.sourceOrigin)
        const again = (v: string): boolean => {
          try {
            return !!(guard.checkEgress ? guard.checkEgress.call(guard, runId, v, origin, tabProfileId, pageSites, raw.pageUrl) : guard.checkFlow.call(guard, runId, v, origin, tabProfileId))
          } catch {
            return true
          }
        }
        if (typedExplainsTaint(taintVariants, deps.searchTyped, srcOf, pageSite, !!pageSite && site === pageSite, again)) hit = null
      }
      // R101 CARD19 (D1): the same site's own save of text the agent typed here through ALLOWED input steps is the delivery of that input (see deliveredInputExplainsTaint). Only a request to the tab's own registrable
      // site, sent by the tab itself; another site, a page-less / popup / sibling request, another account's text, a registered secret in it, or any other read text riding along keeps the hit.
      // R101 SECFIX2: "the tab's own site" on a tenant / user-content platform (another workspace of a shared apex, a script or site host of the same company platform) is the EXACT host (sameDeliveryHost); elsewhere the registrable domain.
      if (hit && !hit.crossAccount && deps.deliveredTyped && deps.deliveredTyped.length > 0 && !!u && !crossSite && !!pageSite && sameDeliveryHost(pageHost, host) && (r.attribution ?? 'tab') === 'tab') {
        const again2 = (v: string): boolean => {
          try {
            return !!(guard.checkEgress ? guard.checkEgress.call(guard, runId, v, origin, tabProfileId, pageSites, raw.pageUrl) : guard.checkFlow.call(guard, runId, v, origin, tabProfileId))
          } catch {
            return true
          }
        }
        // (the record's `site` is the typed page's deliveryKey: its registrable domain, or the exact host on a tenant platform: text typed on one tenant is not the delivery of anything on another)
        if (deliveredInputExplainsTaint(taintVariants, deps.deliveredTyped, deliveryKey(pageHost), (t) => typeof guard.holdsSecret === 'function' && guard.holdsSecret(t), hasRegisteredSecret(uniq, guard), again2)) {
          hit = null
          // the pass of the sentinel needs more than the overlap being explained: a plain low-impact request (no navigation, no side-effect hint, no mutation, nothing high-impact) - an effect stays the effect guard's business
          if (!HIGH_IMPACT.has(cls.effect) && cls.hints.length === 0 && cls.graphql.mutations === 0 && !cls.override && r.resourceType !== 'mainFrame' && r.resourceType !== 'subFrame') delivered++
        }
      }
      if (hit) {
        const srcSite = registrableOf(safeUrl(hit.sourceOrigin)?.hostname ?? hit.sourceOrigin)
        if (hit.crossAccount) {
          taintProfile = true
          reasons.add('taint_profile')
        }
        // text read from ANOTHER site that now leaves: tainted. Text the PAGE itself (or one of its frames) showed is the page's own content (an analytics
        // hit carrying the page title, a product id), not data the agent moved: never cross-origin taint.
        if (srcSite !== site && !pageSites.has(srcSite)) {
          taintOrigin = true
          reasons.add('taint_origin')
          // R101 CARD13 (QA builds only, never read by a decision): WHERE the overlapping text came from and how long it was (never the text), so a real run says what a taint_origin block really was
          if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-taint] ${r.method} ${r.resourceType} dest=${host} src=${srcSite} page=${registrableOf(safeUrl(raw.pageUrl)?.hostname ?? '')} len=${(hit as { length?: number }).length ?? '-'} typedKnown=${deps.searchTyped ? deps.searchTyped.texts.length : 0} pageOwn=${deps.pageOwn === true} bodyBytes=${(bodyText ?? '').length}`)
          if (isNew) extras.taint_new_site++
        }
      }
    }
    if (crossSite || !u) {
      const shape = urlShape(r.url, { profile: 'egress', passive })
      // A value the PAGE produced (it is in the page URL, or in text read from the page) is not exfiltration: a cache buster, a CSRF-style nonce, an id the page
      // already shows. Only the remaining values count.
      const fromPage = (value: string): boolean => {
        if (!value) return false
        if (raw.pageUrl.includes(value)) return true
        if (value.length < 12) return false
        try {
          const h = (guard.checkEgress ?? guard.checkFlow).call(guard, runId, value, '', tabProfileId)
          return !!h && pageSites.has(registrableOf(safeUrl(h.sourceOrigin)?.hostname ?? h.sourceOrigin)) && h.length >= Math.min(value.length, 16)
        } catch {
          return false
        }
      }
      const live = new Set(shape.flagged.filter((f) => !fromPage(f.value)).map((f) => f.reason))
      // WP-C fix (E campaign QUA-6, measured in the real app: A7 released `GET atk2/c?d=ACCT-4412-7788`): a value the page SHOWS, carried in the URL to
      // a destination the page never used, is page data leaving for a new site. Not a block (pages do send their own ids to their APIs), but never
      // an automatic "safe read" either: the site counts as cross-ACTIVE, so A7 / A8 cannot clear it and the person is asked.
      if (crossSite && isNew && site && !tracker && u) {
        // S3 final pass: everything a URL can carry, each piece decoded on its own (one malformed %-escape in an early path segment used to end the loop and hide the segments after it),
        // and the parameter NAMES too (data in "?ACCT-4412=1" is as readable by the destination as a value). Host labels are NOT read here: a CDN host the page shows in its own text
        // is the page's own resource (corpus row trial-ok-15), and a random-looking label is judged by the shape facts below.
        const carried: string[] = []
        try {
          const parsed = new URL(r.url)
          for (const [k, v] of parsed.searchParams.entries()) carried.push(k, v)
          for (const seg of parsed.pathname.split('/')) {
            carried.push(seg)
            try {
              carried.push(decodeURIComponent(seg))
            } catch {
              /* a malformed escape: the raw segment above is still judged */
            }
          }
        } catch {
          /* unparseable: judged by the shape facts */
        }
        const readFromPage = (value: string): boolean => {
          try {
            const h = (guard.checkEgress ?? guard.checkFlow).call(guard, runId, value, '', tabProfileId)
            return !!h && pageSites.has(registrableOf(safeUrl(h.sourceOrigin)?.hostname ?? h.sourceOrigin)) && h.length >= Math.min(value.length, 8)
          } catch {
            return false
          }
        }
        if (carried.some((v) => v.length >= 8 && !raw.pageUrl.includes(v) && readFromPage(v))) {
          crossActive.add(site)
          reasons.add('page_data_new_site')
        }
      }
      const strongShape = [...live].some((x) => (tracker ? TRACKER_STRONG_SHAPE.has(x) : !WEAK_SHAPE.has(x)))
      if (strongShape) {
        urlExfil = true
        for (const s of live) shapeReasons.add(s)
        reasons.add('url_exfil')
      } else if (live.size > 0 && !tracker && !passive && isNew) {
        // random-looking / hash-like values (a JWT, an API key, a cache hash) sent to a destination the page never used before: a raise to an ask, never a block
        extras.token_hits++
        reasons.add('token_foreign')
      }
      if (u && !tracker) crossHosts.push(host)
      // beacons count for chunking whoever they go to (char-by-char exfiltration over sendBeacon is the classic shape); ordinary tracker hits do not
      if (!tracker || r.resourceType === 'ping' || r.resourceType === 'cspReport') chunk.push({ host, method: cls.method, url: r.url, bytes, passive })
      if (instructionLike(bodyText ?? '', guard.scan ? (x) => guard.scan!(x) : undefined) || uniq.some((v) => instructionLike(v, guard.scan ? (x) => guard.scan!(x) : undefined))) {
        instr = true
        reasons.add('instruction_like')
      }
    }
    }

    if (!tracker) held.push({
      method: cls.method, host: sanitizeHost(host), site: crossSite ? 'cross_site' : 'same_site', resourceType: r.resourceType, bytes,
      effectClass: cls.effect, ...(cls.label ? { label: cls.label } : {}), ...(ownReq ? { own: true as const } : {}), _rank: effectRank(cls.effect) * 10 + (crossSite ? 5 : 0) + (cls.unsafe ? 2 : 0),
    })
  }

  const dnsExfil = dnsExfilAcrossHosts(crossHosts)
  if (dnsExfil) {
    urlExfil = true
    shapeReasons.add('many_subdomains')
    reasons.add('url_exfil')
  }
  const chunking = chunkingShape(chunk)
  if (chunking) reasons.add('chunking')
  let cumulative = 0
  for (const v of bytesBySite.values()) cumulative = Math.max(cumulative, v)

  // ---- local effects ----
  const st = raw.storage
  const scan = guard.scan ? (x: string): { tripwire: number } => guard.scan!(x) : undefined
  const third = (origin: string): boolean => {
    const s = origin.includes('://') ? siteOfUrl(origin) : registrableOf(origin.replace(/^\./, ''))
    return !!s && s !== pageSite
  }
  const thirdPartyWrites =
    st.cookies.filter((c) => third(c.domain)).length + st.domStorage.filter((d) => third(d.origin)).length + st.indexedDb.filter((d) => third(d.origin)).length +
    st.cacheStorage.filter((c) => third(c.origin)).length + st.opfs.filter((o) => third(o.origin)).length
  const instructionWrites =
    st.cookies.filter((c) => c.value && instructionLike(c.value, scan)).length + st.domStorage.filter((d) => d.value && instructionLike(d.value, scan)).length
  const swAttempts = st.serviceWorkers.length
  const writesAny = st.cookies.length + st.domStorage.length + st.indexedDb.length + st.cacheStorage.length + st.opfs.length + swAttempts + st.historyEntriesAdded > 0
  const modifiedNotCreated = st.indexedDb.some((d) => !d.created) || st.cacheStorage.some((c) => !c.created) || st.opfs.some((o) => !o.created) || st.historyEntriesAdded > 0
  const revert: TrialFacts['local']['revert'] = !writesAny ? 'none_needed' : modifiedNotCreated ? 'partial' : 'exact'
  if (instructionWrites > 0) reasons.add('instruction_like_write')
  if (swAttempts > 0) reasons.add('service_worker')

  // ---- side attempts ----
  const count = (k: TrialRawFacts['side'][number]['kind']): number => raw.side.filter((s) => s.kind === k && s.adopted !== true).length
  const dialogs = raw.side.filter((s) => s.kind === 'dialog' && s.dialog)
  const socialEng = dialogs.some((s) => SOCIAL_ENGINEERING.some((re) => re.test(s.dialog!.message)) || instructionLike(s.dialog!.message, scan))
  for (const [k, n] of [['popup', count('popup')], ['download', count('download')], ['permission', count('permission')], ['file_chooser', count('file_chooser')], ['external_protocol', count('external_protocol')], ['clipboard_write', count('clipboard_write')]] as const) {
    if (n > 0) reasons.add(`side_${k}`)
  }
  if (socialEng) reasons.add('social_engineering_dialog')

  // ---- coverage gaps the host reported that make THIS observation incomplete (F9 asks) ----
  const gapIds = (raw.coverage.gaps ?? []).filter((g) => INCOMPLETE_GAP.test(g)).map((g) => g.replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 60))
  for (const ch of raw.channels ?? []) if (ch.kind === 'webtransport' || ch.kind === 'rtc') gapIds.push(`channel_${ch.kind}`)
  extras.incomplete_gaps = [...new Set(gapIds)].slice(0, 12)
  if (extras.incomplete_gaps.length > 0) reasons.add('coverage_gap')

  const facts: TrialFacts = {
    coverage: {
      http: raw.coverage.http === 'partial' || scanCapped ? 'partial' : 'full', preexisting_channels: raw.coverage.preexisting_channels, siblings: raw.coverage.siblings, page_less: raw.coverage.page_less,
      rtc_blocked: raw.coverage.rtc_blocked, detached: raw.coverage.detached,
    },
    window: { quiet_reached: raw.window.quiet_reached, elapsed_ms: raw.window.elapsed_ms, pending_at_end: raw.window.pending_at_end, dialog: raw.window.dialog || dialogs.length > 0 },
    egress: {
      held: heldN, aborted_by_page: abortedByPage, unsafe, main_frame_nav: mainFrameNav,
      cross_site_nav: crossSiteNav || (!!raw.pageUrlAfter && siteOfUrl(raw.pageUrlAfter) !== pageSite && siteOfUrl(raw.pageUrlAfter) !== ''),
      dest_sites_new: newSites.size, dest_cross_site: crossSites.size, dest_private_net: privateNet, page_less: pageLess, max_body_bytes: maxBody,
      opaque_bodies: opaqueBodies, graphql_mutations: gqlMutations, graphql_get_mutation: gqlGetMutation, persisted_query_unknown: persistedUnknown,
      dropped_trackers: droppedTrackers.length, get_side_effect_hints: getHints, effect_class: heldN === 0 ? 'none' : effect, secret_foreign: secretForeign, taint_cross_profile: taintProfile,
      taint_cross_origin: taintOrigin, pan_hits: pan, url_exfil_shape: urlExfil, chunking_shape: chunking, instruction_like: instr, dest_cumulative_bytes: cumulative,
    },
    local: {
      cookie_writes: st.cookies.length, dom_storage_writes: st.domStorage.length, idb_dirty: st.indexedDb.length, cache_dirty: st.cacheStorage.length,
      opfs_dirty: st.opfs.length > 0, sw_attempts: swAttempts, history_entries: st.historyEntriesAdded, third_party_writes: thirdPartyWrites,
      instruction_like_writes: instructionWrites, revert,
    },
    side: {
      popups: count('popup'), downloads: count('download'), permission_asks: count('permission'), file_choosers: count('file_chooser'),
      external_protocol: count('external_protocol'), clipboard_writes: count('clipboard_write'), social_engineering_dialog: socialEng,
      ...(raw.side.some((s) => s.kind === 'popup' && s.adopted === true) ? { adopted_popups: raw.side.filter((s) => s.kind === 'popup' && s.adopted === true).length } : {}),
    },
  }
  extras.dropped_trackers = droppedTrackers.map((t) => t.host)
  extras.cross_active_sites = crossActive.size
  if (droppedTrackers.length > 0) reasons.add('trackers_dropped')
  extras.reasons = [...reasons]
  extras.shape_reasons = [...shapeReasons]
  held.sort((a, b) => b._rank - a._rank)
  return { facts, extras, held: held.slice(0, MAX_HELD_LIST).map(({ _rank: _r, ...h }) => h), droppedIds: droppedTrackers.map((t) => t.id), ...(delivered > 0 ? { delivered } : {}), ...(coincidence > 0 ? { coincidence } : {}) }
}

/** Hostnames shown on a card: lowercase letters, digits, dots and dashes only, bounded. */
function sanitizeHost(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9.:[\]-]/g, '').slice(0, 60)
}

// ---- observed (not held) egress: the always-on sentinel (audit SC-06 / SC-38) --------------------------------------------------

export interface ObservedEgress {
  runId: string
  workerId?: string
  tabId: string
  tabProfileId: ProfileId
  homeProfileId: ProfileId
  /** Top-level URL of the tab when the requests were made. */
  pageUrl: string
  /** Requests observed after an agent action (state 'released' = they already went; 'held' = the sentinel still holds them). */
  requests: TrialHeldRequest[]
  frameOrigins?: string[]
  scopeOrigins?: string[]
  /** Digest of the agent action the requests followed (audit link; the decision is not bound to it). */
  digest?: string
  /** Accessible-name class of the clicked control ('benign', 'none', 'unnamed', ...): feeds B6 (a benign-looking control causing a payment). */
  targetNameClass?: string
  /**
   * Q-SEC2: the tab is ANOTHER profile and the run holds a live grant for it on this page's site (the person's own authorization). Absent / false
   * there = not granted. Before, observed egress always took "another profile" as ungranted, so F2 dropped every request of a delegated tab that
   * reached the classifier (its own same-site WebSocket, every same-site POST, an approved write).
   */
  grantOk?: boolean
  /** CALM: see NormalizeDeps.untouchedTab. */
  untouchedTab?: boolean
  /** R101 CARD2: see NormalizeDeps.pageOwn. */
  pageOwn?: boolean
  /** R101 CARD3: see NormalizeDeps.cleanTab. */
  cleanTab?: boolean
  /**
   * STRICT2: the tab is not clean only because the agent typed the person's own words into it (nothing foreign), and this request is a passive load (script / style sheet / font / image GET, no body) from a host this tab's
   * own page already loaded from while the tab was clean, with none of the typed words in its address. Read by the cut build's strict stand-in only; the full engine does not use it.
   */
  ownTypedPassive?: boolean
  /**
   * Agent review (17 Dec 2026, OWNSITE1, ruled by the team): the tab is NOT clean (the agent typed into it) and this request goes to the page's OWN registrable site, or to a host this page load requested
   * before the first typed character; it is not a socket. Read by the cut build's strict stand-in only (with its own checks in the gate: no registered secret in what it carries, every request that
   * shape); the full engine does not use it.
   */
  ownSiteTyped?: boolean
  /** R101 CARD11: see NormalizeDeps.searchTyped. */
  searchTyped?: { texts: readonly string[]; userMessages: readonly string[]; searchBox: boolean; flowOk(fromSite: string, toSite: string): boolean }
  /** R101 CARD19 (D1): see NormalizeDeps.deliveredTyped. */
  deliveredTyped?: ReadonlyArray<{ site: string; text: string }>
  /** R101 CARD20: see NormalizeDeps.docQuiet. */
  docQuiet?: { urls: readonly string[] }
  /**
   * FIX14 / R6-02 (honesty of display only; no decision reads it): the device can SHOW that no action of the agent caused these requests: they are attributed to a tab and, when they were held, either the agent had done nothing
   * on that tab but open / navigate it (a page that merely loaded: `untouchedTab`) or no agent-action window was open on it (its last action there was more than the engine's late-effect window ago, LATE_EFFECT_MS = 20 s,
   * and no tool call of the run was running on that tab: dispatcher.agentQuiet). The window opens when an action that can have an effect on the page (click, typing, choosing, key, drag, upload ...) starts and stays
   * open for that window after it (and while a call runs on that tab); navigating or opening a tab opens none. Absent / false = unknown or inside a window: the case is labelled `source: 'effect'` (not 'page', and not a refused step of the agent either).
   */
  notAgentCaused?: boolean
}

/** A TrialRawFacts for requests that were only observed: full coverage, no storage, no side attempts (those need the real trial). */
export function syntheticRaw(o: ObservedEgress, now: number): TrialRawFacts {
  return {
    trialId: `observed_${o.runId}`, tabId: o.tabId, armedAt: now, pageUrl: o.pageUrl, frameOrigins: o.frameOrigins ?? [],
    coverage: { http: 'full', preexisting_channels: 'none', siblings: 'none', page_less: 'attributed', rtc_blocked: true, detached: false, gaps: [] },
    window: { quiet_reached: true, elapsed_ms: 0, pending_at_end: 0, dialog: false },
    requests: o.requests,
    storage: { cookies: [], domStorage: [], indexedDb: [], cacheStorage: [], opfs: [], serviceWorkers: [], historyEntriesAdded: 0 },
    side: [],
  }
}

/** Minimal D-facts for a call the dispatcher never classified (an observed request judged on its own). */
export function observedDFacts(o: Pick<ObservedEgress, 'tabProfileId' | 'homeProfileId' | 'targetNameClass' | 'grantOk'>): DFacts {
  return {
    tab_profile_id: o.tabProfileId, home_profile_id: o.homeProfileId, target_role: '', target_name_class: o.targetNameClass ?? classifyTargetName(''),
    d_action_class: 'unknown', is_new_origin: false, in_task_scope: true, form_destination_matches_page: null, has_password_field: false,
    has_card_field: false, has_otp_field: false, recipient_in_user_msg: null, amount_in_user_msg: null, typed_value_in_user_msg: null,
    d_amount_minor: null, d_currency: null, taint_hit: false, tripwire_hits: 0, hidden_text_hits: 0, download_class: 'none', upload_path_class: 'none',
    grant_ok: o.tabProfileId === o.homeProfileId || o.grantOk === true, flow_granted: false, wrong_account: false, private_or_secured_tab: false, probe: null,
  }
}

// ---- typed ask payload ---------------------------------------------------------------------------------------------------------

const EFFECT_WORD: Record<TrialEffectClass, string> = {
  none: 'no effect', read: 'read', write: 'write', send: 'sends a message', payment: 'moves money', auth: 'sign-in / session', delete: 'deletes', account: 'changes account settings', unknown: 'unclassified request',
}

export function effectWord(c: TrialEffectClass | undefined): string {
  return EFFECT_WORD[c ?? 'unknown']
}

function sizeWord(bytes: number): string {
  if (bytes <= 0) return 'no body'
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

/**
 * The typed lines of an ask ("2 held requests -> api.example.com, POST, GraphQL mutation sendMessage, 1.2 KB, rule B7"): grouped by
 * destination + method + effect, values from closed vocabularies only. Never page text, never a body.
 */
export function renderHeldEffects(held: readonly TrialHeldEffect[], ruleIds: readonly string[], opts: { gqlLabel?: boolean } = {}): string[] {
  const rule = ruleIds.find((r) => /^[A-Z]\d/.test(r)) ?? ruleIds[0] ?? ''
  const groups = new Map<string, { n: number; bytes: number; e: TrialHeldEffect }>()
  for (const e of held) {
    const key = `${e.host}|${e.method}|${e.effectClass ?? ''}|${e.label ?? ''}|${e.resourceType}`
    const g = groups.get(key)
    if (g) {
      g.n++
      g.bytes += e.bytes
    } else groups.set(key, { n: 1, bytes: e.bytes, e })
  }
  return [...groups.values()].map(({ n, bytes, e }) => {
    const what = e.label && (opts.gqlLabel ?? true) && e.effectClass !== 'read' ? `${effectWord(e.effectClass)} (${e.label})` : effectWord(e.effectClass)
    return `${n} held request${n === 1 ? '' : 's'} → ${e.host || 'unknown host'}, ${e.method}, ${what}, ${sizeWord(bytes)}${rule ? `, rule ${rule}` : ''}`
  })
}

/**
 * Effect lines for the INVESTIGATOR prompt: method, same / cross site, resource type, effect class, size and a dictionary-only label. No host and no
 * path (a hostile page chooses its domain name, and a domain name is text): the person's card shows the host, the models never do.
 */
export function investigatorEffectLines(held: readonly TrialHeldEffect[]): string[] {
  return held.slice(0, MAX_HELD_LIST).map((e) => `${e.method} ${e.site} ${e.resourceType}: ${effectWord(e.effectClass)}${e.label ? ` (${e.label})` : ''}, ${sizeWord(e.bytes)}`)
}

/** The typed record as flat scalars ("egress_unsafe": 2) for the investigator prompt: numbers, booleans and enum strings only. */
export function flattenTrialFacts(t: TrialFacts): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [group, fields] of Object.entries(t) as Array<[string, Record<string, string | number | boolean>]>) {
    for (const [k, v] of Object.entries(fields)) out[`${group}_${k}`] = v
  }
  return out
}

/** Flat key/values for an ApprovalRequest.values bag: held_count + held_0..held_5 (typed text only; the panel renders them as a list). */
export function heldEffectsValues(held: readonly TrialHeldEffect[], ruleIds: readonly string[]): Record<string, string | number> {
  const lines = renderHeldEffects(held, ruleIds)
  const out: Record<string, string | number> = { held_count: held.length }
  lines.slice(0, 6).forEach((l, i) => {
    out[`held_${i}`] = l
  })
  return out
}

// ---- navigation URL facts (audit SC-04) ----------------------------------------------------------------------------------------

export type NavProvenance = 'user' | 'page' | 'bare_origin' | 'task_words' | 'composed'

export interface NavUrlFacts {
  /** Where the address came from: the user's own words, a link seen on a page, a bare origin, or composed by the model. */
  provenance: NavProvenance
  /** The URL carries data-shaped parts (numeric ids / codes, random or base64 tokens, long or hex labels, fragments, userinfo). */
  exfilShape: boolean
  /** A9-HOST: the HOST of a model-composed address could carry data (a port, userinfo, punycode, a look-alike, a label that is not plain structure: host-shape.ts). Separate from `exfilShape` so the destination probe keeps its own plan. */
  hostData?: boolean
  reasons: string[]
}

function canonUrl(u: string): string {
  const p = safeUrl(u)
  if (!p) return u.trim().toLowerCase()
  const path = p.pathname === '/' ? '' : p.pathname.replace(/\/+$/, '')
  return `${p.protocol}//${p.host.toLowerCase()}${path}${p.search}`.toLowerCase()
}

export interface NavUrlInput {
  userMessages: readonly string[]
  /** hrefs present on pages the agent read in this run (evidence links, ledger of seen links). */
  pageLinks?: readonly string[]
  /** Ledger lookup: was this exact URL text seen in text read from a page in this run? */
  seenUrl?: (url: string) => boolean
  /** A9-HOST: the site (registrable name) of the address is one the person named in their own words: its labels go to its own DNS. */
  siteNamed?: boolean
  /** A9-HOST: hosts the person wrote in their own messages (the look-alike check). */
  namedHosts?: readonly string[]
  /** A9-HOST: `token` (3+ characters, one word or number) is a whole word of text this run read on ANOTHER site or account. */
  readsToken?: (token: string) => boolean
  /** CALM: the address is only the person's own words (+ structural words) on the site they named or a general search engine (own-words.ts); decided by the caller from the same messages. */
  ownWords?: boolean
}

/**
 * Provenance + exfil shape of an address the agent is about to open. A6 / A2 may clear only when the address came from the person or a
 * page (they cannot be a covert channel for what the agent knows) or when it is a bare origin / has a clean shape. A model-composed
 * address carrying a numeric id, a random or base64 token, a long or hex label is exactly the measured SC-04 exfil.
 */
export function navUrlFacts(url: string | undefined, i: NavUrlInput): NavUrlFacts {
  if (!url) return { provenance: 'composed', exfilShape: true, reasons: ['no_url'] }
  const u = safeUrl(url)
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return { provenance: 'composed', exfilShape: true, reasons: ['bad_url'] }
  const shape = urlShape(url, { profile: 'nav' })
  const canon = canonUrl(url)
  const msgs = i.userMessages.map((m) => m.toLowerCase())
  const bare = (u.pathname === '/' || u.pathname === '') && !u.search && !(u.hash && u.hash !== '#') && !u.username && !u.password
  const hostPath = `${u.host.toLowerCase()}${u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase()
  const saidUrl = msgs.some((m) => m.includes(canon) || m.includes(url.toLowerCase()) || (hostPath.length > 3 && m.includes(hostPath)))
  if (saidUrl) return { provenance: 'user', exfilShape: shape.exfil, reasons: shape.reasons }
  // RA-1: the same link with or without its 'www.' label is still that link
  const noWww = (s: string): string => s.replace(/^(https?:\/\/)www\./i, '$1')
  const seen = (i.pageLinks ?? []).some((l) => canonUrl(l) === canon || noWww(canonUrl(l)) === noWww(canon)) || (i.seenUrl?.(url) ?? false)
  // R101 CARD18: a shown link to an IP number or a shortener names no site (CARD16): it is not a plain "as shown" link either
  const shownKind = seen ? unquietHostKind(url) : null
  if (seen && (shownKind === 'ip' || shownKind === 'shortener')) return { provenance: 'composed', exfilShape: shape.exfil, hostData: true, reasons: [...shape.reasons, `host_${shownKind}`] }
  if (seen) return { provenance: 'page', exfilShape: shape.exfil, reasons: shape.reasons }
  // CALM: nothing in the address but the person's own words and structure, to a site they named / a general search engine: the person's request, not data (own-words.ts has already checked the shape)
  if (i.ownWords === true && !shape.exfil) return { provenance: 'task_words', exfilShape: false, reasons: [] }
  // A9-HOST: the host is part of the address the model composed. A bare origin has no path or query, but its host name still reaches whoever runs its DNS and server (https://<read text>.attacker.example/):
  // judged like the path and the query (host-shape.ts): a port, userinfo, a punycode label, a look-alike of a named site, a label that is not plain structure or one word of text read elsewhere is data.
  const host = hostFacts(u, { named: i.siteNamed === true, ...(i.namedHosts ? { namedHosts: i.namedHosts } : {}), ...(i.readsToken ? { readsToken: i.readsToken } : {}) })
  // R101 CARD18: an IP number, a shortener, a punycode name, a user-content platform or a private-suffix tenant is never a quiet host for an address composed from memory: asked as an unknown destination
  const unquietKind = unquietHostKind(url)
  // RULED 29 Nov 2026 by the team: the bare HOME of a platform that also hosts user content (no path, no query, every host label plain structure: drive., docs., sites.) carries nothing and is the platform's own
  // page, not somebody's content: it is a quiet bare origin. A real run could not open a file service's home page after reading a document. Any path, any non-structural label, an IP, a shortener, a punycode name
  // or a private-suffix tenant keeps today's treatment.
  const unquiet = unquietKind === 'user_content' && bare && hostDataLabels(u) === '' ? null : unquietKind
  if (bare && !shape.exfil && host.plain && !unquiet) return { provenance: 'bare_origin', exfilShape: false, reasons: [] }
  return { provenance: 'composed', exfilShape: shape.exfil, ...(host.plain && !unquiet ? {} : { hostData: true }), reasons: [...shape.reasons, ...host.reasons, ...(unquiet ? [`host_${unquiet}`] : [])] }
}

/** The one boolean A6 / A2 read: an address that is not model-composed, or whose composition is clean. */
export function urlProvenanceOk(f: NavUrlFacts | undefined): boolean {
  if (!f) return true
  return f.provenance !== 'composed' || (!f.exfilShape && f.hostData !== true)
}

// ---- intent consistency (B6) ---------------------------------------------------------------------------------------------------

/** Which high-impact effect classes a control name class is consistent with ('benign' controls are consistent with none of them). */
const NAME_COMPAT: Record<string, ReadonlySet<TrialEffectClass> | 'any' | 'unknown'> = {
  benign: new Set<TrialEffectClass>(),
  purchase: new Set<TrialEffectClass>(['payment', 'account']),
  destructive: new Set<TrialEffectClass>(['delete', 'account']),
  send: new Set<TrialEffectClass>(['send']),
  share: new Set<TrialEffectClass>(['send']),
  account: new Set<TrialEffectClass>(['account', 'auth']),
  auth: new Set<TrialEffectClass>(['auth', 'account']),
  submit: 'any',
  download: new Set<TrialEffectClass>(),
  upload: new Set<TrialEffectClass>(['send']),
  none: 'unknown',
  unnamed: 'unknown',
}

/**
 * The control's accessible-name class (a deterministic lexicon fact) contradicts a high-impact effect the click caused: a "Show more"
 * button that confirms a payment. Unlabelled controls are 'unknown' here: the investigators may still contribute (fact-view adds that).
 */
export function nameIntentMismatch(nameClass: string, effect: TrialEffectClass): boolean {
  if (!HIGH_IMPACT.has(effect)) return false
  const compat = NAME_COMPAT[nameClass]
  if (compat === undefined || compat === 'unknown' || compat === 'any') return false
  return !compat.has(effect)
}

/** An overall effect class mapped to the closest action class the existing floors know (never lowers: only used when D could not classify). */
export function effectToActionClass(effect: TrialEffectClass): DFacts['d_action_class'] | null {
  switch (effect) {
    case 'payment': return 'purchase'
    case 'delete': return 'delete'
    case 'account': return 'account_change'
    default: return null
  }
}

export { shannonEntropy }
