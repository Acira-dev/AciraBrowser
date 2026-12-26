// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B, gap 4.1 (council 111, top-10 #6): "the model provider is not a destination" is false. Every page the agent reads is put into a request
// to the model's company; for a bank, a client's statement, a patient record or an HR portal that IS data leaving. A rule the ENGINE enforces
// before any page content is put into a model request: the site rule "Content stays on this computer".
//
//   * Defaults (the team decision, 22 Nov): a site the engine already classes as sensitive (banking, finance, payments, crypto, health, government,
//     account security: the classification the recordings use, policy/sensitive-sites.ts isSensitiveHostForRecording; no second list) stays on this
//     computer. A cloud model reads it only after ONE per-site OK from the person ("Let <model> read pages from <site>?": Allow for this site /
//     Use a local model / Not now), remembered per site. With a local model there is no question at all.
//   * Any other site is unchanged (no question, no cost), unless the person marked it "Content stays on this computer" themselves.
//
// THE ONE PLACE: every page-derived result the model can read leaves the dispatcher (runtime/dispatcher.ts, stage j) through `apply` below: the agent's
// own loop, its parallel workers, the first-page prefetch, a hosted coding agent and an outside agent over MCP all call tools through the dispatcher,
// and nothing else hands page text, a screenshot, a tab title or a history entry to a model. (The safety check's investigators get their page
// slices through the quarantine gate: `contentBlocked` below keeps them off such a page, see quarantine/gate.ts noRequest.) The test
// test/runtime/content-gate.test.ts drives the real agent loop against a scripted cloud model and fails if a marker from such a page reaches a request.

import { getDomain } from 'tldts'
import type { ActionFacts, Store, ToolResult } from '../contracts'
import { isSensitiveHostForRecording } from '../policy/sensitive-sites'
import { originOf, sanitizeValue } from './util'
import type { HeldStore } from './content-held'

export type SiteContentChoice = 'allow_cloud' | 'local_only'
export interface ContentSiteRow {
  id: string
  decision: SiteContentChoice
  at: number
}

/** Who reads this task's pages: a model on this computer, a model in the cloud, or an outside / hosted agent (its own cloud). */
export interface ContentReader {
  local: boolean
  /** "kind/model" as the ledger names a model, or the hosted agent's name; the panel turns it into words. */
  name: string
  kind: 'model' | 'agent'
}

/** The registrable site of an address ("bank.example.co.uk" -> "example.co.uk"), private suffixes honoured; '' when it is not a web page. */
export function siteKeyOf(urlOrOrigin: string | undefined): string {
  if (!urlOrOrigin) return ''
  try {
    const u = new URL(urlOrOrigin)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    const host = u.hostname.toLowerCase().replace(/\.+$/, '')
    return getDomain(host, { allowPrivateDomains: true }) ?? host
  } catch {
    return ''
  }
}

function hostOf(urlOrOrigin: string): string {
  try {
    return new URL(urlOrOrigin).hostname.toLowerCase().replace(/\.+$/, '')
  } catch {
    return ''
  }
}

/** The person's remembered answer for each site (store table `content_sites`). Never throws. */
/** ENTERPRISE control 2: sites an organisation says always stay on this computer (managed policy `content.stayLocalSites`). Set once per process by the composition; a person cannot lift one. */
let managedStayLocal: ((site: string) => boolean) | undefined
export function setManagedStayLocal(fn: ((site: string) => boolean) | undefined): () => void {
  const before = managedStayLocal
  managedStayLocal = fn
  return () => { if (managedStayLocal === fn) managedStayLocal = before }
}

export class ContentSites {
  constructor(
    private readonly store: Store,
    private readonly now: () => number,
    private readonly onError?: (where: string, error: unknown) => void,
  ) {}

  private repo() {
    return this.store.repo<ContentSiteRow>('content_sites')
  }

  get(site: string): ContentSiteRow | undefined {
    try {
      if (site && managedStayLocal?.(site)) return { id: site, decision: 'local_only', at: 0 }
      return site ? this.repo().get(site) : undefined
    } catch (error) {
      this.onError?.('content.sites.get', error)
      return undefined
    }
  }

  set(site: string, decision: SiteContentChoice): boolean {
    if (!site || managedStayLocal?.(site)) return false
    try {
      this.repo().put({ id: site, decision, at: this.now() })
      return true
    } catch (error) {
      this.onError?.('content.sites.set', error)
      return false
    }
  }

