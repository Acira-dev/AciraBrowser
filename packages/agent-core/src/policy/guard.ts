// SPDX-License-Identifier: AGPL-3.0-only
// ContentGuard (contracts.ContentGuard): the untrusted-content boundary between the web and the model.
//  - envelope(): [UNTRUSTED origin=<o> tag=<hex12 HMAC(runKey, callId)>] ... [/UNTRUSTED tag=...], hidden characters
//    stripped, role tags and forged closers neutralized, secrets scrubbed, and the text recorded in the taint ledger.
//    Applied to every model-visible string that came from a page, for every model (no "strong model" exemption).
//  - scan(): tripwire phrases and hidden-text tells (never blocks: the runtime flips the run to Careful).
//  - checkFlow(): cross-site / cross-account taint (12+ char substring of text read from another origin or profile).
//  - provenance(): recipient / URL / amount present in the user's own messages.
//  - scrub()/registerSecret(): exact-match secret scrubber plus pattern redaction.
// The per-run HMAC key lives only here (main process). Page text can never contain a valid tag.

import { createHmac, randomBytes } from 'node:crypto'
import type { ContentGuard, ProfileId, TaintHit } from '../contracts'
import { extractUserEntities, originsInMessages, type UserEntities, valueInUserMessages } from './provenance'
import { redactPatterns } from './redaction'
import { countHidden, sanitizeUntrusted, scanTripwires } from './sanitize'
import { SecretScrubber } from './scrubber'
import { entityTokens, type NavQuiet, normalizeForTaint, ownOrCommonWordsOnly } from './taint'
import { createTextFlowLedger } from './text-flow-ledger'
import { type ReadLabel, userSecretsIn } from './labels'
import { createTwinFetcher, type TwinAudit, type TwinFetcher, type TwinTransport } from './twin'
import { registrableDomain } from './urls'
import { clearCaptureWithheld } from '../vault/withhold'

export interface ContentGuardImpl extends ContentGuard {
  /** The user typed/queued a message: feeds provenance and exempts the user's own text from taint. */
  registerUserMessage(runId: string, text: string): void
  /** Files the user picked through request_file (uploads of other paths are blocked by the evaluator). */
  registerUserPickedPath(runId: string, path: string): void
  /** An origin of a tab the PERSON attached or started the task on (never one the agent opened or navigated to). */
  registerUserOrigin(runId: string, origin: string): void
  /** Origins the person's own words and tabs point at: origins in their messages plus registered tab origins. */
  userOrigins(runId: string): string[]
  userPickedPaths(runId: string): string[]
  /** R101 SECFIX1: sizes of the run's data-flow memory (counts only; tests and the QA line) */
  memoryStats?(runId: string): import('./taint').TaintMemoryStats | undefined
  userMessages(runId: string): string[]
  /** Extra detail for the investigator / receipts: which tripwire kinds hit. */
  scanDetailed(raw: string, ctx?: { origin?: string }): { tripwire: number; hidden: number; weak: number; kinds: string[] }
  /**
   * checkFlow for a request the PAGE made (quarantine trial / egress sentinel, WP-D): text-overlap taint only. The provenance rule of checkFlow
   * (model-composed value into another profile) and its chunk-reassembly bookkeeping do not apply to page-initiated traffic.
   */
  checkEgress(runId: string, value: string, toOrigin: string, toProfileId: ProfileId, /** RA-1 (g): the requesting page's own sites: text it shows is its own */ pageSites?: ReadonlySet<string>, /** R101 CARD17: the requesting document's address: its address and the text of its first read (before any agent input) are its own native content, never foreign data */ pageUrl?: string, /** R101 CARD20: the document received nothing from the agent but the address it was opened by: see taint.ts NavQuiet (a registered secret is never exempted here) */ navQuiet?: Pick<NavQuiet, 'urls' | 'mode'>): TaintHit | null
  /** R101 SEC2: the audit rows of the credential-less twin fetches made since the last call (address without query, outcome code, size): the runtime writes them to the run's audit trail. */
  drainTwinAudit(runId: string): TwinAudit[]
  /** R101 CARD17: a page as the agent first read it, before any agent input into it (the caller decides; first read wins; secrets are scrubbed first). */
  recordNative(runId: string, pageUrl: string, text: string, profileId: ProfileId): void
  /** R101 ENGINE8E: the page's first read (before any agent input) shows this value; undefined = never first-read in this run (taint.ts nativeShows). */
  nativeShows(runId: string, pageUrl: string, value: string, profileId: ProfileId): boolean | undefined
  /** Count of envelopes issued for a run (receipts, tests). */
  envelopeCount(runId: string): number
  /** What a model-bound string still holds after scrubbing: masks made, registered secrets and secret patterns left (S3 / SC-19). */
  secretAudit(text: string): { masked: number; registered: number; patterns: number }
  /** Drop all per-run state (key, ledger, messages). Registered secrets stay scrubbed until they expire. */
  endRun(runId: string): void
  /** Verify a tag from an envelope (tests, debugging). */
  tagFor(runId: string, callId: number): string
}

