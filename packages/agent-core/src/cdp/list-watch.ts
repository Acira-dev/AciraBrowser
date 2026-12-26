// SPDX-License-Identifier: AGPL-3.0-or-later
// What opened after a click or typing on a dropdown-like control, found by the NEW elements that appeared (not by a role the page may not carry).
//
// The mutation rules that decide a node is new and visible (dropdown-related nodes, `hidden` removed, `style` display not none, a class change from a hidden class or to an open /
// active class, added nodes, an empty ul / listbox) are NOT written here: they are Skyvern's own observer (vendor/skyvern-dom, AGPL-3.0), run in an isolated world of the page through
// cdp/dom-probe.ts. What stays ours is the choice of the list among the new elements: only nodes within 100 px of the anchor (Skyvern constants.py DROPDOWN_MENU_MAX_DISTANCE, used by
// handler.py `locate_dropdown_menu`, which is Python upstream), visible, holding rows or a ul / listbox. The screenshot question to a language model ("is this an opened dropdown") is NOT
// used: a candidate with no rows and no picker markers is simply not reported. Read-only: nothing is clicked, typed or written to the page (no attribute is added). Option texts are page
// text: callers clip, scrub and treat them as data.

import { DomProbe, type WatchHandle } from './dom-probe'
import type { ProtocolApi } from './protocol'

/** skyvern constants.py DROPDOWN_MENU_MAX_DISTANCE */
export const DROPDOWN_MENU_MAX_DISTANCE = 100
/** A list is read at most this many rows long (the rest is counted). */
export const MAX_ROWS = 60
const PARAMS = { maxRows: MAX_ROWS, maxDistance: DROPDOWN_MENU_MAX_DISTANCE }

export interface ListReading {
  /** the visible rows of the best candidate, in document order (raw page text, 80 characters each) */
  texts: string[]
  /** more rows existed than MAX_ROWS */
  moreRows: number
  /** the candidate looks like a calendar (a date picker), whatever its rows */
  picker: boolean
  /** a candidate (ul / listbox) is there but has no rows yet */
  empty: boolean
}

/** Watches the page for the list a control opens. Create with `ListWatch.begin` BEFORE the click / typing; always `dispose()`. */
export class ListWatch {
  private disposed = false
  private constructor(private readonly handle: WatchHandle) {}

  /** Undefined when the node cannot be evaluated (the caller simply reports nothing). */
  static async begin(session: ProtocolApi, target: { backendNodeId: number } | { objectId: string }): Promise<ListWatch | undefined> {
    try {
      return new ListWatch(await DomProbe.for(session).beginWatch(target))
    } catch {
      return undefined
    }
  }

  private async call(op: 'read' | 'pick' | 'list' | 'reset' | 'scroll' | 'end', arg?: number): Promise<unknown> {
    return await this.handle.call(op, arg, PARAMS)
  }

  /** The list now open next to the control, or undefined when nothing opened. */
  async read(): Promise<ListReading | undefined> {
    try {
      const v = (await this.call('read')) as (ListReading & { none?: boolean }) | null
      if (!v || v.none) return undefined
      return { texts: v.texts ?? [], moreRows: v.moreRows ?? 0, picker: Boolean(v.picker), empty: Boolean(v.empty) }
    } catch {
      return undefined
    }
  }

  /**
   * Reads until the list stops changing (two equal reads) or `withinMs` passes; a list that shows only loading rows keeps being waited for. Never throws.
   * `isChoice` says which rows are real choices (placeholder / loading rows are not).
   */
  async readStable(withinMs: number, isChoice: (text: string) => boolean, signal?: AbortSignal): Promise<ListReading | undefined> {
    const deadline = Date.now() + withinMs
    let last: ListReading | undefined
    let same = 0
    for (;;) {
      const now = await this.read()
      const sig = (r: ListReading | undefined): string => (r ? `${r.picker}|${r.empty}|${r.texts.join('␟')}` : '')
      same = now && last && sig(now) === sig(last) ? same + 1 : 0
      last = now
      const choices = now ? now.texts.filter(isChoice).length : 0
      if (now && (choices > 0 || now.picker) && same >= 1) return now
      if (Date.now() >= deadline || signal?.aborted) return now && (choices > 0 || now.picker || now.empty) ? now : last
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }

  /** The remote object id of row `index` of the list last read (page-script output: the caller must verify it with the browser's own DOM before a trusted click). */
  async pick(index: number): Promise<string | undefined> {
    try {
      return ((await this.call('pick', index)) as string | undefined) || undefined
    } catch {
      return undefined
    }
  }

  /** The remote object id of the container of the list last read (a date picker's root). Page-script output: verify before any click. */
  async listObject(): Promise<string | undefined> {
    try {
      return ((await this.call('list')) as string | undefined) || undefined
    } catch {
      return undefined
    }
  }

  /** Forgets what appeared so far: only elements that appear from now on count (the next level of a cascade). */
  async reset(): Promise<void> {
    try {
      await this.call('reset')
    } catch {
      /* the next read simply sees more */
    }
  }

  /** Scrolls the list one step (virtualized lists); whether it moved. */
  async scroll(): Promise<boolean> {
    try {
      return (await this.call('scroll')) === true
    } catch {
      return false
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    void this.call('end').catch(() => undefined)
  }
}

const q = (s: string, n = 60): string => `"${s.length > n ? `${s.slice(0, n - 1)}…` : s}"`
const CARD_LOOKING = /\d(?:[ -]?\d){12,18}/

/**
 * The sentence an act result carries when a click or typing opened a list: how many options and their texts (clipped, scrubbed; a row the scrubber would change or that looks like a
 * card number is shown as "(text hidden)"). Placeholder / loading rows are counted separately, never listed as choices.
 */
export function describeList(reading: ListReading, isChoice: (text: string) => boolean, scrub?: (text: string) => string, show = 12): string {
  if (reading.picker && reading.texts.length === 0) return 'A date picker opened next to it (choose a day with act select and the date, or click its cells).'
  const choices = reading.texts.filter(isChoice)
  const skipped = reading.texts.length - choices.length
  if (!choices.length) return reading.empty || skipped ? `A list opened next to it but shows no options yet${skipped ? ` (${skipped} loading / placeholder row${skipped === 1 ? '' : 's'})` : ''}.` : ''
  const clean = (t: string): string => {
    const s = scrub ? scrub(t) : t
    return CARD_LOOKING.test(s) || s !== t ? '(text hidden)' : s
  }
  const total = choices.length + reading.moreRows
  const shown = choices.slice(0, show).map((t) => q(clean(t)))
  const rest = total - shown.length
  return `A list opened next to it: ${total} option${total === 1 ? '' : 's'}: ${shown.join(' | ')}${rest > 0 ? ` (+${rest} more)` : ''}${skipped ? ` (${skipped} loading / placeholder row${skipped === 1 ? '' : 's'} left out)` : ''}.`
}
