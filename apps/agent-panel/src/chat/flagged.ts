// SPDX-License-Identifier: AGPL-3.0-only
// FIX-3: the whole-answer Copy must not put a command on the clipboard that the engine found in the answer and could not tie to the person (p1: a command from a page, or from nowhere).
// The answer's own code blocks already have no Copy button for such a command (markdown.tsx noCopy); this is the same rule for the one Copy under the answer: the answer is copied
// without the block that holds the command (and without a line that quotes it inline), and the person is told so.

const FENCE_OPEN = /^\s*```\s*([\w+-]*)\s*$/
const FENCE_CLOSE = /^\s*```\s*$/

/** `text` without every fenced block that holds one of `commands` (and every other line that holds one); `removed` = how many were taken out. */
export function withoutFlagged(text: string, commands: readonly string[] | undefined): { text: string; removed: number } {
  const flagged = (commands ?? []).map(c => c.trim()).filter(c => c.length > 0)
  if (flagged.length === 0 || !text) return { text, removed: 0 }
  const holds = (s: string) => flagged.some(c => s.includes(c))
  const lines = text.split('\n')
  const out: string[] = []
  let removed = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (FENCE_OPEN.test(line)) {
      const body: string[] = []
      let j = i + 1
      while (j < lines.length && !FENCE_CLOSE.test(lines[j]!)) body.push(lines[j++]!)
      const end = j < lines.length ? j : lines.length - 1 // the closing fence (or the end of the text for a block that was never closed)
      if (holds(body.join('\n'))) { removed++; i = end; continue }
      out.push(...lines.slice(i, end + 1))
      i = end
      continue
    }
    if (holds(line)) { removed++; continue }
    out.push(line)
  }
  if (removed === 0) return { text, removed }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), removed }
}
