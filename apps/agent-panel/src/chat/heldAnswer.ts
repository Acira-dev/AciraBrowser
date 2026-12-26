// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL53, the real-AI tester, live63: three helpers, 320 px): the answer the person had started to read (a list of 14 links) was drawn twice (the chat's second turn starts a message that copies the first one's parts) and then
// written again from its first line; the first copy was removed in the frame the end of the task came. RULED by the team: a text the person has started to read never disappears. When a step follows it, it stays
// where it is; a later text of the same run that repeats or continues it takes its place in the SAME node (the node never gets shorter on the way); a later text that is really different waits: the earlier one becomes a
// quiet note inside the work block when the run ends, not before. These are the pure rules; the turn (chat/Messages.tsx) holds the state.

/** A text this long that is laid out in blocks (a list, a table, paragraphs) is an answer the person reads, not the one-line narration the live line carries. */
export const HELD_MIN_CHARS = 160
/** One block of this many characters is an answer even without a line break. */
export const HELD_MIN_ONE_BLOCK = 400

export function isAnswerLike(text: string): boolean {
  const t = text.trim()
  return t.length >= HELD_MIN_CHARS && (t.length >= HELD_MIN_ONE_BLOCK || /\n/.test(t))
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()
const words = (s: string): string[] => flat(s).toLowerCase().split(' ').map(w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(w => w.length > 0)

/** How many of a later text's words (the one being written is left out: it may be half a word) are needed before it is compared with anything but the start of the held text. */
export const MIN_COMPARE_WORDS = 6
/** The share of a later text's first words that the held text has too for it to be "the same words again". */
export const SAME_SHARE = 0.8

export type Relation = 'undecided' | 'same' | 'different'

/** How a later text of the run stands to the held one: 'same' when it repeats it or continues it (the start of one is the other, or its first words are the held text's words again, a few changed), 'different' when it is something else,
 *  'undecided' while too little of it is written to tell (the held text stays as it is). `done` = the later text is complete (no half-written last word). */
export function relate(held: string, later: string, done = false): Relation {
  const a = flat(held), b = flat(later)
  if (b === '') return 'undecided'
  if (a.startsWith(b) || b.startsWith(a)) return 'same'
  const w = words(later)
  const known = done ? w : w.slice(0, -1)
  if (known.length < (done ? 1 : MIN_COMPARE_WORDS)) return 'undecided' // (a complete text is compared with whatever words it has)
  const had = new Set(words(held))
  const head = known.slice(0, Math.max(MIN_COMPARE_WORDS, words(held).length))
  return head.filter(x => had.has(x)).length / head.length >= SAME_SHARE ? 'same' : 'different'
}

/** The line a held list may share with the final text for the final one to count as the held one written again (a list with a sentence changed); the words test above is tried first. */
export const REPEAT_SHARE = 0.6
/** The run is over and the final text is known: does it repeat the held one? */
export function repeats(held: string, final: string): boolean {
  if (relate(held, final, true) === 'same') return true
  const lines = (s: string) => s.split(/\r?\n/).map(flat).filter(l => l.length > 0)
  const had = lines(held)
  if (had.length < 2) return false
  const now = new Set(lines(final))
  return had.filter(l => now.has(l)).length / had.length >= REPEAT_SHARE
}

/** A turn that is over (stopped, failed) and opened in a view that never saw it live (the chat opened again, the panel started again): the answer that was held while the run worked, found again from the saved text parts in their order by the same rules as the live view
 *  (the first answer-like text; a later text that repeats or continues it takes its words, complete ones exactly; another text is left out). */
export function heldFrom<T extends { key: string; text: string; done: boolean }>(texts: readonly T[]): { seg: T; text: string; /** the words were still being written when they were saved: they may end in the middle of a mark */ cut: boolean } | undefined {
  let held: { seg: T; text: string; cut: boolean } | undefined
  for (const t of texts) {
    if (!held) { if (isAnswerLike(t.text)) held = { seg: t, text: t.text, cut: !t.done }; continue }
    if (relate(held.text, t.text, t.done) === 'same' && (t.done || t.text.length > held.text.length)) { held.text = t.text; held.cut = !t.done }
  }
  return held
}
