// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-mcp/src/tools/{trust-boundary,token-estimate,snapshot-format,diff-format}.ts, AGPL-3.0-or-later; modified for Acira.
//
// Differences: tools return RAW page text (the dispatcher envelopes it via ContentGuard.envelope); BrowserOS spills oversized output to a temp file the model can read back. Acira's agent has no
// file-read tool (and must not gain one), so oversized snapshots/diffs are capped inline with an excerpt and a
// pointer to grep / scroll / read-with-selector instead.

import type { SnapshotDiff } from '../cdp/snapshot/diff'

const APPROX_CHARS_PER_TOKEN = 3

export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / APPROX_CHARS_PER_TOKEN)
}

/** Longest prefix within the estimated token limit, cut at a line boundary when possible. */
export function sliceTextByEstimatedTokens(text: string, maxTokens: number): string {
  const maxChars = maxTokens * APPROX_CHARS_PER_TOKEN
  if (text.length <= maxChars) return text
  const cut = text.slice(0, maxChars)
  const lastNewline = cut.lastIndexOf('\n')
  return lastNewline > maxChars * 0.5 ? cut.slice(0, lastNewline) : cut
}

/** Snapshot over this many estimated tokens is cut (BrowserOS LARGE_SNAPSHOT_TOKEN_THRESHOLD). */
export const MAX_SNAPSHOT_TOKENS = 15_000
/** Inline diff cap (BrowserOS MAX_INLINE_DIFF_TOKENS). */
export const MAX_DIFF_TOKENS = 10_000
export const MAX_READ_CHARS = 20_000
export const GREP_DEFAULT_LIMIT = 50
export const GREP_MAX_MATCHES = 200
export const GREP_LINE_MAX_CHARS = 500

export interface FormattedText {
  text: string
  truncated: boolean
  tokenEstimate: number
}

export function formatSnapshotText(snapshot: string, _origin?: string): FormattedText {
  const body = snapshot || '(empty page)'
  const tokenEstimate = estimateTextTokens(body)
  if (tokenEstimate <= MAX_SNAPSHOT_TOKENS) {
    return { text: body, truncated: false, tokenEstimate }
  }
  const excerpt = sliceTextByEstimatedTokens(body, MAX_SNAPSHOT_TOKENS)
  const shown = excerpt.split('\n').length
  const total = body.split('\n').length
  return {
    text: [
      `Large snapshot (${tokenEstimate} estimated tokens): showing the first ${shown} of ${total} lines. Use grep (over "ax") to find a specific element, scroll for lower content, or read with a selector for text.`,
      excerpt,
    ].join('\n'),
    truncated: true,
    tokenEstimate,
  }
}

export interface DiffDetail {
  detail?: 'full' | 'summary'
}

export function formatDiffText(
  diff: SnapshotDiff,
  _origin: string | undefined,
  detail: 'full' | 'summary' = 'full',
  maxTokens: number = MAX_DIFF_TOKENS,
): FormattedText {
  if (!diff.changed) {
    return { text: 'no change since last snapshot', truncated: false, tokenEstimate: 0 }
  }
  const counts = `${diff.added} added, ${diff.removed} removed`
  if (detail === 'summary') {
    const text = diff.urlChanged
      ? `URL changed (${diff.beforeUrl ?? '?'} -> ${diff.afterUrl ?? '?'}); ${counts}. Take a snapshot for the current state.`
      : `changed: ${counts}. Take a snapshot to see details.`
    return { text, truncated: false, tokenEstimate: 0 }
  }
  const diffText = diff.text || '(empty page)'
  if (diff.lineDiffSkipped) {
    return {
      text: `${diffText}\nTake a fresh snapshot for the current state.`,
      truncated: false,
      tokenEstimate: estimateTextTokens(diffText),
    }
  }
  const tokenEstimate = estimateTextTokens(diffText)
  const navNote = diff.urlChanged
    ? `URL changed (${diff.beforeUrl ?? '?'} -> ${diff.afterUrl ?? '?'}); the content below is the new page's snapshot, not an in-page diff.\n`
    : ''
  if (tokenEstimate > maxTokens) {
    const excerpt = sliceTextByEstimatedTokens(diffText, maxTokens)
    return {
      text: `${navNote}Diff is ${tokenEstimate} estimated tokens; showing the first part. Take a snapshot (or grep) for the rest.\n${excerpt}`,
      truncated: true,
      tokenEstimate,
    }
  }
  return {
    text: `${navNote}${diffText}`,
    truncated: false,
    tokenEstimate,
  }
}

export function clampText(text: string, maxChars: number): string {
  const marker = '... [truncated]'
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(0, maxChars - marker.length))}${marker}`
}
