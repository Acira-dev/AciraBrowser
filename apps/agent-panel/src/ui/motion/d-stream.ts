// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D2 row 12: which words of the streaming tail fade in. Pure and render-level: the markdown renderer calls it on the LAST plain text run of the answer being written and gets
// the same text back (head as a string, the newest words each in a span). Nothing is rewritten in the DOM afterwards; the text content never changes.
import { createElement, type ReactNode } from 'react'

/** How many of the newest words are drawn as fading spans (the rest of the answer is plain text). */
export const FADE_WORDS = 20

const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === ' '

/** The offset in `s` where the newest `FADE_WORDS` words start (0 when the text has fewer). */
export function tailStart(s: string): number {
  let i = s.length, words = 0
  while (i > 0) {
    while (i > 0 && isSpace(s[i - 1]!)) i--
    if (i === 0) break
    while (i > 0 && !isSpace(s[i - 1]!)) i--
    if (++words === FADE_WORDS) break
  }
  return i
}

/**
 * `s` as nodes: the older text as one string and each of the newest words in `<span class="ap-md__fade">` keyed by the offset of its first letter, so a word keeps its span (and does not
 * fade again) while the rest of the sentence grows, and a half-written word is the same span as the finished word. Joining the text of the nodes gives exactly `s`.
 */
export function fadeNodes(s: string, keyBase: string): ReactNode[] {
  if (s.length === 0) return []
  const start = tailStart(s)
  const out: ReactNode[] = []
  if (start > 0) out.push(s.slice(0, start))
  let i = start
  while (i < s.length) {
    let j = i
    const space = isSpace(s[i]!)
    while (j < s.length && isSpace(s[j]!) === space) j++
    out.push(space ? s.slice(i, j) : createElement('span', { key: `${keyBase}f${i}`, className: 'ap-md__fade' }, s.slice(i, j)))
    i = j
  }
  return out
}

/** The nodes of one line of inline markdown, with the newest words of its LAST plain text run fading: only when the line ends in plain text (a link, code, bold or a table cell is never split). */
export function fadeLine(nodes: ReactNode[], keyBase: string): ReactNode[] {
  const last = nodes[nodes.length - 1]
  if (typeof last !== 'string' || last.length === 0) return nodes
  return [...nodes.slice(0, -1), ...fadeNodes(last, keyBase)]
}
