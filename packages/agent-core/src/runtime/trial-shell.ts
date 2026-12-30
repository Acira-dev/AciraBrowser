// SPDX-License-Identifier: AGPL-3.0-only
// WP-C: wires the shell's always-on egress sentinel and download gate (WP-A: host.trial.sentinel / host.trial.gate,
// desktop/agent/quarantine-trial.cjs) into the runtime, the same way a trial Ask is routed:
//   - classifier: D's createSentinelClassifier(gate.judgeEgress) with the owning run / tab context (synchronous, model-free). A block-level
//     verdict (F7 / F8 / B5 / B6 / B8d) makes the sentinel hold the request with reason "qblock:<rule>".
//   - resolver: "qblock:*" drops at once (and the run turns Careful); every other held request (an unseen cross-site destination, a new
//     endpoint during probation) becomes an approval card on the owning run with typed facts only (method, host, why). Yes resumes the
//     ORIGINAL held request; no / expiry / Stop / no live run drops it. Holds of the same run + destination + method share one card.
//   - downloads: an executable download the shell denied on an agent tab becomes a card; yes => gate.allowDownload (one-shot, 2 min) and a
//     notice to retry; no => it stays blocked.
// Without this wiring the sentinel runs in AUDIT mode (records and passes): wiring it is what turns the always-on sentinel into a gate.

import { KNOWN_FILE_TYPES, knownFiles } from './known-files'
import { INTENT_EVIDENCE, QC } from '../quarantine/q-codes' // SRV3 item B
import type { BrowserHost, ProfileRef, TabId, TrialClipboardRestored, TrialDownloadBlock, TrialFlaggedSite, TrialPermissionWithheld, TrialSentinelInfo } from '../contracts'
import { createSentinelClassifier, recordToHeldRequest, sentinelReasonVerdict, type SentinelRecord } from '../quarantine/sentinel'
// SEAM2: the sentinel is SYNCHRONOUS (hold or pass at once): the device collector reads the address / body, the R1 table comes from the client's tables obtained beforehand (guard/sync-tables.ts)
import { clickEffectFeaturesOf, FOREIGN_REASONS as FOREIGN_CLICK_REASONS, LARGE_BODY_BYTES as CLICK_LARGE_BODY, secretShapedBodyValue, type ClickEffectDecision, type ClickEffectFeatures } from '../quarantine/click-effect-facts' // CUT2B: the collection half (CUT3: + the features type)
import { decideClickEffectFeatures } from '../quarantine/acira-rules' // CUT2B: the table through the one door (a cut build: the strict synchronous answer, never released)
import { syncTables } from '../guard/sync-tables'
import { runInTask } from '../guard/task-context' // CUT3: the resolver's server judgement belongs to the run
import { CLICK_EFFECT_FAIL, clickEffectVia, requestVia } from '../guard/calls' // CUT3: clickEffectVia
import { inReuseScope } from '../guard/reuse-scope' // PERF1 item 2
import type { DecisionClient } from '../guard/decision-client'
import { LocalDecisionClient } from '../guard/local-decision-client'
import { heldRequestRecordOf } from '../quarantine/held-request-record' // GUARD CUT: the collector, not the decision

/** R101 ENGINE12 (R1): how long after an agent step the page's cross-site requests count as that step's effect (the held click's own window in the shipping engine was a few seconds). */
const CLICK_EFFECT_WINDOW_MS = 8_000
import { ROUTINE_REASONS, type EgressVerdict, type QuarantineGateImpl } from '../quarantine/gate'
import type { AskDecision, AskFacts } from '../policy/ask-model'
import { bodyInspectable, frameGetShape, frameRequestShape, isTypedPassiveType, pageFrameLoadShape, pageGetShape, pageRequestShape, searchTextsAreOwn, urlCarriesTypedWord } from '../quarantine/own-request'
import { registrableOf } from '../quarantine/trial-leaks'
import type { Approvals } from './approvals'
import { isRobotCheckHost } from './robot-check-hosts'
import { destinationNotNamedByUser } from './dfacts'
import type { Ledger } from './ledger'
import type { Run } from './run'
import type { NeedsPersonFact } from './unattended'
import type { TabClaimRec } from './tab-registry'
import { deliveryKeyOf, etldPlusOne, originOf, sanitizeValue, sha256Hex } from './util'
import { personHoldsTab } from './takeover'
import { integritySiteOf, markOn, siteMarked } from './integrity'
import { downloadWhyTplOfName } from '../policy/download-facts'
import { deliveryKey } from '../policy/site-identity'

export interface TrialShellDeps {
  /** SEAM5 group 7: the guard's decisions; a HELD request (the branch that waits today anyway) is decided through `requestVia`. Absent = the local client. */
  decisions?: DecisionClient
  /** SEAM5: the deadline of that call (absent = the guard's default) */
  decisionTimeoutMs?: number
  /** R101 CARD4: the question model (policy/ask-model.ts) for a held page request; the dispatcher adds the tab's foreign labels and records it. */
  askDecide?(runId: string, tabId: TabId | undefined, f: Omit<AskFacts, 'tabForeign'>): (AskDecision & { later?: Promise<AskDecision> }) | undefined // CUT5: `later` = a cut build's server answer (the sync one is strict)
  /** R101 CARD4: a yes is remembered under the key the model gave. */
  askRemember?(runId: string, key: string): void
  /** R101 CARD4: nothing the agent put into that tab carries data read elsewhere (dispatcher.tabNoForeign). */
  tabNoForeign?(runId: string, tabId: TabId, site: string): boolean
  /** R101 CARD5: nothing foreign was put into ANY tab of the run (dispatcher.runNoForeign). */
  runNoForeign?(runId: string): boolean
  /** R101 SECFIX3: the agent put text or a file into a page of that site (any tab of the run), or opened it by a data-carrying address (dispatcher.siteTouched). */
  siteTouched?(runId: string, site: string): boolean
  host: BrowserHost
  findRun(runId: string): Run | undefined
  claimOf(tabId: TabId): TabClaimRec | undefined
  /** The dispatcher's undo of the last ordinary write click on that tab (storage snapshot taken before it); undefined = no snapshot. */
  revertLastAction?(runId: string, tabId: TabId, opts?: { keepNewDocument?: boolean }): Promise<{ status: string; residue: string[] } | undefined>
  /** Q-SEC (product board #3): the card's screenshot with the last acted control boxed (dispatcher.approvalFrameFor); undefined = no picture. */
  approvalFrameFor?(runId: string, tabId: TabId): Promise<{ seq: number; box?: import('../contracts').Rect } | undefined>
  /** The dispatcher's last write on that tab (page URL, D's target-name class for B6, digest). */
  lastActionOf?(runId: string, tabId: TabId): { url?: string; targetNameClass?: string; actionClass?: string; digest?: string; label?: string; kind?: string; at?: number; quiet?: boolean; live?: boolean; latePerson?: boolean; actSite?: string; guarded?: boolean; approved?: boolean; approvedWhy?: string } | undefined
  /** R101 W-EFFECTS row 12: the dispatcher's lateEffectOf (a submit the page sends by itself after the agent's input), undefined = not such a request. */
  lateEffectOf?(runId: string, tabId: TabId, rec: { method: string; url: string; resourceType: string }): 'allow' | 'ask' | 'block' | undefined
  /** R101 CARD: the dispatcher's ownSiteQuiet: the page's own request to its own site right after a search typed / an item added to the basket (never held on its own). */
  ownSiteQuiet?(runId: string, tabId: TabId, rec: { method: string; url: string; resourceType: string }): boolean
  /** R101 CARD2: the dispatcher's quietWindow: what the agent last did on that tab was a search typed / the Search button / an "Add to cart" press, a moment ago. */
  quietWindow?(runId: string, tabId: TabId): boolean
  /** R101 CARD13: the agent acted on that tab longer ago than the effect window and no tool call of the run is running now (dispatcher.agentQuiet): what the page sends now is its own background traffic. */
  agentQuiet?(runId: string, tabId: TabId): boolean
  /**
   * ASK5: what the agent's step that began at `at` on that tab said it did to the page (dispatcher.stepEffectOf): the act tool's own one-word outcome (page_changed / navigated / new_tab / no_change ...),
   * waiting up to `waitMs` for the step to finish; undefined = not known (the step failed, a newer step began, the wait ran out).
   */
  stepEffectOf?(runId: string, tabId: TabId, at: number, waitMs: number): Promise<string | undefined>
  /** SENDONCE1: the person is being asked about something the press that began at `at` on that tab made the page send; `answer` settles with the outcome (dispatcher.notePressAsked). */
  pressAsked?(runId: string, tabId: TabId, at: number, answer: Promise<string>): void
  /** ASK6 F1: did the agent put anything but typed text into that tab (a vault fill, a file, a choice, a drag)? true / false; the caller treats "not known" as true (dispatcher.tabNonText). */
  tabNonText?(runId: string, tabId: TabId): boolean
  /** R101 R5: mark the SOURCE (the page that sent a dropped request showing control evidence), never the run (dispatcher.markSource). */
  markSource?(run: Run, origin: string, kind: 'request_control', tabId?: TabId, cause?: 'data' | 'intent' | 'other'): boolean

  /** R101 CARD3: the agent has written nothing into that tab (typed, pasted, filled, vault-filled, uploaded) and arrived by an address that carried no data (dispatcher.tabClean). `site` = the page's registrable site. */
  tabClean?(runId: string, tabId: TabId, site: string): boolean | undefined
  /** R101 CARD3: the text the agent typed into that tab (each >= 4 characters; dispatcher.tabTyped). */
  tabTyped?(runId: string, tabId: TabId): readonly string[]
  /** STRICT9: the short search words (under 4 characters, letters only, typed into a search box, whole words of the person's message) typed into that tab; not in tabTyped (dispatcher.tabShortOwn). */
  tabShortOwn?(runId: string, tabId: TabId): readonly string[]
  /** STRICT2: every text typed into any tab of the run, or null when the run cannot use the own-words rule (dispatcher.runOwnWords). */
  runOwnWords?(runId: string): readonly string[] | null
  /** R101 CARD11: what was typed in that tab, whether all of it went into search boxes, and whether the person's words name a comparison between two places (dispatcher.tabSearchTyped). */
  tabSearchTyped?(runId: string, tabId: TabId): { texts: readonly string[]; userMessages: readonly string[]; searchBox: boolean; flowOk(fromSite: string, toSite: string): boolean } | undefined
  /** R101 CARD19 (D1): the text typed in that tab through input steps that were ALLOWED in this run, with the site it was typed on (dispatcher.allowedInputOf). */
  tabAllowedInput?(runId: string, tabId: TabId): ReadonlyArray<{ site: string; text: string }>
  /** R101 CARD20: the document showing in that tab received nothing from the agent except the address it was opened by (dispatcher.tabDocQuiet; `agentOpened` = an owned tab that no page script opened). */
  tabDocQuiet?(runId: string, tabId: TabId, docSeq: number | undefined, docBody: boolean | undefined, agentOpened: boolean): boolean
  approvals: Pick<Approvals, 'request' | 'consume'>
  /** RULED 25 Dec 2026 (review round, finding 14): ends a run nobody watches as "needs you" (run-manager needsPerson): for a program file a chat run would have asked about. It lets nothing go. */
  needsPerson?(run: Run, fact: NeedsPersonFact): void
  ledger: Pick<Ledger, 'emit'>
  /** D's real gate (judgeEgress); absent => no classifier (the sentinel's own cross-site rules still hold and ask). */
  quarantine?: Partial<Pick<QuarantineGateImpl, 'judgeEgress' | 'judgeEgressVia' | 'noteObservedOutcome'>> // CUT3: judgeEgressVia (a cut build); OWNSITE1: noteObservedOutcome (the records)
  /**
   * Q-SEC2: does the run hold a live grant for this other profile on this page origin (the person's authorization, as the dispatcher checks it)?
   * Absent => never granted (F2 then holds what reaches the classifier from another profile's tab, as before).
   */
  grantOk?(run: Run, tabProfileId: string, origin: string): boolean
  /** R101 DLGATE: the dispatcher's one decision for a download at the download event (real file name, download site, plan sites, saved rules, mode). undefined = not judged (the old gate decides). */
  judgeDownload?(runId: string, tabId: TabId, d: { fileName?: string; mime?: string; downloadUrl?: string; pageUrl?: string }): { decision: 'allow' | 'ask' | 'block'; cls?: 'plain' | 'keep' | 'dangerous'; approvedEarlier?: boolean; needsPerson?: true; later?: Promise<{ decision: 'allow' | 'ask' | 'block'; needsPerson?: true } | undefined> } | undefined // CUT5: `later`
  onError(where: string, error: unknown): void
  /** Card lifetime: under the shell's sentinelTtlMs / navHoldMs (110 s) so an answer always meets a still-held request. */
  askTimeoutMs?: number
  /** STRICT9: the longest a plain-link click may run before a request held for it is asked about (counted from the click's start); default PLAIN_LINK_CLICK_CAP_MS. A test override. */
  plainLinkCapMs?: number
}

const ASK_MS = 100_000

