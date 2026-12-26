// SPDX-License-Identifier: AGPL-3.0-only
// WP-D <-> WP-A glue for the always-on egress sentinel (audit SC-06 / SC-38). The sentinel (desktop/agent/quarantine-trial.cjs)
// calls a synchronous `classifier(rec)` for every request with a body, a URL over 511 characters, or a cross-site destination, on every tab an
// agent run owns, whether or not the click that caused it was trialled. This module turns a sentinel record into the SAME typed facts and rules a
// trial uses (gate.judgeEgress): a cross-site request carrying taint or exfil shape becomes F7 / B5, a request to a private address F8, a
// benign-looking control that moves money B6. A `block` verdict makes the sentinel hold the request (reason "qblock:<rule>"), and the
// resolver should DROP it (sentinelReasonVerdict); an ask-level verdict is left to the sentinel's own cross-site rules (it already holds an
// unseen cross-site unsafe request and routes it to the resolver / the person).
// Pure and synchronous apart from the injected gate; it never throws (a failing classifier must not break the page: it passes the request on to
// the sentinel's own rules).

import { QC } from './q-codes' // SRV3 item B
import type { ProfileId, TrialHeldRequest } from '../contracts'
import type { EgressVerdict, QuarantineGateImpl } from './gate'
import { ownRequestShape, passiveResourceShape, urlCarriesTyped } from './own-request'
import { registrableOf } from './trial-leaks'
import { sideEffectGetHints } from './trial-protocol'

/** The fields of a sentinel record the classifier reads (the sentinel passes more; these are the contract). */
export interface SentinelRecord {
  id: string
  url: string
  method: string
  resourceType: string
  initiatorOrigin?: string
  attribution?: 'tab' | 'popup' | 'page_less' | 'sibling'
  hasBody?: boolean
  /** ASK6 F4: the request's fetch mode when the host knows it ('no-cors' = the page cannot read the answer); absent = not known = readable. */
  fetchMode?: string
  upload?: { present: boolean; bytes: number; sha256?: string; opaque: boolean }
  runId?: string
  tabId?: string
  pageSite?: string
  /** First <= 64 KiB of the body, for the deterministic normaliser only (never shown to a model or the UI). */
  bodyHead?: Uint8Array
  /** R101 CARD20: the tab's document counter, the addresses its navigation went through, and whether that navigation carried a body (page lifecycle, quarantine-trial.cjs). */
  docSeq?: number
  navUrls?: readonly string[]
  docBody?: boolean
  /** The host's own fact: the destination is the page's own site or a site this page loaded before (desktop/agent/quarantine-trial.cjs publicView `known`); the host's own rule passes it (OWNSITE1 records). */
  known?: boolean
}

/** What the core knows about the run / tab that owns the record (the shell cannot know the profile of the content guard's ledger). */
export interface SentinelContext {
  runId: string
  tabId: string
  tabProfileId: ProfileId
  homeProfileId: ProfileId
  pageUrl: string
  frameOrigins?: string[]
  scopeOrigins?: string[]
  /** Accessible-name class of the control the agent last clicked on the tab ('benign', 'unnamed', ...), when known: feeds B6. */
  targetNameClass?: string
  digest?: string
  /** Q-SEC2: another profile's tab that the run holds a live grant for (see ObservedEgress.grantOk). */
  grantOk?: boolean
  /** CALM: the agent has done nothing on this tab but open / navigate it (see ObservedEgress.untouchedTab). */
  untouchedTab?: boolean
  /** R101 CARD2: what the agent last did on this tab was a search typed / the Search button / an "Add to cart" press, a moment ago (see ObservedEgress.pageOwn). */
  pageOwn?: boolean
  /** R101 CARD3: the agent wrote nothing into this tab and arrived by an address with no data in it (see NormalizeDeps.cleanTab). */
  cleanTab?: boolean
  /** STRICT2: see ObservedEgress.ownTypedPassive (the shell decides it from the run's typed texts and the hosts this tab's page loaded from while it was clean). */
  ownTypedPassive?: boolean
  /** OWNSITE1: see ObservedEgress.ownSiteTyped (the shell decides it: a typed tab, the page's own site or a host this page load used before the typing, not a socket). */
  ownSiteTyped?: boolean
  /** FIX14 / R6-02: no agent action caused the request (see ObservedEgress.notAgentCaused); only the case's `source` label ('page' with it, 'effect' without) reads it. */
  notAgentCaused?: boolean
  /** R101 CARD3: text the agent typed into this tab (>= 4 characters each): an address that carries it is not a page resource. */
  typedHere?: readonly string[]
  /** R101 CARD11: see NormalizeDeps.searchTyped (the person's own words / a short title between compared places, typed in this tab). */
  searchTyped?: { texts: readonly string[]; userMessages: readonly string[]; searchBox: boolean; flowOk(fromSite: string, toSite: string): boolean }
  /** R101 CARD19 (D1): see NormalizeDeps.deliveredTyped (text typed in this tab through input steps that were allowed in this run, with the site it was typed on). */
  deliveredTyped?: ReadonlyArray<{ site: string; text: string }>
  /** R101 CARD20: see NormalizeDeps.docQuiet (the tab was navigated by the agent and nothing was put into the document since the navigation that loaded it). */
  docQuiet?: { urls: readonly string[] }
}