  remove(site: string): void {
    if (managedStayLocal?.(site)) return
    try {
      this.repo().delete(site)
    } catch (error) {
      this.onError?.('content.sites.remove', error)
    }
  }

  list(): ContentSiteRow[] {
    try {
      return this.repo().list()
    } catch (error) {
      this.onError?.('content.sites.list', error)
      return []
    }
  }
}

/** allow = this site from now on (remembered); once = this task only (the phone); local = a model on this computer reads it; not_now = it is not read. */
export type ContentAnswer = 'allow' | 'once' | 'local' | 'not_now'

/** What the model is told in place of a page it may not read (English: model-facing, never shown as the person's words). */
export const WITHHELD_FOR_MODEL = (site: string, local: boolean): string =>
  `The content of ${site} is not shown to you: the user keeps pages of this site on their computer${local ? '' : ' and you are not a model that runs there'}. The step itself ran as asked; do not guess what the page says and do not try another way to read it. Tell the user plainly that pages of this site are only read by a local model, or that they can allow this site in the question Acira shows.`

/** The words of a refusal that replaces an error from such a page (an error can name a control or a field of the page). */
export const WITHHELD_ERROR_FOR_MODEL = (code: string): string => `That step did not work (${code}). Details of this page are not shown to you.`

/** Tools whose result lists the person's own pages or history: only the entries of such sites are blanked, the rest stays. */
function isListing(f: ActionFacts): boolean {
  return f.kind === 'tabs' || f.kind === 'tab_open' || f.tool === 'history_search' || f.tool === 'bookmarks_search'
}

export interface ApplyInput {
  run: object
  facts: ActionFacts
  result: ToolResult
  reader: ContentReader | undefined
  /** The call's own signal: a call that is cancelled (a prefetch that ran out of time, Stop) stops waiting; the question itself stays open for the task. */
  signal: AbortSignal
  /** The address the tab shows now (a redirect or a link may have moved it): the page the result describes. */
  tabUrlNow?: () => Promise<string | undefined>
  /** Asks the person ONCE for this site (the dispatcher shows the question); resolves when they answered. */
  ask(site: string, reader: ContentReader): Promise<ContentAnswer>
  /** A quiet line in the thread: this site's pages stayed on this computer. */
  withheld?(site: string, reader: ContentReader, why: 'local_only' | 'not_now'): void
  /**
   * Agent review round 2 (OPEN-1, ruled 19 Dec 2026 by the team): the sites whose document in THIS result is proven to be what any anonymous visitor gets (the core's label facts: no credential of any kind, or a
   * cookie-less twin that shows the same page). It holds none of the person's data, so the DEFAULT question of a sensitive category ("Let <model> read pages from <site>?") is not asked for it. The person's own
   * "stays on this computer" mark, an organisation's list and a "Not now" of this task still apply. A signed-in portal is never in it.
   */
  publicSites?: ReadonlySet<string>
}

/** R101 SEC-L1: what the model is told in place of a derived result (a helper's answer) it may not read (English: model-facing). */
export const WITHHELD_DERIVED_FOR_MODEL = (site: string, local: boolean): string =>
  `This result is not shown to you: it was written from pages of ${site || 'a site'}, which the user keeps on their computer${local ? '' : ' and you are not a model that runs there'}. Do not guess what it says and do not try another way to read it. Tell the user plainly that pages of this site are only read by a local model, or that they can allow this site in the question Acira shows.`

/** The verdict for a derived result: it reaches the reader, or it is withheld from it (and why). */
export type DeriveVerdict = { pass: true } | { pass: false; site: string; why: 'local_only' | 'not_now'; /** The task goes on with a model on this computer (no question was asked). */ switched: boolean }

export interface DeriveInput {
  run: object
  /** The sites whose content the result was written from (ContentGate.labelsOf). */
  sites: Iterable<string>
  reader: ContentReader | undefined
  signal: AbortSignal
  ask: ApplyInput['ask']
  /** A model on this computer is connected and the task can go on with it: preferred to a question. Resolves true when the task was switched. */
  preferLocal?: () => Promise<boolean>
  withheld?: ApplyInput['withheld']
}

