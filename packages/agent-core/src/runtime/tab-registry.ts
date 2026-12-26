// SPDX-License-Identifier: AGPL-3.0-only
// Tab registry: implements ToolContext.canUseTab/claimTab. Modes: owned (opened by the agent, closed 15 min after the
// run), borrowed (the user's tab: "this page" / @-attachments, read-only unless "Allow actions"). A claim calls
// host.prepareAgentTab (F) before A's lease is taken (the dispatcher awaits whenReady() before tool.facts), groups
// owned tabs "Acira - <title>", shows the in-page pill, starts the 1 fps recorder loop, and is released at run end.

import type { BrowserHost, ProfileRef, TabClaimMode, TabId } from '../contracts'
import type { FlightRecorder } from '../replay/recorder'
import type { Ledger } from './ledger'
import type { ProfileDirectory } from './profiles'
import type { Run } from './run'
import { originOf, swallow, withTimeout } from './util'

export interface TabClaimRec {
  runId: string
  workerId: string
  mode: TabClaimMode
  /** Writes are refused on read-only claims (an @-attachment without "Allow actions"). */
  readOnly: boolean
  /** The tab's site is NOT added to the task scope (a popup a click opened: the page chose it, not the person or an explicit tabs open). */
  noScope?: boolean
  claimedAt: number
  ready: Promise<boolean>
  /** Set once the claim finished preparing (the badge on frames and steps for this tab). */
  profile?: ProfileRef
  /** Q-SEC2 (board #7): the MCP pairing of an external agent's run; its tab budget is shared by every run of that pairing (one lease at a time). */
  pairingId?: string
}

/**
 * 99 §26.4 (One Acira tab), the end-of-task sort. Acira's own pages (owned tabs) when their task ends:
 *   - kept ("Keep as tab") pages are the person's: never touched again;
 *   - pages the person looked at (active, or shown beside the chat, for about 2 s: the host observes it) stay in the folded group, never closed automatically;
 *   - pages never looked at close quietly `afterReadMs` after the person read the finished answer (shown in a visible, focused Acira view), or
 *     `unreadMs` after the task ended if they never read it. Every one stays reopenable from its chat ("Pages Acira used").
 * Settings > Behaviour "Acira's pages when a task ends" (behaviour.pagesAfterTask: closeUnopened | closeAll | keep) picks the rule.
 * THE named block for these values is the shell's behaviour.TIMING (desktop/agent/behaviour.cjs), handed over by the host (pagesConfig);
 * these defaults only apply with a host that does not (other hosts, unit tests). Tests override with `pageTiming`.
 */
export const PAGE_SWEEP_DEFAULTS = Object.freeze({ afterReadMs: 60 * 60 * 1000, unreadMs: 24 * 60 * 60 * 1000 })
/** FOLLOW: a page the agent opened and left (its worker went on in another tab) closes this long after it was left, unless the run needs it again. */
export const LEFT_CLOSE_DEFAULT_MS = 60 * 1000
export type PagesPolicy = 'closeUnopened' | 'closeAll' | 'keep'

/** Optional extras of the Acira shell's host (desktop/agent/browser-host.cjs); a host without them keeps the plain behaviour (every idle page closes unread-late). */
interface PagesHost {
  agentPageInfo?(tabId: TabId): { seen: boolean; kept: boolean } | undefined
  pagesConfig?(): { policy?: PagesPolicy; afterReadMs?: number; unreadMs?: number; leftMs?: number }
  chatViewed?(chatId: string): boolean
  watchChatRead?(chatId: string): void
  onChatRead?(handler: (chatId: string) => void): () => void
  deferWorkingIndicator?(tabId: TabId, state: { mode: 'working'; label?: string; account?: ProfileRef }): void
  /** FOLLOW: a worker's working tab changed from `fromTabId` to `tabId`: the host applies the focus rule (the new tab comes forward only for a person who is watching the old one). */
  workingTab?(runId: string, tabId: TabId, fromTabId?: TabId, workerId?: string): void
}

export interface TabRegistryDeps {
  host: BrowserHost
  ledger: Ledger
  profiles: ProfileDirectory
  recorder?: Pick<FlightRecorder, 'watchTab' | 'unwatchTab'>
  findRun(runId: string): Run | undefined
  now(): number
  onError?(where: string, error: unknown): void
  /** Older override of the unread close delay (tests); `pageTiming.unreadMs` wins. */
  ownedTabCloseMs?: number
  /** 99 §26.4: overrides of the sweep timings (tests). */
  pageTiming?: Partial<{ afterReadMs: number; unreadMs: number; leftMs: number }>
  /** Drop A's cached CDP session for a tab (pageSessionsFor(host).release). */
  releaseLease?(tabId: TabId): void
}

interface IdleOwned {
  chatId: string
  runId: string
  /** When its task ended (or the page was let go), ms. */
  endedAt: number
  /** When the person read the finished answer, ms; undefined while unread. */
  readAt?: number
  /** The run that let it go is still going: the sort waits for the end of the task. */
  pendingEnd?: boolean
  /** 14.12 clarity: it was a schedule's run (its next run in the same chat closes this page, see closeEarlierScheduledPages). */
  scheduled?: boolean
  timer: ReturnType<typeof setTimeout> | null
}

