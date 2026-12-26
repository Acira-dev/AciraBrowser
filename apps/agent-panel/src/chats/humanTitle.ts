// SPDX-License-Identifier: AGPL-3.0-only
// A chat's title is the first words the person typed; a pasted address reads as its host ("Read docs-fx.test and ..."),
// never the raw URL with port and path (90 r2 review, the same rule as the header and the New Tab box).
//
// Audit 99 D12: the core cuts a first message at 40 characters and ends it with "…" (or " ..."). That mark is the core's, not the person's: drawn as it is, a title
// shows a dotted end at any width ("Fill in the name Riley Quinn on ...", even in a 640 px pane). The mark goes, and a half-cut last word or address with it
// ("http://docs-f" is no address); the row, the header and the cards then cut the title by WIDTH, with the 24px fade the browser's own sidebar rows use.
const CUT_MARK = /(\s*)(?:…|\.{3})$/
/** The mark counts as the core's only on a title as long as the core cuts at: a name the person wrote that happens to end in "..." is theirs. */
export const CORE_CUT_FROM = 30
/** UX pass FA (U3-28, U1-35): a title the core cut never ends on a word that needs another one ("Press the Go button on", "...eggs, spinach and"): the open words and the punctuation left behind go
 *  (the core now cuts that way itself, runtime/chat-title.ts; this covers the chats made before). */
const OPEN_ENDING = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'nor', 'of', 'on', 'in', 'at', 'to', 'for', 'from', 'with', 'by', 'about', 'as', 'into', 'onto', 'over', 'under', 'than', 'then', 'if', 'so', 'is', 'are', 'was', 'were', 'be', 'that', 'this', 'these', 'those', 'my', 'your', 'our', 'their', 'its', 'his', 'her', 'via', 'per', 'whether', 'while', 'when'])
const TRAILING_MARKS = /[\s,;:.\-–—(\[{"'“‘/\\]+$/
export function closeTitle(text: string): string {
  let out = text.replace(TRAILING_MARKS, '')
  for (;;) {
    const words = out.split(' ')
    const last = words[words.length - 1]!.toLowerCase().replace(/[^a-z']/g, '')
    if (words.length < 3 || !OPEN_ENDING.has(last)) break
    out = words.slice(0, -1).join(' ').replace(TRAILING_MARKS, '')
  }
  return out
}
export function humanTitle(title: string): string {
  let text = title
  const cut = text.length >= CORE_CUT_FROM ? CUT_MARK.exec(text) : null
  if (cut) {
    const head = text.slice(0, cut.index)
    const noAddress = head.replace(/\s*\bhttps?:\/\/\S*$/i, '')
    // a mark glued to the last letter cut that word in two: it goes too (unless it is all there is)
    text = closeTitle(noAddress !== head ? noAddress : cut[1] === '' && /\s\S+$/.test(head) ? head.replace(/\s+\S+$/, '') : head)
  }
  return text
    .replace(/\bhttps?:\/\/(?:www\.)?([^\s/:?#]+)(?::\d+)?[^\s]*/gi, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** 22 Dec 2026 (the drawing): the header names the task in a few words ("Sea picture for the hallway"), not the whole message cut off. There is no short name in the data (a chat's title is the
 *  person's own first words, runtime/chat-title.ts), so the header shows the first clause of those words: "Find a framed sea picture for the hallway, under €90" reads
 *  "Find a framed sea picture for the hallway". Only the person's own words, never a word added; a clause of fewer than three words keeps the whole title. The full title stays the tooltip. */
export function headName(title: string): string {
  const m = /^(.+?)\s*[,;:،؛、，；]\s+\S/u.exec(title) ?? /^(.+?)\s+[–—-]\s+\S/u.exec(title)
  if (!m) return title
  const clause = closeTitle(m[1]!)
  return clause.split(/\s+/).length >= 3 ? clause : title
}