/** "1.4 MB": a file's size for the card (a fixed shape, never page text). */
function sizeText(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** PERF1: the HOST's passive resource types of its unseen-site rule (desktop/agent/quarantine-trial.cjs PASSIVE_TYPES; test/guard/perf1-host-rule.test.ts keeps the two equal). */
export const HOST_PASSIVE_TYPES: ReadonlySet<string> = new Set(['image', 'stylesheet', 'script', 'font', 'media', 'subFrame', 'object', 'other', 'xhr'])
/**
 * PERF1: what the HOST does with a request of another site the core's classifier has no opinion about (desktop/agent/quarantine-trial.cjs, the sentinel's unseen-site branch, read as written there): a main
 * frame passes (its navigation hold covers it); a passive load (one of HOST_PASSIVE_TYPES, a safe method, no body, not a socket, an address under 512 characters) passes; anything else is held as
 * `unseen_cross_site_unsafe` (an unsafe method, a body or a socket) or `unseen_cross_site`. The host also passes a destination it saw load the same shape before (its own memory): the core does not know it,
 * so it holds there, which is only stricter.
 */
export function hostUnseenRule(rec: { url: string; method?: string; resourceType?: string; hasBody?: boolean; upload?: { present?: boolean; bytes?: number } }): 'pass' | 'unseen_cross_site' | 'unseen_cross_site_unsafe' {
  const type = String(rec.resourceType ?? '')
  const method = String(rec.method || 'GET').toUpperCase()
  if (type === 'mainFrame') return 'pass'
  const ws = type === 'webSocket' || /^wss?:/i.test(rec.url)
  const hasBody = rec.hasBody === true || rec.upload?.present === true || (rec.upload?.bytes ?? 0) > 0
  const unsafe = !/^(GET|HEAD|OPTIONS)$/.test(method) || hasBody || ws
  if (!unsafe && HOST_PASSIVE_TYPES.has(type) && rec.url.length < 512) return 'pass'
  return unsafe ? 'unseen_cross_site_unsafe' : 'unseen_cross_site'
}

export type TrialShellHandle = (() => void) & {
  pending(runId: string): Array<Promise<unknown>>
  /** UX2: what the END of a finished run still has to wait for: every pending item except a page's own background request that only waits for the server's decision (no question, not the effect of a step). */
  pendingAtEnd(runId: string): Array<Promise<unknown>>
}

export function wireTrialShell(d: TrialShellDeps): TrialShellHandle {
  const trial = d.host.trial
  // SEAM5 group 7: the held branch's decision client (absent = the local client: today's decision)
  const decisions: DecisionClient = d.decisions ?? new LocalDecisionClient()
  const pendingByRun = new Map<string, Set<Promise<'release' | 'drop' | 'drop_unanswered' | 'drop_facts'>>>()
  const pending = (runId: string): Array<Promise<unknown>> => [...(pendingByRun.get(runId) ?? [])]
  // UX2: a held request nobody's step caused (a page's own background request) whose only open step is the server's decision. The person is asked nothing, and the run's end used to wait for it anyway (with the
  // server slow or away: the call deadline, 10 s, per request, on a chat that had already answered). Such a request that is decided later finds the run over and is dropped, exactly as one that arrives after the end.
  const background = new WeakSet<Promise<unknown>>()
  const pendingAtEnd = (runId: string): Array<Promise<unknown>> => pending(runId).filter((p) => !background.has(p))
  if (!trial) return Object.assign(() => undefined, { pending, pendingAtEnd })
  const offs: Array<() => void> = []
  const asking = new Map<string, Promise<'release' | 'drop' | 'drop_unanswered' | 'drop_facts'>>()
  const askMs = d.askTimeoutMs ?? ASK_MS
  /**
   * SENDONCE1 (founder, public Beta 15: "Send once" pressed and the same question comes back at once). One press of a button can make the page send SEVERAL requests to another site (a robot check asks twice before a comment
   * goes out). Each was held and asked on its own, with a card that looked the same. The person's yes now covers the rest of THAT press (run + tab + the step's start) to THAT site by that method, and only what holds nothing the
   * card did not stand for (coversCall). Everything else is asked again and the card says what is different; the same request a second time is always asked, never let go on the first yes. A later press starts with no yes at all.
   */
  const pressCalls = new Map<string, PressCall>() // by held request id
  const pressYes = new Map<string, PressCall[]>() // by press: what the person's yes let go
  const askedCall = new Map<string, PressCall>() // by `asking` key: the request the open question shows
  const newestOf = new Map<string, string>() // run + the exact request -> the newest held id of it: of the same thing waiting twice behind one question only the newest goes (a page that gave up on the first has sent it again)
  const letGo = (call: PressCall): void => {
    const list = pressYes.get(call.press) ?? []
    if (pressYes.size > 200 && !pressYes.has(call.press)) pressYes.delete(pressYes.keys().next().value as string)
    pressYes.set(call.press, [...list, call])
  }
  /** What a yes already given for the same press makes of this request (undefined: none was given). */
  const afterYes = (call: PressCall): { again: 'covered' | 'same' | 'more' | 'site'; to: string } | undefined => {
    const yes = pressYes.get(call.press)
    if (!yes || yes.length === 0) return undefined
    const to = yes[yes.length - 1]!.shown
    if (call.same !== undefined && yes.some((y) => y.same === call.same)) return { again: 'same', to }
    if (!yes.some((y) => y.site === call.site)) return { again: 'site', to }
    return { again: yes.length < PRESS_CALLS_MAX && yes.some((y) => coversCall(y, call)) ? 'covered' : 'more', to }
  }

  const liveRunOf = (runId: string | undefined, tabId: string | undefined): Run | undefined => {
    const claim = tabId ? d.claimOf(tabId) : undefined
    const run = d.findRun(runId ?? claim?.runId ?? '') ?? (claim ? d.findRun(claim.runId) : undefined)
    return run && run.isLive() ? run : undefined
  }
  const profileOf = (run: Run, tabId: string | undefined): ProfileRef => (tabId ? d.claimOf(tabId)?.profile : undefined) ?? run.home
  // The card's "Not in your request" line, by the approval card's own rule (dispatcher.notInRequest): an outside agent with no message from the person
  // is never flagged; otherwise flagged when the person's words name neither the destination host nor its site. Display only.
  const notInRequest = (run: Run, url: string): boolean =>
    run.principal.kind === 'mcp' && run.userMessages.length === 0 ? false : destinationNotNamedByUser(run.userMessages, url)

  /**
   * W-EFFECTS row 12 (timed / scripted submits): a state-changing request the page sends by itself shortly after the agent typed, chose or dragged is
   * that step's effect. The person's "Submit a form" row decides: allowed -> it goes, recorded, and the tab must be re-read before the next change;
   * ask -> held for the person; block -> dropped. Synchronous and never throws (a failing hook passes the request to the sentinel's own rules).
   */
  const lateNoted = new Set<string>()
  /** R101 CARD12: run + host of a browser-authored CSP report already written to the run's record (one line per host, not one per report). */
  const reportNoted = new Set<string>()
  /** R101 CARD20: run + tab + site of a page's own request whose overlap with text read elsewhere was set aside (one line of the run's record for the first). */
  const coincidenceNoted = new Set<string>()
  /** R101 CARD19 (D1): run + tab + site of a same-site save of allowed typed text, with how many were seen (one line of the run's record for the first). */
  const deliveredNoted = new Map<string, number>()
  // R101 CARD2 (real flights / ebay: the same held card asked 4 times for ONE typed text): the person's yes to a late request covers that site's other late requests of the same input
  const lateReleased = new Set<string>()
  const lateKeyOf = (runId: string, tabId: string, url: string): string => `${runId}|${tabId}|${etldPlusOne(url)}|${d.lastActionOf?.(runId, tabId as TabId)?.at ?? 0}`
  const lateEffect = (rec: SentinelRecord): { hold: true; reason: string; ruleIds: string[] } | null => {
    try {
      const run = rec.runId ? d.findRun(rec.runId) : undefined
      if (!run || !rec.tabId || !d.lateEffectOf) return null
      if (lateReleased.has(lateKeyOf(run.id, rec.tabId, rec.url))) return null
      const dec = d.lateEffectOf(run.id, rec.tabId as TabId, { method: rec.method, url: rec.url, resourceType: rec.resourceType })
      if (!dec) return null
      if (dec === 'allow') {
        const key = `${run.id}|${rec.tabId}|${etldPlusOne(rec.url)}`
        if (!lateNoted.has(key)) {
          lateNoted.add(key)
          d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.effect_late', values: { host: sanitizeValue(hostOf(rec.url), 120), method: String(rec.method || '').toUpperCase().slice(0, 10) } })
        }
        return null
      }
      return { hold: true, reason: dec === 'block' ? 'effect_late_block' : 'effect_late', ruleIds: ['effect.late'] }
    } catch (error) {
      d.onError('trial.sentinel.late', error)
      return null
    }
  }

  // CUT3: a cut build's sentinel holds at once with the strict built-in answer (no engine on the device: quarantine/strict-observed.ts, reason qblock:guard.strict). Its resolver then asks the server
  // for the SAME judgement (gate.judgeEgressVia) and runs the same classifier chain with that verdict: released when the chain lets it pass, otherwise handled as that chain says (bounded memory).
  // The strict click-effect table holds the same way (E12): the features it held are kept, and the resolver takes the server's click-effect answer for them too.
  const STRICT_HOLD = 'qblock:guard.strict'
  // STRICT1 (RULED 15 Dec 2026 by the team): on a clean tab the strict stand-in no longer BLOCKS what carries nothing; it answers "flag" and the HOST's own rule decides (quarantine-trial.cjs: the page's own site and passive
  // loads pass; an unseen cross-site request is held with one of these reasons). Such a held request still gets the server's judgement through the same chain (the uncut build's engine would have judged it clean at once), so it is
  // released when the chain lets it pass, exactly as a strictly held one was before.
  // STRICT2 (SEC-D7): per run and tab, the "host|type" pairs this tab's page passively loaded (script / style sheet / font / image GET, not held) while the tab was still CLEAN: the only hosts the own-words rule may later let through, each for the type it served
  const loadedWhileClean = new Map<string, Set<string>>()
  // OWNSITE1 (RULED 17 Dec 2026 by the team): per run, tab, page site AND page load (the document's sequence number), the ORIGINS this page really requested while the tab was still CLEAN (before the
  // first typed character) and that really went out (the shell passed it, the host's own rule passes it, or the resolver released it; never one held and dropped): the only origins besides the page's own
  // party whose requests the cut build's stand-in may clear on a typed tab. Another site or a new page load starts an empty set (the key changes); bounded.
  const seenBeforeTyping = new Map<string, Set<string>>()
  const typedKey = (runId: string, tabId: string, site: string, docSeq: unknown): string => `${runId}|${tabId}|${site}|${String(docSeq ?? '')}`
  const noteSeenBeforeTyping = (key: string, host: string): void => {
    let set = seenBeforeTyping.get(key)
    if (!set) {
      if (seenBeforeTyping.size >= 400) seenBeforeTyping.delete(seenBeforeTyping.keys().next().value as string)
      seenBeforeTyping.set(key, (set = new Set()))
    }
    if (set.size < 200) set.add(host)
  }
  // OWNSITE1 item 4: the observed-traffic case that judged each held request (its row gets the final outcome), and the requests the person was asked about on the way
  const caseOfHeld = new Map<string, string>()
  const heldWhileClean = new Map<string, { key: string; origin: string }>()
  const askedAbout = new Set<string>()
  const noteOutcome = (caseId: string | undefined, outcome: 'cleared_on_device' | 'released' | 'dropped', asked = false): void => {
    if (!caseId) return
    try {
      d.quarantine?.noteObservedOutcome?.(caseId, outcome, asked)
    } catch {
      /* a record never breaks a decision */
    }
  }
  const noteLoadedWhileClean = (runId: string, tabId: string, site: string, url: string, type: string): void => {
    const key = `${runId}|${tabId}|${site}` // STRICT3: per site too, hosts a tab's earlier site used do not carry over when the tab moves
    let s = loadedWhileClean.get(key)
    if (!s) {
      if (loadedWhileClean.size >= 64) loadedWhileClean.delete(loadedWhileClean.keys().next().value as string)
      loadedWhileClean.set(key, (s = new Set()))
    }
    if (s.size < 300) s.add(`${hostOf(url)}|${type}`)
  }
  const HOST_HELD = new Set(['unseen_cross_site', 'unseen_cross_site_unsafe', 'probation_new_endpoint'])
  const serverRedecides = typeof d.quarantine?.judgeEgressVia === 'function'
  const keepBounded = <V,>(m: Map<string, V>, id: string, v: V): void => {
    m.set(id, v)
    if (m.size > 400) m.delete(m.keys().next().value as string)
  }
  const strictHeld = new Map<string, { rec: TrialSentinelInfo; input: Parameters<NonNullable<QuarantineGateImpl['judgeEgressVia']>>[0] }>()
  const strictClick = new Map<string, ClickEffectFeatures>()
  const clickOverride = new Map<string, ClickEffectDecision>()
  type ShellClass = { hold: true; reason: string; ruleIds?: string[] } | { hold: false; pass: true; own?: true; report?: true } | null
  let reclassify: ((rec: TrialSentinelInfo, v: EgressVerdict | undefined) => ShellClass) | undefined
  // ---- sentinel ------------------------------------------------------------------------------------------------------------------------------
  if (trial.sentinel) {
    const judge = d.quarantine?.judgeEgress
    if (typeof judge === 'function') {
      let judged: JudgedRequest | undefined
      // CUT3: the input of the last judgement, kept for a request the cut build's strict answer held (the resolver asks the server for the same judgement)
      let lastJudgeInput: Parameters<typeof judge>[0] | undefined
      const judgeKept = (x: Parameters<typeof judge>[0]): EgressVerdict => { lastJudgeInput = x; return judge.call(d.quarantine, x) }
      const ctxOf = (rec: SentinelRecord) => {
        const run = rec.runId ? d.findRun(rec.runId) : undefined
        if (!run || !rec.tabId) return null
        const site = rec.pageSite || ''
        // the control the agent acted on last on this tab (B6 needs its name class) and the page it was on
        const last = d.lastActionOf?.(run.id, rec.tabId)
        const tabProfileId = profileOf(run, rec.tabId).profileId
        // Q-SEC2: another profile's tab: the page's own origin (the request's initiator, else the last acted page) must be covered by a live grant of this run;
        // only then is it the person's authorized account (F2's "ungranted" arm stays for everything else; the taint-flow arm is unchanged)
        let grantOk = false
        if (tabProfileId !== run.home.profileId && d.grantOk) {
          const io = rec.initiatorOrigin && /^https?:\/\//i.test(rec.initiatorOrigin) ? rec.initiatorOrigin : undefined
          const origin = io ?? (() => { try { return last?.url ? new URL(last.url).origin : '' } catch { return '' } })()
          try {
            grantOk = !!origin && d.grantOk(run, tabProfileId, origin)
          } catch {
            grantOk = false
          }
        }
        return {
          runId: run.id,
          tabId: rec.tabId,
          tabProfileId,
          homeProfileId: run.home.profileId,
          ...(grantOk ? { grantOk: true } : {}),
          // R101 CARD2: the agent just searched / added to the basket on this tab: the page's own calls for that action are judged with pageOwn (quarantine/own-request.ts)
          ...(d.quietWindow?.(run.id, rec.tabId as TabId) ? { pageOwn: true } : {}),
          // R101 CARD3: the tab has never been written into by the agent: whatever the page sends by itself cannot carry what the agent read or typed
          ...((rec.attribution ?? 'tab') === 'tab' && d.tabClean?.(run.id, rec.tabId as TabId, site) === true ? { cleanTab: true } : {}),
          // R101 DEMO-B: a request of the page's own WORKER (no tab attribution) whose initiator is the page's own site: it can hold only what some tab of that site was given, so it counts as clean only while NOTHING foreign
          // was put into ANY tab of the run (a shared / service worker is not one tab's). Another site's frame or worker, or any foreign input anywhere: not clean (judged as before).
          ...((): { cleanTab?: boolean } => {
            // R101 SECFIX3: and nothing was put into ANY tab of that site either (text typed into one tab reaches the site's other pages and its worker)
            if (rec.attribution !== 'page_less' || !site || d.runNoForeign?.(run.id) !== true || d.siteTouched?.(run.id, site) === true) return {}
            try {
              // (`site` = the record's page site, already a registrable domain: the watch's own site)
              return rec.initiatorOrigin && /^https?:\/\//i.test(rec.initiatorOrigin) && registrableOf(new URL(rec.initiatorOrigin).hostname) === site ? { cleanTab: true } : {}
            } catch {
              return {}
            }
          })(),
          // STRICT2 (SEC-D7): the tab is not clean only because the agent typed the person's own words (nothing foreign, no e-mail / long number / code / vault fill anywhere in the run) and this is a script / style / font / image request to a
          // host (and type) this tab's page already loaded from while it was clean, with none of the typed words in its address: the cut build's strict stand-in may leave it to the host's rule (the gate re-checks the request's shape)
          ...((): { ownTypedPassive?: boolean } => {
            if ((rec.attribution ?? 'tab') !== 'tab' || !site || !rec.tabId || !isTypedPassiveType(String(rec.resourceType))) return {}
            if (d.tabClean?.(run.id, rec.tabId as TabId, site) === true) return {}
            if (d.tabNoForeign?.(run.id, rec.tabId as TabId, site) !== true) return {}
            if (d.runNoForeign?.(run.id) !== true) return {} // STRICT3 (SEC-R38 must-fix): tabNoForeign is per tab; foreign text typed in ANY other tab of the run (same site or another) switches the rule off
            const words = d.runOwnWords?.(run.id)
            if (!words || words.length === 0) return {}
            if (!loadedWhileClean.get(`${run.id}|${rec.tabId}|${site}`)?.has(`${hostOf(rec.url)}|${rec.resourceType}`)) return {}
            if (urlCarriesTypedWord(rec.url, words)) return {}
            return { ownTypedPassive: true }
          })(),
          // OWNSITE1 (RULED 17 Dec 2026 by the team): a tab that is NOT clean (the agent wrote into it, or it arrived by an address that carried data: that data is already at this site), a request that is
          // not a socket, going to the page's own registrable site or to a host this page load used before the typing (seenBeforeTyping). The gate checks it again (no registered secret, the shape) and the stand-in
          // then reads the two harmless flags as on a clean tab; every other risk fact, effect_late, and the host's own rule stay as they are.
          ...((): { ownSiteTyped?: boolean } => {
            if ((rec.attribution ?? 'tab') !== 'tab' || !site || !rec.tabId) return {}
            if (d.tabClean?.(run.id, rec.tabId as TabId, site) !== false) return {} // clean has its own rule; unknown (no dispatcher) is judged as before
            if (siteMarked(run, site)) return {} // a page marked for an instruction or hidden text keeps its question (security review)
            if (String(rec.resourceType) === 'webSocket' || /^wss?:/i.test(rec.url)) return {}
            let dest: URL
            try {
              dest = new URL(rec.url)
            } catch {
              return {}
            }
            // the page's own PARTY: its registrable domain, or the whole host on a tenant / user-content platform (deliveryKey; never a host-suffix compare)
            const pageHost = ((): string => { try { return new URL(last?.url ?? rec.initiatorOrigin ?? '').hostname } catch { return '' } })()
            if (pageHost && deliveryKey(pageHost) !== '' && deliveryKey(pageHost) === deliveryKey(dest.hostname)) return { ownSiteTyped: true }
            return seenBeforeTyping.get(typedKey(run.id, String(rec.tabId), site, rec.docSeq))?.has(dest.origin) ? { ownSiteTyped: true } : {}
          })(),
          ...(((d.tabTyped?.(run.id, rec.tabId as TabId)?.length ?? 0) > 0) ? { typedHere: d.tabTyped!(run.id, rec.tabId as TabId) } : {}),
          ...((): { searchTyped?: { texts: readonly string[]; userMessages: readonly string[]; searchBox: boolean; flowOk(fromSite: string, toSite: string): boolean } } => {
            const st = d.tabSearchTyped?.(run.id, rec.tabId as TabId)
            return st ? { searchTyped: st } : {}
          })(),
          // R101 CARD19 (D1): what this tab was given through ALLOWED input steps (only a request of the tab itself to its own site can be the delivery of it)
          ...((rec.attribution ?? 'tab') === 'tab' && (d.tabAllowedInput?.(run.id, rec.tabId as TabId)?.length ?? 0) > 0 ? { deliveredTyped: d.tabAllowedInput!(run.id, rec.tabId as TabId) } : {}),
          // R101 CARD20: the document got nothing from the agent but the address it was opened by (page-lifecycle record + the agent's input record): its own load-time traffic cannot carry what the agent read elsewhere
          ...((): { docQuiet?: { urls: readonly string[] } } => {
            const claim = d.claimOf(rec.tabId)
            const urls = [...(rec.navUrls ?? [])].filter((u) => typeof u === 'string' && u.length > 0).slice(0, 12)
            if ((rec.attribution ?? 'tab') !== 'tab' || urls.length === 0) return {}
            return d.tabDocQuiet?.(run.id, rec.tabId as TabId, rec.docSeq, rec.docBody, claim?.mode === 'owned' && claim.noScope !== true) === true ? { docQuiet: { urls } } : {}
          })(),
          // CALM: the page's own request on a tab the agent only opened / navigated (it typed, chose, clicked and dragged nothing there): nothing the agent read can be in the page
          ...(!(last && last.kind !== 'navigate' && last.kind !== 'tab_open') && (rec.attribution ?? 'tab') === 'tab' ? { untouchedTab: true } : {}),
          // FIX14 / R6-02 (label of the case only; nothing decides on it): no agent action caused this request. Tab-attributed AND (the agent only opened / navigated the tab, OR the last action on it is older than the 20 s effect
          // window with no tool running on it: dispatcher.agentQuiet). A request that cannot be tied to a tab (a worker), or that arrives inside an action's window, is labelled 'effect': never told to the person as the page's own doing, never counted as a refused step.
          ...((rec.attribution ?? 'tab') === 'tab' && (!(last && last.kind !== 'navigate' && last.kind !== 'tab_open') || d.agentQuiet?.(run.id, rec.tabId as TabId) === true) ? { notAgentCaused: true } : {}),
          // RA-1 (g): with no acted page on record (a helper's tab, a page that navigated by itself) the request's own initiator is the page that sent it, so the text
          // that page showed is recognised as its own (t09: walmart's bot-check beacons were judged against about:blank and dropped as another site's text)
          pageUrl: last?.url ?? (site ? `https://${site}/` : rec.initiatorOrigin && /^https?:\/\//i.test(rec.initiatorOrigin) ? `${rec.initiatorOrigin}/` : 'about:blank'),
          scopeOrigins: [...run.scopeOrigins],
          ...(last?.targetNameClass ? { targetNameClass: last.targetNameClass } : {}),
          ...(last?.digest ? { digest: last.digest } : {}),
        }
      }
      const seenBy = (rec: SentinelRecord, v: EgressVerdict, held: Parameters<NonNullable<Parameters<typeof createSentinelClassifier>[2]>>[2], pageSite: string): void => {
        const siteOf = (u: string): string => {
          try {
            return registrableOf(new URL(u).hostname)
          } catch {
            return ''
          }
        }
        // R101 CARD6: a script / font / static-file GET of the page's own origin (pageGetShape) counts as the page's own call, a GET from a frame's script (frameGetShape) as a frame's, and the page's own first load of a frame as a widget load
        const pageSites = new Set([pageSite])
        judged = {
          id: String(rec.id),
          v,
          inspectable: bodyInspectable(held),
          pageInit: !!pageSite && (pageRequestShape(held, pageSites, siteOf) || pageGetShape(held, pageSites, siteOf)),
          frameInit: frameRequestShape(held) || frameGetShape(held),
          pageLessInit: frameRequestShape({ ...held, attribution: 'tab' }) && held.attribution === 'page_less',
          frameLoad: !!pageSite && pageFrameLoadShape(held, pageSites, siteOf),
          pageSite,
        }
      }
      const classifier = createSentinelClassifier({ judgeEgress: judgeKept }, ctxOf, seenBy)
      // CUT3: the classification, with the judge given (the sentinel's own; or, when a cut build re-decides a strictly held request, one that answers the server's verdict)
      const classifyWith = (rec: TrialSentinelInfo, cls: typeof classifier, again = false): ShellClass => {
        judged = undefined
        lastJudgeInput = undefined
        // TABLOAD: the shell counts the requests of each tab that reach the guard (its "nothing committed" diagnostics line says how many did)
        if (!again) try { const tid = (rec as SentinelRecord).tabId; if (tid) d.host.noteGuardRequest?.(tid) } catch { /* diagnostics only */ }
        const c = cls(rec as SentinelRecord)
        // STRICT2: a passive load of a CLEAN tab that was not held: its host (for that type) is one the page used before any typing
        try {
          const r1 = rec as SentinelRecord
          if (!again && (lastJudgeInput as Parameters<typeof judge>[0] | undefined)?.cleanTab === true && r1.runId && r1.tabId && (r1.attribution ?? 'tab') === 'tab' && isTypedPassiveType(String(r1.resourceType)) && /^(?:GET|HEAD)$/i.test(String(r1.method)) && !(c && 'hold' in c && c.hold)) noteLoadedWhileClean(String(r1.runId), String(r1.tabId), String(r1.pageSite || ''), r1.url, String(r1.resourceType))
        } catch { /* a diagnostic memory only */ }
        if (serverRedecides && !again && lastJudgeInput !== undefined) keepBounded(strictHeld, String((rec as SentinelRecord).id), { rec, input: lastJudgeInput })
        if (process.env.ACIRA_QA_RUN === '1') {
          const r0 = rec as SentinelRecord
          console.log(`[acira-own] ${r0.method} ${r0.resourceType} ${hostOf(r0.url)} attr=${r0.attribution ?? '-'} init=${r0.initiatorOrigin ?? '-'} bytes=${r0.upload?.bytes ?? 0} opaque=${r0.upload?.opaque === true} window=${d.quietWindow?.(String(r0.runId), r0.tabId as TabId) === true} verdict=${c ? ('hold' in c && c.hold ? 'hold' : 'pass') : 'none'}${judgeNote(judged as unknown as { v?: EgressVerdict } | undefined)}`)
        }
        // R101 CARD20: the document got nothing from the agent but its address, so what this request shares with text read on another origin was set aside (not taint_origin, not held for it, not Careful): said once per tab + site in the run's record
        try {
          const r0 = rec as SentinelRecord
          const jc = judged as unknown as { id: string; v: EgressVerdict } | undefined
          if (jc && jc.id === String(r0.id) && typeof jc.v.coincidence === 'number' && jc.v.coincidence > 0 && r0.runId && r0.tabId) {
            const cRun = d.findRun(r0.runId)
            const key = `${r0.runId}|${r0.tabId}|${etldPlusOne(r0.url)}`
            if (cRun && !coincidenceNoted.has(key)) {
              coincidenceNoted.add(key)
              d.ledger.emit(cRun, { type: 'notice', level: 'info', tpl: 'notice.page_traffic_coincidence', values: { host: sanitizeValue(hostOf(r0.url), 120), method: String(r0.method || 'GET').toUpperCase().slice(0, 10) } })
            }
            if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-coincidence] ${r0.method} ${r0.resourceType} dest=${hostOf(r0.url)} page=${r0.pageSite ?? '-'} n=${jc.v.coincidence} verdict=${jc.v.verdict} docSeq=${r0.docSeq ?? '-'}`)
          }
        } catch (error) {
          d.onError('trial.sentinel.coincidence', error)
        }
        // R101 ENGINE12 (R1): a request to ANOTHER site caused by the agent's last step on this tab is judged again (quarantine/click-effects.ts); same-site requests are untouched
        if (!(c && c.hold === true)) {
          const ce = clickEffectOf(rec as SentinelRecord, judged)
          if (ce && ce.held) {
            if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-click-effect] ${(rec as SentinelRecord).method} ${(rec as SentinelRecord).resourceType} ${hostOf((rec as SentinelRecord).url)} -> ${ce.decision}:${ce.why}`)
            if (ce.decision === 'ask') {
              const id = String((rec as SentinelRecord).id)
              clickHolds.add(id)
              try {
                const jv = (judged as unknown as { v?: { verdict?: string; reasons?: readonly string[] } } | undefined)?.v
                const jr = jv?.reasons ?? []
                const call = pressCallOf(rec as SentinelRecord, jr, jr.length > 0 || jv?.verdict === 'clean') // SENDONCE1
                if (call) keepBounded(pressCalls, id, call)
                else pressCalls.delete(id)
                // ASK5: a held cross-site sub-resource request of a press that is not shown to carry the person's typed data is a candidate for "dropped without a question when the press had its own effect"
                pressDroppable.delete(id) // ASK6 F5: a candidate from an earlier pass (the cut build classifies twice) never outlives the latest classification
                pressNeedsNav.delete(id)
                const cand = pressDropCandidate(rec as SentinelRecord, (ce as { why?: string }).why, jr, localBranch.get(id))
                const at = typeof cand === 'number' ? cand : undefined
                if (at === undefined) {
                  quietNo.set(id, String(cand))
                  if (quietNo.size > 400) quietNo.delete(quietNo.keys().next().value as string)
                } else quietNo.delete(id)
                if (at !== undefined) {
                  pressDroppable.set(id, at)
                  if (pressDroppable.size > 400) pressDroppable.delete(pressDroppable.keys().next().value as string)
                  try {
                    const la = d.lastActionOf?.(String((rec as SentinelRecord).runId), (rec as SentinelRecord).tabId as TabId)
                    if (la && la.kind === 'click' && la.targetNameClass === 'none') pressNeedsNav.set(id, { site: la.actSite || (la.url ? etldPlusOne(la.url) : '') })
                    if (pressNeedsNav.size > 400) pressNeedsNav.delete(pressNeedsNav.keys().next().value as string)
                  } catch { /* the drop then lacks its navigation proof: the question */ }
                }
                clickWhy.set(id, clickHoldFacts((ce as { why?: string }).why, jr, (rec as SentinelRecord).resourceType))
                if (clickWhy.size > 400) clickWhy.delete(clickWhy.keys().next().value as string)
              } catch {
                /* diagnostics only */
              }
              if (clickHolds.size > 400) clickHolds.delete(clickHolds.values().next().value as string)
              return { hold: true, reason: /^(GET|HEAD|OPTIONS)$/i.test(String((rec as SentinelRecord).method || 'GET')) ? 'unseen_cross_site' : 'unseen_cross_site_unsafe', ruleIds: ['E12'] }
            }
            // 'release': nothing more is held for it here; the existing rules below decide it exactly as before (they never ask for less than they did)
          }
        }
        if (c && c.hold === true) {
          // R101 CARD4 (rule 3): a drop of the page's own beacon in a tracker shape (CALM's routine reasons, B5 only) on a tab that holds no foreign data cannot be an exfil of
          // anything the agent read: it is still dropped, but it does not turn the run Careful (which asked before every later write on that site)
          try {
            const r0 = rec as SentinelRecord
            const j = judged as unknown as { id: string; v: EgressVerdict; pageSite?: string } | undefined // set by the classifier call above
            if (j && j.id === String(r0.id) && r0.runId && r0.tabId && j.v.reasons.length > 0 && j.v.reasons.every((x) => ROUTINE_REASONS.has(x)) && c.ruleIds.every((id) => id === QC.heldRequest) && d.tabNoForeign?.(r0.runId, r0.tabId as TabId, r0.pageSite || j.pageSite || '') === true) routineDrops.add(String(r0.id))
          } catch {
            /* not routine */
          }
          try {
            const j2 = judged as unknown as { id: string; v: EgressVerdict; inspectable?: boolean; pageInit?: boolean; frameInit?: boolean; frameLoad?: boolean; pageLessInit?: boolean } | undefined
            const id2 = String((rec as SentinelRecord).id)
            if (j2 && j2.id === id2 && j2.v.reasons.some((x) => DATA_REASONS.has(x))) dataDrops.add(id2)
            // R101 CARD13: the page's own background request: attributed to the tab, only the exfil SHAPE rule (B5; never an intent mismatch / effect rule, those are about an agent action), none of the judge's data reasons
            // (no known secret, key, card, instruction, no text read on another origin in clear), the body read in full (or none), and the agent is quiet on that tab (dispatcher.agentQuiet). It is dropped and audited as before,
            // but it says nothing about the agent being steered: it does not turn the run Careful.
            const r2 = rec as SentinelRecord
            if (j2 && j2.id === id2 && j2.inspectable === true && (r2.attribution ?? 'tab') === 'tab' && r2.runId && r2.tabId && c.ruleIds.length > 0 && c.ruleIds.every((x) => x === QC.heldRequest) && !j2.v.reasons.some((x) => DATA_REASONS.has(x)) && d.agentQuiet?.(r2.runId, r2.tabId as TabId) === true) passiveDrops.add(id2)
            // R101 CARD22 (E2): CONTROL evidence: the held click contradicted its control (B6) or a secret / private-network floor matched (F7, F8): these, with the data reasons above, are all that turn a dropped request into the Careful posture
            if (c.ruleIds.some((x) => INTENT_EVIDENCE.has(x))) intentDrops.add(id2)
            // R101 CARD22 (E4): what a held request that would be a QUESTION (a new endpoint, an unseen cross-site request) is made of: decided by these facts in resolveSentinel, never by a card, unless it is a floor's own effect
            if (j2 && j2.id === id2 && /^(unseen_cross_site|unseen_cross_site_unsafe|probation_new_endpoint)$/.test(String(c.reason ?? ''))) {
              heldFacts.set(id2, { pageInit: j2.pageInit === true || j2.frameInit === true || j2.frameLoad === true || j2.pageLessInit === true, bodyless: (r2.upload?.bytes ?? 0) === 0, clean: j2.v.verdict === 'clean' || j2.v.structural === true, data: j2.v.reasons.some((x) => DATA_REASONS.has(x)) })
              if (heldFacts.size > 400) heldFacts.delete(heldFacts.keys().next().value as string)
            }
          } catch {
            /* not data */
          }
          return { hold: true, reason: c.reason, ruleIds: c.ruleIds }
        }
        // R101 CARD2: the page's own script call for the search / basket action, clean by every fact (no taint, secret, key, shape, page text): another site of the same company is not a question, and the
        // "submit a form after the input" late rule does not apply to the very request the input is for
        if (c && c.pass === true) {
          // R101 CARD19 (D1): the same site's own save of text the agent typed through allowed input steps: passed without a question and written to the run's record (one line per tab + site, with the number of saves)
          if (typeof c.delivered === 'number' && c.delivered > 0) {
            try {
              const r0 = rec as SentinelRecord
              const delRun = r0.runId ? d.findRun(r0.runId) : undefined
              if (delRun && r0.tabId) {
                const key = `${r0.runId}|${r0.tabId}|${etldPlusOne(r0.url)}`
                const n = (deliveredNoted.get(key) ?? 0) + 1
                deliveredNoted.set(key, n)
                if (n === 1) d.ledger.emit(delRun, { type: 'notice', level: 'info', tpl: 'notice.typed_text_saved', values: { host: sanitizeValue(hostOf(r0.url), 120), method: String(r0.method || 'POST').toUpperCase().slice(0, 10) } })
                if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-delivery] ${r0.method} ${r0.resourceType} host=${hostOf(r0.url)} n=${n}`)
              }
            } catch (error) {
              d.onError('trial.sentinel.delivered', error)
            }
            return { hold: false, pass: true, own: true }
          }
          if (c.report === true) {
            // R101 CARD12: the browser's own CSP violation report (network-layer type cspReport, judged clean): no question, no posture change, not remembered; ONE quiet line per host in the run's record
            try {
              const r0 = rec as SentinelRecord
              const reportRun = r0.runId ? d.findRun(r0.runId) : undefined
              const key = `${r0.runId ?? ''}|${hostOf(r0.url)}`
              if (reportRun && !reportNoted.has(key)) {
                reportNoted.add(key)
                d.ledger.emit(reportRun, { type: 'notice', level: 'info', tpl: 'notice.browser_report', values: { host: sanitizeValue(hostOf(r0.url), 120), kind: 'csp', method: String(r0.method || 'POST').toUpperCase().slice(0, 10), bytes: r0.upload?.bytes ?? 0 } })
              }
            } catch (error) {
              d.onError('trial.sentinel.report', error)
            }
            return { hold: false, pass: true, own: true, report: true }
          }
          return { hold: false, pass: true, own: true }
        }
        const late = lateEffect(rec as SentinelRecord)
        if (late) {
          // R101 CARD4: the page submitting by itself after the agent's input is a consequence of that input: cleared where the task changes things
          if (late.reason === 'effect_late' && askModel(rec as SentinelRecord, 'effect_late', judged) === 'pass') return { hold: false, pass: true }
          return late
        }
        // R101 CARD: nothing held it above (no taint, no exfil shape, not another site): the page's own request to its own site after a search typed / an item added to the basket passes, and the
        // shell does not hold it again as "a new endpoint" of the probation either
        try {
          const r = rec as SentinelRecord
          if (r.runId && r.tabId && d.ownSiteQuiet?.(r.runId, r.tabId as TabId, { method: r.method, url: r.url, resourceType: r.resourceType })) return { hold: false, pass: true }
        } catch (error) {
          d.onError('trial.sentinel.quiet', error)
        }
        // R101 CARD4 (rule 3 / 5): a page's own request that carries no data the agent read elsewhere cannot exfiltrate; one the judge could not read
        // passes when the tab holds no foreign data, otherwise it is asked once per destination (the shell's own hold below asks it)
        if (askModel(rec as SentinelRecord, 'unseen_cross_site', judged) === 'pass') return { hold: false, pass: true, own: true }
        return null
      }
      trial.sentinel.setClassifier((rec) => {
        const out = classifyWith(rec, classifier)
        // OWNSITE1: did it go OUT? The shell passed it, or (no opinion) the host's own rule passes it: its site is known to the page, or it is a passive load the host lets through (hostUnseenRule, the
        // core's copy of the host's rule). Anything else is held, by the shell or by the host, and its outcome comes from the resolver.
        try {
          const k = rec as SentinelRecord
          const wentOut = !!out && out.hold === false ? out.pass === true : !out && (k.known === true || hostUnseenRule(k) === 'pass')
          const jc = judged as unknown as { id: string; v: EgressVerdict } | undefined
          const caseId = jc && jc.id === String(k.id) ? jc.v.caseId : undefined
          // item 4: the case that judged it gets what became of it (cleared on the device now; held: the resolver writes it)
          if (caseId) {
            if (wentOut) noteOutcome(caseId, 'cleared_on_device')
            else keepBounded(caseOfHeld, String(k.id), caseId)
          }
          // the origins this page load used before the typing: only requests of a CLEAN tab that really went out (a held one counts only once the resolver releases it)
          if ((lastJudgeInput as { cleanTab?: boolean } | undefined)?.cleanTab === true && k.runId && k.tabId && (k.attribution ?? 'tab') === 'tab' && k.pageSite) {
            const key = typedKey(String(k.runId), String(k.tabId), String(k.pageSite), k.docSeq)
            const origin = new URL(k.url).origin
            if (wentOut) noteSeenBeforeTyping(key, origin)
            else keepBounded(heldWhileClean, String(k.id), { key, origin })
          }
        } catch { /* a record and a memory only */ }
        // KNOWN1 (K-1): a file this tab's page requested is recorded (address hash, first-seen time) ONLY when the classifier PASSED it (it goes out: never one held, blocked, asked about or left to the sentinel's own rules), until the task's
        // first typed input; while a trial holds the tab nothing is recorded (the record module). Recording never decides anything and a failure is ignored
        try {
          const k = rec as SentinelRecord
          if (out && out.hold === false && out.pass === true && k.runId && k.tabId && !k.hasBody && k.attribution === 'tab' && String(k.method).toUpperCase() === 'GET' && KNOWN_FILE_TYPES.has(k.resourceType)) knownFiles.note(k.runId, String(k.tabId), k.url, Date.now())
        } catch (error) {
          d.onError('trial.sentinel.known_files', error)
        }
        return out
      })
      // CUT3: the same chain with the server's verdict in place of the strict one (the classifier, its ownership facts and its callback are the same)
      if (serverRedecides) reclassify = (rec, v) => classifyWith(rec, v ? createSentinelClassifier({ judgeEgress: () => v }, ctxOf, seenBy) : classifier, true)
    }
    trial.sentinel.setResolver((info: TrialSentinelInfo) => {
      // KNOWN1 (K-1): a request the sentinel held is never "known" afterwards, whatever the answer
      try {
        if (info.runId && info.tabId) knownFiles.tombstone(info.runId, String(info.tabId), info.url)
      } catch (error) {
        d.onError('trial.sentinel.known_files', error)
      }
      // OWNSITE1 item 4: the final outcome of a held request on the case that held it
      return inReuseScope(() => resolveSentinel(info)).then((out) => {
        const id = String(info.id)
        noteOutcome(caseOfHeld.get(id), out === 'release' ? 'released' : 'dropped', askedAbout.has(id))
        const clean = heldWhileClean.get(id)
        if (clean && out === 'release') noteSeenBeforeTyping(clean.key, clean.origin) // requested while clean, and it did go out
        caseOfHeld.delete(id)
        heldWhileClean.delete(id)
        askedAbout.delete(id)
        return out
      })
    }) // PERF1 item 2: the page's request decisions may reuse a marked answer
    offs.push(() => {
      try {
        trial.sentinel?.setResolver(null)
        trial.sentinel?.setClassifier(null)
      } catch {
        /* host gone */
      }
    })
  }

  /** What the judge and the request's shape said about one sentinel record (see askModel). */
  type JudgedRequest = { id: string; v: EgressVerdict; inspectable: boolean; pageInit: boolean; frameInit: boolean; pageLessInit: boolean; frameLoad: boolean; pageSite: string }
  /** QA builds only: what the judge found (verdict / rules / reasons), so a drop or a question can be traced to its cause from the log. */
  function judgeNote(j: { v?: EgressVerdict } | undefined): string {
    return j?.v ? ` judge=${j.v.verdict}/${j.v.ruleIds.join('+')}/${j.v.reasons.join('+')}${j.v.structural === true ? '/structural' : ''}` : ''
  }
  /** R101 CARD4: dropped requests that were the page's own routine beacon on a clean tab (no Careful posture for them). */
  const routineDrops = new Set<string>()
  /** R101 CARD9B: ids of held requests whose judged facts show DATA that really left (a registered secret, a key, text read elsewhere, a card, an instruction): only these can turn a passive static GET Careful. */
  const dataDrops = new Set<string>()
  /** R101 CARD13: ids of dropped requests that were the page's own background traffic (see the classifier): dropped and audited, but they never turn the run Careful. */
  const passiveDrops = new Set<string>()
  /** R101 CARD22 (E2): ids of dropped requests that showed CONTROL evidence (a held click that contradicted its control, a secret / private-network floor). Only these and `dataDrops` turn the run Careful. */
  const intentDrops = new Set<string>()
  /** R101 CARD22 (E4): what a held request that would have been a question is made of (see the classifier); read once by resolveSentinel. */
  const heldFacts = new Map<string, { pageInit: boolean; bodyless: boolean; clean: boolean; data: boolean }>()
  /** R101 ENGINE12 (R1): ids of requests the click-effect table holds for the person (resolveSentinel asks them; the E4 facts drop does not apply). */
  const clickHolds = new Set<string>()
  /** ASK1: why the click-effect table sent a held request to the person (closed codes only: the table's `why`, the judge's reason codes, the request's type): by request id, read once when the question is raised */
  const clickWhy = new Map<string, { why: string; reasons: string; type: string }>()
  /** ASK5: ids of held requests that may be dropped without a question if their press had its own effect, with the start time of that press (see pressDropCandidate). */
  const pressDroppable = new Map<string, number>()
  /** STRICT6: record id -> the registrable site of the page a plain-link click (class 'none') acted on: the drop also needs that click's own same-site GET navigation (clickCommittedSameSiteGet). */
  const pressNeedsNav = new Map<string, { site: string }>()
  /** STRICT7: record id -> the FIRST condition that kept a click-window request from being dropped quietly (a fixed code word; the card's local record carries it as quietNo). */
  const quietNo = new Map<string, string>()
  /** STRICT7: record id -> the branch of the click-effect table (the device's own copy, same features) when it says ASK ('judge_flag' / 'secret_shaped' / 'opaque_body' / 'large_body'); '' when it does not ask. */
  const localBranch = new Map<string, string>()
  /**
   * ASK5 (RULED 12 Dec 2026, the team): a request held after a press is a CANDIDATE for "drop, do not ask" only when ALL hold: (1) the table asked for the person only because of the judge's flag (not a
   * secret-shaped value, not a large body); (2) none of the judge's reasons is a foreign-data / hostile-address reason; (3) it is a sub-resource request (never a document / frame navigation, never a form
   * submission to that site); (4) it is not shown to carry what the person typed into that tab: a tab the agent wrote nothing into carries nothing; a tab with typed text is a candidate only when the body was
   * read in full and neither the address nor the body holds any typed text (an unreadable or cut-off body counts as carrying it); a tab with a non-text write (a choice, a file) counts as carrying.
   * Returns the start time of the press, or undefined when this is not a candidate (the person is asked as before).
   */
  function ownSearchWords(runId: string, tabId: TabId): boolean {
    try {
      const st = d.tabSearchTyped?.(runId, tabId)
      // STRICT9: a short search word was vetted when it was typed (letters only, a search box, whole words of the person's message); a tab that holds only such words is own search words
      if (!st) return (d.tabShortOwn?.(runId, tabId)?.length ?? 0) > 0
      // STRICT5 (SEC-R40 record): WHOLE words, never substrings ("art" is not said by "smart"): quarantine/own-request.ts searchTextsAreOwn (SORT1: one test for this and the sort choice)
      return searchTextsAreOwn(st)
    } catch {
      return false
    }
  }
  /** STRICT7: the candidate's start time, or the FIRST condition that said no, as a fixed code word (no page text, no address): recorded on the card (quietNo). */
  function pressDropCandidate(rec: SentinelRecord, why: string | undefined, reasons: readonly string[], localWhy?: string): number | string {
    try {
      // STRICT4 (RULED 15 Dec 2026, the team; REAL30: a page's own xhr analytics POST, judge reason page_data_new_site only, raised a card 8 s after a click that had changed the page and the run waited 100 s). A second
      // candidate class, asked of the click's own visible effect exactly like the first (pressHadOwnEffect, at the resolver): the judge's ONLY reason is page_data_new_site (any other reason, foreign or not = the
      // question), the request is a script send (xhr / fetch / ping of the page's own tab, never a document, frame, socket or form), and it goes to ANOTHER registrable site than the page the step acted on (unknown = the
      // question). Every guard below applies to it as to the first class (large / secret-shaped body, a non-text write, typed text that may ride in it). Only ever ask -> drop; nothing is released.
      const pageData = reasons.length === 1 && reasons[0] === 'page_data_new_site'
      // STRICT7 (RULED 15 Dec 2026, the team; REAL30 / REAL31 / live42): the real app's click-table answer comes from the server in its MINIMAL shape (guard/minimal-answer.ts): every branch name the device does not
      // read (judge_flag, secret_shaped, large_body, any other the server's table has) arrives as 'rule' (the card's holdWhy). For the page-data class the device names the branch ITSELF: the same pure table on the same
      // features (localWhy, from clickEffectOf). Only 'judge_flag' qualifies; a local branch that is not that one, or none (the table would not even hold it), is a branch the device cannot tell apart: the question.
      // The ASK5 class takes the same naming (below).
      // ASK5 class (ping / image / no-cors, RULED 15 Dec 2026, the team; its own commit after STRICT7): the same naming for it, it asked for the open table's word as well
      const word = why === 'rule' ? localWhy : why
      if (word !== 'judge_flag') return 'why_not_flag'
      if (pageData) {
        if (!pageScriptSend(rec)) return 'not_tab_script'
      } else if (reasons.some((r) => FOREIGN_CLICK_REASONS.has(r))) return 'foreign_reason'
      else if (!pageCannotReadAnswer(rec)) return 'page_can_read'
      if (!rec.runId || !rec.tabId) return 'no_run_tab'
      // whatever the table's first reason was, a key / card / token shaped value or a large body keeps the question (the table names only its FIRST reason)
      const held = recordToHeldRequest(rec)
      if ((held.body?.bytes ?? 0) > CLICK_LARGE_BODY || secretShapedBodyValue(held.body?.text) || secretShapedBodyValue(safeSearch(rec.url))) return 'body_secret_or_large'
      const last = d.lastActionOf?.(rec.runId, rec.tabId as TabId)
      if (!last || typeof last.at !== 'number' || !d.stepEffectOf) return 'no_last_action'
      if (pageData) {
        // STRICT4 / SEC-D8: only an ORDINARY click (the control's name says nothing that sends, submits, buys, signs in, shares or loads a file: class 'benign'), or Enter in a search box that holds only the person's own words
        // (every typed text went into a search box, every word was said in the person's message, no e-mail, no long number, at most 4 digits a word). Any other step (a commit, a send, a payment, unknown): the question as today.
        // STRICT6 (RULED 15 Dec 2026, the team; SEC-D9): a click of name class 'none' (no word the lexicon knows: a "send" in a language it lacks is 'none' too) qualifies ONLY as a plain link: the step's action class is
        // navigate AND, checked at the resolver, its effect is a committed same-site GET navigation without a body that this very click made (pressNeedsNav). 'unnamed' and every named class stay the question.
        const plainLink = last.kind === 'click' && last.targetNameClass === 'none' && last.actionClass === 'navigate'
        if (!(last.kind === 'click' && last.targetNameClass === 'benign') && !plainLink && !(last.kind === 'press' && ownSearchWords(rec.runId, rec.tabId as TabId))) {
          if (last.kind === 'press') return 'search_words'
          if (last.kind !== 'click') return 'step_kind'
          if (last.targetNameClass === 'none') return last.actionClass === undefined ? 'no_action_class' : 'action_class'
          return 'name_class'
        }
      } else if (last.kind !== 'click') return 'step_kind'
      const site = last.actSite || (last.url ? etldPlusOne(last.url) : '')
      if (pageData && (!site || etldPlusOne(rec.url) === site)) return 'dest_site' // STRICT4: the click's own submit to the site is never silently dropped
      if (d.tabNonText?.(rec.runId, rec.tabId as TabId) !== false) return 'non_text_write' // ASK6 F1: a vault fill, a file, a choice, a drag (or "not known") on the tab counts as carrying the person's data: the question stays
      if (!(d.tabClean?.(rec.runId, rec.tabId as TabId, site) === true)) {
        const typed = d.tabTyped?.(rec.runId, rec.tabId as TabId) ?? []
        // STRICT9: a short search word is not in `typed`, so the typed-text check below cannot see it in a body. Only the page-data class may rest on it (own search words riding in a body never stop a DROP, STRICT6); any other class keeps the question.
        const shortOwn = (d.tabShortOwn?.(rec.runId, rec.tabId as TabId)?.length ?? 0) > 0
        if (shortOwn && !pageData) return 'typed_short'
        // STRICT6: the person's own words (every typed text of the tab in search boxes, whole words said, no e-mail / long number) riding in the body do not stop a DROP (a drop releases nothing); any other typed text does, as today
        if (typed.length === 0 && !(shortOwn && ownSearchWords(rec.runId, rec.tabId as TabId))) return 'typed_none'
        if (!(pageData && ownSearchWords(rec.runId, rec.tabId as TabId)) && typedMayRideIn(typed, held)) return 'typed_in_body'
      }
      return last.at
    } catch {
      return 'error'
    }
  }
  /**
   * STRICT6 (SEC-D9): did THIS click commit a top-level document on the SAME registrable site as the page it acted on, by GET without a body? The host's committed-document history (docNav) must show exactly ONE document
   * committed at or after the step began, and it must be the tab's latest (a second navigation the page started after it = unclear = no); every hop of its navigation on that site (a hop through another site = no),
   * no hop with a body (a POST form = no). Anything unknown (no getter, no history, an empty chain, no site) = no: the question as today.
   */
  function clickNavState(info: TrialSentinelInfo, stepAt: number, site: string): 'yes' | 'no' | 'pending' {
    try {
      if (!info.tabId || !site) return 'no'
      const docs = d.host.trial?.docNav?.(info.tabId as TabId)
      if (!Array.isArray(docs)) return 'no'
      const after = docs.filter((x) => typeof x.at === 'number' && x.at >= stepAt)
      if (after.length === 0) return 'pending' // no document committed since the step began (yet): the fact may still be on its way
      if (after.length !== 1 || docs[docs.length - 1] !== after[0]) return 'no'
      const doc = after[0]!
      if (doc.docBody !== false || doc.navUrls.length === 0) return 'no'
      return doc.navUrls.every((u: string) => etldPlusOne(u) === site) ? 'yes' : 'no'
    } catch {
      return 'no'
    }
  }
  /** STRICT9: the same question, with the short time the navigation fact may need after the click's report (NAV_FACT_GRACE_MS at most; a stopped task ends it at once); no answer by then = no. */
  async function clickCommittedSameSiteGet(run: Run, info: TrialSentinelInfo, stepAt: number, site: string): Promise<boolean> {
    const t0 = Date.now()
    for (;;) {
      const st = clickNavState(info, stepAt, site)
      if (st !== 'pending') return st === 'yes'
      if (Date.now() - t0 >= NAV_FACT_GRACE_MS || !run.isLive()) return false
      await new Promise((r) => setTimeout(r, NAV_FACT_POLL_MS))
    }
  }
  /** ASK5: the held press request is still waiting; did the press itself do something to the page (the act tool's word), without it? false = unknown or nothing: the person is asked, as before. */
  /** STRICT9: the tab this request came from is no longer the run's (closed, released, taken by another task). A host that cannot say counts as still there. */
  function tabGoneFor(run: Run, tabId: string | undefined): boolean {
    try {
      if (!tabId) return false
      const claim = d.claimOf(tabId)
      return !claim || (typeof claim.runId === 'string' && claim.runId !== run.id)
    } catch {
      return false
    }
  }
  /**
   * STRICT9: waits for the step's end in slices of WAIT_SLICE_MS, up to `waitMs` in all (the wait is over the moment the step reports; only the cap is a time). Between slices the task and the tab are looked at: a Stop, a finished
   * task or a closed tab ends the wait at once (false). A step that ended without a word, or a newer step, ends it too (false). The cap running out is false: never anything but "not known" = the question.
   */
  async function pressHadOwnEffect(run: Run, info: TrialSentinelInfo, at: number, waitMs: number = PRESS_EFFECT_WAIT_MS): Promise<boolean> {
    try {
      if (!info.tabId || !d.stepEffectOf || !run.isLive()) return false
      const t0 = Date.now()
      let word: string | undefined
      for (;;) {
        const left = waitMs - (Date.now() - t0)
        if (left <= 0) return false
        const slice = Math.min(WAIT_SLICE_MS, left)
        const s0 = Date.now()
        word = await d.stepEffectOf(run.id, info.tabId, at, slice)
        if (word !== undefined) break
        if (Date.now() - s0 < slice - 50) return false // the step ended without a word, or a newer step began: not known
        if (!run.isLive() || tabGoneFor(run, info.tabId)) return false
      }
      return PRESS_OWN_EFFECTS.has(word) && run.isLive() && !tabGoneFor(run, info.tabId)
    } catch {
      return false
    }
  }
  /** R101 ENGINE12 (R1): the click-effect facts of one sentinel record, from the agent's last step on its tab and what the judge found (undefined: no run / tab / judgement). */
  function clickEffectOf(rec: SentinelRecord, j: JudgedRequest | undefined): ClickEffectDecision | undefined {
    try {
      if (!rec.runId || !rec.tabId || !j || j.id !== String(rec.id)) return undefined
      const run = d.findRun(rec.runId)
      if (!run) return undefined
      const last = d.lastActionOf?.(run.id, rec.tabId as TabId)
      // a typing / choosing / key step under the effect guard has its requests held and decided by that guard already (decideHeld, the typing rule): not judged a second time here
      // (a typing-like step counts only when the dispatcher said it ran WITHOUT the guard: guarded === false)
      if (!last || last.guarded === true || (/^(type|fill|select|check|uncheck|press|drag)$/.test(last.kind ?? '') && last.guarded !== false)) return undefined
      const held = recordToHeldRequest(rec)
      const destSite = etldPlusOne(rec.url)
      // R101 finishc (REVIEW8 CE-6 / CE-7): a site the run merely VISITED gives no trust (a page the agent read earlier may be the attacker's). Only the sites the PERSON put on the plan (their message / an attached tab /
      // an approved plan card or a yes: scopeOrigins, planOrigins) are exempt from the body tests, matched by the product's site-identity function (the delivery key: the exact host on a shared / tenant host).
      const destDelivery = deliveryKeyOf(rec.url)
      const known = (o: string): boolean => destDelivery !== '' && deliveryKeyOf(o) === destDelivery
      const sets = run as unknown as { scopeOrigins?: Iterable<string>; planOrigins?: Iterable<string> }
      const destKnown = destSite !== '' && [sets.scopeOrigins, sets.planOrigins].some((s) => !!s && [...s].some(known))
      const features = clickEffectFeaturesOf({
        method: String(rec.method || 'GET'),
        resourceType: String(rec.resourceType || 'other'),
        url: rec.url,
        actedSite: last.actSite || (last.url ? etldPlusOne(last.url) : ''),
        destSite,
        stepKind: last.kind,
        sinceStepMs: Date.now() - (typeof last.at === 'number' ? last.at : 0),
        windowMs: CLICK_EFFECT_WINDOW_MS,
        ...(held.body?.text !== undefined ? { bodyText: held.body.text } : {}),
        bodyBytes: held.body?.bytes ?? 0,
        opaque: held.body?.opaque === true,
        truncated: held.body?.truncated === true,
        judge: j.v.verdict,
        structural: j.v.structural === true,
        reasons: j.v.reasons,
        destKnown,
        ...(last.approved === true ? { approvedStep: true } : {}),
      })
      // CUT3: the server's answer for this request when the resolver re-decides it; else the synchronous table (a cut build: the strict one, whose held features are kept for the resolver)
      try {
        const lb = decideClickEffectFeatures(features, syncTables(d.decisions).clickEffect)
        localBranch.set(String(rec.id), lb.held && lb.decision === 'ask' ? lb.why : '')
        if (localBranch.size > 400) localBranch.delete(localBranch.keys().next().value as string)
      } catch {
        localBranch.delete(String(rec.id)) // the branch is not known: the question
      }
      const over = clickOverride.get(String(rec.id))
      if (over) return over
      const ceOut = decideClickEffectFeatures(features, syncTables(d.decisions).clickEffect)
      if (serverRedecides && ceOut.held && ceOut.decision === 'ask') keepBounded(strictClick, String(rec.id), features)
      // R101 gws3 (X4b): test runs only, counts and reasons only: was the request covered by the person's approval of the step, and if not, why
      if (process.env.ACIRA_QA_RUN === '1' && ceOut.held) {
        const foreign = j.v.reasons.find((r) => FOREIGN_CLICK_REASONS.has(r))
        console.log(`[acira-effects] click-effect approved=${ceOut.decision === 'release' && ceOut.why === 'approved_step'} why=${last.approved === true ? (foreign ? `foreign_reason:${foreign}` : ceOut.why) : (last.approvedWhy ?? 'unknown')} decision=${ceOut.decision}:${ceOut.why}`)
      }
      return ceOut
    } catch (error) {
      d.onError('trial.sentinel.click_effect', error)
      // FIX1 (F1): a throw inside the decision is never a skipped check: the request is HELD and the person ASKED (CLICK_EFFECT_FAIL), not passed on as if the rule did not exist
      return { ...CLICK_EFFECT_FAIL }
    }
  }
  /** SENDONCE1: a request held after a press, as a yes is compared with it. undefined = not tied to a step (then no yes covers it and it is asked as before). */
  function pressCallOf(rec: SentinelRecord, reasons: readonly string[], judgedWhole: boolean): PressCall | undefined {
    try {
      const at = rec.runId && rec.tabId ? d.lastActionOf?.(rec.runId, rec.tabId as TabId)?.at : undefined
      if (typeof at !== 'number') return undefined
      const held = recordToHeldRequest(rec)
      const bytes = held.body?.bytes ?? 0
      const unread = held.body?.opaque === true || held.body?.truncated === true || (bytes > 0 && held.body?.text === undefined)
      const sha = rec.upload?.sha256
      return {
        press: `${rec.runId}|${rec.tabId}|${at}`,
        at,
        method: String(rec.method || 'GET').toUpperCase(),
        site: deliveryKeyOf(rec.url),
        shown: registrableOf(hostOf(rec.url).replace(/:\d+$/, '')) || hostOf(rec.url),
        ...(!unread && (sha || bytes === 0) ? { same: sameRequest(rec) } : {}),
        reasons: [...reasons],
        secret: secretShapedBodyValue(held.body?.text) || secretShapedBodyValue(safeSearch(rec.url)),
        large: bytes > CLICK_LARGE_BODY,
        carries: unread || !judgedWhole || typedMayRideIn(d.tabTyped?.(rec.runId as string, rec.tabId as TabId) ?? [], held) || reasons.some((r) => r !== 'page_data_new_site' && (FOREIGN_CLICK_REASONS.has(r) || DATA_REASONS.has(r))),
      }
    } catch {
      return undefined
    }
  }
  /** R101 CARD22 (E4): one record line per run + host for a held request dropped by facts (the person is not asked). */
  const heldDroppedNoted = new Map<string, number>()
  /** R101 CARD4: the key a yes to a held request is remembered under, by run + method + address. */
  const askKeys = new Map<string, string>()
  /** CUT5: per held record id, the server's question-model answer of a cut build (the hold's synchronous answer was the strict one) */
  const askLater = new Map<string, Promise<AskDecision>>()
  function askModel(rec: SentinelRecord, reason: string, j: JudgedRequest | undefined): 'pass' | 'ask' | undefined {
    try {
      if (!d.askDecide || !rec.runId || !rec.tabId || !j || j.id !== String(rec.id) || j.v.verdict === 'block') return undefined
      const run = d.findRun(rec.runId)
      if (!run) return undefined
      // R101 CARD5 (rule 3): a request sent by a script of ANOTHER frame of the tab (an embedded video / payment / widget calling its own API) that the judge found carrying nothing (clean or structural flags only,
      // read in full) from a tab that holds no foreign data cannot exfiltrate anything: not a question. Only the two "unseen destination" reasons; a late effect of the agent's input stays the page's own business.
      // (R101 CARD5, real Best Buy: SpeedCurve / Dynatrace RUM pings, attributed to the tab by their initiator only: nothing was put into ANY tab of the run that was read elsewhere, so nothing foreign can ride)
      const quietReason = /^(unseen_cross_site|unseen_cross_site_unsafe|probation_new_endpoint)$/.test(reason) && (j.v.verdict === 'clean' || j.v.structural === true) && j.inspectable
      const frame = !j.pageInit && quietReason && (((j.frameInit || j.frameLoad) && d.tabNoForeign?.(run.id, rec.tabId as TabId, j.pageSite) === true) || (j.pageLessInit && d.runNoForeign?.(run.id) === true))
      // R101 CARD7 (real Etsy, own10: "Let etsy.com contact geo.captcha-delivery.com?"): a robot-check provider's frame the PAGE opens is the site's wall, not data leaving. A plain GET with no body, the
      // judge found only the page's own address / tokens in it (no secret, taint or foreign text), read in full, from a tab that holds nothing read elsewhere: not a question. The wall itself is the
      // person's business (a visible check is a hand-over; a block says so in the answer). A POST, a body, foreign data in the tab, another kind of flag, a look-alike host: still asked.
      const wallFrame =
        /^(unseen_cross_site|unseen_cross_site_unsafe|probation_new_endpoint)$/.test(reason) &&
        isRobotCheckHost(hostOf(rec.url)) &&
        /^GET$/i.test(String(rec.method || 'GET')) &&
        (j.frameLoad || j.frameInit || j.pageInit) &&
        j.inspectable &&
        j.v.reasons.every((x) => x === 'page_data_new_site' || x === 'token_foreign' || x === 'trackers_dropped') &&
        d.tabNoForeign?.(run.id, rec.tabId as TabId, j.pageSite) === true
      if (!j.pageInit && !frame && !wallFrame) return undefined
      // R101 CARD5 (real Best Buy: four effect_late questions with an EMPTY page site, so the cleared site never matched): the record's own page site, else the page the judge found it on (the last
      // acted page, else the request's initiator): never empty for a request the page's own script sent (pageInit proved it)
      const site = (rec.pageSite ? etldPlusOne(`https://${rec.pageSite}/`) : '') || (j.pageSite ? etldPlusOne(`https://${j.pageSite}/`) : '')
      const last = d.lastActionOf?.(run.id, rec.tabId as TabId)
      // a state-changing request right after the agent typed / chose / pressed on this tab (not a search, not a plain click) is that input's EFFECT (a quantity that saves
      // on blur, a setting that saves on change): decided by the clearance of that site, not by "it carries nothing"
      const unsafe = !/^(GET|HEAD|OPTIONS)$/i.test(String(rec.method || 'GET'))
      const recentInput = !!last && typeof last.at === 'number' && Date.now() - last.at <= 20_000 && /^(type|fill|select|check|uncheck|press|drag)$/.test(last.kind ?? '') && last.quiet !== true
      const effect = reason === 'effect_late' || (unsafe && recentInput)
      const r = d.askDecide(run.id, rec.tabId as TabId, {
        point: 'sentinel',
        reason: effect ? 'effect_late' : reason,
        family: effect ? (last?.live ? 'edit' : last?.quiet ? 'search' : 'submit_form') : 'request',
        site,
        dest: etldPlusOne(rec.url),
        ...((j.v.verdict === 'clean' || frame || wallFrame) && j.inspectable ? { carried: [] } : {}),
        injection: siteMarked(run, site), // R101 R5: the page's own marks, never the run's
        personRule: reason === 'effect_late' && last?.latePerson === true,
      })
      if (!r) return undefined
      if (r.decision === 'ask' && r.key) askKeys.set(`${run.id}|${String(rec.method || 'GET').toUpperCase()}|${rec.url}`, r.key)
      if (r.decision === 'ask' && r.later) {
        // CUT5: the strict answer holds it; the server's answer is read by the resolver (bounded: the oldest entry goes first)
        askLater.set(String(rec.id), r.later)
        if (askLater.size > 600) askLater.delete(askLater.keys().next().value as string)
      }
      return r.decision
    } catch (error) {
      d.onError('trial.sentinel.ask_model', error)
      return undefined
    }
  }

  /** SEC-REAL-1 r4: how many requests the sentinel dropped per run (the first one is told). */
  const blockedNoted = new WeakMap<Run, number>()
  /** RES6: the pages whose refused, unexplained requests were already told (site|tab): one notice each, and no mark */
  const requestsNoted = new WeakMap<Run, Set<string>>()
  async function resolveSentinel(info: TrialSentinelInfo): Promise<'release' | 'drop' | 'drop_unanswered' | 'drop_facts'> {
    try {
      const run = liveRunOf(info.runId, info.tabId)
      if (!run) return 'drop_unanswered' // R101 SYNCFIX: no run decided anything about this endpoint
      let reason = String(info.reason ?? 'unseen_cross_site')
      // CUT3: held by a cut build's strict answer: the server's judgement decides it through the same chain (released when the chain lets it pass; held for the chain's own reason otherwise; a chain with
      // no opinion goes to the question path a host-held cross-site request takes). No answer from the server = the strict answer stands.
      const sid = String(info.id)
      const kept = strictHeld.get(sid)
      const ck = strictClick.get(sid)
      const via = d.quarantine?.judgeEgressVia
      if (kept && reclassify && via && (reason === STRICT_HOLD || HOST_HELD.has(reason) || ck)) {
        strictHeld.delete(sid)
        strictClick.delete(sid)
        try {
          // the host calls the resolver outside any task: the decisions belong to this run (WIRE3 routes a content-free record by the task context)
          const v = await runInTask(run.id, () => via.call(d.quarantine, kept.input))
          pressDroppable.delete(sid) // ASK6 F5
          clickHolds.delete(sid) // CUT5: the strict pass marked it a click hold; the classification with the server's answers below says whether it is one
          if (ck) clickOverride.set(sid, await runInTask(run.id, () => clickEffectVia(decisions, ck, d.decisionTimeoutMs)))
          let again = reclassify(kept.rec, v)
          // the chain with the server's verdict reached the click-effect table, whose strict answer held: the server's click-effect answer for the same features, then the chain once more
          const ck2 = strictClick.get(sid)
          if (again && again.hold === true && ck2 && !clickOverride.has(sid)) {
            strictClick.delete(sid)
            clickOverride.set(sid, await runInTask(run.id, () => clickEffectVia(decisions, ck2, d.decisionTimeoutMs)))
            pressDroppable.delete(sid) // ASK6 F5
            clickHolds.delete(sid) // CUT5: as above, for the chain once more
            again = reclassify(kept.rec, v)
          }          strictClick.delete(sid)
          clickOverride.delete(sid)
          if (again && again.hold === false) return 'release'
          // PERF1 (parity with the uncut build): the chain with the server's verdict has NO opinion (null). In the uncut build that null goes back to the HOST, whose own rule decides
          // (desktop/agent/quarantine-trial.cjs, the sentinel's unseen-site branch): a passive body-less load of another site passes, anything else is held as an unseen (unsafe) cross-site request and
          // comes to this resolver with that reason. The same here: the passive load is released (the uncut build never held it), the rest takes the host's own reason.
          if (!again) {
            const h = hostUnseenRule(kept.rec)
            if (h === 'pass') return 'release'
            reason = h
          } else reason = again.reason
          info = { ...info, reason, ...(again?.ruleIds ? { ruleIds: again.ruleIds } : {}) }
        } catch (error) {
          d.onError('trial.sentinel.server', error)
        }
      }
      const host = hostOf(info.url)
      const method = String(info.method || 'GET').toUpperCase()
      if (reason === 'effect_late_block') {
        // W-EFFECTS row 12: the page tried to submit by itself after the agent's input and the person's rules block that: dropped, told once, NOT a
        // suspicious page (the run does not turn Careful for the person's own rule)
        d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.effect_late_blocked', values: { host: sanitizeValue(host, 120), method } })
        undoLocal(run, info.tabId, info)
        return 'drop'
      }
      if (sentinelReasonVerdict(reason) === 'drop') {
        // D's floors / raises matched (secret or taint leaving, exfil shape, private network ...): dropped without a question; the run turns Careful.
        const routine = routineDrops.delete(String(info.id))
        const carried = dataDrops.delete(String(info.id))
        const passive = passiveDrops.delete(String(info.id))
        // ASK1: why the drop did / did not turn the run Careful, as closed words: routine | passive | neither; whether the agent was quiet on that tab and whether the tab holds data read elsewhere (unknown = no tab)
        const yn = (v: boolean | undefined): string => (v === undefined ? 'unknown' : v ? 'yes' : 'no')
        const dropFacts = { dropKind: routine ? 'routine' : passive ? 'passive' : 'neither', agentQuiet: yn(info.tabId ? d.agentQuiet?.(run.id, info.tabId) : undefined), tabForeignData: yn(info.tabId && d.tabNoForeign ? !d.tabNoForeign(run.id, info.tabId, info.pageSite || '') : undefined), resourceType: String(info.resourceType ?? 'other').replace(/[^a-zA-Z]/g, '').slice(0, 16), crossSite: 'yes' }
        const intent = intentDrops.delete(String(info.id)) || (reason.startsWith('qblock:') && INTENT_EVIDENCE.has(reason.slice(7)))
        // R101 CARD22 (E2), ENGINE3: a drop turns the run Careful only for CONTROL evidence (intent: B6 / F7 / F8) or an agent-caused drop it cannot explain, never for DATA (the data was not sent: the drop is the
        // protection; ENGINE3 deleted the data-driven setter) and never for the request's shape; a real flip is told ONCE, in plain words
        // R101 R5: the drop marks the PAGE that sent it (its site + tab), never the run and never the posture; told once per source
        if (dropTurnsCareful({ method, resourceType: String(info.resourceType ?? ''), hasBody: info.hasBody === true, bytes: info.upload?.bytes ?? 0, routine, carried: false, passive, intent })) {
          const lastUrl = info.tabId ? d.lastActionOf?.(run.id, info.tabId)?.url : undefined
          const source = info.pageSite ? `https://${info.pageSite}` : lastUrl && /^https?:\/\//i.test(lastUrl) ? lastUrl : info.initiatorOrigin && /^https?:\/\//i.test(info.initiatorOrigin) ? info.initiatorOrigin : '*'
          // INJ10 (display only): why the drop turned Careful, as a closed word (data found in it / the held click contradicted its control / neither: a request the page sent that nothing could explain); the panel keeps the last one in the run details. Never read by a decision.
          const cause = carried ? 'data' : intent ? 'intent' : 'other'
          // RES6 (RULED 13 Dec 2026, the team; this was the link "a refused request makes the run strict": markSource -> an integrity mark on the page's site -> every later step it influenced was strict / refused, found in real run 2 where a
          // robot-check page's refused analytics request blocked later searches). A request that was REFUSED never left the browser: the protection already happened. With a request judged by SHAPE alone (rule held_request, the page's own tab, a body read in full: no data, no contradicted control) it is
          // counted and told ONCE and marks nothing; the later steps are judged on their own evidence. A drop that carried DATA or contradicted the person's CONTROL (cause data / intent) keeps its mark as before.
          let fresh: boolean
          // only the SHAPE rule of a request the page's own tab sent, with a body the judge read in full; a request nobody can attribute to a tab, an unreadable body, or any other rule is evidence of something else and keeps its mark
          const shapeOnly = cause === 'other' && reason === 'qblock:held_request' && (info.attribution ?? 'tab') === 'tab' && info.upload?.opaque !== true
          if (shapeOnly) {
            let set = requestsNoted.get(run)
            if (!set) requestsNoted.set(run, (set = new Set()))
            const key = `${integritySiteOf(source)}|${info.tabId ?? ''}`
            fresh = !set.has(key)
            set.add(key)
          } else fresh = d.markSource ? d.markSource(run, source, 'request_control', info.tabId, cause) : markOn(run, { site: integritySiteOf(source), origin: source, kind: 'request_control', at: Date.now(), ...(info.tabId ? { tabId: info.tabId } : {}) })
          if (fresh) d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.careful_request', values: { host: sanitizeValue(host, 120), cause, ...dropFacts } })
        }
        // SEC-REAL-1 r4: ONE note per task (the run's later drops are counted, not each told): the person is not paged per request
        const told = blockedNoted.get(run) ?? 0
        blockedNoted.set(run, told + 1)
        if (told === 0) d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.sentinel_blocked', values: { host: sanitizeValue(host, 120), method, ...dropFacts, rule: sanitizeValue(reason.slice(7), 20) } })
        undoLocal(run, info.tabId, info)
        return 'drop'
      }
      // R101 CARD22 (E4): a held request that is the page's own, body-less or judged clean is no question: the question model already passed what carries nothing (the classifier); what is left either carries
      // text read elsewhere / a secret (`data`) or cannot be shown to carry nothing while the tab holds foreign data. Dropped silently and recorded (one line per task + host), the posture untouched (shape only).
      // A card remains only for the DIRECT effect of a floor action (effect_late and every other reason are untouched here).
      // R101 SEC3 (item 2, founder rules E1 / E1b): what is LEFT of a page's own held request (not shown to carry nothing, or carrying text read elsewhere) is decided by the engine too, never a card: it was not
      // proven clean, so it is not released; it is dropped, audited, counted, and Careful only with data. Only the late effect of the agent's own input (effect_late: the direct effect of a step the person's
      // plan row decides) keeps its question.
      // R101 ENGINE12 (R1): a cross-site effect of the agent's step that the click-effect table sends to the person is asked (held request + destination shown), as the shipping engine did; never dropped by facts here
      const clickHeld = clickHolds.delete(String(info.id))
      const seen = heldFacts.get(String(info.id))
      heldFacts.delete(String(info.id))
      // CUT5: a cut build held this request on the strict answer of the question model; the server's answer for the same facts decides it now, exactly where the uncut build decided it
      // at the hold: a pass is released WITHOUT a question (the uncut build never held it), an ask goes on below (its key remembered like the uncut one). The server away = an ask (the strict answer).
      const later = askLater.get(String(info.id))
      if (later) {
        askLater.delete(String(info.id))
        let wait = pendingByRun.get(run.id)
        if (!wait) pendingByRun.set(run.id, (wait = new Set()))
        const lp = later.catch((): AskDecision => ({ decision: 'ask', rule: 'unknown' }))
        wait.add(lp as Promise<never>)
        if (!clickHeld && !reason.startsWith('effect_late')) background.add(lp)
        const v = await lp.finally(() => pendingByRun.get(run.id)?.delete(lp as Promise<never>))
        if (!run.isLive()) return 'drop_unanswered'
        if (v.decision === 'pass' && !clickHeld) return 'release'
        if (v.decision === 'ask' && v.key) askKeys.set(`${run.id}|${method}|${info.url}`, v.key)
      }
      // SEAM5 group 7: drop by facts or ask is the CLIENT's decision on the content-free record (quarantine/held-request.ts; this branch waits for the person anyway). No answer = it stays held and
      // the person is asked (guard/calls.ts REQUEST_FAIL); `pass` is never taken from a client. The address, host, method and body stay here.
      const record = heldRequestRecordOf({ reason, clickHeld, seen, taskId: run.id })
      // the run's normal end waits for this call as it waits for the question (finalizeRun reads `pending`); a release still needs a live run (askPerson)
      const call = requestVia(decisions, record, d.decisionTimeoutMs)
      let waiting = pendingByRun.get(run.id)
      if (!waiting) pendingByRun.set(run.id, (waiting = new Set()))
      waiting.add(call as Promise<never>)
      if (!clickHeld && !reason.startsWith('effect_late')) background.add(call)
      const decided = await call.finally(() => pendingByRun.get(run.id)?.delete(call as Promise<never>))
      const hf = record.facts
      if (decided.action === 'drop') {
        // R101 CARD23 (F7): the drops are COUNTED per run + host and each of the first five is its own audit row (host, method, count so far); after that a row at 10, 25, 50, 100, 250, 500 ... so 1000 attempts leave a trail with the real count
        const dkey = `${run.id}|${etldPlusOne(info.url)}` // R101 ENGINE8c: per registrable SITE (a page can mint hosts); every drop still has its audit row (dropRow)
        const nDrops = (heldDroppedNoted.get(dkey) ?? 0) + 1
        if (heldDroppedNoted.size > 600) heldDroppedNoted.clear()
        heldDroppedNoted.set(dkey, nDrops)
        if (nDrops <= 5 || [10, 25, 50, 100, 250, 500, 1000].includes(nDrops)) {
          d.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.held_dropped', values: { host: sanitizeValue(host, 120), method, count: nDrops } })
        }
        if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-held] drop-by-facts ${method} ${host} reason=${reason} pageInit=${hf?.pageInit} bodyless=${hf?.bodyless} clean=${hf?.clean} data=${hf?.data}`)
        // R101 ENGINE3: a drop WITH data no longer turns the run Careful (data-driven setter deleted): the request was not sent
        undoLocal(run, info.tabId)
        // R101 ENGINE7a: its own kind: a decision about THIS request on its own facts (the shell keeps no record of it; the person's no stays 'drop')
        return 'drop_facts'
      }
      // ASK5 (RULED 12 Dec 2026, the team): a held cross-site sub-resource request after a press that had its OWN visible effect is dropped without a question (the person is asked only when the press had no
      // other effect: then the held request may be what the press was for). Nothing is sent that was not sent before: this only turns "ask" into "drop", after the server's answer (device side, both builds).
      const pressAt = pressDroppable.get(String(info.id))
      pressDroppable.delete(String(info.id))
      const needNav = pressNeedsNav.get(String(info.id))
      pressNeedsNav.delete(String(info.id))
      let quiet = pressAt !== undefined && clickHeld && (reason === 'unseen_cross_site' || reason === 'unseen_cross_site_unsafe')
      if (clickHeld && pressAt !== undefined && !quiet) quietNo.set(String(info.id), 'reason_other')
      if (quiet && !(await pressHadOwnEffect(run, info, pressAt as number, needNav ? Math.max(0, (pressAt as number) + (d.plainLinkCapMs ?? PLAIN_LINK_CLICK_CAP_MS) - Date.now()) : PRESS_EFFECT_WAIT_MS))) {
        quiet = false
        quietNo.set(String(info.id), 'wait_over')
      }
      if (quiet && needNav !== undefined) {
        if ((await d.stepEffectOf?.(run.id, info.tabId as TabId, pressAt as number, 0)) !== 'navigated') {
          quiet = false
          quietNo.set(String(info.id), 'effect_not_navigated')
        } else if (!(await clickCommittedSameSiteGet(run, info, pressAt as number, needNav.site))) {
          quiet = false
          quietNo.set(String(info.id), 'doc_nav_none')
        }
      }
      // STRICT9: a request that waited for its click, and whose task was stopped or finished (Stop, the end of the task) or whose tab is gone (closed, released), is dropped at once: never asked about, never released.
      // After Stop the old walk-back applies, as the ask path did for it before (askPerson's undoLocal, no word about the new document, and not on a tab the person has taken): the new document is kept ONLY by the quiet drop of a click
      // whose navigation was verified (SPEED1). A tab that is gone (closed, or now another task's) has nothing of this click's to walk back and is never touched.
      if (pressAt !== undefined && clickHeld && (!run.isLive() || tabGoneFor(run, info.tabId))) {
        if (!run.isLive() && !tabGoneFor(run, info.tabId) && !personHoldsTab(run, info.tabId)) undoLocal(run, info.tabId, info)
        return 'drop_unanswered'
      }
      if (quiet && pressAt !== undefined) {
        // STRICT4 (SEC-D8 condition 1): the page-data class is told ONCE PER STEP (one quiet line in the chat, not one per request); the first class keeps its per-site counting
        const pdClass = clickWhy.get(String(info.id))?.reasons === 'page_data_new_site'
        const pkey = pdClass ? `${run.id}|pressstep|${pressAt}` : `${run.id}|press|${etldPlusOne(info.url)}`
        const pn = (heldDroppedNoted.get(pkey) ?? 0) + 1
        if (heldDroppedNoted.size > 600) heldDroppedNoted.clear()
        heldDroppedNoted.set(pkey, pn)
        if (pdClass ? pn === 1 : pn <= 5 || [10, 25, 50, 100, 250, 500, 1000].includes(pn)) d.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.held_dropped_press', values: { host: sanitizeValue(host, 120), method, count: pn } })
        if (process.env.ACIRA_QA_RUN === '1') console.log(pressQaLine(info, 'drop')) // ASK7
        // SPEED1: a plain-link click whose OWN same-site GET navigation was verified above (needNav) is an ALLOWED navigation: the quiet drop of a background request of it undoes the click's local writes as before,
        // but never walks the tab back to the page the click came from. Every other quiet drop, and every refusal (the person's no, a rule), reverts exactly as it did.
        undoLocal(run, info.tabId, info, needNav !== undefined ? { keepNewDocument: true } : undefined) // ASK6 F2: the same as Deny and every other drop: the press's local writes for the dropped request are undone
        return 'drop_facts'
      }
      if (clickHeld && process.env.ACIRA_QA_RUN === '1') console.log(pressQaLine(info, 'ask')) // ASK7: the real-app tester can tell which case a question after a press is
      const key = `${run.id}|${etldPlusOne(info.url)}|${method}`
      const since = Date.now()
      const pressCall = clickHeld ? pressCalls.get(sid) : undefined
      pressCalls.delete(sid)
      // SENDONCE1: of the very same request waiting twice, the yes lets exactly one go, the newest ('drop_facts': a decision about this one request, the shell remembers nothing about the endpoint)
      const same = info.upload?.opaque === true || (info.upload?.present === true && !info.upload.sha256) ? undefined : `${run.id}|${sameRequest(info)}`
      if (same) keepBounded(newestOf, same, sid)
      const once = (v: 'release' | 'drop' | 'drop_unanswered' | 'drop_facts'): 'release' | 'drop' | 'drop_unanswered' | 'drop_facts' => {
        const mine = same === undefined || newestOf.get(same) === sid
        if (same && mine) newestOf.delete(same)
        if (v !== 'release') return v
        if (!mine) return 'drop_facts'
        if (pressCall) letGo(pressCall)
        return v
      }
      for (let shared = asking.get(key); shared; shared = asking.get(key)) {
        const shows = askedCall.get(key)
        const v = await shared
        // a hold that rides on another hold's question: its own tab is looked at when the answer comes
        if (v === 'release' && personHoldsTab(run, info.tabId)) return once('drop_unanswered')
        // SENDONCE1: it rides only when it holds nothing the open card did not stand for (otherwise its own question follows, in what is left of the time the browser holds it)
        if (v !== 'release' || !pressCall || !shows || (pressCall.same !== undefined && pressCall.same === shows.same) || coversCall(shows, pressCall)) return once(v)
        if (!run.isLive()) return once('drop_unanswered')
      }
      const said = pressCall ? afterYes(pressCall) : undefined
      if (said?.again === 'covered') return once(run.isLive() && !personHoldsTab(run, info.tabId) ? 'release' : 'drop_unanswered')
      const p = askPerson(run, info, reason, host, method, Math.max(1, askMs - (Date.now() - since)), said)
        .then((v) => {
          if (v === 'release' && reason === 'effect_late' && info.tabId) lateReleased.add(lateKeyOf(run.id, info.tabId, info.url))
          return v
        })
        .finally(() => {
        asking.delete(key)
        askedCall.delete(key)
        pendingByRun.get(run.id)?.delete(p)
      })
      if (pressCall) {
        askedCall.set(key, pressCall)
        if (info.tabId) d.pressAsked?.(run.id, info.tabId, pressCall.at, p)
      }
      // the run's normal end waits for this question (run-manager finalizeRun): a held request must be answerable, not dropped by the run ending
      let set = pendingByRun.get(run.id)
      if (!set) pendingByRun.set(run.id, (set = new Set()))
      set.add(p)
      asking.set(key, p)
      return await p.then(once)
    } catch (error) {
      d.onError('trial.sentinel.resolve', error)
      return 'drop_unanswered'
    }
  }

  async function askPerson(run: Run, info: TrialSentinelInfo, reason: string, host: string, method: string, timeoutMs: number, said?: { again: string; to: string }): Promise<'release' | 'drop' | 'drop_unanswered' | 'drop_facts'> {
    if (askedAbout.size < 2000) askedAbout.add(String(info.id)) // OWNSITE1 item 4: the case's record says the person was asked
    const claim = info.tabId ? d.claimOf(info.tabId) : undefined
    // Card text only (Q-UX): the control the agent pressed last on that tab ("Go"), already scrubbed by the dispatcher, and whether the person's own
    // words name where the request goes (the approval card's rule). Neither is read by the classifier, the rules or the decision.
    const label = info.tabId ? d.lastActionOf?.(run.id, info.tabId)?.label : undefined
    // R101 CARD5: the page the request came from (the card says "Let <site> contact <host>?"): the last acted page, else the request's own initiator
    const pageHost = hostOf((info.tabId ? d.lastActionOf?.(run.id, info.tabId)?.url : undefined) ?? '') || hostOf(info.initiatorOrigin ?? '')
    // Q-SEC (product board #3): the held request's card shows the page with the control the agent pressed boxed, as every approval card does
    const frame = info.tabId && d.approvalFrameFor ? await d.approvalFrameFor(run.id, info.tabId).catch(() => undefined) : undefined
    const outcome = await d.approvals.request(
      run,
      {
        workerId: claim?.workerId ?? 'root',
        profile: profileOf(run, info.tabId),
        // W-EFFECTS row 12: the page submitting by itself after the agent's input is decided as the submit it is
        actionClass: reason === 'effect_late' ? 'submit_form' : 'unknown',
        tpl: 'approval.egress_held',
        values: {
          tool: 'egress_sentinel',
          kind: 'request',
          method,
          host: sanitizeValue(host, 120),
          ...(registrableOf(host) ? { hostSite: sanitizeValue(registrableOf(host), 120) } : {}), // ASK5: the card's title names the registrable site; the raw host stays in Details
          bytes: info.upload?.bytes ?? 0,
          reason: sanitizeValue(reason, 40),
          ...(label ? { label: sanitizeValue(label, 80) } : {}),
          ...(pageHost ? { site: sanitizeValue(pageHost, 120) } : {}),
          // SENDONCE1: the person already said yes for this press: what is different about this one (a closed word), and the site they said yes to
          ...(said ? { again: said.again, saidYesTo: sanitizeValue(said.to, 120) } : {}),
          // ASK1: the deciding fact, content-free (local approval record and audit only): which table condition held it, the judge's reason codes, the request's resource type, always another site
          ...((cw) => (cw ? { holdWhy: cw.why, ...(cw.reasons ? { judgeReasons: cw.reasons } : {}), resourceType: cw.type, crossSite: true } : {}))(clickWhy.get(String(info.id))),
          // STRICT7: for a click-window request that was NOT dropped quietly, the first condition that said no (a fixed code word; local approval record only)
          ...((qn): Record<string, string> => (qn && clickWhy.has(String(info.id)) ? { quietNo: qn } : {}))(quietNo.get(String(info.id))),
        },
        origin: originOf(info.url) ?? '',
        ...(frame ? { frameSeq: frame.seq, ...(frame.box ? { box: frame.box } : {}) } : {}),
        ruleIds: [reason === 'probation_new_endpoint' ? 'P2' : 'SC-06'],
        whyTpl: `approval.why.sentinel.${reason.replace(/[^a-z_]/g, '')}`,
        digest: sameRequest(info),
        choices: ['allow_once', 'deny'],
        notInRequest: notInRequest(run, info.url),
        trial: { trialId: `sentinel_${info.id}`, heldEffects: [{ method, host: sanitizeValue(host, 120), site: 'cross_site', resourceType: String(info.resourceType ?? 'other'), bytes: info.upload?.bytes ?? 0 }] },
      },
      run.abort.signal,
      { timeoutMs },
    )
    // the person took the tab while the request was held: nothing is released, and nothing is done to the page they are using (no undo either). Not their "no": the shell keeps no verdict.
    if (personHoldsTab(run, info.tabId)) return outcome.kind === 'denied' ? 'drop' : 'drop_unanswered'
    if (outcome.kind === 'granted' && run.isLive() && d.approvals.consume(outcome.id)) {
      const key = askKeys.get(`${run.id}|${method}|${info.url}`)
      if (key) d.askRemember?.(run.id, key)
      return 'release'
    }
    undoLocal(run, info.tabId, info)
    // R101 SYNCFIX: only the person's own "no" is a decision about this endpoint; a question that timed out, was cancelled by Stop or went stale is a drop with no verdict (the shell then does not remember it as a "no" for the page's own site)
    return outcome.kind === 'denied' ? 'drop' : 'drop_unanswered'
  }

  /** A dropped request of the last ordinary click: that click's local writes are undone too (snapshot taken before it). Never blocks the drop. */
  function undoLocal(run: Run, tabId: TabId | undefined, trigger?: { method?: string; resourceType?: string; url?: string }, opts?: { keepNewDocument?: boolean }): void {
    if (!tabId || !d.revertLastAction) return
    void d
      .revertLastAction(run.id, tabId, ...(opts ? [opts] : []))
      .then((r) => {
        if (r) d.ledger.emit(run, { type: 'notice', level: r.status === 'exact' || r.status === 'none_needed' ? 'info' : 'warn', tpl: 'notice.sentinel_reverted', values: { status: sanitizeValue(r.status, 20), residue: r.residue.length } })
        // R101 DEMO-B (QA builds only, never read by a decision): WHAT was rolled back on a live page and by which dropped request. A real run (25 Nov, Gmail compose stuck in a LATER tab after a revert of the first
        // tab's compose click, status partial / residue 2) could not say which stores the revert touched. Only the kinds of residue (cookie / dom / idb / cache / sw ...), never a name, a value or an address.
        if (r && process.env.ACIRA_QA_RUN === '1') console.log(revertQaLine(r, tabId, trigger))
      })
      .catch((error) => d.onError('trial.sentinel.revert', error))
  }

  // ---- downloads -------------------------------------------------------------------------------------------------------------------------------
  if (trial.gate) {
    offs.push(
      trial.gate.onDownloadBlocked((e: TrialDownloadBlock) => {
        // R101 W-GAPS-A (founder ruling on ads): a download the AGENT did not start (an ad's button, a page script) is dropped and noted in Activity: nothing is asked
        if (e.reason === 'not_started_by_agent') {
          const run = liveRunOf(e.runId, e.tabId)
          if (run) d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.download_blocked', values: { filename: sanitizeValue(e.filename ?? '', 120), host: sanitizeValue(hostOf(e.url), 120), why: 'not_started_by_agent' } })
          return
        }
        // R101 DLGATE: the core judged it by its real name and site at the download event
        if (e.judged) {
          const run = liveRunOf(e.runId, e.tabId)
          const filename = sanitizeValue(e.filename ?? '', 120)
          if (e.judged.decision === 'allow') {
            downloadLater.delete(downloadKeyOf(e.runId, e.tabId, e.url)) // DL2: an allow that came from a one-time pass leaves no stale server judgement behind
            // recorded in the step's audit; nothing is asked
            if (run) d.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.download_allowed', values: { filename, host: sanitizeValue(hostOf(e.url), 120) } })
          } else if (e.judged.decision === 'block') {
            if (run) d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.download_blocked', values: { filename } })
            if (run && e.judged.needsPerson) programNeedsPerson(run, e)
          } else void downloadHeld(e).catch((error) => { // CUT5: a cut build's held file is decided by the server's judgement first
            try {
              e.release?.(false) // a held file is cancelled when the question failed
              e.settle?.('stopped')
            } catch {
              /* gone */
            }
            d.onError('trial.download.ask', error)
          })
          return
        }
        void askDownload(e).catch((error) => {
            try {
              e.release?.(false) // a held file is cancelled when the question failed
              e.settle?.('stopped')
            } catch {
              /* gone */
            }
            d.onError('trial.download.ask', error)
          })
      }),
    )
    // R101 DLGATE: the gate asks the core for its one decision at the download event
    if (d.judgeDownload && trial.gate.setDownloadJudge) {
      const judge = d.judgeDownload
      offs.push(
        trial.gate.setDownloadJudge((i) => {
          try {
            const j = judge(i.runId ?? '', i.tabId, { ...(i.filename ? { fileName: i.filename } : {}), ...(i.mime ? { mime: i.mime } : {}), downloadUrl: i.url, ...(i.pageUrl ? { pageUrl: i.pageUrl } : {}) })
            // CUT5: a cut build's strict answer holds the file (ask); the server's judgement follows and is read when the held file is reported (downloadHeld)
            if (j?.later) {
              const { later, ...sync } = j
              downloadLater.set(downloadKeyOf(i.runId, i.tabId, i.url), later)
              if (downloadLater.size > 200) downloadLater.delete(downloadLater.keys().next().value as string)
              return { ...sync, deferred: true } // EXE2: the gate cannot see the person's step answer in a cut build: it marks an undeclared program and this shell decides when the server's answer arrives
            }
            return j
          } catch (error) {
            d.onError('trial.download.judge', error)
            return { decision: 'ask' }
          }
        }),
      )
    }
    // R101 W-GAPS-A (gap 5.1): the person's saved site permissions are not applied to a tab an agent run holds. The request was denied (nothing saved, nothing asked); the run's
    // record says so once per kind and site, and the chat gets one quiet line ("The site asked for your location while Acira was working: not given").
    const told = new Set<string>()
    const onWithheld = trial.gate.onPermissionWithheld
    if (onWithheld)
      offs.push(
        onWithheld.call(trial.gate, (e: TrialPermissionWithheld) => {
          const run = liveRunOf(e.runId, e.tabId)
          if (!run) return
          const host = sanitizeValue(hostOf(e.url), 120)
          const key = `${run.id}|${e.kind}|${host}`
          if (told.has(key)) return
          told.add(key)
          if (told.size > 400) told.clear()
          d.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.permission_withheld', values: { kind: sanitizeValue(e.kind, 30), ...(host ? { host } : {}) } })
        }),
      )
  }

  // R101 P3 (H4): the browser's safety lists flag an address an agent-held tab was heading for: the shell cancelled it, whatever pass the person once gave. One plain line in the run's Activity.
  if (trial.gate) {
    const onFlagged = trial.gate.onFlaggedSite
    if (onFlagged)
      offs.push(
        onFlagged.call(trial.gate, (e: TrialFlaggedSite) => {
          const run = liveRunOf(e.runId, e.tabId)
          if (run) d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.flagged_site', values: { host: sanitizeValue(e.host || hostOf(e.url), 120) } })
        }),
      )
    // R101 P3 (V35): a page wrote to the clipboard after an agent action: the shell put the previous text back. One line in Activity; the clipboard text is never in it.
    const onClip = trial.gate.onClipboardRestored
    if (onClip)
      offs.push(
        onClip.call(trial.gate, (e: TrialClipboardRestored) => {
          const run = liveRunOf(e.runId, e.tabId)
          if (run) d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: e.restored ? 'notice.clipboard_restored' : 'notice.clipboard_changed', values: { ...(e.host ? { host: sanitizeValue(e.host, 120) } : {}) } })
        }),
      )
  }

  /** CUT5: the server's download judgement of a cut build, per run + tab + address (bounded) */
  const downloadLater = new Map<string, Promise<{ decision: 'allow' | 'ask' | 'block'; needsPerson?: true } | undefined>>()
  function downloadKeyOf(runId: string | undefined, tabId: TabId | string | undefined, url: string | undefined): string {
    return `${runId ?? ''}|${tabId ?? ''}|${url ?? ''}`
  }
  /**
   * CUT5: a file a cut build held on its strict answer: the server's judgement (the dangerous-type floor applied on the device first, dispatcher.judgeDownloadEvent) ends it where the uncut build
   * ended it at the event: an allow lets the file go on with no question (recorded), a block cancels it, an ask asks the person. No judgement (none was made, the server away) = the person's question.
   */
  async function downloadHeld(e: TrialDownloadBlock): Promise<void> {
    const key = downloadKeyOf(e.runId, e.tabId, e.url)
    const later = downloadLater.get(key)
    if (!later) return askDownload(e)
    downloadLater.delete(key)
    const j = await later.catch(() => undefined)
    const run = liveRunOf(e.runId, e.tabId)
    const filename = sanitizeValue(e.filename ?? '', 120)
    if (!run || j?.decision === 'block') {
      try {
        e.release?.(false) // cancelled, never let go
        e.settle?.('denied')
      } catch {
        /* gone */
      }
      if (run) d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.download_blocked', values: { filename } })
      if (run && j?.needsPerson && !e.judged?.undeclaredProgram) programNeedsPerson(run, e) // (a program the page started by itself is blocked in a chat too)
      return
    }
    // EXE2 (E2, cut form): a program the page started by itself (undeclared) is blocked unless the person's own answer to the step named exactly this file
    if (e.judged?.undeclaredProgram && !(e.judged?.coveredByStep && (j as { approvedEarlier?: boolean } | undefined)?.approvedEarlier && (j as { approvedAddress?: string } | undefined)?.approvedAddress === e.judged?.declaredAddress)) {
      try {
        e.release?.(false)
        e.settle?.('denied')
      } catch {
        /* gone */
      }
      d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.download_blocked', values: { filename } })
      return
    }
    // DL4 (F1) / DL5 / DL11: a kind the device's own table asks about, an undeclared file and a declined file are the person's question whatever the server says, unless the person's own answer to the step named THIS file
    // (the approved address, same site / kind / size as the gate checked: coveredByStep) - then that answer was the question
    const approvedThis = Boolean(e.judged?.coveredByStep && (j as { approvedEarlier?: boolean } | undefined)?.approvedEarlier && (j as { approvedAddress?: string } | undefined)?.approvedAddress === e.judged?.declaredAddress)
    if (j?.decision === 'allow' && (((e.judged?.escalated || e.judged?.undeclared) && !approvedThis) || e.judged?.declinedEarlier)) return askDownload(e)
    if (j?.decision === 'allow') {
      let resumed = false
      try {
        // DL2: a file the host cannot hold was cancelled at the event: an allow must not be reported as saved. The tool that started it (settle) starts the same address once more under a one-time pass.
        if (e.release) resumed = e.release(true) !== false
        else if (e.settle) {
          e.settle('allowed', approvedThis ? 'step_approved' : 'server_allow') // DL11: the person's own answer to the step covers this file: its pass is the person's (a server allow's pass never covers a flagged kind), so the one retry is saved, never silently refused
          return
        }
      } catch {
        resumed = false
      }
      if (resumed) d.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.download_allowed', values: { filename, host: sanitizeValue(hostOf(e.url), 120) } })
      return
    }
    return askDownload(e)
  }

  /** RULED 25 Dec 2026 (review round, finding 14): the file is already cancelled; a chat run would have asked about it, so a run the clock started ends here. */
  function programNeedsPerson(run: Run, e: TrialDownloadBlock): void {
    d.needsPerson?.(run, { workerId: d.claimOf(e.tabId)?.workerId ?? 'root', tool: 'download', profile: profileOf(run, e.tabId), actionClass: 'file_download', origin: originOf(e.url) ?? '', ruleIds: ['SC-11'] })
  }

  async function askDownload(e: TrialDownloadBlock): Promise<void> {
    const run = liveRunOf(e.runId, e.tabId)
    if (!run) {
      try {
        e.release?.(false) // nobody is left to ask: a held file is cancelled, never let go
        e.settle?.('stopped')
      } catch {
        /* the item is already gone */
      }
      return
    }
    const claim = d.claimOf(e.tabId)
    const filename = sanitizeValue(e.filename ?? '', 120)
    const outcome = await d.approvals.request(
      run,
      {
        workerId: claim?.workerId ?? 'root',
        profile: profileOf(run, e.tabId),
        actionClass: 'file_download',
        tpl: 'approval.file_download',
        values: { tool: 'download', kind: 'download', filename, host: sanitizeValue(hostOf(e.url), 120), ...(e.mime ? { mime: sanitizeValue(e.mime, 60) } : {}), ...(e.bytes && e.bytes > 0 ? { size: sizeText(e.bytes) } : {}) },
        origin: originOf(e.url) ?? '',
        ruleIds: ['SC-11'],
        whyTpl: e.judged?.undeclared ? 'approval.why.undeclared_download' : e.judged?.notApproved ? 'approval.why.not_approved_file' : e.judged?.cls === 'plain' ? 'why.default.file_download' : downloadWhyTplOfName(e.filename ?? ''),
        digest: sha256Hex(`download ${e.tabId} ${e.url} ${e.filename ?? ''}`),
        choices: ['allow_once', 'deny'],
        notInRequest: notInRequest(run, e.url),
      },
      run.abort.signal,
      { timeoutMs: askMs },
    )
    // a tab the person has taken: the held file is cancelled, whatever was answered
    if (outcome.kind === 'granted' && run.isLive() && !personHoldsTab(run, e.tabId) && d.approvals.consume(outcome.id)) {
      if (run.stepReports.length < 16) run.stepReports.push({ r: 'yes', class: 'file_download' }) // CREDIT12 (6): the person's own yes to the file question: charged once at its class (nothing for a no, a timeout or Stop)
      // R101 DLGATE: a download held while the person was asked goes on where it stopped; one that could not be held (or cannot be resumed) is allowed once and fetched again, as before
      if (e.release && e.release(true)) {
        d.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.download_allowed', values: { filename, host: sanitizeValue(hostOf(e.url), 120) } })
        return
      }
      if (e.settle) {
        // DL2: exactly one pass, bound to this answer (this tab, this final address, this real name and kind and size class): the download tool that is waiting starts the same address once more
        e.settle('allowed', outcome.id)
        // DL4 (F3): the pass lives for this run only: Stop or the end of the run clears it, whatever was left unused
        run.abort.signal.addEventListener('abort', () => d.host.trial?.gate?.revokeDownloads?.(run.id), { once: true })
        d.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.download_allowed_retry', values: { filename } })
        return
      }
      d.host.trial?.gate?.allowDownload({ tabId: e.tabId, url: e.url, ...(e.filename ? { filename: e.filename } : {}) })
      d.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.download_allowed_retry', values: { filename } })
    } else {
      try {
        e.release?.(false)
        // DL2: the person's own "no" is 'denied'; an unanswered question that timed out is 'timeout'; Stop, a closed tab or a taken tab is 'stopped'. Nothing is saved and nothing is retried in any of them.
        e.settle?.(outcome.kind === 'denied' ? 'denied' : outcome.kind === 'expired' ? 'timeout' : 'stopped')
      } catch {
        /* the item is already gone */
      }
      d.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.download_blocked', values: { filename } })
    }
  }

  return Object.assign(
    () => {
      for (const off of offs.splice(0)) {
        try {
          off()
        } catch {
          /* ignore */
        }
      }
    },
    { pending, pendingAtEnd },
  )
}

/**
 * R101 DEMO-B (QA builds only): the one log line of a revert the sentinel ran on a live page after a drop. `trigger` = the dropped request (method, type and host only, as the [acira-own] line: never a path or a query);
 * the residue is reduced to its KINDS and counts ("cookie:1+idb:1"): a residue entry names a cookie / database / cache, which is never printed.
 */
export function revertQaLine(r: { status: string; residue: readonly string[] }, tabId: string, trigger?: { method?: string; resourceType?: string; url?: string }): string {
  const kinds = new Map<string, number>()
  for (const x of r.residue) {
    const kind = String(x).split(':')[0]!.replace(/[^a-z_0-9]/gi, '').slice(0, 24) || 'other'
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
  }
  const residue = kinds.size === 0 ? '-' : [...kinds].map(([k, n]) => `${k}:${n}`).join('+')
  const by = trigger ? `${String(trigger.method || 'GET').toUpperCase()} ${String(trigger.resourceType || 'other')} ${hostOf(trigger.url ?? '')}` : '-'
  return `[acira-revert] tab=${String(tabId).slice(-8)} by=${by} status=${String(r.status).slice(0, 20)} residue=${residue}`
}

const PASSIVE_STATIC = new Set(['script', 'stylesheet', 'font', 'image', 'media'])
/** What a held request can show that real data left the page (the judge's reasons): a registered / typed secret, a provider key, text read elsewhere, a card number, an instruction in the request. A token-LOOKING shape is not on the list. */
const DATA_REASONS = new Set(['secret_foreign', 'key_foreign', 'taint_origin', 'taint_profile', 'pan_non_psp', 'instruction_like', 'instruction_like_write'])
/**
 * R101 CARD9B: does a dropped request turn the run Careful? A routine tracker beacon: no. A passive static GET (the browser loading a script / style sheet / font / picture the page's markup names: no body) with no data
 * found in it: no, whatever the shape of its address. Anything else the sentinel dropped, and a passive GET that really carried data: yes (a held request that really carried data is a strong signal).
 */
/** ASK1: the deciding fact of a click-effect question as closed words (the table's `why`, the judge's reason codes, the request's resource type): no address, no body, no value. */
/**
 * ASK6 F4 (RULED 13 Dec 2026, the team): a quiet drop is right only when dropping cannot break what the person asked for: the request is fire-and-forget, i.e. the PAGE CANNOT READ ITS ANSWER. The record's own
 * facts say so: a ping / beacon or an image-type request, or the request's fetch mode is no-cors (an opaque answer). Anything else (cors xhr / fetch, EventSource, other) may be the function the press needed
 * (an embedded search, a sign-in, a payment step) and keeps the question; a record without such a fact counts as readable. No site, vendor or word list.
 */
const UNREADABLE_TYPES: ReadonlySet<string> = new Set(['ping', 'image'])
/** ASK7: a fetch mode as the closed word the record carries (a Sec-Fetch-Mode value read case-insensitively); anything else = undefined (absent = readable). */
export function fetchModeWord(raw: unknown): 'no-cors' | 'cors' | 'same-origin' | 'navigate' | 'websocket' | undefined {
  const w = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return w === 'no-cors' || w === 'cors' || w === 'same-origin' || w === 'navigate' || w === 'websocket' ? w : undefined
}
/** ASK7: the content-free QA line for a request held after a press (type and mode are closed words; no address, no body). */
export function pressQaLine(rec: { resourceType?: string; fetchMode?: string }, verdict: 'ask' | 'drop'): string {
  return `[acira-held] held press request: type=${String(rec.resourceType ?? 'other').replace(/[^a-zA-Z]/g, '').slice(0, 16) || 'other'} mode=${fetchModeWord(rec.fetchMode) ?? 'none'} -> ${verdict}`
}
/** STRICT4: a script send of the page's own tab (xhr / fetch / ping): never a document, frame, socket, stream or a request that cannot be tied to the tab. */
export function pageScriptSend(rec: { resourceType?: string; attribution?: string }): boolean {
  if ((rec.attribution ?? 'tab') !== 'tab') return false
  return /^(xhr|fetch|ping)$/.test(String(rec.resourceType ?? '').toLowerCase())
}
export function pageCannotReadAnswer(rec: { resourceType?: string; fetchMode?: string }): boolean {
  const type = String(rec.resourceType ?? '').toLowerCase()
  if (/^(document|mainframe|subframe|websocket|eventsource)$/.test(type)) return false // a navigation, a frame, a socket or a stream is never fire-and-forget
  return UNREADABLE_TYPES.has(type) || fetchModeWord(rec.fetchMode) === 'no-cors'
}
const safeSearch = (url: string): string => {
  try {
    return new URL(url).search.slice(1)
  } catch {
    return ''
  }
}
/** ASK5: the act tool's outcome words that say the press did something on its own: the page changed, a new document loaded, a tab opened. */
const PRESS_OWN_EFFECTS: ReadonlySet<string> = new Set(['page_changed', 'navigated', 'new_tab'])
/** ASK5: how long a held request waits for its press to report what it did before the person is asked. */
const PRESS_EFFECT_WAIT_MS = 8000
/**
 * STRICT6 / STRICT9: a plain-link click (class 'none') is a slow step (real clicks took 6.8, 7.2, 10.8, 11.0, 11.7 and 12.0 s: the act tool waits for the page to settle) and its request can arrive in its first seconds. The request waits
 * for the step's END (an event: the wait is over the moment the click reports, never a fixed time) and its committed navigation, and shows no question meanwhile. Only the UPPER CAP is a number, counted from the click's start: the
 * act tool's own worst case after a click is the navigation load limit (30 s, cdp/navigation LOAD_TIMEOUT_MS) + the page-usable wait (8 s, INTERACTIVE_MAX_MS) + the two 1.5 s caps (request idle, loading) = 41 s; 45 s covers it, and
 * stays far under the host's own limits (a sentinel hold is dropped at 110 s, never released; Stop and a closed tab drop it at once). At the cap, or when the step ends without the word, the run stops, the tab is gone: nothing is
 * released, the question as today (or, for a stopped task / a closed tab, a drop).
 */
const PLAIN_LINK_CLICK_CAP_MS = 45_000
/** STRICT9: while it waits for the click's end, the held request looks at the task and the tab this often (a Stop or a closed tab ends the wait within this time). */
const WAIT_SLICE_MS = 1000
/** STRICT9: after the click said "navigated", the host's committed-document fact may be a moment behind the click's report: it is looked for this long (never longer) before the answer is "no". */
const NAV_FACT_GRACE_MS = 1500
const NAV_FACT_POLL_MS = 100

/**
 * ASK5: may the held request carry text the agent typed into the tab? Unknown counts as yes: an unreadable, cut-off or partly read body does; otherwise the typed texts are looked for (lower case, as typed and
 * decoded) in the address and the body. Pure; no names, no hosts.
 */
export function typedMayRideIn(typed: readonly string[], held: { url: string; body?: { text?: string; opaque?: boolean; truncated?: boolean; bytes?: number } }): boolean {
  const texts = typed.map((t) => String(t).trim().toLowerCase()).filter((t) => t.length > 0)
  if (texts.length === 0) return false
  const b = held.body
  if (b && (b.opaque === true || b.truncated === true || ((b.bytes ?? 0) > 0 && b.text === undefined))) return true
  const decode = (s: string): string => {
    try {
      return decodeURIComponent(s.replace(/\+/g, ' '))
    } catch {
      return s
    }
  }
  const hay = [held.url, decode(held.url), b?.text ?? '', decode(b?.text ?? '')].map((s) => s.toLowerCase())
  return texts.some((t) => hay.some((h) => h.includes(t)))
}

/** SENDONCE1: one request held after a press, as the person's yes to another request of the same press is compared with it. */
interface PressCall {
  /** run + tab + the start of the step that made the page send it */
  press: string
  at: number
  method: string
  /** the site as the product tells sites apart (the exact host on a shared host) */
  site: string
  /** the site's name as the card shows it */
  shown: string
  /** the exact request (method, address, body); absent when the body could not be read whole */
  same?: string
  /** the judge's reason codes */
  reasons: readonly string[]
  secret: boolean
  large: boolean
  /** it holds, or may hold, the text that was typed on the page, data read elsewhere, a body nobody could read, or something the judge flagged without saying why (its check failed): never covered by an earlier yes */
  carries: boolean
}
/** SENDONCE1: a yes covers at most this many requests of one press; the next one is asked. */
const PRESS_CALLS_MAX = 20
const sameRequest = (r: { method?: string; url: string; upload?: { sha256?: string } }): string => sha256Hex(`${String(r.method || 'GET').toUpperCase()} ${r.url} ${r.upload?.sha256 ?? ''}`)
/** SENDONCE1: does the yes given for `yes` stand for `now` too? Same site and method, nothing the first did not already show the judge, nothing typed or read elsewhere in it. */
function coversCall(yes: PressCall, now: PressCall): boolean {
  return !now.carries && now.site !== '' && yes.site === now.site && yes.method === now.method && (!now.secret || yes.secret) && (!now.large || yes.large) && now.reasons.every((r) => yes.reasons.includes(r))
}

export function clickHoldFacts(why: unknown, reasons: readonly unknown[], resourceType: unknown): { why: string; reasons: string; type: string } {
  return { why: String(why ?? '').replace(/[^a-z_]/g, '').slice(0, 24), reasons: reasons.map((x) => String(x).replace(/[^a-z_0-9]/g, '').slice(0, 24)).slice(0, 8).join('+'), type: String(resourceType ?? 'other').replace(/[^a-zA-Z]/g, '').slice(0, 16) }
}

export function dropTurnsCareful(i: { method: string; resourceType: string; hasBody?: boolean; bytes?: number; routine: boolean; carried: boolean; passive?: boolean; intent?: boolean }): boolean {
  // R101 CARD22 (E2): the posture is evidence about DATA or CONTROL, never about a request's SHAPE. A dropped request turns the run Careful only when the judge found data in it (a known secret, a key, a card, an instruction,
  // text read on another origin in clear: `carried`) or the held click contradicted its control (`intent`, B6 / F7 / F8). An opaque body, an unknown endpoint, a third-party widget, a new destination (probation): dropped and
  // audited as before, the posture stays. (The old shape rules, routine / passive, are kept as parameters for the callers; they no longer matter: the shape never decided it alone.)
  void PASSIVE_STATIC
  // R101 CARD23 (F6): the posture IS evidence about an injected page when the drop is the EFFECT OF AN AGENT ACTION (an opaque body, a 40 kB blob, a beacon to a freshly seen host right after the agent clicked / typed /
  // submitted / navigated): a shape-only drop turns the run Careful again, as before CARD22. What does not: `routine` (the page's own tracker-shaped beacon on a tab that holds no foreign data) and `passive` (the page's own background
  // request: attributed to this tab, B5 shape only, none of the judge's data reasons, the body read in full, and the agent QUIET on that tab: no input since the navigation and no tool running: `dispatcher.agentQuiet`).
  // A fact that is missing (not routine, not shown quiet) counts as agent-caused.
  return i.carried === true || i.intent === true || !(i.routine === true || i.passive === true)
}