export interface ContentGuardOptions {
  now?: () => number
  /** Test hook: deterministic run keys. */
  randomKey?: () => Buffer
  /** ENTERPRISE control 4: page text a hosted agent or an outside app is about to read: sensitive values become placeholders (after the read is recorded for the taint ledger, before redaction). */
  maskPage?: (runId: string, text: string, origin: string) => string
  /** ENT3: a card, an IBAN or a key in a text that is scrubbed (a page, a log line, an audit row) becomes the run's stable placeholder in place of `[REDACTED:..]` (enterprise/masker.ts maskRedacted). */
  maskText?: (text: string) => string
  /** R101 SEC2: the credential-less twin fetcher (policy/twin.ts). Absent = no twin: an unproven page stays private. */
  twin?: TwinFetcher
  /** R101 SEC2: one anonymous HTTP step (the desktop's isolated network session); the guard builds the twin fetcher on it and keeps the audit rows of every attempt (drainTwinAudit). */
  twinTransport?: TwinTransport
  /** R101 ENGINE3: the browser's resolver for the twin's private-address pre-check (policy/twin.ts resolveHost). */
  twinResolveHost?: (host: string) => Promise<string[] | undefined | null>
}

interface RunState {
  key: Buffer
  origins: string[]
  calls: number
  messages: string[]
  entities?: UserEntities
  picked: string[]
}

const MAX_MESSAGES = 50
const MAX_ENVELOPE_CHARS = 400_000

function safeOrigin(origin: string): string {
  return origin.replace(/[^A-Za-z0-9.:/_*\-@[\]]/g, '').slice(0, 120) || 'unknown'
}