interface RunContent {
  /** "Not now": the rest of this task does not read this site through a cloud model. */
  notNow: Set<string>
  /** Allowed by an answer in this task (also kept here when the store failed): site -> the gate's clock when it was allowed (a later revoke of the site ends it). */
  allowed: Map<string, number>
  pending: Map<string, Promise<ContentAnswer>>
  /** Sites a "withheld" line was already written for. */
  told: Set<string>
  /** R101 W-GAPS-B2: sites that stay local whose content a reader ON this computer was handed in this task: the task HOLDS such content (it sits in its history and in what the workers write). */
  held: Set<string>
  /** The gate could not tell what a local reader was handed: the task counts as holding such content (fail closed). */
  heldUnknown: boolean
  /** R101 SEC-L1: per worker ('root' = the lead), the sites that stay local whose content its reader was handed: what it writes afterwards (a result, a note, a memory) is derived from them. */
  byWorker: Map<string, Set<string>>
}

export class ContentGate {
  private readonly runs = new WeakMap<object, RunContent>()

  constructor(
    private readonly sites: ContentSites,
    private readonly onError?: (where: string, error: unknown) => void,
    /** R101 SEC-L1: what a chat holds is stored with the chat (content-held.ts), so a restart, a continued task or a schedule that continues the chat knows it. */
    private readonly persist?: { held: HeldStore; chatOf(run: object): string | undefined },
  ) {}

  private of(run: object): RunContent {
    let r = this.runs.get(run)
    if (!r) {
      r = { notNow: new Set(), allowed: new Map(), pending: new Map(), told: new Set(), held: new Set(), heldUnknown: false, byWorker: new Map() }
      this.runs.set(run, r)
      // a run of a chat that already holds such content (an earlier run, before a restart) starts with it
      const row = this.heldRow(run)
      if (row) {
        for (const s of row.sites) {
          r.held.add(s)
          this.labelOf(r, 'root').add(s)
        }
        if (row.unknown) r.heldUnknown = true
      }
    }
    return r
  }

  private chatKey(run: object): string {
    try {
      return this.persist?.chatOf(run) ?? ''
    } catch {
      return ''
    }
  }

  private heldRow(run: object): ReturnType<HeldStore['get']> {
    const chat = this.chatKey(run)
    return chat && this.persist ? this.persist.held.get(chat) : undefined
  }

  /** Writes the chat's held sites (it only grows while the chat lives; an OK lifts the rule at use, not the record). */
  private save(run: object): void {
    const chat = this.chatKey(run)
    if (!chat || !this.persist) return
    const r = this.of(run)
    this.persist.held.put(chat, r.held, r.heldUnknown)
  }

  /** A chat deleted, or forked (the fork starts with the same history). */
  forgetChat(chatId: string): void {
    this.persist?.held.remove(chatId)
  }

  copyChat(fromChatId: string, toChatId: string): void {
    this.persist?.held.copy(fromChatId, toChatId)
  }

  /** The gate's own clock: orders the task's answers against the person's revokes (the Rules sheet). */
  private clock = 0
  private readonly revokedAt = new Map<string, number>()

  /**
   * The person removed this site's answer ("a cloud model may read pages from <site>" / "stays on this computer") in the Rules sheet or Settings: the row is deleted AND every
   * running task stops counting an OK it was given for the site (the next page of it asks again). Pages a cloud model already read cannot be recalled. Never throws.
   */
  revoke(site: string): void {
    if (!site) return
    this.sites.remove(site)
    this.revokedAt.set(site, ++this.clock)
  }

  private allowedNow(run: object, site: string): boolean {
    const at = this.of(run).allowed.get(site)
    return at !== undefined && at > (this.revokedAt.get(site) ?? 0)
  }

  /**
   * R101 W-GAPS-B2: does this task hold pages of a site that must stay on this computer (a local reader was handed them, and no OK for a cloud model exists for that
   * site)? Then the model chain, the helpers and the hosted agents may not hand the task to a model that is not on this computer. Evaluated NOW: an OK the person
   * gives later (or a site they unmark) lifts it. Never throws.
   */
  holdsLocalOnly(run: object): boolean {
    try {
      const r = this.of(run)
      if (r.heldUnknown) return true
      for (const s of r.held) if (this.stays(s, run) !== 'no') return true
      return false
    } catch {
      return true
    }
  }

  /** The sites the task holds content of that must stay on this computer (for the notice and the tests). */
  heldSites(run: object): string[] {
    const r = this.of(run)
    return [...r.held].filter((s) => this.stays(s, run) !== 'no')
  }

