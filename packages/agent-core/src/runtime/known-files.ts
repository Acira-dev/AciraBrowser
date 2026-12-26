// SPDX-License-Identifier: AGPL-3.0-only
// KNOWN1 (RULED 14 Dec 2026, the team; reviewer ruling R-C; real run: a sole-source helper pressed Enter in the shop's own search box and 12 body-less GET requests of type script to the shop's asset host were held and
// asked about as "Open a link that carries data?"): the record of the files a tab's page had ALREADY requested before the agent's first typed input of the task, and the pure rule that may release a held request for one
// of them without a question. A request whose address is BYTE-IDENTICAL to one the page itself fired before the agent typed anything cannot carry what the agent typed or read after it. Nothing here is a list of sites,
// vendors or families; a record that is missing, full (oldest out), cut off or failing reads as "not seen": the set is decided as before.
import { createHash } from 'node:crypto'
import type { TrialHeldRequest } from '../contracts'

/** The kinds of request that fetch a file the page shows or runs. Never xhr / fetch / ping / beacon / websocket / other / a document. */
export const KNOWN_FILE_TYPES: ReadonlySet<string> = new Set(['script', 'stylesheet', 'image', 'font', 'media'])
/** The first typed input of the task: a type, a fill or a key action by ANY worker (the cut-off after which nothing more is recorded as "seen before"). */
export const INPUT_KINDS: ReadonlySet<string> = new Set(['type', 'fill', 'press'])
/** At most this many held requests of one step are released as known files (the rest of the set is decided as before). */
export const KNOWN_RELEASE_CAP = 40
const CAP_PER_TAB = 2000
const MAX_TABS = 64
const MAX_RUNS = 32

const hashOf = (url: string): string => createHash('sha256').update(url).digest('hex').slice(0, 32)

/**
 * Per run, per tab: a bounded set of address hashes with the time each was first seen, until the first typed input of the task.
 * K-1: only requests that actually went out are recorded (the egress classifier passed them, no trial holding the tab); an address the guard held, blocked, cancelled or the person refused is DEAD for the run (never known,
 * never recorded again). A run / tab that was dropped or evicted is CLOSED: nothing is recorded again (a new list would start after the cut-off was missed: it reads as "not seen", never as a fresh start).
 */
export class KnownFileLog {
  private readonly runs = new Map<string, { cut?: number; tabs: Map<string, Map<string, number>>; dead: Map<string, Set<string>> }>()
  private readonly closedRuns = new Set<string>()
  private readonly closedTabs = new Set<string>()
  private readonly open = new Map<string, number>()

  private runOf(runId: string): { cut?: number; tabs: Map<string, Map<string, number>>; dead: Map<string, Set<string>> } | undefined {
    if (this.closedRuns.has(runId)) return undefined
    let r = this.runs.get(runId)
    if (!r) {
      if (this.runs.size >= MAX_RUNS) {
        const old = this.runs.keys().next().value as string
        this.runs.delete(old)
        this.close(old) // an evicted run is past its cut-off for good
      }
      this.runs.set(runId, (r = { tabs: new Map(), dead: new Map() }))
    }
    return r
  }

  private close(runId: string): void {
    this.closedRuns.add(runId)
    if (this.closedRuns.size > 4096) this.closedRuns.delete(this.closedRuns.keys().next().value as string)
  }

  /** A trial is armed on this tab: its page requests may be held by it, so none is recorded as "went out" meanwhile. Counted (nested / parallel). */
  trialOpen(runId: string, tabId: string): void {
    const k = runId + '\u0000' + tabId
    this.open.set(k, (this.open.get(k) ?? 0) + 1)
  }

  trialClose(runId: string, tabId: string): void {
    const k = runId + '\u0000' + tabId
    const n = (this.open.get(k) ?? 0) - 1
    if (n > 0) this.open.set(k, n)
    else this.open.delete(k)
  }

  trialIsOpen(runId: string, tabId: string): boolean {
    return (this.open.get(runId + '\u0000' + tabId) ?? 0) > 0
  }

  /** The page of a tab requested this address and the guard let it go out (a body-less GET of a file type; the caller filtered). Ignored once the task has typed anything, while a trial holds the tab, and for a dead address. */
  note(runId: string, tabId: string, url: string, at: number): void {
    if (!runId || !tabId || !url) return
    if (this.trialIsOpen(runId, tabId) || this.closedTabs.has(runId + '\u0000' + tabId)) return
    const r = this.runOf(runId)
    if (!r || r.cut !== undefined) return
    const h = hashOf(url)
    if (r.dead.get(tabId)?.has(h)) return
    let t = r.tabs.get(tabId)
    if (!t) {
      if (r.tabs.size >= MAX_TABS) {
        const oldTab = r.tabs.keys().next().value as string
        r.tabs.delete(oldTab)
        this.closedTabs.add(runId + '\u0000' + oldTab) // an evicted tab is past its cut-off: no fresh list
        if (this.closedTabs.size > 4096) this.closedTabs.delete(this.closedTabs.keys().next().value as string)
      }
      r.tabs.set(tabId, (t = new Map()))
    }
    if (t.has(h)) return
    if (t.size >= CAP_PER_TAB) t.delete(t.keys().next().value as string) // the oldest out: what is no longer here is "unknown" = the question
    t.set(h, at)
  }