export class TabRegistry {
  private readonly claims = new Map<TabId, TabClaimRec>()
  /** The newest claim ever made on a tab, kept after it ends: a release that waited for the browser sees whether another claim came and went meanwhile. */
  private readonly lastClaim = new Map<TabId, TabClaimRec>()
  /** The chat whose run OPENED a tab (owned claim), kept after the run ends: a tab Acira opened in one chat is not the page in front of the person's NEW chat. Never read by a decision. */
  private readonly openedBy = new Map<TabId, string>()
  private readonly idleOwned = new Map<TabId, IdleOwned>()
  /** Owned tabs already handed to host.groupTabs (the host creates one group per call, so each tab is grouped once). */
  private readonly grouped = new Set<TabId>()
  /**
   * UX2: owned tabs a follow-up run took over from the chat's earlier run (adoptIdle) and has not worked in yet. The host lists a page under the run it was last handed to (groupTabs), and the panel's "Tabs used"
   * row follows that: an answer that touched no page showed "Tabs ... used 1" for the page it merely inherited. Such a tab is handed to the run only when the run first works in it.
   */
  private readonly adoptedUnused = new Set<TabId>()

  /** FOLLOW: `${runId}\0${workerId}` -> the tab that worker works in now (mirror of Run.currentTabs: the ONE working-tab fact). */
  private readonly workerTab = new Map<string, TabId>()
  /** FOLLOW: runId -> the tab of the run's latest action or lease (the page its answer is about at the end). */
  private readonly runWorking = new Map<string, TabId>()
  private readonly leftTimers = new Map<TabId, ReturnType<typeof setTimeout>>()
  /**
   * DEMO-C2: tabs the run has LOOKED AT (read, snapshot, found text in, acted on: any tool run on the tab other than `tabs`). Opening a page is not looking at it: a tab opened and
   * left before it was read is not closed by the left-page timer (the 79 s model turn of the dm-main run did not count as "left": 4 tabs closed at exactly +60 s unread, then opened again).
   * It waits for the end of the task (endOfTask sorts it) or the tab cap (evictOldestRead takes read tabs first, never an unread one).
   */
  private readonly looked = new Set<TabId>()

  private readonly offChatRead: (() => void) | undefined

  constructor(private readonly deps: TabRegistryDeps) {
    // 99 §26.4: the person read a finished answer: its never-looked-at pages close afterReadMs from now
    this.offChatRead = this.pagesHost().onChatRead?.((chatId) => this.noteChatRead(chatId))
  }

  private pagesHost(): PagesHost {
    return this.deps.host as unknown as PagesHost
  }

  // ---- ToolContext surface -------------------------------------------------------------------

  /** A worker may use only tabs claimed for it (the lead also holds the borrowed tabs). */
  canUse(runId: string, workerId: string, tabId: TabId): boolean {
    const rec = this.claims.get(tabId)
    return !!rec && rec.runId === runId && rec.workerId === workerId
  }

  /** The chat whose run opened this tab, while the tab exists; undefined for a page the person opened. */
  openedByChat(tabId: TabId): string | undefined {
    return this.openedBy.get(tabId)
  }

  claimOf(tabId: TabId): TabClaimRec | undefined {
    return this.claims.get(tabId)
  }

  /**
   * Synchronous (ToolContext.claimTab is): records the claim at once, finishes preparing in the background.
   * Throws when another run holds the tab.
   */
  claim(run: Run, workerId: string, tabId: TabId, mode: TabClaimMode, opts: { readOnly?: boolean; noScope?: boolean } = {}): TabClaimRec {
    const existing = this.claims.get(tabId)
    if (existing) {
      if (existing.runId !== run.id || existing.workerId !== workerId) throw new Error(`Tab ${tabId} is in use by another task`)
      return existing
    }
    const idle = this.idleOwned.get(tabId)
    if (idle) {
      if (idle.timer) clearTimeout(idle.timer)
      this.idleOwned.delete(tabId)
    }
    const rec: TabClaimRec = {
      runId: run.id,
      workerId,
      mode,
      readOnly: opts.readOnly === true,
      ...(opts.noScope ? { noScope: true } : {}),
      ...(run.principal?.kind === 'mcp' && run.principal.pairingId ? { pairingId: run.principal.pairingId } : {}),
      claimedAt: this.deps.now(),
      ready: Promise.resolve(true),
    }
    this.claims.set(tabId, rec)
    this.lastClaim.set(tabId, rec)
    if (mode === 'owned') this.openedBy.set(tabId, run.chatId)
    rec.ready = this.prepare(run, workerId, tabId, rec)
    return rec
  }