  /**
   * R101 W-GAPS-B2: a reader on this computer is handed this result. Nothing is withheld from it; when the result describes a site that must stay on this
   * computer the task is marked as HOLDING such content (holdsLocalOnly). A gate that fails marks the task too: it never lets a later fallback go to the cloud.
   */
  async noteLocalRead(i: { run: object; facts: ActionFacts; result: ToolResult; workerId?: string; tabUrlNow?: () => Promise<string | undefined>; publicSites?: ReadonlySet<string> }): Promise<void> {
    try {
      const f = i.facts
      const found = new Set<string>()
      if (isListing(f) && i.result.ok) this.listedSites(i.result.data, found)
      if (!!f.tabId || f.untrusted === true || f.kind === 'tab_open') for (const s of await this.sitesOf(f, i.tabUrlNow)) found.add(s)
      const r = this.of(i.run)
      let grew = false
      for (const s of found) {
        if (this.stays(s, i.run) === 'no') continue
        if (this.publicPass(i.run, s, i.publicSites)) continue // OPEN-1: an anonymous visitor's document holds nothing of the person's: the chat does not hold that site's content
        if (!r.held.has(s)) grew = true
        r.held.add(s)
        this.labelOf(r, i.workerId ?? 'root').add(s)
      }
      if (grew) this.save(i.run)
    } catch (error) {
      const r = this.of(i.run)
      const was = r.heldUnknown
      r.heldUnknown = true
      if (!was) this.save(i.run)
      this.onError?.('content.noteLocalRead', error)
    }
  }

  private labelOf(r: RunContent, workerId: string): Set<string> {
    let s = r.byWorker.get(workerId)
    if (!s) r.byWorker.set(workerId, (s = new Set()))
    return s
  }

  /**
   * R101 SEC-L1 (hole 1): the sites whose content this worker (or the lead) was handed and that still need an OK for a model that is not on this computer. Whatever the
   * worker writes afterwards (its result, a note, a memory) is content of these sites. When the gate could not tell what was handed (heldUnknown) the label is '(unknown)'.
   */
  labelsOf(run: object, workerId: string): string[] {
    try {
      const r = this.of(run)
      const out = [...(r.byWorker.get(workerId) ?? [])].filter((s) => this.stays(s, run) !== 'no')
      return r.heldUnknown ? [...out, '(unknown)'] : out
    } catch {
      return ['(unknown)']
    }
  }

  /** A result, note or memory written from these sites was handed to this worker's reader: it holds the content now, so its own later writings carry the labels. */
  giveTo(run: object, workerId: string, sites: Iterable<string>): void {
    const r = this.of(run)
    for (const s of sites) if (s && s !== '(unknown)') this.labelOf(r, workerId).add(s)
  }

  /** May derived content with these labels reach this reader WITHOUT any question (a reader on this computer, or every site has an OK)? Used where no question can be asked (a prompt being built). */
  mayReach(run: object, labels: ReadonlyArray<string>, reader: ContentReader): boolean {
    if (reader.local) return true
    return labels.every((s) => s !== '(unknown)' && this.stays(s, run) === 'no')
  }

  /** The registrable sites a call's result describes: the addresses the facts name and the address the tab shows now (a redirect or a link may have moved it). */
  private async sitesOf(f: ActionFacts, tabUrlNow?: () => Promise<string | undefined>): Promise<Set<string>> {
    const sites = new Set<string>()
    for (const u of [f.origin, f.url, f.destinationUrl]) {
      const s = siteKeyOf(u)
      if (s) sites.add(s)
    }
    if (tabUrlNow && f.tabId) {
      try {
        const now = siteKeyOf(await tabUrlNow())
        if (now) sites.add(now)
      } catch {
        /* the pages the facts name are still checked */
      }
    }
    return sites
  }

  /** The sites of the entries of a listing of the person's own pages (tabs, history, bookmarks). */
  private listedSites(data: unknown, into: Set<string>, depth = 0): void {
    if (depth > 5 || data === null || typeof data !== 'object') return
    if (Array.isArray(data)) {
      for (const x of data) this.listedSites(x, into, depth + 1)
      return
    }
    const o = data as Record<string, unknown>
    const url = typeof o.url === 'string' ? o.url : typeof o.href === 'string' ? o.href : undefined
    const site = siteKeyOf(url)
    if (site) into.add(site)
    for (const v of Object.values(o)) this.listedSites(v, into, depth + 1)
  }

