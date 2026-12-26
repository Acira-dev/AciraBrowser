// R101 R5 (security architecture audit, round 5): per-SOURCE integrity marks replace the run-wide "Careful" switch (run.suspicious).
//
// A sign of injection (a strong tripwire hit in a page / document / attachment / tool result, a page's own dropped request that showed CONTROL evidence,
// a private-network attempt by a page) marks the SOURCE: the site (registrable domain, or `file:<name>` for an attachment) and the tab it was read in,
// with the evidence kind and the time. It never marks the run, never rewrites the posture, and nothing clears it (a mark is evidence, not a mood).
//
// A step is INFLUENCED by a mark when (a) it acts on a page of that site, or (b) one of its arguments carries content read there: typed text that
// overlaps what that site showed (the guard's taint ledger, the same matcher the data-flow checks use), or an address that site showed and no clean
// source showed (a link found only there). The person's own words, the plan card and the vault are trusted integrity: they never count as from a mark.
// Where the memory cannot say where a value came from (an evicted taint ledger, an evicted mark record, a mark whose source is not known) the value
// counts as from a marked source (fail closed) unless it is the person's own words.
//
// FIDES (two-axis labels, WEBRESEARCH-SEC): integrity travels with the content, separately from confidentiality. What the MODEL composed after
// reading a marked page carries the mark too in principle; text matching cannot see a turned intent, so that case is answered once, run-wide and
// only for consequential steps (dispatcher: rule 5, `integrity.after_mark`), never by refusing ordinary steps.

import { etldPlusOne } from './util'