  private async prepare(run: Run, workerId: string, tabId: TabId, rec: TabClaimRec): Promise<boolean> {
    const { host } = this.deps
    // Every step below waits for the browser. A tab that left the task meanwhile, or a task that was stopped meanwhile, gets nothing more from here.
    const stale = (): boolean => this.claims.get(tabId) !== rec || run.isTerminal() || run.lifecycle === 'stopping'
    try {
      // A host that never answers must not hang every later call on this tab: the claim is dropped after 10 s.
      // 14.10: a host that REFUSED ("That tab is not available") is reported as itself; withTimeout turns a rejection into its fallback, and every refusal was logged as "timed out"
      let refused: unknown
      const prepared = await withTimeout(Promise.resolve().then(() => host.prepareAgentTab(tabId, run.id, { workerId })).then(() => true as const, (e: unknown) => { refused = e ?? new Error('prepareAgentTab failed'); return false as const }), 10_000, false as const)
      if (refused !== undefined) throw refused
      if (!prepared) throw new Error('prepareAgentTab timed out')
      if (stale()) return await this.giveBack(run, tabId, rec)
      const info = await host.getTab(tabId)
      if (!info) throw new Error('Tab closed before it could be prepared')
      const profile = await this.deps.profiles.ref(run, info.profileId)
      if (stale()) return await this.giveBack(run, tabId, rec)
      rec.profile = profile
      const origin = originOf(info.url)
      if (!rec.noScope && origin && (origin.startsWith('http://') || origin.startsWith('https://'))) {
        // R101 SECFIX1: a tab the person attached (userOrigins) names its site; a tab the agent opened or reached only VISITS it
        if (run.userOrigins?.has(origin)) run.scopeOrigins.add(origin)
        else if (!run.scopeOrigins.has(origin)) run.visitedOrigins?.add(origin)
      }
      if (rec.mode === 'owned') {
        const fresh = this.tabsOf(run.id).filter(([id, r]) => r.mode === 'owned' && !this.grouped.has(id) && !this.adoptedUnused.has(id)).map(([id]) => id)
        for (const id of fresh) this.grouped.add(id)
        // Round 101 (I3, spec 105 §2.13): the host makes ONE group per chat: it is told which chat this run belongs to and the chat's title (it shortens it for the group's name).
        // Membership only: which tabs the run owns is still decided here; the host never decides what a run may touch.
        // UX3 a2: a helper's tabs are told to the host as the helper's (it never selects them); the lead's as before. One call per worker.
        for (const [w, ids] of this.byWorker(fresh)) await swallow(() => host.groupTabs(run.id, ids, run.title, { chatId: run.chatId, ...(w !== 'root' ? { workerId: w } : {}) }), (e) => this.deps.onError?.('tabs.group', e))
      }
      // 99 SIDE-7: a borrowed tab (the person's own page, attached or "this page") gets the glow, pill and input guard only while the agent acts on it:
      // the host shows them at the agent's first input there. A host without that extra: a read-only attachment gets none, a writable one as before.
      // FOLLOW: only the worker's CURRENT tab shows them: a tab claimed while the worker already works in another one (a popup) shows them from the moment the worker moves there (noteWorking)
      if (stale()) return await this.giveBack(run, tabId, rec)
      if (this.isCurrentOrUnset(run.id, workerId, tabId)) await this.applyIndicator(run, tabId, rec)
      if (stale()) return await this.giveBack(run, tabId, rec)
      this.deps.ledger.emit(run, { type: 'tab.claimed', tabId, profile, workerId, mode: rec.mode })
      if (rec.mode === 'owned') this.deps.recorder?.watchTab(run, tabId)
      return true
    } catch (error) {
      this.deps.onError?.('tabs.prepare', error)
      if (this.claims.get(tabId) === rec) this.claims.delete(tabId)
      this.deps.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.tab_prepare_failed' })
      return false
    }
  }

  /**
   * A tab that finished being prepared after its claim ended (let go, or the task over): what the browser set up for it is taken down again, unless another claim holds the tab by now.
   * A page Acira opened for a task that is over joins the pages waiting to be closed, like the task's other pages.
   */
  private async giveBack(run: Run, tabId: TabId, rec: TabClaimRec): Promise<false> {
    const now = this.claims.get(tabId)
    if (now === rec) this.claims.delete(tabId)
    else if (now) return false
    this.grouped.delete(tabId)
    this.adoptedUnused.delete(tabId)
    this.deps.releaseLease?.(tabId)
    await swallow(() => this.deps.host.setWorkingIndicator(tabId, { mode: 'off' }), (e) => this.deps.onError?.('tabs.pill', e))
    // looked at again after the wait: a claim made meanwhile has the tab now, and releasing it would take down what the browser set up for that claim
    if (this.claims.has(tabId)) return false
    const relOpts = this.releaseOpts(run, tabId, rec)
    await swallow(() => this.deps.host.releaseAgentTab(tabId, relOpts), (e) => this.deps.onError?.('tabs.release', e))
    if (now === rec && rec.mode === 'owned' && this.lastClaim.get(tabId) === rec) this.letGo(run, tabId, false)
    return false
  }

