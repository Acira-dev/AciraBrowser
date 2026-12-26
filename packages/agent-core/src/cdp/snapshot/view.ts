// SPDX-License-Identifier: AGPL-3.0-only
// A paged, token-budgeted view over one snapshot. The model sees a compacted outline up to `maxTokens`; `more` continues
// where it stopped and `expand` opens a collapsed run. State lives on the tab's PageSession so the continuation
// does not need a new snapshot (refs stay valid: the RefMap is untouched by compaction and paging).

import { compactSnapshotText } from './compact'

export type SnapshotMode = 'compact' | 'full'

/** Default budget of one snapshot response, in estimated tokens (chars / 3, like the rest of the agent). */
export const DEFAULT_SNAPSHOT_TOKENS = 8_000
export const MIN_SNAPSHOT_TOKENS = 1_000
export const MAX_SNAPSHOT_TOKENS = 20_000

export interface SnapshotCursor {
  label: string
  lines: string[]
  next: number
}

export interface SnapshotView {
  mode: SnapshotMode
  url: string
  /** Estimated tokens of the complete, uncompacted snapshot. */
  fullTokens: number
  /** Estimated tokens after compaction. */
  compactTokens: number
  handles: Map<string, string[]>
  cursor: SnapshotCursor
  /** Observer snapshot counter at build time (to tell the model when the page moved on). */
  seq: number
  /** BU1: page position / covered-controls header printed above every chunk of this view (empty: none). */
  header: string
}

export interface SnapshotChunk {
  text: string
  /** 1-based inclusive line range shown, within the cursor's lines. */
  from: number
  to: number
  total: number
  shownTokens: number
  done: boolean
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / 3)

export function clampBudget(requested: number | undefined, fallback = DEFAULT_SNAPSHOT_TOKENS): number {
  const n = Number.isFinite(requested) ? Math.floor(requested as number) : fallback
  return Math.min(MAX_SNAPSHOT_TOKENS, Math.max(MIN_SNAPSHOT_TOKENS, n))
}

export function buildSnapshotView(text: string, mode: SnapshotMode, url: string, seq = 0, header = ''): SnapshotView {
  const body = text || '(empty page)'
  const fullTokens = estimateTokens(body)
  if (mode === 'full') {
    const lines = body.split('\n')
    return { mode, url, fullTokens, compactTokens: fullTokens, handles: new Map(), cursor: { label: 'snapshot', lines, next: 0 }, seq, header }
  }
  const compact = compactSnapshotText(body)
  const lines = compact.lines.length > 0 ? compact.lines : ['(empty page)']
  return {
    mode,
    url,
    fullTokens,
    compactTokens: estimateTokens(lines.join('\n')),
    handles: compact.collapsed,
    cursor: { label: 'snapshot', lines, next: 0 },
    seq,
    header,
  }
}

/** Takes lines from the cursor until the budget is used (always at least one line) and advances the cursor. */
export function takeChunk(view: SnapshotView, maxTokens: number): SnapshotChunk {
  const { lines } = view.cursor
  const start = view.cursor.next
  let used = 0
  let end = start
  while (end < lines.length) {
    const cost = estimateTokens(lines[end] as string) + 1
    if (end > start && used + cost > maxTokens) break
    used += cost
    end++
  }
  view.cursor.next = end
  const done = end >= lines.length
  const body = lines.slice(start, end).join('\n')
  const handles = [...view.handles.keys()]
  let footer = ''
  if (!done) {
    // Campaign RS-4 (Wikipedia, qwen3:8b): after paging the outline the model summarised the sections instead of finding the asked number. Say where facts are.
    footer = `\n[... showing lines ${start + 1}-${end} of ${lines.length} of this ${view.cursor.label}. Call snapshot with more:true for the next part. To find a fact (a number, a date, a name), grep with over:"content" searches all of the page's text at once; grep (over "ax") finds an element and its ref.]`
  } else if (view.cursor.label === 'snapshot' && handles.length > 0 && view.mode === 'compact') {
    footer = `\n[Long runs were collapsed ([expand=cN] lines): snapshot with expand:"cN" lists them; grep (over "ax") finds a specific item; their refs already exist.]`
  }
  return {
    text: (view.header ? `${view.header}
` : '') + body + footer,
    from: start + 1,
    to: end,
    total: lines.length,
    shownTokens: used,
    done,
  }
}

/** Switches the cursor to a collapsed run (expand) or back to the main outline. Returns false for an unknown handle. */
export function openHandle(view: SnapshotView, handle: string): boolean {
  const lines = view.handles.get(handle)
  if (!lines) return false
  view.cursor = { label: `collapsed run ${handle}`, lines, next: 0 }
  return true
}