  /** This address was held, blocked, cancelled or refused on this tab: it is not "known" now and never becomes so in this run. */
  tombstone(runId: string, tabId: string, url: string): void {
    if (!runId || !tabId || !url) return
    const r = this.runOf(runId)
    if (!r) return
    const h = hashOf(url)
    r.tabs.get(tabId)?.delete(h)
    let d = r.dead.get(tabId)
    if (!d) r.dead.set(tabId, (d = new Set()))
    if (d.size >= CAP_PER_TAB) {
      // the dead list is full: this tab's list cannot be trusted any more (nothing more is recorded or released for it)
      r.tabs.delete(tabId)
      this.closedTabs.add(runId + '\u0000' + tabId)
      return
    }
    d.add(h)
  }

  /** The first type / fill / key action of the task, by any worker: from now on nothing is added. Idempotent. */
  cutOff(runId: string, at: number): void {
    const r = this.runOf(runId)
    if (r && r.cut === undefined) r.cut = at
  }

  /** Was this exact address requested (and let out) by this tab's page before the task's first typed input? */
  seen(runId: string, tabId: string, url: string): boolean {
    const r = this.runs.get(runId)
    if (!r || this.closedRuns.has(runId) || this.closedTabs.has(runId + '\u0000' + tabId)) return false
    const h = hashOf(url)
    if (r.dead.get(tabId)?.has(h)) return false
    const at = r.tabs.get(tabId)?.get(h)
    return at !== undefined && (r.cut === undefined || at <= r.cut)
  }

  /** The task ended or was stopped: its list is emptied and the run is closed for good (a late request cannot start a new list). */
  drop(runId: string): void {
    this.runs.delete(runId)
    this.close(runId)
    for (const k of [...this.open.keys()]) if (k.startsWith(runId + '\u0000')) this.open.delete(k)
  }
}

/** The process-wide record (keyed by run and tab: no run reads another's). */
export const knownFiles = new KnownFileLog()

/** The Referer a held request carries: absent or origin-only (scheme, host, port: no path, no query, no fragment, no credentials). undefined = the shell did not say = "unknown". */
export function refererOf(r: Pick<TrialHeldRequest, 'headers' | 'referrer'>): string | undefined {
  const h = r.headers?.referer ?? r.headers?.Referer
  if (typeof h === 'string') return h
  return typeof r.referrer === 'string' ? r.referrer : undefined
}
export function originOnlyReferer(ref: string | undefined): boolean {
  if (ref === undefined) return false
  if (ref === '') return true
  try {
    const u = new URL(ref)
    return /^https?:$/.test(u.protocol) && (u.pathname === '/' || u.pathname === '') && u.search === '' && u.hash === '' && u.username === '' && u.password === ''
  } catch {
    return false
  }
}

/** Why the quiet path was not taken: the FIRST failing condition. A fixed code, never an address or a word. */
export type KnownWhy = 'sender' | 'type' | 'not_seen_before' | 'referer' | 'count' | 'matcher' | 'redirect'

export interface KnownHeldResult {
  /** Held requests to release (known files). */
  releasedIds: string[]
  /** Held page requests to cancel (EFF-U12 passive subresources that are not known files). */
  cancelled?: { requestIds: string[]; count: number; host: string }
  count: number
}

const PASSIVE: ReadonlySet<string> = new Set(['image', 'font', 'media', 'stylesheet'])

/**
 * The whole held set: EVERY held request (a tracker the host drops anyway is skipped) must be either a KNOWN file (body-less GET of a file type, fired by the tab itself, not in flight before the trial, byte-identical to an
 * address this tab's page requested before the first typed input, its Referer absent or origin-only) -> released, or an EFF-U12 passive subresource (`passiveOk`: the caller's matcher proved it carries nothing) -> cancelled.
 * One request outside both = `why` (the first failing condition) and the whole set is decided as before. A redirect hop is a NEW held request for another address: not seen before -> the question again.
 */
export function knownFilesHeld(
  requests: readonly TrialHeldRequest[],
  skip: ReadonlySet<string>,
  o: { seen(url: string): boolean; siteOf(url: string): string; passiveOk(id: string): boolean },
): { ok: KnownHeldResult } | { why: KnownWhy } | undefined {
  const released: string[] = []
  const cancelled: string[] = []
  const sites = new Set<string>()
  for (const r of requests) {
    if (r.state !== 'held' || skip.has(String(r.id))) continue
    if (r.preTrial === true || r.attribution !== 'tab' || r.body || String(r.method).toUpperCase() !== 'GET' || !/^https?:\/\//i.test(r.url)) return { why: 'type' }
    if (!KNOWN_FILE_TYPES.has(r.resourceType)) return { why: 'type' }
    let known = false
    try {
      known = o.seen(r.url)
    } catch {
      known = false
    }
    if (known) {
      if (!originOnlyReferer(refererOf(r))) return { why: 'referer' }
      released.push(String(r.id))
      continue
    }
    if (PASSIVE.has(r.resourceType) && o.passiveOk(String(r.id))) {
      const site = o.siteOf(r.url)
      if (!site) return { why: 'type' }
      cancelled.push(String(r.id))
      sites.add(site)
      continue
    }
    return { why: PASSIVE.has(r.resourceType) ? 'matcher' : 'not_seen_before' }
  }
  if (released.length === 0) return undefined // nothing known: EFF-U12 (or the question) as before
  if (released.length > KNOWN_RELEASE_CAP) return { why: 'count' }
  return { ok: { releasedIds: released, count: released.length, ...(cancelled.length > 0 ? { cancelled: { requestIds: cancelled, count: cancelled.length, host: [...sites].sort().slice(0, 3).join(', ') } } : {}) } }
}