  /** UX3 a2: what the host is told when a claim on a tab ends: whose claim it was (a helper's page is kept in the background and closed or kept by the host's end rule), whether a write step was sent on it, whether the person acted on it. */
  private releaseOpts(run: Run, tabId: TabId, rec: TabClaimRec): { workerId: string; changed: boolean; takenOver: boolean } {
    return { workerId: rec.workerId, changed: run.changedTabs?.has(tabId) === true, takenOver: run.handedOverTabs?.has(tabId) === true || run.takeovers?.has(tabId) === true }
  }

  /** UX3 a2: tabs grouped by the worker that claims them, the lead's ('root') first. */
  private byWorker(tabIds: TabId[]): Map<string, TabId[]> {
    const out = new Map<string, TabId[]>()
    for (const id of tabIds) {
      const w = this.claims.get(id)?.workerId ?? 'root'
      const list = out.get(w)
      if (list) list.push(id)
      else out.set(w, [id])
    }
    return new Map([...out].sort(([a], [b]) => (a === 'root' ? -1 : b === 'root' ? 1 : 0)))
  }

  // ---- FOLLOW: the working tab ---------------------------------------------------------------------------------------------------

  private isCurrentOrUnset(runId: string, workerId: string, tabId: TabId): boolean {
    const cur = this.workerTab.get(`${runId}\0${workerId}`)
    return !cur || cur === tabId
  }

  private worksIn(runId: string, tabId: TabId): boolean {
    for (const [key, t] of this.workerTab) if (t === tabId && key.startsWith(`${runId}\0`)) return true
    return false
  }

  /** The tab of the run's latest action or lease; what the glow, the pill, the panel's line and the end-of-task sort all follow. */
  workingTabOf(runId: string): TabId | undefined {
    return this.runWorking.get(runId)
  }

  /** Glow, pill and input guard on one tab: owned tabs at once, a borrowed tab (the person's own page) at the agent's first input there (SIDE-7); a read-only attachment gets none. */
  private async applyIndicator(run: Run, tabId: TabId, rec: TabClaimRec): Promise<void> {
    const host = this.deps.host
    const indicator = { mode: 'working' as const, label: run.title, account: rec.profile }
    const deferTo = this.pagesHost().deferWorkingIndicator
    if (rec.mode === 'borrowed' && typeof deferTo === 'function') deferTo.call(host, tabId, indicator)
    else if (!(rec.mode === 'borrowed' && rec.readOnly)) await swallow(() => host.setWorkingIndicator(tabId, indicator), (e) => this.deps.onError?.('tabs.pill', e))
  }

  /**
   * FOLLOW (founder, 23 Nov: "the agent changes to another website and the sidebar still shows the old page"): the worker's working tab is now `tabId`.
   * The glow, pill and guard move there and leave the tab it left; the host decides whether the person is taken along (watching the old tab) or left where they are;
   * the panel learns it from the `tab.working` event. A tab the agent opened and left closes after leftMs (or at the end of the run); the person's own page only loses the light.
   */
  noteWorking(run: Run, workerId: string, tabId: TabId, opts: { looked?: boolean } = {}): void {
    if (opts.looked && this.claims.get(tabId)?.runId === run.id) this.looked.add(tabId)
    // UX2: the first real work in a tab this run only adopted makes it one of the run's pages (the host lists it under this run from now on)
    if (this.adoptedUnused.delete(tabId)) {
      const rec = this.claims.get(tabId)
      if (rec && rec.runId === run.id && rec.mode === 'owned') {
        this.grouped.add(tabId)
        void rec.ready.then((ok) => (ok && this.claims.get(tabId) === rec ? swallow(() => this.deps.host.groupTabs(run.id, [tabId], run.title, { chatId: run.chatId, ...(rec.workerId !== 'root' ? { workerId: rec.workerId } : {}) }), (e) => this.deps.onError?.('tabs.group', e)) : undefined)).catch(() => undefined)
      }
    }
    const key = `${run.id}\0${workerId}`
    const prev = this.workerTab.get(key)
    // UX3 a2: the run's working tab (what the panel's line, the end-of-task sort's "answer page" and the host's FOLLOW read) is the LEAD's: a helper works in the background and its tab is never the page shown
    if (workerId === 'root') this.runWorking.set(run.id, tabId)
    if (prev === tabId) return
    this.workerTab.set(key, tabId)
    this.cancelLeft(tabId)
    const rec = this.claims.get(tabId)
    if (rec && prev !== undefined) void rec.ready.then((ok) => (ok && this.claims.get(tabId) === rec && this.worksIn(run.id, tabId) ? this.applyIndicator(run, tabId, rec) : undefined)).catch(() => undefined)
    if (prev !== undefined) this.leave(run, prev)
    // UX3 a2: a helper's move is NEVER announced to the host as "the agent went there": nothing the host does with that call (take the person along, move the side panel, swap the split's page) may
    // happen for a helper's background tab. The `tab.working` event below still names the helper (`workerId`), so the panel and the replay know whose tab it is. The lead's call also says it is the lead's.
    if (workerId === 'root') {
      try {
        this.pagesHost().workingTab?.(run.id, tabId, prev, workerId)
      } catch (error) {
        this.deps.onError?.('tabs.working', error)
      }
    }
    this.deps.ledger.emit(run, { type: 'tab.working', tabId, workerId, ...(prev !== undefined ? { from: prev } : {}) })
  }