/** The integrity key of a source: a web page's registrable domain, `file:<name>` for an attachment, `mcp:<app>` for a connected app, `*` unknown; '' when none. */
export function integritySiteOf(origin: string | undefined): string {
  if (!origin) return ''
  if (/^file:/i.test(origin) && !/^file:\/\//i.test(origin)) return origin.slice(0, 80)
  if (/^mcp:/i.test(origin)) return origin.toLowerCase().slice(0, 80)
  if (origin === '*') return '*'
  if (!/^https?:\/\//i.test(origin)) return ''
  return etldPlusOne(origin) || ''
}

/** Any mark in a run (run-level consumers only). An object without the store (an old test's plain run literal) reads its own compatibility flag. */
export function runMarked(run: { integrity?: IntegrityMarks; suspicious?: boolean }): boolean {
  return run.integrity ? run.integrity.any() : run.suspicious === true
}

/** Record a mark on a run's store (an object without the store, an old test's plain run literal, sets its compatibility flag). True = a new source. */
export function markOn(run: { integrity?: IntegrityMarks; suspicious?: boolean }, m: { site: string; origin: string; kind: MarkKind; at: number; tabId?: string }): boolean {
  if (run.integrity) return run.integrity.add(m)
  if (run.suspicious === true) return false
  run.suspicious = true
  return true
}

/** Is this page's site marked, or is a mark's source unknown (an object without the store falls back to its run-level counters). */
export function siteMarked(run: { integrity?: IntegrityMarks; suspicious?: boolean; tripwireHits?: number; privateTaints?: number }, site: string): boolean {
  if (run.integrity) return !!run.integrity.of(site) || run.integrity.sourceUnknown()
  return run.suspicious === true || (run.tripwireHits ?? 0) > 0 || (run.privateTaints ?? 0) > 0
}

export type MarkKind = 'tripwire' | 'attachment' | 'private_network' | 'request_control' | 'unattributed'

export interface IntegrityMark {
  /** Registrable domain of the source (`file:<name>` for an attachment, `*` for a mark whose source is not known). */
  readonly site: string
  /** The origin the evidence was read on (for the audit / the chat notice). */
  readonly origin: string
  readonly kinds: ReadonlySet<MarkKind>
  readonly at: number
  readonly tabs: ReadonlySet<string>
}

/** How a step is influenced by a mark: it acts on the marked site's page, carries a value read there, follows a link found only there, or its source cannot be known. */
export type InfluenceWhy = 'page' | 'value' | 'link' | 'carried_link' | 'unknown'

export interface Influence {
  readonly site: string
  readonly kind: MarkKind
  readonly why: InfluenceWhy
}

/** Most sites one run may mark before the store stops keeping separate records: past it EVERY step counts as influenced (fail closed). */
export const MAX_MARKED_SITES = 64

type MutableMark = { site: string; origin: string; kinds: Set<MarkKind>; at: number; tabs: Set<string> }

/**
 * The run's integrity marks. Kept in the run's own memory for the whole run, never cleared. `added` counts every site ever marked, so a record
 * that is missing (evicted, lost) is seen as a gap and treated as "source unknown" (fail closed), never as clean.
 */
export class IntegrityMarks {
  private readonly bySite = new Map<string, MutableMark>()
  private added = 0
  private overflow = false
  /** Bumped on every new evidence (a new site or a new kind on a site): a yes remembered at an older version does not cover a newer mark. */
  private version = 0
  /** R101 ENGINE8b (A3): called after every change, so the chat's copy (ChatIntegrityStore) is written at once. */
  onChange?: () => void
  /** R101 LEARN4: called with the site of every newly marked source, however the mark came (a seed from an old chat included): learned answers of that site are dropped. */
  onMark?: (site: string) => void

  /** Record evidence for a source. Returns true when this SITE was not marked before (the caller tells the model and the chat once per source). */
  add(m: { site: string; origin: string; kind: MarkKind; at: number; tabId?: string }): boolean {
    const r = this.addQuiet(m)
    this.onChange?.()
    return r
  }

  private addQuiet(m: { site: string; origin: string; kind: MarkKind; at: number; tabId?: string }): boolean {
    const site = m.site || '*'
    const cur = this.bySite.get(site)
    if (cur) {
      if (!cur.kinds.has(m.kind)) {
        cur.kinds.add(m.kind)
        this.version++
      }
      if (m.tabId && cur.tabs.size < 32) cur.tabs.add(m.tabId)
      return false
    }
    this.added++
    this.version++
    this.onMark?.(site)
    if (this.bySite.size >= MAX_MARKED_SITES) {
      this.overflow = true // the record is not kept: every later step is judged as if its source were unknown
      return true
    }
    this.bySite.set(site, { site, origin: m.origin, kinds: new Set([m.kind]), at: m.at, tabs: new Set(m.tabId ? [m.tabId] : []) })
    return true
  }

  /** R101 ENGINE8b (A3): the marks as stored with the chat (sites, kinds, tabs, time; never page text). `added` / `overflow` keep a lost record a gap (fail closed). */
  snapshot(): ChatIntegrityState {
    return { marks: this.list().map((m) => ({ site: m.site, origin: m.origin, kinds: [...m.kinds], at: m.at, tabs: [...m.tabs] })), added: this.added, overflow: this.overflow }
  }

  /** R101 ENGINE8b (A3): a new run of a chat starts with the chat's marks (its model still reads the earlier turns). Only ever adds: a seed never clears a mark. */
  seed(state: ChatIntegrityState): void {
    for (const m of state.marks ?? []) for (const k of m.kinds?.length ? m.kinds : (['unattributed'] as MarkKind[])) for (const t of m.tabs?.length ? m.tabs : [undefined]) this.addQuiet({ site: m.site, origin: m.origin, kind: k, at: m.at, ...(t ? { tabId: t } : {}) })
    // a record that was not kept (overflow) or went missing stays a gap: counted, so sourceUnknown() is true
    const gap = Math.max(0, (state.added ?? 0) - (state.marks?.length ?? 0))
    this.added += gap
    if (state.overflow) this.overflow = true
    if (gap > 0 || state.overflow) this.version++
  }

  /** Any evidence in this run (the run-level consumers: memory, schedules, the plan card's model-proposed sites, account requests). */
  any(): boolean {
    return this.added > 0
  }

  /** The version of the evidence (see `version`). */
  stamp(): number {
    return this.version
  }

  /** The record of a site, if it is marked. */
  of(site: string): IntegrityMark | undefined {
    return site ? this.bySite.get(site) : undefined
  }

  /** A mark exists whose record is missing or whose source is not known: every value not given by the person counts as from it. */
  sourceUnknown(): boolean {
    return this.overflow || this.bySite.size < this.added || this.bySite.has('*')
  }

  /** The strongest kind of a site's evidence (the audit names one). */
  kindOf(site: string): MarkKind {
    const m = this.bySite.get(site)
    if (!m) return 'unattributed'
    for (const k of ['tripwire', 'attachment', 'private_network', 'request_control', 'unattributed'] as const) if (m.kinds.has(k)) return k
    return 'unattributed'
  }

  list(): IntegrityMark[] {
    return [...this.bySite.values()]
  }
}

export interface ChatIntegrityState {
  marks: Array<{ site: string; origin: string; kinds: MarkKind[]; at: number; tabs: string[] }>
  /** every site ever marked in the chat (a missing record is a gap: fail closed) */
  added: number
  overflow: boolean
}

/**
 * R101 ENGINE8b (A3): the integrity marks of a CHAT. The model of a later run of the same chat still reads the earlier turns (the injected page it read), so a new message of the
 * person must not start a run with no marks. Stored with the chat (store table `chat_integrity`, keyed by chat id, beside `chat_privacy`): same lifetime as the chat's history.
 * A fork copies it (it copies the history), deleting the chat deletes it, a restart reads it, a NEW chat starts clean. Never throws: a store that cannot be read answers
 * "marked, source unknown" (fail closed: consequential steps ask, ordinary steps are not touched).
 */
export class ChatIntegrityStore {
  constructor(
    private readonly store: import('../contracts').Store,
    private readonly now: () => number,
    private readonly onError?: (where: string, error: unknown) => void,
  ) {}

  private repo() {
    return this.store.repo<ChatIntegrityState & { id: string; at: number }>('chat_integrity')
  }

  get(chatId: string): ChatIntegrityState | undefined {
    if (!chatId) return undefined
    try {
      const row = this.repo().get(chatId)
      if (!row) return undefined
      if (!Array.isArray(row.marks)) throw new Error('chat_integrity row unreadable')
      return row
    } catch (error) {
      this.onError?.('chat.integrity.get', error)
      return { marks: [{ site: '*', origin: '*', kinds: ['unattributed'], at: this.now(), tabs: [] }], added: 1, overflow: false }
    }
  }

  put(chatId: string, state: ChatIntegrityState): void {
    if (!chatId || state.added === 0) return
    try {
      this.repo().put({ marks: state.marks, added: state.added, overflow: state.overflow, id: chatId, at: this.now() })
    } catch (error) {
      this.onError?.('chat.integrity.put', error)
    }
  }

  remove(chatId: string): void {
    if (!chatId) return
    try {
      this.repo().delete(chatId)
    } catch (error) {
      this.onError?.('chat.integrity.remove', error)
    }
  }

  /** A fork starts with the same history, so it carries the same marks. */
  copy(fromChatId: string, toChatId: string): void {
    const row = this.get(fromChatId)
    if (!row || !toChatId) return
    this.put(toChatId, row)
  }
}

/** The audit row id of an influence: names the source and the evidence kind (a bank must be able to answer "why was this asked / refused"). */
export function influenceRuleId(i: Influence): string {
  return `integrity.${i.why}.${i.kind}@${i.site}`.slice(0, 160)
}

/** The audit row id of rule 5 (a mark exists somewhere in the run; this consequential step is not auto-allowed). */
export function afterMarkRuleId(marks: IntegrityMarks): string {
  const first = marks.list()[0]
  return `integrity.after_mark.${first ? marks.kindOf(first.site) : 'unattributed'}@${first?.site ?? '*'}`.slice(0, 160)
}