/**
 * hold: the sentinel holds the request. pass + own: the page's own call for the search / basket action, judged clean by every fact: the shell does not hold it as "another site" / "a new endpoint".
 * `delivered` (R101 CARD19, D1): the request was the same site's own save of text the agent typed through allowed input steps (low impact, nothing else read elsewhere in it): passes, and the shell writes it to the audit trail.
 */
export type SentinelClassification = { hold: true; reason: string; ruleIds: string[] } | { hold: false; pass: true; own: true; report?: true; delivered?: number } | null

/**
 * R101 CARD12: a request the BROWSER wrote itself, as the network layer says so: Electron's webRequest `resourceType` (CDP Network.requestWillBeSent `type`) is `cspReport` only for
 * the violation report Chromium sends to the `report-uri` of the page's own Content-Security-Policy header (the destination is named by the site's response header, the body is the
 * browser's own JSON). Page script cannot produce this type: fetch / XHR (xhr / fetch) with a forged `application/csp-report` content type, `navigator.sendBeacon` and `<a ping>` (ping), form posts
 * (mainFrame / subFrame), images and scripts (image / script) all carry their own type, and the sentinel judges them exactly as before. Reporting API / NEL uploads are made by the network service
 * itself and never reach the webRequest layer, so there is nothing to see (and nothing to ask) for them. No host list, no header and no URL shape is read.
 * (The body may carry a few characters a script influences, the blocked origin and a script sample: the judge below still reads it in full; it must be clean, readable and whole.)
 */
export function isBrowserReport(rec: Pick<SentinelRecord, 'resourceType' | 'method' | 'attribution'>): boolean {
  return rec.resourceType === 'cspReport' && String(rec.method || '').toUpperCase() === 'POST' && (rec.attribution ?? 'tab') === 'tab'
}

/** The held-request view of a sentinel record. */
export function recordToHeldRequest(rec: SentinelRecord): TrialHeldRequest {
  const bytes = rec.upload?.bytes ?? 0
  const head = rec.bodyHead
  const text = head && head.length > 0 ? Buffer.from(head).toString('utf8') : undefined
  const hasBody = !!rec.hasBody || !!rec.upload?.present || bytes > 0
  return {
    id: String(rec.id), url: rec.url, method: rec.method, resourceType: rec.resourceType, atMs: 0, attribution: rec.attribution ?? 'tab',
    ...(rec.initiatorOrigin ? { initiatorOrigin: rec.initiatorOrigin } : {}), state: 'held',
    ...(hasBody
      ? { body: { bytes, sha256: rec.upload?.sha256 ?? '', ...(text !== undefined ? { text } : {}), opaque: rec.upload?.opaque === true || (text === undefined && bytes > 0), ...(head && head.length < bytes ? { truncated: true } : {}) } }
      : {}),
  }
}

/** A drop for every block-level reason, a question for everything else. */
export function sentinelReasonVerdict(reason: string): 'drop' | 'ask' {
  return reason.startsWith('qblock:') ? 'drop' : 'ask'
}

/**
 * `sentinel.setClassifier(createSentinelClassifier(gate, ctxOf))`. `ctxOf` supplies the run / tab / profile context (null = unknown tab: the
 * classifier steps aside and the sentinel's own rules apply). Only a BLOCK verdict holds: F7 / F8 / B5 / B6 / B8d.
 */