  /** The worker went on elsewhere: this tab shows nothing any more (never while the person holds it: its hand-over light is theirs), and an owned one is closed after leftMs unless it is used again. */
  private leave(run: Run, tabId: TabId): void {
    const rec = this.claims.get(tabId)
    if (!rec || this.worksIn(run.id, tabId) || run.takeovers.has(tabId)) return
    void swallow(() => this.deps.host.setWorkingIndicator(tabId, { mode: 'off' }), (e) => this.deps.onError?.('tabs.pill', e))
    if (rec.mode !== 'owned' || this.timing().policy === 'keep') return
    this.cancelLeft(tabId)
    if (!this.looked.has(tabId)) return // DEMO-C2: never read: no idle clock runs on it while the run works (end of task or the tab cap decides)
    this.armLeft(run, tabId, this.timing().leftMs)
  }

  /**
   * DEMO-C2: the run's tab cap is reached and it needs one more tab: the OLDEST page it has already read (owned, left, not the person's "kept" page, not in front, not in a hand-over)
   * is let go and closed to make room. An unread page is never taken for this; with none to take the cap stays a refusal. Returns whether room was made.
   */
  async evictOldestRead(run: Run): Promise<boolean> {
    if (run.takeovers.size > 0) return false
    const front = await this.deps.host.activeTab().catch(() => undefined)
    const candidates = this.tabsOf(run.id)
      .filter(([id, r]) => r.mode === 'owned' && this.looked.has(id) && !this.worksIn(run.id, id) && id !== front?.tabId && !this.pagesHost().agentPageInfo?.(id)?.kept)
      .sort((a, b) => a[1].claimedAt - b[1].claimedAt)
    const oldest = candidates[0]
    if (!oldest) return false
    await this.releaseTab(run, oldest[0])
    if (this.lastClaim.get(oldest[0]) === oldest[1]) await this.closeNow(oldest[0]) // never a page claimed again while it was being let go
    return true
  }

  private armLeft(run: Run, tabId: TabId, ms: number): void {
    const timer = setTimeout(() => void this.closeLeft(run, tabId), Math.max(0, ms))
    ;(timer as { unref?: () => void }).unref?.()
    this.leftTimers.set(tabId, timer)
  }

  private cancelLeft(tabId: TabId): void {
    const t = this.leftTimers.get(tabId)
    if (t) clearTimeout(t)
    this.leftTimers.delete(tabId)
  }

  /** Whether a left tab may close now: nothing of the run is in flight or waiting for the person, the person is not looking at it, it is not theirs ("Keep as tab"). */
  private async closeLeft(run: Run, tabId: TabId): Promise<void> {
    this.leftTimers.delete(tabId)
    const rec = this.claims.get(tabId)
    if (!rec || rec.mode !== 'owned' || rec.runId !== run.id || run.isTerminal() || this.worksIn(run.id, tabId)) return
    if (this.pagesHost().agentPageInfo?.(tabId)?.kept) return
    const busy = run.inflightPromises.size > 0 || run.takeovers.size > 0 || run.blockers.approvals > 0 || run.blockers.rules > 0 || run.blockers.quarantine > 0
    const front = busy ? undefined : await this.deps.host.activeTab().catch(() => undefined)
    if (busy || front?.tabId === tabId) {
      this.armLeft(run, tabId, 5000) // later: not while something of the run is open, never under the person's eyes
      return
    }
    await this.releaseTab(run, tabId)
    if (this.lastClaim.get(tabId) === rec) await this.closeNow(tabId)
  }

  private async closeNow(tabId: TabId): Promise<void> {
    const idle = this.idleOwned.get(tabId)
    if (idle?.timer) clearTimeout(idle.timer)
    this.idleOwned.delete(tabId)
    const close = this.deps.host.closeTab as (tabId: TabId, opts?: { quiet?: boolean }) => Promise<void>
    await swallow(() => close.call(this.deps.host, tabId, { quiet: true }), (e) => this.deps.onError?.('tabs.close_idle', e))
  }

  /** Resolves when every claim of this worker finished preparing. */
  async whenReady(runId: string, workerId: string): Promise<void> {
    const pending: Promise<boolean>[] = []
    for (const rec of this.claims.values()) if (rec.runId === runId && rec.workerId === workerId) pending.push(rec.ready)
    if (pending.length) await Promise.all(pending)
  }

  tabsOf(runId: string, workerId?: string): Array<[TabId, TabClaimRec]> {
    return [...this.claims.entries()].filter(([, r]) => r.runId === runId && (workerId === undefined || r.workerId === workerId))
  }

  ownedCount(runId: string): number {
    return this.tabsOf(runId).filter(([, r]) => r.mode === 'owned').length
  }

