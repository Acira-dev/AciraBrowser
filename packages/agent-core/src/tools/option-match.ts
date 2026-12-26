// SPDX-License-Identifier: AGPL-3.0-or-later
// Option matching for custom dropdowns, autocomplete lists and cascades.
//
// Ported for Acira from Skyvern (https://github.com/Skyvern-AI/skyvern, AGPL-3.0), skyvern/webeye/actions/handler.py lines 690-760 (`_normalize_select_shadow_text`,
// `_stem_select_shadow_text`, `classify_option_match`: exact, then stem, then substring, then word overlap; only a UNIQUE best index counts) and the rules of
// skyvern/forge/prompts/skyvern/custom-select.j2 (read in full: match by visible text only, never by an element id; "Other" / "None of the above" is the fallback only when the target
// is absent; a required field never takes the placeholder "Please select"; ignore "loading more results"). The LLM step of the originals is not used here: the match is
// deterministic, and two equally good matches are refused (never guessed). Pure functions: nothing here touches a page.

const APOSTROPHES = /['‘’`´]/g

/** Lower case, apostrophes removed, whitespace collapsed (skyvern `_normalize_select_shadow_text`). */
export function normalizeOption(text: unknown): string {
  if (text === null || text === undefined) return ''
  return String(text).toLowerCase().replace(APOSTROPHES, '').split(/\s+/).filter(Boolean).join(' ')
}

/** A trailing "s" (not "ss") is dropped from every word (skyvern `_stem_select_shadow_text`). */
export function stemOption(normalized: string): string {
  return normalized
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ')
}

/** A row that is not a choice: the placeholder ("Please select", "-- choose --"), a loading row, an empty-result row, "load more". */
const NOT_A_CHOICE =
  /^(?:please\s+)?(?:select|choose|pick)\b.*$|^[-–—_\s]*(?:select|choose|pick)\b.*$|^loading\b|^searching\b|^please wait|^no (?:results?|options?|matches|items?)\b|^nothing (?:found|to show)|(?:^|\s)(?:load|show|view) more\b|^more results?\b|^type to search/i

export function isNotAChoice(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim()
  return t === '' || NOT_A_CHOICE.test(t)
}

const OTHER_ROW = /^(?:other|others|other\s*\(.*\)|none of the above|not (?:listed|applicable)|n\/a|prefer not to say)$/i

/** The "Other" style row of a list, if there is exactly one. */
export function otherRow(labels: string[]): number | null {
  const hits = labels.map((l, i) => (OTHER_ROW.test(l.replace(/\s+/g, ' ').trim()) ? i : -1)).filter((i) => i >= 0)
  return hits.length === 1 ? hits[0]! : null
}

export type MatchKind = 'exact' | 'stem' | 'fuzzy' | 'overlap' | 'miss'
export interface OptionMatch {
  /** the unique best option, or null */
  index: number | null
  kind: MatchKind
  /** more than one option was equally good: nothing is chosen */
  ambiguous: boolean
}

const WORD = /\w+/g

const unique = (indices: number[]): OptionMatch['index'] => (indices.length === 1 ? indices[0]! : null)
const bestOf = (scored: Array<[number, number]>): { index: number | null; ambiguous: boolean } => {
  if (!scored.length) return { index: null, ambiguous: false }
  const top = Math.max(...scored.map(([, s]) => s))
  const best = scored.filter(([, s]) => s === top).map(([i]) => i)
  return { index: unique(best), ambiguous: best.length > 1 }
}

/**
 * Which of `labels` is `target`? Placeholder and loading rows never match. Exact first, then the singular / plural stem, then one containing the other (at least 3 characters),
 * then the best word overlap. Only a unique best row is returned.
 */
export function classifyOptionMatch(target: string, labels: string[]): OptionMatch {
  const t = normalizeOption(target)
  const norms = labels.map((l) => (isNotAChoice(l) ? '' : normalizeOption(l)))
  if (!t || !norms.some(Boolean)) return { index: null, kind: 'miss', ambiguous: false }
  const exact = norms.map((n, i) => (n === t ? i : -1)).filter((i) => i >= 0)
  if (exact.length) return { index: unique(exact), kind: 'exact', ambiguous: exact.length > 1 }
  const ts = stemOption(t)
  const stem = norms.map((n, i) => (n && stemOption(n) === ts ? i : -1)).filter((i) => i >= 0)
  if (stem.length) return { index: unique(stem), kind: 'stem', ambiguous: stem.length > 1 }
  const sub: Array<[number, number]> = []
  norms.forEach((n, i) => {
    if (t.length >= 3 && n.length >= 3 && (n.includes(t) || t.includes(n))) sub.push([i, Math.min(t.length, n.length)])
  })
  if (sub.length) return { ...bestOf(sub), kind: 'fuzzy' }
  const tw = new Set(t.match(WORD) ?? [])
  const overlap: Array<[number, number]> = []
  if (tw.size) {
    norms.forEach((n, i) => {
      const ow = new Set(n.match(WORD) ?? [])
      if (!ow.size) return
      const common = [...tw].filter((w) => ow.has(w)).length
      if (common) overlap.push([i, common / Math.max(tw.size, ow.size)])
    })
  }
  // REBUILT (reason: a bank product never clicks "Canada West" for "Canada East" on one shared word): the originals accept a word overlap, here it is only reported, never chosen
  if (overlap.length) return { ...bestOf(overlap), kind: 'overlap' }
  return { index: null, kind: 'miss', ambiguous: false }
}

/** The two patterns as source text, so a page-side function (tools/combobox.ts) runs exactly the same rules (flags: i). */
export const NOT_A_CHOICE_SOURCE = NOT_A_CHOICE.source
export const OTHER_ROW_SOURCE = OTHER_ROW.source