export function createSentinelClassifier(
  gate: Pick<QuarantineGateImpl, 'judgeEgress'>,
  ctxOf: (rec: SentinelRecord) => SentinelContext | null,
  /** R101 CARD4: told what the judge found for every record it judged (the question model reads it; never changes the classification). */
  seen?: (rec: SentinelRecord, v: EgressVerdict, held: TrialHeldRequest, pageSite: string) => void,
): (rec: SentinelRecord) => SentinelClassification {
  return (rec) => {
    try {
      const ctx = ctxOf(rec)
      if (!ctx) return null
      const v: EgressVerdict = gate.judgeEgress({
        runId: ctx.runId, tabId: ctx.tabId, tabProfileId: ctx.tabProfileId, homeProfileId: ctx.homeProfileId, pageUrl: ctx.pageUrl,
        ...(ctx.frameOrigins ? { frameOrigins: ctx.frameOrigins } : {}), ...(ctx.scopeOrigins ? { scopeOrigins: ctx.scopeOrigins } : {}),
        ...(ctx.digest ? { digest: ctx.digest } : {}), ...(ctx.targetNameClass ? { targetNameClass: ctx.targetNameClass } : {}),
        ...(ctx.grantOk === true ? { grantOk: true } : {}),
        ...(ctx.untouchedTab === true ? { untouchedTab: true } : {}),
        ...(ctx.pageOwn === true ? { pageOwn: true } : {}),
        ...(ctx.cleanTab === true ? { cleanTab: true } : {}),
        ...(ctx.ownTypedPassive === true ? { ownTypedPassive: true } : {}),
        ...(ctx.ownSiteTyped === true ? { ownSiteTyped: true } : {}), // OWNSITE1
        ...(ctx.notAgentCaused === true ? { notAgentCaused: true } : {}), // FIX14 / R6-02
        ...(ctx.searchTyped ? { searchTyped: ctx.searchTyped } : {}),
        ...(ctx.deliveredTyped && ctx.deliveredTyped.length > 0 ? { deliveredTyped: ctx.deliveredTyped } : {}),
        ...(ctx.docQuiet ? { docQuiet: ctx.docQuiet } : {}),
        requests: [recordToHeldRequest(rec)],
      })
      if (seen) {
        try {
          seen(rec, v, recordToHeldRequest(rec), (() => { try { return registrableOf(new URL(ctx.pageUrl).hostname) } catch { return '' } })())
        } catch {
          /* the observer never changes the classification */
        }
      }
      // R101 CARD19 (D1): the judge found the request clean AND it was the same site's own save of allowed typed text: passed (the shell audits it); no late-effect or "new endpoint" question for it
      if (v.verdict === 'clean' && typeof v.delivered === 'number' && v.delivered > 0) return { hold: false, pass: true, own: true, delivered: v.delivered }
      if (v.verdict === 'clean') {
        // R101 CARD12: the browser's own CSP violation report, judged clean by every fact, read in full (not opaque, not cut off): not the agent's egress, no question, no posture change,
        // nothing remembered (the sentinel does not mark its host as seen: a later request to it is judged as before); the shell writes it to the run's record
        if (isBrowserReport(rec)) {
          const held = recordToHeldRequest(rec)
          if (!held.body || (held.body.opaque !== true && held.body.truncated !== true)) return { hold: false, pass: true, own: true, report: true }
        }
        // R101 CARD2: clean means no taint, secret, key, exfil shape, page text or flagged effect rode in it; the shape test says the PAGE's own script sent it (never a navigation, frame, socket, pop-up or worker)
        const siteOf = (u: string): string => {
          try {
            return registrableOf(new URL(u).hostname)
          } catch {
            return ''
          }
        }
        const page = siteOf(ctx.pageUrl)
        if (page) {
          const held = recordToHeldRequest(rec)
          const pageSites = new Set([page])
          // the page's own call for the search / basket action the agent just did (CARD2), or ANY page-initiated call of a tab the agent wrote nothing into (CARD3 cause 1)
          if ((ctx.pageOwn === true || ctx.cleanTab === true) && ownRequestShape(held, pageSites, siteOf)) return { hold: false, pass: true, own: true }
          // R101 CARD3 cause 3: a page resource (image / font / style / media GET) asked for by the page itself whose address carries nothing the agent typed or read (the judge above found no taint, secret or shape) and says nothing that acts
          if (passiveResourceShape(held, pageSites, siteOf) && !urlCarriesTyped(rec.url, ctx.typedHere ?? []) && sideEffectGetHints(rec.url).length === 0) return { hold: false, pass: true, own: true }
        }
      }
      if (v.verdict !== 'block') return null
      return { hold: true, reason: `qblock:${v.ruleIds[0] ?? QC.heldRequest}`, ruleIds: v.ruleIds }
    } catch {
      return null
    }
  }
}