  /**
   * Q-SEC2 (board #7): the tabs that count against a run's tab budget. An external agent's (MCP) runs share ONE budget per pairing: every session of
   * its lease that is live at the same time counts the owned tabs of all of them, so the cap does not multiply with sessions. Other runs: their own.
   */
  ownedForBudget(run: Pick<Run, 'id' | 'principal'>): number {
    const pairingId = run.principal?.kind === 'mcp' ? run.principal.pairingId : undefined
    if (!pairingId) return this.ownedCount(run.id)
    let n = 0
    for (const r of this.claims.values()) if (r.mode === 'owned' && (r.runId === run.id || r.pairingId === pairingId)) n++
    return n
  }

  /** Re-claim the tabs a previous run of this chat left open (follow-up messages keep working on the same pages). */
  adoptIdle(run: Run, workerId = 'root'): TabId[] {
    const adopted: TabId[] = []
    for (const [tabId, idle] of this.idleOwned) {
      if (idle.chatId !== run.chatId) continue
      // 99 §26.4: a kept page is the person's tab now; a follow-up never takes it back
      if (this.pagesHost().agentPageInfo?.(tabId)?.kept) {
        if (idle.timer) clearTimeout(idle.timer)
        this.idleOwned.delete(tabId)
        continue
      }
      try {
        // R101 SEC-L2a (item 8): a page the chat's earlier run (or one of its helpers, also after Stop) left open is adopted as an ordinary tab: its site does NOT become part of this run's scope by being
        // adopted. The new run's own request, plan and approvals decide, exactly as for any other tab (a site the person did not name and the new plan does not list is the scope question).
        this.claim(run, workerId, tabId, 'owned', { noScope: true })
        this.adoptedUnused.add(tabId)
        adopted.push(tabId)
      } catch (error) {
        this.deps.onError?.('tabs.adopt', error)
      }
    }
    return adopted
  }

  // ---- release -------------------------------------------------------------------------------

  /** Host reported the tab closed: forget the claim. */
  handleTabClosed(tabId: TabId): void {
    const rec = this.claims.get(tabId)
    const idle = this.idleOwned.get(tabId)
    if (idle) {
      if (idle.timer) clearTimeout(idle.timer)
      this.idleOwned.delete(tabId)
    }
    this.grouped.delete(tabId)
    this.adoptedUnused.delete(tabId)
    this.looked.delete(tabId)
    this.cancelLeft(tabId)
    if (!rec) return
    this.claims.delete(tabId)
    this.deps.releaseLease?.(tabId)
    const run = this.deps.findRun(rec.runId)
    if (run) {
      this.dropHold(run, tabId) // the hold, and its look at the page every couple of seconds
      run.needsSnapshot.delete(tabId)
      run.syncState()
      this.deps.ledger.emit(run, { type: 'tab.released', tabId, closed: true }) // VENDOR2: the browser closed it (the verification debt on it can no longer be cleared)
    }
  }

  /** Releases every claim of a run: final frame, pill off, lease released; owned tabs are closed later. */
  async releaseRun(run: Run, opts: { final?: boolean; settleMs?: number } = {}): Promise<void> {
    const entries = this.tabsOf(run.id)
    // Audit 99 PRF-3: a run that holds no tab has no release tail (the end of a plain answer is not held up)
    if (entries.length === 0) {
      this.endOfTask(run)
      return
    }
    const work = entries.map(async ([tabId, rec]) => {
      const relOpts = this.releaseOpts(run, tabId, rec) // before the claim and the hold are dropped
      this.claims.delete(tabId)
      this.grouped.delete(tabId)
      this.adoptedUnused.delete(tabId)
      this.looked.delete(tabId)
      try {
        await this.deps.recorder?.unwatchTab(run, tabId, { final: opts.final === true && rec.mode === 'owned' })
      } catch (error) {
        this.deps.onError?.('tabs.final_frame', error)
      }
      if (!this.claims.has(tabId)) this.deps.releaseLease?.(tabId) // claimed again during the wait: the lease is that claim's now
      await this.takeDown(tabId, relOpts, (e) => this.deps.onError?.('tabs.release', e))
      this.deps.ledger.emit(run, { type: 'tab.released', tabId })
      if (rec.mode === 'owned' && this.lastClaim.get(tabId) === rec) this.letGo(run, tabId, false)
    })
    // Never let a slow host call hold up the end of a run (Stop <= 1 s to stopping is synchronous; this is the tail).
    await withTimeout(Promise.all(work), opts.settleMs ?? 4000, undefined)
    this.endOfTask(run)
  }

  /**
   * A tab that leaves the task takes its "your turn" hold with it (and the hold's look at the page): nobody in the task can use the tab any more, and a hold left behind (a helper that
   * was stopped while it waited for the person) would keep the whole task in the person's hands with nothing to hand back.
   */
  private dropHold(run: Run, tabId: TabId): void {
    const lock = run.takeovers.get(tabId)
    if (!lock) return
    if (lock.watch) clearInterval(lock.watch)
    lock.watch = undefined
    run.takeovers.delete(tabId)
    lock.handback.resolve('cancelled')
  }