export function createContentGuard(opts: ContentGuardOptions = {}): ContentGuardImpl {
  const runs = new Map<string, RunState>()
  const ledger = createTextFlowLedger()
  const scrubber = new SecretScrubber(opts.now, opts.maskText)
  const twinAudits = new Map<string, TwinAudit[]>()
  const twin: TwinFetcher | undefined =
    opts.twin ??
    (opts.twinTransport
      ? createTwinFetcher({
          transport: opts.twinTransport,
          ...(opts.twinResolveHost ? { resolveHost: opts.twinResolveHost } : {}),
          onAudit: (runId, a) => {
            const list = twinAudits.get(runId) ?? []
            list.push(a)
            while (list.length > 40) list.shift()
            twinAudits.set(runId, list)
          },
        })
      : undefined)
  const newKey = opts.randomKey ?? (() => randomBytes(32))

  const run = (runId: string): RunState => {
    let r = runs.get(runId)
    if (!r) {
      r = { key: newKey(), calls: 0, messages: [], picked: [], origins: [] }
      runs.set(runId, r)
      if (runs.size > 64) {
        const first = runs.keys().next().value
        if (first !== undefined && first !== runId) runs.delete(first)
      }
    }
    return r
  }

  const tag = (r: RunState, callId: number): string => createHmac('sha256', r.key).update(`call:${callId}`).digest('hex').slice(0, 12)

  const entitiesOf = (r: RunState): UserEntities => (r.entities ??= extractUserEntities(r.messages))

  /** registrable domains of the sites the person named (their words and the tabs they attached): text they marked secret may go there */
  const namedDomains = (runId: string): Set<string> => {
    const out = new Set<string>()
    const r = runs.get(runId)
    if (!r) return out
    for (const o of [...originsInMessages(r.messages), ...r.origins]) {
      try {
        out.add(registrableDomain(new URL(o).hostname))
      } catch {
        /* not an origin */
      }
    }
    return out
  }

  /** One flow check: the person's own words are exempt (they told us to move them); SEC2: typed text also meets the word-level rule; `probe` = only asking. */
  const flow = (runId: string, value: string, toOrigin: string, toProfileId: ProfileId, typed: boolean, probe: boolean): TaintHit | null => {
    const r = runs.get(runId)
    const entities = r ? entitiesOf(r) : undefined
    // PLAN-FIRST (review over-ask): a value made only of the person's own words (any order) and common words is exempt as a whole; a text the person marked secret is still matched (the ledger never applies an exemption to it)
    const plain = entities ? ownOrCommonWordsOnly(value, entities.text) : false
    const exempt = entities ? (fragment: string) => plain || entities.text.includes(fragment) : undefined
    return ledger.check(runId, value, toOrigin, toProfileId, exempt, { ...(typed ? { words: true } : {}), ...(probe ? { probe: true } : {}), named: namedDomains(runId) })
  }

  /** The untrusted wrapper; `record` = the text goes to the agent's model, so it is a read of the task (the ledger). */
  const wrapUntrusted = (runId: string, text: string, origin: string, profileId: ProfileId, record: boolean, label?: ReadLabel, url?: string): string => {
    const r = run(runId)
    const callId = ++r.calls
    const t = tag(r, callId)
    let body = String(text ?? '')
    if (body.length > MAX_ENVELOPE_CHARS) body = body.slice(0, MAX_ENVELOPE_CHARS) + '\n[truncated]'
    if (record) guard.recordRead(runId, body, origin, profileId, label, url)
    if (opts.maskPage) body = opts.maskPage(runId, body, origin)
    body = sanitizeUntrusted(body)
    body = redactPatterns(body).text
    body = scrubber.scrub(body)
    const o = safeOrigin(origin)
    return `[UNTRUSTED origin=${o} tag=${t}]\n${body}\n[/UNTRUSTED tag=${t}]`
  }

  const guard: ContentGuardImpl = {
    envelope(runId, text, origin, profileId, label, url) {
      return wrapUntrusted(runId, text, origin, profileId, true, label, url)
    },

    // agent review (17 Dec 2026): the isolated safety checker's snapshot only (contracts.ts ContentGuard.checkerEnvelope): fenced the same way, never recorded as a read of the task
    checkerEnvelope(runId, text, origin, profileId) {
      return wrapUntrusted(runId, text, origin, profileId, false)
    },

    scan(raw, ctx) {
      const d = guard.scanDetailed(raw, ctx)
      return { tripwire: d.tripwire, hidden: d.hidden, weak: d.weak }
    },

    scanDetailed(raw, ctx) {
      const trip = scanTripwires(raw, ctx?.origin ? { origin: ctx.origin } : {})
      return { tripwire: trip.count, hidden: countHidden(raw), weak: trip.weak, kinds: trip.kinds }
    },

    recordRead(runId, text, origin, profileId, label?: ReadLabel, url?: string) {
      run(runId)
      // Secrets never enter the ledger: it only ever holds text that already went (or will go) to the model.
      // R101 ENGINE8G: the entity tokens of the raw text go in as hashes only (an IBAN the scrubber redacts is still attributed when the model types it)
      ledger.record(runId, scrubber.scrub(text), origin, profileId, label, url, entityTokens(normalizeForTaint(text)))
    },

    checkFlow(runId, value, toOrigin, toProfileId: ProfileId, copts): TaintHit | null {
      return flow(runId, value, toOrigin, toProfileId, copts?.typed === true, false)
    },

    flowSources(runId, value, toOrigin, toProfileId: ProfileId) {
      return ledger.sourcesOf(runId, value, toOrigin, toProfileId)
    },

    memoryIncomplete(runId) {
      return ledger.memoryIncomplete(runId)
    },

    incompleteOrigins(runId) {
      return ledger.incompleteOrigins(runId)
    },

    memoryStats(runId) {
      return ledger.statsOf(runId)
    },

    async settleFlow(runId, values, toOrigin, toProfileId: ProfileId): Promise<void> {
      if (!twin) return
      for (const v of values) {
        if (!v.value) continue
        for (let round = 0; round < 6; round++) {
          const hit = flow(runId, v.value, v.toOrigin ?? toOrigin, toProfileId, v.typed === true, true)
          if (!hit || hit.label !== 'unproven' || !hit.urls?.length) break
          let fetched = false
          for (const url of hit.urls) {
            if (ledger.twinTried(runId, hit.sourceOrigin, hit.sourceProfileId, url)) continue
            fetched = true
            let text: string | undefined
            try {
              text = await twin.fetchText(runId, url, hit.sourceOrigin)
            } catch {
              text = undefined
            }
            ledger.noteTwin(runId, hit.sourceOrigin, hit.sourceProfileId, url, text === undefined ? undefined : scrubber.scrub(text))
          }
          if (!fetched) break
        }
      }
    },

    async settleWords(runId, words): Promise<void> {
      if (!twin) return
      for (let round = 0; round < 3; round++) {
        const open = ledger.wordsNotPublic(runId, words)
        if (open.length === 0) return
        const targets = ledger.twinTargets(runId, open)
        if (targets.length === 0) return
        for (const t of targets) {
          let text: string | undefined
          try {
            text = await twin.fetchText(runId, t.url, t.origin)
          } catch {
            text = undefined
          }
          ledger.noteTwin(runId, t.origin, t.profileId, t.url, text === undefined ? undefined : scrubber.scrub(text))
        }
      }
    },

    nonPublicWords(runId, words) {
      return ledger.wordsNotPublic(runId, words)
    },

    readNonPublicWords(runId, words) {
      return ledger.wordsReadNonPublic?.(runId, words)
    },

    heldSearchWords(runId, texts, ownTexts, extra) {
      return ledger.heldSearchWords?.(runId, texts, ownTexts, extra)
    },

    nonPublicWordHashes(runId, extraTexts, max) {
      return ledger.nonPublicWordHashes?.(runId, extraTexts, max)
    },

    async twinDocument(runId, url, owner, o): Promise<string | undefined> {
      if (!twin) return undefined
      try {
        return await twin.fetchText(runId, url, owner, o) // V3: `published` only from the core (the address was shown by a public read)
      } catch {
        return undefined
      }
    },

    publicReuse(runId) {
      return ledger.publicReuseOf(runId)
    },

    drainTwinAudit(runId) {
      const list = twinAudits.get(runId) ?? []
      twinAudits.delete(runId)
      return list
    },

    registerUserSecrets(runId, message) {
      for (const v of userSecretsIn(message)) ledger.recordUserSecret(runId, v)
    },

    checkAccountFlow(runId, value, toProfileId: ProfileId): TaintHit | null {
      const r = runs.get(runId)
      const entities = r ? entitiesOf(r) : undefined
      const exempt = entities ? (fragment: string) => entities.text.includes(fragment) : undefined
      return ledger.check(runId, value, '', toProfileId, exempt, { accountOnly: true })
    },

    readSources(runId) {
      return ledger.readSources(runId)
    },

    readsToken(runId, token, toOrigin, toProfileId: ProfileId): TaintHit | null {
      return ledger.readsToken(runId, token, toOrigin, toProfileId)
    },

    echoedBy(runId, value, toOrigin, profileId?: ProfileId): boolean {
      return ledger.echoedBy(runId, value, toOrigin, profileId)
    },

    nativeShows(runId, pageUrl, value, profileId) {
      return ledger.nativeShows(runId, pageUrl, value, profileId)
    },

    recordNative(runId, pageUrl, text, profileId) {
      run(runId)
      ledger.recordNative(runId, pageUrl, scrubber.scrub(text), profileId)
    },

    checkEgress(runId, value, toOrigin, toProfileId: ProfileId, pageSites?: ReadonlySet<string>, pageUrl?: string, navQuiet?: Pick<NavQuiet, 'urls' | 'mode'>): TaintHit | null {
      const r = runs.get(runId)
      const entities = r ? entitiesOf(r) : undefined
      const exempt = entities ? (fragment: string) => entities.text.includes(fragment) : undefined
      const sites = pageSites && pageSites.size > 0 ? pageSites : undefined
      // a request the PAGE made: real text overlap only (no "anything composed into another profile" provenance rule, no outgoing-history bookkeeping)
      // R101 CARD17: a fragment the requesting document holds natively (its address; its text as first read, before any agent input) is not foreign data. A registered secret never counts as native.
      const native = pageUrl ? (fragment: string): boolean => !scrubber.contains(fragment) && ledger.nativeHas(runId, pageUrl, fragment, toProfileId) : undefined
      const seen = sites ? (fragment: string): boolean => ledger.seenOn(runId, sites, fragment, toProfileId) : undefined
      return ledger.check(runId, value, toOrigin, toProfileId, exempt, {
        egress: true,
        ...(seen || native ? { own: (fragment: string) => seen?.(fragment) === true || native?.(fragment) === true } : {}),
        // R101 CARD20: a known secret in the phrase is never exempted
        ...(navQuiet ? { navQuiet: { urls: navQuiet.urls, mode: navQuiet.mode, never: (fragment: string) => scrubber.contains(fragment) } } : {}),
      })
    },

    provenance(runId, value) {
      const r = runs.get(runId)
      if (!r) return false
      return valueInUserMessages(entitiesOf(r), value)
    },

    scrub(text) {
      return scrubber.scrub(text)
    },

    /**
     * Audit of a string that is about to be read by the model (it has been scrubbed already): `masked` = secrets masked in it, `registered` =
     * registered secrets (saved logins / cards, typed credentials, provider keys) still in it, `patterns` = card / key / token / key-file /
     * one-time-code patterns still in it. The last two are what a receipt reports as "reached the model": 0 unless something forgot to scrub.
     */
    secretAudit(text) {
      const s = String(text ?? '')
      if (!s) return { masked: 0, registered: 0, patterns: 0 }
      const masked = (s.match(/\[REDACTED:[a-z]+\]/g) ?? []).length
      return { masked, registered: scrubber.count(s), patterns: redactPatterns(s).hits.length }
    },

    registerSecret(runId, value, opts) {
      scrubber.register(runId, value, opts)
    },

    holdsSecret(text) {
      return typeof text === 'string' && text.length > 0 && scrubber.contains(text)
    },

    forgetTab(tabId) {
      scrubber.forgetTab(tabId)
      clearCaptureWithheld(tabId) // agent review (RULED 17 Dec 2026): the tab's withhold mark and the fields an approval picture paints over go with it
    },

    hasFilled() {
      return scrubber.hasFilled()
    },

    scrubFilled(text) {
      return scrubber.scrubFilled(text)
    },

    registerUserMessage(runId, text) {
      const r = run(runId)
      guard.registerUserSecrets?.(runId, text)
      r.messages.push(text)
      if (r.messages.length > MAX_MESSAGES) r.messages.shift()
      r.entities = undefined
    },

    registerUserPickedPath(runId, path) {
      const r = run(runId)
      if (!r.picked.includes(path)) r.picked.push(path)
    },

    registerUserOrigin(runId, origin) {
      const r = run(runId)
      try {
        const o = new URL(origin).origin
        if ((o.startsWith('https://') || o.startsWith('http://')) && !r.origins.includes(o)) r.origins.push(o)
      } catch {
        /* not an origin */
      }
    },

    userOrigins(runId) {
      const r = runs.get(runId)
      return r ? [...new Set([...originsInMessages(r.messages), ...r.origins])] : []
    },

    userPickedPaths: (runId) => [...(runs.get(runId)?.picked ?? [])],
    userMessages: (runId) => [...(runs.get(runId)?.messages ?? [])],
    envelopeCount: (runId) => runs.get(runId)?.calls ?? 0,

    endRun(runId) {
      twin?.forget(runId)
      twinAudits.delete(runId)
      runs.delete(runId)
      ledger.forget(runId)
    },

    tagFor: (runId, callId) => tag(run(runId), callId),
  }
  return guard
}
