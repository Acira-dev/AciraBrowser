// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit B3): BULK and PERMANENT removal. "Empty trash", "Clear all data", "Delete permanently" always ask (they are in the delete lexicon, locked).
// "Archive", "Move to trash", "Mark all as read", "Unsubscribe" are ordinary on ONE item, so they stay plain clicks; they become a locked `delete` Ask when the page shows that
// many items are selected (a count above BULK_ASK_COUNT) or the control says "all". The count is a fact read from the control's name and the page text next to it ("4,212
// selected", "Select all 4,212 conversations"); the card shows it ("Archive 4,212 conversations"). Page-derived: it can only RAISE a click to an Ask, never lower anything.
//
// (W-GAPS-B's per-class counters live in the runtime and are a different mechanism: this module adds the class and the fact, not a counter.)

import type { TargetFacts } from '../contracts'
import { LEXICONS as L } from './lexicons.generated'
import { compileEntries, hasCjk, type Identity, identityOf, matchEntries } from './tokens'

/** Items selected above which acting on the selection asks even where a click is allowed. */
export const BULK_ASK_COUNT = 5

const VERBS = compileEntries(L.bulk.verbs)
const ALL = compileEntries(L.bulk.all)
const SELECTED = compileEntries(L.bulk.selected)
const PERMANENT = compileEntries(L.permanent_removal)

const NON_ASCII_DIGITS = /[٠-٩۰-۹०-९]/g
const DIGIT_ZERO = [0x660, 0x6f0, 0x966]
const asciiDigits = (s: string): string =>
  s.replace(NON_ASCII_DIGITS, (c) => {
    const cp = c.codePointAt(0) as number
    const zero = DIGIT_ZERO.find((z) => cp >= z && cp <= z + 9) as number
    return String(cp - zero)
  })
const NUMBER = /\d{1,3}(?:[.,  ' ]\d{3})+(?!\d)|\d+/g
/** Tokens that start a "select" word in the 13 languages ("selected", "sélectionné", "seleccionados", "ausgewählt", "selezionati", "выбрано", "선택", "选择" ...). */
const SELECT_PREFIX = /^(?:select|selec|selez|auswahl|ausgew|выбр|seci|secil|cesi)/
const SELECT_CJK = /已选|已選|选择|選択|선택|تحديد|محدد|चयन/

function toCount(raw: string): number | undefined {
  const n = Number(raw.replace(/[.,  ' ]/g, ''))
  return Number.isSafeInteger(n) && n > 0 ? n : undefined
}

/** The largest number the text puts next to a "selected" word ("4,212 conversations selected", "Select all 4,212 conversations"), or undefined. */
export function selectedCount(text: string | undefined): number | undefined {
  if (!text) return undefined
  const folded = asciiDigits(text.normalize('NFKC').slice(0, 400))
  let best: number | undefined
  for (const m of folded.matchAll(NUMBER)) {
    const n = toCount(m[0])
    if (n === undefined) continue
    const at = m.index ?? 0
    const around = folded.slice(Math.max(0, at - 48), at + m[0].length + 48)
    const id = identityOf(around)
    const near = id.tokens.some((t) => SELECT_PREFIX.test(t)) || matchEntries(id, SELECTED) !== undefined || SELECT_CJK.test(around)
    if (near && (best === undefined || n > best)) best = n
  }
  return best
}

/** "Empty trash", "Delete forever", "Clear all data": the removal cannot be undone. */
export function permanentRemoval(label: Identity): string | undefined {
  return matchEntries(label, PERMANENT)
}

export interface BulkInfo {
  /** Items the page says are selected (absent: no count read). */
  count?: number
  /** The control itself says "all" ("Archive all", "Mark all as read"). */
  all: boolean
  verb: string
}

function labelSaysAll(label: Identity): boolean {
  if (matchEntries(label, ALL) !== undefined) return true
  return hasCjk(label.text) && /全部|所有|すべて|全て|모든|전체|الكل|جميع/.test(label.text)
}

/**
 * An act-on-the-selection control (archive, trash, mark read, unsubscribe, spam, move) that touches many items: the page shows more than BULK_ASK_COUNT selected, or the
 * label says "all". One archived e-mail is not bulk. Returns undefined for an ordinary single action.
 */
export function bulkOf(label: Identity, t: TargetFacts | undefined): BulkInfo | undefined {
  const verb = matchEntries(label, VERBS)
  if (!verb) return undefined
  const count = selectedCount(t?.nearbyText) ?? selectedCount(t?.name)
  const all = labelSaysAll(label)
  if ((count !== undefined && count > BULK_ASK_COUNT) || all) return { ...(count !== undefined ? { count } : {}), all, verb }
  return undefined
}