  /** Release one tab (a worker finished, or the tab was handed back to the user). */
  async releaseTab(run: Run, tabId: TabId): Promise<void> {
    const rec = this.claims.get(tabId)
    if (!rec) return
    const relOpts = this.releaseOpts(run, tabId, rec) // before the claim and the hold are dropped
    this.claims.delete(tabId)
    const held = run.takeovers.has(tabId)
    this.dropHold(run, tabId)
    if (held) run.syncState()
    this.grouped.delete(tabId)
    this.adoptedUnused.delete(tabId)
    this.looked.delete(tabId)
    this.deps.releaseLease?.(tabId)
    await this.deps.recorder?.unwatchTab(run, tabId, { final: rec.mode === 'owned' }).catch(() => undefined)
    await this.takeDown(tabId, relOpts)
    this.deps.ledger.emit(run, { type: 'tab.released', tabId })
    // a worker let it go while the task goes on: the sort waits for the end of the task (releaseRun)
    if (rec.mode === 'owned' && this.lastClaim.get(tabId) === rec) this.letGo(run, tabId, !run.isTerminal())
  }

  /** Takes down what the browser set up for a claim that ended. Each step waits for the browser, so before each one: a tab that is claimed again is left to that claim. */
  private async takeDown(tabId: TabId, relOpts: { workerId: string; changed: boolean; takenOver: boolean }, onReleaseError?: (error: unknown) => void): Promise<void> {
    if (this.claims.has(tabId)) return
    await swallow(() => this.deps.host.setWorkingIndicator(tabId, { mode: 'off' }))
    if (this.claims.has(tabId)) return
    await swallow(() => this.deps.host.releaseAgentTab(tabId, relOpts), onReleaseError)
  }

  // ---- 99 §26.4: the end-of-task sort and the sweep ---------------------------------------------

  private timing(): { policy: PagesPolicy; afterReadMs: number; unreadMs: number; leftMs: number } {
    let cfg: ReturnType<NonNullable<PagesHost['pagesConfig']>> | undefined
    try {
      cfg = this.pagesHost().pagesConfig?.()
    } catch {
      cfg = undefined
    }
    const policy: PagesPolicy = cfg?.policy === 'closeAll' || cfg?.policy === 'keep' ? cfg.policy : 'closeUnopened'
    const t = this.deps.pageTiming ?? {}
    return {
      policy,
      afterReadMs: t.afterReadMs ?? cfg?.afterReadMs ?? PAGE_SWEEP_DEFAULTS.afterReadMs,
      unreadMs: t.unreadMs ?? this.deps.ownedTabCloseMs ?? cfg?.unreadMs ?? PAGE_SWEEP_DEFAULTS.unreadMs,
      leftMs: t.leftMs ?? cfg?.leftMs ?? LEFT_CLOSE_DEFAULT_MS,
    }
  }

  private letGo(run: Run, tabId: TabId, pendingEnd: boolean): void {
    const old = this.idleOwned.get(tabId)
    if (old?.timer) clearTimeout(old.timer)
    this.idleOwned.set(tabId, { chatId: run.chatId, runId: run.id, endedAt: this.deps.now(), timer: null, ...(pendingEnd ? { pendingEnd: true } : {}), ...(run.principal?.kind === 'schedule' ? { scheduled: true } : {}) })
    if (!pendingEnd) this.plan(tabId)
  }

  /** The task ended: its pages are sorted now. If the finished answer is on screen in a visible, focused Acira view, it counts as read at once. */
  private endOfTask(run: Run): void {
    const at = this.deps.now()
    let viewed = false
    try {
      viewed = this.pagesHost().chatViewed?.(run.chatId) === true
    } catch {
      viewed = false
    }
    // FOLLOW: the agent's own leftover pages of this run close now, except the page its last action was in (the one the answer is about); "keep" leaves them all, the person's own pages are never here
    const answerTab = this.runWorking.get(run.id)
    for (const key of [...this.workerTab.keys()]) if (key.startsWith(`${run.id}\0`)) this.workerTab.delete(key)
    this.runWorking.delete(run.id)
    // RULED 25 Dec 2026 (F10): a run the clock started also closes the page of its answer when nobody looked at it (closeLeftovers): nobody was there to see it open, and its answer is in the chat
    if ((answerTab !== undefined || run.principal?.kind === 'schedule') && this.timing().policy !== 'keep') void this.closeLeftovers(run, answerTab)
    let any = false
    for (const [tabId, idle] of this.idleOwned) {
      if (idle.runId !== run.id) continue
      any = true
      if (idle.pendingEnd) {
        delete idle.pendingEnd
        idle.endedAt = at
      }
      if (viewed && idle.readAt === undefined) idle.readAt = at
      this.plan(tabId)
    }
    if (any && !viewed) this.pagesHost().watchChatRead?.(run.chatId)
  }