  /**
   * Does a model that is not on this computer need the person's OK before it reads pages of this site? `local_only` is the person's own mark
   * (never sent to a cloud model), the engine's sensitive list is the default, an earlier "Allow for this site" lifts it.
   */
  stays(site: string, run?: object): 'no' | 'ask' | 'never' {
    if (!site) return 'no'
    const row = this.sites.get(site)
    if (row?.decision === 'local_only') return 'never'
    if (row?.decision === 'allow_cloud') return 'no'
    if (run && this.allowedNow(run, site)) return 'no'
    return isSensitiveHostForRecording(site) ? 'ask' : 'no'
  }

  /** OPEN-1: this site's document in the result is proven anonymous, only the DEFAULT question would apply ('ask', not the person's or an organisation's 'never'), and the person did not say "Not now" in this task. */
  private publicPass(run: object, site: string, publicSites: ReadonlySet<string> | undefined): boolean {
    if (!publicSites || !site || !publicSites.has(site)) return false
    try {
      if (this.of(run).notNow.has(site)) return false
      return this.stays(site, run) === 'ask'
    } catch {
      return false
    }
  }

  /** The safety check's investigators (their own provider, no question): true when they must not be handed this page's content. */
  contentBlocked(facts: ActionFacts, investigatorsLocal: boolean): boolean {
    if (investigatorsLocal) return false
    const sites = [facts.origin, facts.url, facts.destinationUrl, facts.target?.frameUrl].map(siteKeyOf).filter(Boolean)
    return sites.some((s) => this.stays(s) !== 'no')
  }

  /** A site's rule for display in the task card / Rules: where its pages go for this reader. */
  describe(site: string, reader: ContentReader): 'local' | 'asks' | 'cloud_allowed' | 'never' {
    if (reader.local) return 'local'
    const s = this.stays(site)
    return s === 'ask' ? 'asks' : s === 'never' ? 'never' : 'cloud_allowed'
  }

  /** The person's answer to the question. */
  record(run: object, site: string, answer: ContentAnswer): void {
    const r = this.of(run)
    if (answer === 'allow' || answer === 'once') {
      r.notNow.delete(site)
      r.allowed.set(site, ++this.clock)
      if (answer === 'allow') this.sites.set(site, 'allow_cloud')
    } else if (answer === 'local') {
      r.allowed.delete(site)
      this.sites.set(site, 'local_only')
    } else {
      r.notNow.add(site)
    }
  }

  private async decide(run: object, site: string, reader: ContentReader, ask: ApplyInput['ask'], signal: AbortSignal, preferLocal?: () => Promise<boolean>): Promise<'pass' | 'local_only' | 'not_now' | 'switched'> {
    const r = this.of(run)
    if (r.notNow.has(site)) return 'not_now'
    const s = this.stays(site, run)
    if (s === 'no') return 'pass'
    // a derived result: a model on this computer that can take the task over is preferred to a question (the lead goes on with it; nothing is sent anywhere)
    if (preferLocal) {
      let switched = false
      try {
        switched = await preferLocal()
      } catch (error) {
        this.onError?.('content.preferLocal', error)
      }
      if (switched) return 'switched'
    }
    if (s === 'never') return 'local_only'
    // 'ask': one question per site per task, shared by every worker and by the prefetch that may have raised it first
    let q = r.pending.get(site)
    if (!q) {
      q = ask(site, reader).then((a) => {
        this.record(run, site, a)
        return a
      }).finally(() => r.pending.delete(site))
      r.pending.set(site, q)
    }
    // this call waits for the answer, but a call that is cancelled stops waiting (the question stays open; the next call finds the answer)
    const answer = await new Promise<ContentAnswer | undefined>((resolve) => {
      if (signal.aborted) return resolve(undefined)
      signal.addEventListener('abort', () => resolve(undefined), { once: true })
      void q!.then(resolve, () => resolve('not_now'))
    })
    if (answer === undefined) return 'not_now'
    if (answer === 'allow' || answer === 'once') return 'pass'
    return answer === 'local' ? 'local_only' : 'not_now'
  }