  private async closeLeftovers(run: Run, answerTab: TabId | undefined): Promise<void> {
    const front = await this.deps.host.activeTab().catch(() => undefined)
    for (const [tabId, idle] of [...this.idleOwned]) {
      if (idle.runId !== run.id || tabId === front?.tabId) continue // the page in front stays until the person looks away (the old sort handles it)
      const info = this.pagesHost().agentPageInfo?.(tabId)
      if (tabId === answerTab || answerTab === undefined) {
        // RULED 25 Dec 2026 (F10): only a scheduled run's, and only when the browser says for certain that the person never looked at it, did not keep it and does not have it on screen in any window
        if (!idle.scheduled || !info || info.seen || info.kept) continue
        const shown = await this.deps.host.getTab(tabId).then((t) => t?.visible !== false, () => true)
        if (shown || this.pagesHost().agentPageInfo?.(tabId)?.seen !== false) continue
      }
      if (info?.kept) continue
      if (this.idleOwned.get(tabId) !== idle || this.claims.has(tabId)) continue // claimed (or let go anew) while this sweep waited for the browser
      await this.closeNow(tabId)
    }
  }

  /**
   * 14.12 clarity (the team, 23 Dec: an hourly schedule must not leave 24 pages a day): a schedule's run starts in the schedule's own chat, and the page an EARLIER scheduled run of that
   * chat left (its answer's page) closes now, so the schedule keeps one page, the latest. Never a page the person kept (Keep as tab), never the one in front, never a page a person's own run
   * of that chat left, never a page claimed again; the person's own tabs are never in this list (only pages the agent opened). Returns how many closed.
   */
  async closeEarlierScheduledPages(chatId: string, exceptRunId?: string): Promise<number> {
    const front = await this.deps.host.activeTab().catch(() => undefined)
    let n = 0
    for (const [tabId, idle] of [...this.idleOwned]) {
      if (idle.chatId !== chatId || !idle.scheduled || idle.runId === exceptRunId || idle.pendingEnd || tabId === front?.tabId) continue
      if (this.pagesHost().agentPageInfo?.(tabId)?.kept) continue
      if (this.claims.has(tabId) || this.idleOwned.get(tabId) !== idle) continue // claimed (or let go anew) while this waited for the browser
      await this.closeNow(tabId)
      n++
    }
    return n
  }

  /** The person read the finished answer of this chat (host: a visible, focused Acira view showed it). */
  noteChatRead(chatId: string): void {
    const at = this.deps.now()
    for (const [tabId, idle] of this.idleOwned) {
      if (idle.chatId !== chatId || idle.pendingEnd || idle.readAt !== undefined) continue
      idle.readAt = at
      this.plan(tabId)
    }
  }

  private plan(tabId: TabId): void {
    const idle = this.idleOwned.get(tabId)
    if (!idle || idle.pendingEnd) return
    if (idle.timer) clearTimeout(idle.timer)
    idle.timer = null
    const info = this.pagesHost().agentPageInfo?.(tabId)
    if (info?.kept) {
      this.idleOwned.delete(tabId) // the person's tab now
      return
    }
    const t = this.timing()
    if (t.policy === 'keep') return // stays until the person closes it (a follow-up in the chat may still adopt it)
    if (t.policy === 'closeUnopened' && info?.seen) return // looked at: stays in the folded group, never closed automatically
    const due = idle.readAt !== undefined ? Math.min(idle.readAt + t.afterReadMs, idle.endedAt + t.unreadMs) : idle.endedAt + t.unreadMs
    const timer = setTimeout(() => this.sweep(tabId), Math.max(0, due - this.deps.now()))
    ;(timer as { unref?: () => void }).unref?.()
    idle.timer = timer
  }

  private sweep(tabId: TabId): void {
    const idle = this.idleOwned.get(tabId)
    if (!idle) return
    idle.timer = null
    // looked again at the last moment: re-sorted with what is true now
    const info = this.pagesHost().agentPageInfo?.(tabId)
    const t = this.timing()
    if (info?.kept || t.policy === 'keep' || (t.policy === 'closeUnopened' && info?.seen)) {
      if (info?.kept) this.idleOwned.delete(tabId)
      return
    }
    this.idleOwned.delete(tabId)
    // (c) R101 UI-12 (S20): every close the agent makes of a page it opened is quiet (no "Tab closed · Undo" notice, not in Reopen; still reopenable from the chat), looked at or not: three closed pages
    // were three notices over the page. The browser host applies the same rule on its own; only a page the person made theirs (kept) is never swept, and "Close Acira's pages" is an ordinary close.
    const close = this.deps.host.closeTab as (tabId: TabId, opts?: { quiet?: boolean }) => Promise<void>
    void swallow(() => close.call(this.deps.host, tabId, { quiet: true }), (e) => this.deps.onError?.('tabs.close_idle', e))
  }

  idleTabs(): TabId[] {
    return [...this.idleOwned.keys()]
  }

  dispose(): void {
    for (const idle of this.idleOwned.values()) if (idle.timer) clearTimeout(idle.timer)
    for (const t of this.leftTimers.values()) clearTimeout(t)
    this.leftTimers.clear()
    this.looked.clear()
    this.idleOwned.clear()
    this.claims.clear()
    try {
      this.offChatRead?.()
    } catch {
      // the host is going away
    }
  }
}