  /**
   * THE gate. The result a tool is about to hand to the model, for a reader that is not on this computer: when it carries content of a site that
   * stays local, the site's content is replaced by one fixed sentence (the step's own outcome is kept). Listings (tabs, history, bookmarks) lose only
   * the entries of such sites. A reader on this computer passes everything untouched.
   */
  async apply(i: ApplyInput): Promise<ToolResult> {
    const reader = i.reader
    if (!reader || reader.local) return i.result
    const f = i.facts
    let result = i.result
    // already replaced by an earlier pass over this very result (the gate runs before and after the attachments a call may add)
    if (result.ok && isRecord(result.data) && result.data.withheld === true) return result
    // a listing of the person's own pages: blank the entries about sites that stay local, no question (it asks when such a page is READ)
    if (isListing(f) && result.ok) result = { ...result, data: this.redactListing(i.run, result.data) }
    const pageDerived = !!f.tabId || f.untrusted === true || f.kind === 'tab_open'
    if (!pageDerived) return result
    const sites = await this.sitesOf(f, i.tabUrlNow)
    for (const site of sites) {
      const verdict = this.publicPass(i.run, site, i.publicSites) ? 'pass' : await this.decide(i.run, site, reader, i.ask, i.signal)
      if (verdict === 'pass') continue
      const r = this.of(i.run)
      if (!r.told.has(site) && !i.signal.aborted) {
        r.told.add(site)
        i.withheld?.(site, reader, verdict === 'not_now' ? 'not_now' : 'local_only')
      }
      return withheld(result, site, reader.local)
    }
    return result
  }

  /**
   * R101 SEC-L1 (hole 1): THE gate for a result that was WRITTEN from pages (a helper's answer, a note, a memory, the input of a combined answer). It is content of every site its
   * writer read, so it passes exactly like a page of that site would. For a reader on this computer it always passes. For a reader that is not: a site with an OK passes; else
   * the task goes on with a model on this computer when one is connected (no question), else the person is asked the one per-site question that already exists, else it is withheld.
   */
  async applyDerived(i: DeriveInput): Promise<DeriveVerdict> {
    const reader = i.reader
    if (!reader || reader.local) return { pass: true }
    const all = [...new Set(i.sites)]
    for (const site of all) {
      if (site === '(unknown)') continue
      const verdict = await this.decide(i.run, site, reader, i.ask, i.signal, i.preferLocal)
      if (verdict === 'pass') continue
      const r = this.of(i.run)
      if (!r.told.has(site) && !i.signal.aborted) {
        r.told.add(site)
        i.withheld?.(site, reader, verdict === 'not_now' ? 'not_now' : 'local_only')
      }
      return { pass: false, site, why: verdict === 'not_now' ? 'not_now' : 'local_only', switched: verdict === 'switched' }
    }
    // the gate could not tell which sites the writer read: withheld (fail closed); no question can be asked about an unknown site
    if (all.includes('(unknown)')) {
      let switched = false
      try {
        switched = (await i.preferLocal?.()) === true
      } catch (error) {
        this.onError?.('content.preferLocal', error)
      }
      return { pass: false, site: '', why: 'local_only', switched }
    }
    return { pass: true }
  }

  /** Blank the title / text of listed pages whose site stays local; their address is cut to the site. */
  redactListing(run: object, data: unknown, depth = 0): unknown {
    if (depth > 5 || data === null || typeof data !== 'object') return data
    if (Array.isArray(data)) return data.map((x) => this.redactListing(run, x, depth + 1))
    const o = data as Record<string, unknown>
    const url = typeof o.url === 'string' ? o.url : typeof o.href === 'string' ? o.href : undefined
    const site = siteKeyOf(url)
    if (site && this.stays(site, run) !== 'no') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(o)) {
        if (k === 'url' || k === 'href') out[k] = originOf(String(v)) ?? ''
        else if (typeof v === 'string' && /^(title|text|snippet|description|name|label)$/i.test(k)) out[k] = '(kept on this computer)'
        else out[k] = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null ? v : this.redactListing(run, v, depth + 1)
      }
      return out
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(o)) out[k] = this.redactListing(run, v, depth + 1)
    return out
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The result with the page content replaced. The step's own outcome (delivery, ok) is kept: a click that ran, ran. */
function withheld(result: ToolResult, site: string, local: boolean): ToolResult {
  const s = sanitizeValue(site, 80)
  if (!result.ok) return { ...result, message: WITHHELD_ERROR_FOR_MODEL(result.code) }
  return { ...result, data: { text: WITHHELD_FOR_MODEL(s, local), withheld: true, site: s } }
}
