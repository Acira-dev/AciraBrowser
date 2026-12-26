// SPDX-License-Identifier: AGPL-3.0-only
// R101 LABELTWIN (RULED 29 Nov 2026, REVIEW6 F4; STRICT form 29 Nov, FIX3A): "is the page the agent read the same document an anonymous visitor gets?". The ONLY way a page with session state (cookies held before the task,
// web storage, ...) becomes PUBLIC. Page text never creates clearance: the signed-out wording of a page is not consulted here, only what the same plain GET address returns WITHOUT cookies / storage / auth (policy/twin.ts).
//
// PRINCIPLE: the label "public" may cover only text that the cookie-less twin also contains. NO BUDGET FOR PRIVATE TEXT. Everything the agent's read hands to the model for that document (the text, and every other string
// of the result: title, link texts AND link targets, values, alt text, bracketed text, the lines before the first role line) is cut into TOKENS that work for every script: whitespace and punctuation split; a run of
// Han / Kana / Thai / Lao / Khmer / Myanmar / Tibetan characters (no spaces) is cut into overlapping 3-character pieces (a run shorter than 3 stays one piece); a token longer than 32 characters is cut into 32-character
// pieces. The twin is cut the same way. A token of the page that the twin does not contain is a DIFFERENCE, and ONE difference makes the page "not the same" (unproven). The only things not compared are the tool's own
// syntax (a role word of the fixed role list, "[ref=e5]" / "[checked]" / "[level=2]" style markers, "(scrolled ...)" facts, "Opened tab t3:" framing and the tab's own address on that line), never page text.
// A page token cut off by an ellipsis ("4512.00...") must be the beginning of a token of the twin.
// Besides the tokens, the page's ordinary lines must follow the twin's word order (word trigrams, zero uncovered words): reordered public words are not "the same".
// Fewer than MIN_WORDS tokens in common = too little to say. Pure: no I/O.
//
// Direction of every error: a page that really is public but renders from script, shows a ticking clock or an ad, differs from the twin = "unproven" (private for the egress rules).

import { foldConfusables } from './tokens'

export const MIN_WORDS = 12
/** a token longer than this is cut into pieces of this length (a 600-character key is many tokens, not one word) */
export const TOKEN_PIECE = 32
/** kept for the callers that still import them: there is NO allowance for differing text any more */
export const MAX_UNCOVERED_WORDS = 0
export const MAX_UNCOVERED_FRACTION = 0
export const MIN_UNCOVERED_BUDGET = 0

export interface TwinComparison {
  same: boolean
  /** page tokens (counted with repeats) that the twin also contains */
  words: number
  /** page tokens (and out-of-order words) that the twin does not contain */
  uncovered: number
  /** a code for the audit / tests */
  why: string
  /** the first few page segments with differences (QA logs only, never shown) */
  open?: string[]
}

/**
 * RES26: in the twin's comparison text (`marked`), the words a tag carries (its attribute values: title, alt, a link's address ...) stay in the text, in the same place, but as a run of their own between two
 * U+001F marks: every tokenizer splits on the mark as on a space (the twin's WORDS are unchanged), and the tolerant pair check can read the sentence the way a visitor sees it (tolerantProof).
 */
import { TWIN_ATTR_MARK } from './twin'
export { TWIN_ATTR_MARK }
/** RES26: the marked twin text as the unmarked one is: the same string, character for character (every comparison other than the tolerant pair check reads this) */
export function unmarkTwin(text: string): string {
  return text.includes(TWIN_ATTR_MARK) ? text.replace(/\s*\u001F\s*/gu, ' ').replace(/\s+/g, ' ').trim() : text
}
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u
const RUN = /[\p{L}\p{N}\p{M}]+/gu
const ELLIPSIS_END = /(?:\.\.\.|…)\s*$/u

/** Tokens of a text, as defined above. `prefixLast`: the text was cut off by an ellipsis, the last token is only a beginning. */
function cut(text: string): { tokens: string[]; prefixLast: boolean } {
  const out: string[] = []
  const norm = text.normalize('NFKC').toLowerCase()
  const runs = norm.match(RUN) ?? []
  for (const r of runs) {
    if (UNSPACED.test(r)) {
      // an unspaced-script stretch inside the run: 3-character pieces; the rest of the run is cut the usual way
      const chars = [...r]
      let i = 0
      while (i < chars.length) {
        const unspaced = UNSPACED.test(chars[i]!)
        let j = i
        while (j < chars.length && UNSPACED.test(chars[j]!) === unspaced) j++
        const seg = chars.slice(i, j).join('')
        if (unspaced) {
          const cs = chars.slice(i, j)
          if (cs.length < 3) out.push(seg)
          else for (let k = 0; k + 3 <= cs.length; k++) out.push(cs.slice(k, k + 3).join(''))
        } else pushPieces(out, seg)
        i = j
      }
    } else pushPieces(out, r)
  }
  return { tokens: out, prefixLast: ELLIPSIS_END.test(text) && out.length > 0 }
}

function pushPieces(out: string[], tok: string): void {
  if (tok.length <= TOKEN_PIECE) out.push(tok)
  else for (let i = 0; i < tok.length; i += TOKEN_PIECE) out.push(tok.slice(i, i + TOKEN_PIECE))
}

const wordsOf = (s: string): string[] => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

// ---- the tool's own syntax (never page text) ----
const ROLES = new Set(
  'alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img image insertion link list listbox listitem log main marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox section separator slider spinbutton status strong subscript superscript switch tab table tablist tabpanel term text textbox time timer toolbar tooltip tree treegrid treeitem statictext labeltext linebreak iframe webarea rootwebarea details summary mark'.split(' '),
)
const TOOL_BRACKET = /^(?:ref=[a-z]+\d+|level=\d+|checked|indeterminate|pressed|mixed|disabled|expanded|collapsed|required|selected|scrollable|cursor=pointer|click toggles a hidden checkbox)$/i
const SCROLL_WORDS = new Set('page pages position above below scrolled scroll pixels pixel px left right top bottom of more to up down percent at viewport remaining the in'.split(' '))
const FRAMING_WORDS = new Set(['opened', 'tab', 'navigated', 'to', 'loaded', 'new', 'in', 'the', 'switched'])
/** whole lines the snapshot / navigation tools print themselves, from fixed templates (cdp/observer/page-geometry.ts, cdp/snapshot/view.ts): never page text (a page's brackets are neutralised, it cannot print a line that starts with one) */
const TOOL_LINES: RegExp[] = [
  /^\s*\[Page position: [\d.]+ pages above, [\d.]+ pages below\]\s*$/,
  /^\s*\[Page position: [\d.]+ pages above, [\d.]+ pages below \(the page is [\d.]+ pages tall, you are at \d+%, (?:the whole page fits on the screen|top of the page|bottom of the page|middle of the page); one page = one screen\)\.(?: More content below: scroll down to reveal it, and do not conclude something is not on the page while pages remain below\.)?\]\s*$/,
  /^\s*\[\d+ controls? (?:is|are) not listed: something \(a dialog, banner or panel\) is painted over (?:it|them)\. (?:It|They) cannot be used until that is closed or dismissed, and (?:it appears|they appear) in the next page view once it is\.\]\s*$/,
  /^\s*\[\.\.\. showing lines \d+-\d+ of \d+ of this [a-z]+\. Call snapshot with more:true for the next part\. To find a fact \(a number, a date, a name\), grep with over:"content" searches all of the page's text at once; grep \(over "ax"\) finds an element and its ref\.\]\s*$/,
  /^\s*\[Long runs were collapsed \(\[expand=cN\] lines\): snapshot with expand:"cN" lists them; grep \(over "ax"\) finds a specific item; their refs already exist\.\]\s*$/,
  /^\s*\[The page was read again since this snapshot \(an action's diff\): line positions and collapsed runs may be out of date; take a new snapshot if unsure\.\]\s*$/,
  // TWIN2: the serializer's own marker lines (cdp/snapshot/render.ts HIDDEN_TEXT_MARKER: the text of the page that is hidden from the person is NOT in the snapshot, only this fixed line; cdp/snapshot/compact.ts: the collapsed-run line)
  // GUARD FIX22: the grep tool's own answer when nothing matched (tools/observe.ts): a fixed two-word line, no page text
  /^\s*no matches\s*$/,
  // GUARD FIX22b item B: the fixed sentences of the act tool (tools/act.ts, tools/format.ts): the scroll receipt (where the page is now; no page text in it) and the three fixed answers of the page diff
  /^\s*Scrolled (?:up|down|left|right)(?: \(nothing moved: already at the edge\?\))?(?: \(now at \d+ of \d+ px, page \d+ px tall(?:; (?:end|top) reached)?\))?\.(?: Effect: (?:no change|page changed|navigated|new tab|dialog|unclear(?: \(the page keeps changing by itself, so this step's own result cannot be told; look at the page to check\))?)\.)?\s*$/, // GUARD FIX26 item 1: the act tool ends its receipt with its fixed effect sentence on the same line (tools/act-evidence.ts effectSentence): real app, a scroll between the read and the search left the read "differs"
  /^\s*no change since last snapshot\s*$/,
  /^\s*changed: \d+ added, \d+ removed\. Take a snapshot to see details\.\s*$/,
  /^\s*Take a fresh snapshot for the current state\.\s*$/,
  /^\s*-\s+text hidden from the person \(not part of the page: not shown\)\s*$/,
  /^\s*-\s+\.\.\. \d+ more [a-z]+ collapsed \((?:items \d+-\d+ of \d+, )?\d+ nodes(?:, \d+ with refs)?\) \[expand=c\d+\]\s*$/,
]
const READ_TRUNCATED = /^Content truncated: characters \d+-\d+ of \d+\. Call read again with offset \d+ to continue, (?:or use a selector, viewportOnly, or grep to narrow|or use grep over "content" for a term|or pass pages:"N-M" to jump to other pages)\.$/
const READ_END = /^\(characters \d+-\d+ of \d+: the end\.\)$/
const READ_UNSEEN = /^\(\d+ piece\(s\) of text the person cannot see were left out of this page\.\)$/
const READ_SELECTOR = /^\[\d+ elements match the selector(?:; the first \d+ are shown)?\]$/
/**
 * GUARD FIX22b item B (RULED 11 Dec 2026): what the `read` tool adds to a page's markdown that is NOT page text, taken off before the comparison, and only where the tool puts it: the notes it APPENDS (truncation,
 * "the end", the unseen-text count) are only the tool's when they are the LAST lines of the result (a page's own line that looks like one, anywhere else, stays compared); the selector count is its FIRST line; the
 * markdown writes every ordered-list item with the literal marker "1. " (a fixed digit of the tool, never the page's number). Pure.
 */
export function stripReadSyntax(text: string): string {
  const rows = text.split('\n')
  for (;;) {
    const last = rows[rows.length - 1]?.trim()
    if (last === undefined) break
    if (last === '' || READ_TRUNCATED.test(last) || READ_END.test(last) || READ_UNSEEN.test(last)) rows.pop()
    else break
  }
  if (rows.length > 0 && READ_SELECTOR.test(rows[0]!.trim())) rows.shift()
  return rows.map((r) => r.replace(/^(\s*)1\. /, '$1')).join('\n')
}
/**
 * RES12 (1) (RULED 13 Dec 2026, the team: "nothing was cut"): the RAW tool result (before stripReadSyntax) says the page side hit a cap: the read tool's truncation note, a read that starts after the first
 * character, a selector read that shows only its first matches, a snapshot or diff that shows only its first lines / part, a clamped line. Searched anywhere in the text: a page line that imitates a note only
 * takes the tolerant proof away (stricter). Pure.
 */
export function resultWasCut(raw: string): boolean {
  if (/Content truncated: characters \d+-\d+ of \d+\./u.test(raw)) return true
  if (/the first \d+ are shown\]/u.test(raw) || /showing the first (?:\d+ of \d+ lines|part)/iu.test(raw) || raw.includes('... [truncated]')) return true
  for (const m of raw.matchAll(/\(characters (\d+)-\d+ of \d+: the end\.\)/gu)) if (Number(m[1]) > 0) return true
  return false
}
/**
 * GUARD FIX22b item B: the page diff the `act` tool returns after a step (tools/format.ts formatDiffText over snapshot/diff.ts): every line carries a gutter ("+ ", "- ", "  ") before the snapshot line, and gaps are one
 * "…" line. The gutter and the gap marker are the tool's; what follows is a snapshot line like the snapshot tool's. Pure.
 */
export function stripDiffGutters(diff: string): string {
  return diff
    .split('\n')
    .filter((l) => l.trim() !== '…')
    .map((l) => (/^[-+ ] /.test(l) ? l.slice(2) : l))
    .join('\n')
}
/** TWIN2: the position marker the serializer appends to a line of a long list (cdp/snapshot/compact.ts withOrd): "(item 3 of 13)", digits only, once, at the end of the line */
const ORD_SUFFIX = /\s\(item \d+ of \d+\)\s*$/
/**
 * TWIN2: the facts the serializer appends to a form control "(type=search placeholder="Where" options=77)" (cdp/observer/field-facts.ts). The KEY WORDS are the tool's; a VALUE is the tool's only for the keys whose value is a
 * fixed shape (the control kind, a count, a number, a flag). Every other value (the placeholder, a pattern, an accept list, a data-mask) is the page's own text and stays compared. Returns the page's part, or undefined when `b`
 * is not made of such pairs only (then all of it stays compared).
 */
const FACT_PAIR = /(?:^|\s)([a-z][a-z-]*)=("(?:[^"\\]|\\.)*"|\S+)/gy
const FACT_FIXED: Record<string, RegExp> = {
  type: /^[a-z-]{2,20}$/,
  format: /^[a-z]{2,4}(?:[-/:. ][a-z]{2,4}){0,3}$/i,
  min: /^[\d.:/-]{1,12}$/,
  max: /^[\d.:/-]{1,12}$/,
  minlength: /^\d{1,4}$/,
  maxlength: /^\d{1,4}$/,
  step: /^[\d.]{1,8}$|^any$/,
  multiple: /^true$/,
  readonly: /^true$/,
  options: /^\d{1,4}$/,
  value: /^[#\w.-]{1,12}$/,
  inputmode: /^[a-z]{3,10}$/,
  'aria-autocomplete': /^(?:none|inline|list|both)$/,
}
function fieldFactsResidual(b: string): string | undefined {
  const src = b.trim()
  if (!src) return undefined
  FACT_PAIR.lastIndex = 0
  const keep: string[] = []
  let at = 0
  let n = 0
  for (;;) {
    FACT_PAIR.lastIndex = at
    const m = FACT_PAIR.exec(src)
    if (!m) break
    at = FACT_PAIR.lastIndex
    n++
    const key = m[1]!
    const raw = m[2]!
    const fixed = FACT_FIXED[key]
    if (fixed && fixed.test(raw)) continue
    if (!fixed && key !== 'placeholder' && key !== 'pattern' && key !== 'accept' && key !== 'list' && key !== 'autocomplete' && key !== 'data-mask' && key !== 'data-inputmask') return undefined // not a facts group: all of it stays compared
    keep.push(raw.startsWith('"') ? splitQuoted(raw).quoted.join(' ') : raw)
  }
  if (n === 0 || at < src.length) return undefined
  return keep.join(' ')
}
const SAME_NOTE = ' (this address was already open in this tab; no new tab was opened)'
const SNAPSHOT_LINE =/^\s*-\s+([A-Za-z][A-Za-z-]*)((?:\s+"(?:[^"\\]|\\.)*")?)(.*)$/

/** the text of the JSON-quoted pieces of a string and the rest, in two lists */
function splitQuoted(s: string): { quoted: string[]; rest: string } {
  const quoted: string[] = []
  const rest = s.replace(/"((?:[^"\\]|\\.)*)"/g, (_m, q: string) => {
    let v = q
    try {
      v = JSON.parse(`"${q}"`) as string
    } catch {
      /* keep raw */
    }
    quoted.push(v)
    return ' '
  })
  return { quoted, rest }
}

interface Piece {
  text: string
  /** part of the page's ordinary lines (the order check applies) */
  ordered: boolean
  /** RES24: a tree line's text runs, each one string of the page (the node's name, each quoted value, its text after the colon): a word pair is taken inside one and across neighbours (RES25) */
  runs?: string[]
  /** RES25: a tree line's indent (its parent: the nearest line above with a smaller one) */
  indent?: number
  /** RES27: per run, whether it begins at a container's cut (a descendant's name sits there) */
  cuts?: boolean[]
  /** RES27: a tree line's own text (its name and values, uncut): a child whose text sits in it is a piece of it, not a neighbour of its end */
  own?: string
}

/**
 * Everything of the page text the model reads that is NOT the tool's own syntax, line by line, as pieces of plain text. A line that is not a snapshot line is page text as a whole.
 */
export function pageSegments(text: string, includeTargets = true): string[] {
  return piecesOf(text)
    .filter((p) => includeTargets || p.ordered)
    .map((p) => p.text)
}

/**
 * RES24: in a tree result, the names of every node shown BELOW each line (deeper indent, up to the next line at the same or a lower indent), the renderer's cut ("...") taken off. A container's name is computed
 * from its contents (a cell, a paragraph with links): where a descendant's name sits in it is a node boundary.
 */
function descendantNames(rows: readonly string[]): string[][] {
  const out: string[][] = rows.map(() => [])
  const open: Array<{ n: number; indent: number }> = []
  for (let n = 0; n < rows.length; n++) {
    const raw = rows[n]!.replace(ORD_SUFFIX, '')
    const m = SNAPSHOT_LINE.exec(raw)
    if (!m || TOOL_LINES.some((re) => re.test(raw))) continue
    const indent = raw.length - raw.trimStart().length
    while (open.length && open.at(-1)!.indent >= indent) open.pop()
    const names = (m[2] ? splitQuoted(m[2]).quoted : []).map((q) => q.replace(/\.\.\.$/u, '').trim()).filter((q) => /[\p{L}\p{N}]/u.test(q))
    for (const a of open) out[a.n]!.push(...names)
    open.push({ n, indent })
  }
  return out
}
/** RES24: a run cut wherever one of these names begins or ends in it */
function cutAtNames(run: string, names: readonly string[]): string[] {
  if (!names.length) return [run]
  const at = new Set<number>()
  for (const name of names) for (let i = run.indexOf(name); i >= 0; i = run.indexOf(name, i + 1)) at.add(i).add(i + name.length)
  const cuts = [...at].sort((x, y) => x - y)
  const out: string[] = []
  let from = 0
  for (const c of cuts) {
    out.push(run.slice(from, c))
    from = c
  }
  out.push(run.slice(from))
  return out.filter((r) => /[\p{L}\p{N}]/u.test(r))
}

function piecesOf(text: string, framing = true, treeRoles = false): Piece[] {
  const out: Piece[] = []
  const rows = text.split('\n')
  const below = treeRoles ? descendantNames(rows) : undefined
  for (let n = 0; n < rows.length; n++) {
    let raw = rows[n]!
    if (/^\s*-\s+[A-Za-z]/.test(raw)) raw = raw.replace(ORD_SUFFIX, '')
    if (TOOL_LINES.some((re) => re.test(raw))) continue // TWIN2: before the snapshot-line parse: the marker lines start like one
    const target = /^\s*-?\s*\/url:\s*(.*)$/.exec(raw)
    if (target) {
      out.push({ text: target[1] ?? '', ordered: false })
      continue
    }
    const m = SNAPSHOT_LINE.exec(raw)
    if (m) {
      const role = m[1]!.toLowerCase()
      // RES21: in the accessibility-tree result of the snapshot renderer (tree = true: snapshot / navigate / tab open) the word in the role position is ALWAYS the renderer's: Chromium's computed role
      // ("ListMarker", "LayoutTableCell", "LabelText" ...), never page text (a page's words reach a tree line only inside its quotes or after its colon); elsewhere only the fixed role list is the tool's
      const toolRole = treeRoles || ROLES.has(role)
      const afterName = m[3] ?? ''
      const nameQuoted = m[2] ? splitQuoted(m[2]).quoted.join(' ') : ''
      // text after the first colon is page text (a value or "- paragraph: words"); before it is the tool's attribute area
      const colon = afterName.indexOf(':')
      const attrs = colon >= 0 ? afterName.slice(0, colon) : afterName
      const tail = colon >= 0 ? afterName.slice(colon + 1) : ''
      const tq = splitQuoted(tail)
      let toolArea = attrs
      let residual = ''
      // brackets and parentheses of the attribute area: only the fixed markers are the tool's
      toolArea = toolArea.replace(/\[([^\]]*)\]/g, (_x, b: string) => {
        if (TOOL_BRACKET.test(b.trim())) return ' '
        if (/^Page position:/i.test(b.trim()) && wordsOf(b).every((w) => SCROLL_WORDS.has(w) || /^\d+$/.test(w))) return ' '
        residual += ` ${b}`
        return ' '
      })
      toolArea = toolArea.replace(/\(([^)]*)\)/g, (_x, b: string) => {
        if (wordsOf(b).every((w) => SCROLL_WORDS.has(w) || /^\d+$/.test(w))) return ' '
        const facts = fieldFactsResidual(b)
        if (facts !== undefined) {
          residual += ` ${facts}`
          return ' '
        }
        residual += ` ${b}`
        return ' '
      })
      const aq = splitQuoted(toolArea)
      const pieces = [toolRole ? '' : m[1]!, nameQuoted, ...aq.quoted, residual, aq.rest, ...tq.quoted, tq.rest]
      const joined = pieces.join(' ').replace(/\s+/g, ' ').trim()
      // RES27: each run remembers whether it begins at a cut where a descendant's name sits (`cut`) or at the start of a part of the line
      const cutRuns = [toolRole ? '' : m[1]!, ...(m[2] ? splitQuoted(m[2]).quoted : []), ...aq.quoted, residual, aq.rest, ...tq.quoted, tq.rest].flatMap((r) => cutAtNames(r, below?.[n] ?? []).map((c, k) => ({ c, cut: k > 0 }))).filter((x) => wordsOf(x.c).length)
      if (wordsOf(joined).length) out.push({ text: joined, ordered: true, runs: cutRuns.map((x) => x.c), cuts: cutRuns.map((x) => x.cut), ...(treeRoles ? { indent: raw.length - raw.trimStart().length, own: joined } : {}) })
      continue
    }
    // tool framing before the tree: "Opened tab t3: "Title" https://address", "[Page position: ...]"
    // GUARD FIX28 (R8-03, RULED 11 Dec 2026): position-bound: only the FIRST line of a result the tool framed (navigate / tab open / snapshot), never a later line, a `read` line or a grep line: a page line that imitates it keeps its address and its order
    if (framing && n === 0 && /^\s*(?:Opened tab|Navigated|Switched to tab|Loaded)\b/i.test(raw)) {
      const q = splitQuoted(raw.split(SAME_NOTE).join(' ').replace(/^(\s*Navigated) \((?:url|back|forward|reload)\) to\b/i, '$1 to'))
      const rest = q.rest
        .replace(/\bhttps?:\/\/\S+/gi, ' ')
        .split(/\s+/)
        .filter((w, k, all) => !(FRAMING_WORDS.has(w.replace(/[^A-Za-z]/g, '').toLowerCase()) || /^t[a-z0-9-]*\d+:?$/i.test(w) || /^tab-?\d+:?$/i.test(w) || (k > 0 && /^tab$/i.test(all[k - 1]!) && /^[a-z0-9_-]{2,40}:?$/i.test(w)))) // R101 green (LBL-5): the tab id the tool wrote right after "tab" is the tool's own token (any characters of an id), never page text; the quoted title stays compared
        .join(' ')
      const joined = `${q.quoted.join(' ')} ${rest}`.trim()
      if (wordsOf(joined).length) out.push({ text: joined, ordered: false })
      continue
    }
    if (wordsOf(raw).length) out.push({ text: raw, ordered: true })
  }
  return out
}

/**
 * GUARD FIX22b R7-04 (REVIEW7, RULED 11 Dec 2026): is EVERY piece of this result (each line of page text the tool did not write, and every other string of the result) token for token a contiguous run of the twin's own
 * words? The strict token and word-order checks of compareToTwin let a line pass that is spliced from two places of the twin (each word, each three-word window is there, the line is not); a PARTIAL result (a grep, the
 * diff of a scroll) of a document this run already proved is held to this as well. A piece cut off by an ellipsis must be the beginning of a run. Pure.
 */
export function linesInTwin(pageText: string, twinText: string, otherStrings: readonly string[] = [], opts: { framing?: boolean } = {}): boolean {
  const twin = cut(twinText).tokens
  if (twin.length === 0) return false
  const flat = ` ${twin.join(' ')} `
  const runIn = (txt: string): boolean => {
    const { tokens, prefixLast } = cut(txt)
    if (tokens.length === 0) return true
    const probe = ` ${tokens.join(' ')}`
    return prefixLast ? flat.includes(probe) : flat.includes(`${probe} `)
  }
  const pieces = piecesOf(pageText, opts.framing !== false)
  for (const p of pieces) if (!runIn(p.text)) return false
  for (const o of otherStrings) if (typeof o === 'string' && o && !runIn(o)) return false
  // GUARD FIX28 (R8-04): a one- or two-word line is bound to its own place (the neighbouring lines of this result), not accepted wherever its words occur
  const ord = pieces.filter((p) => p.ordered)
  const idx = indexTwin(wordsOf(twinText))
  for (const p of ord) if (!shortLineBound(ord, p, idx)) return false
  return true
}

/** the words of an ordered piece as the order check reads them: a last word cut off by an ellipsis is only a beginning, so it is left out */
function orderWords(text: string): string[] {
  return wordsOf(text.replace(/\s*\S*(?:\.\.\.|…)\s*$/u, ' '))
}

/** the twin's words, and where each word occurs (built once per comparison) */
interface TwinWords {
  tw: readonly string[]
  at: ReadonlyMap<string, readonly number[]>
}
function indexTwin(tw: readonly string[]): TwinWords {
  const at = new Map<string, number[]>()
  tw.forEach((w, i) => {
    const l = at.get(w)
    if (l) l.push(i)
    else at.set(w, [i])
  })
  return { tw, at }
}
/** how far from a short line its neighbouring line's word may stand in the twin: the twin text carries the link addresses and attribute values between two links, so the neighbour is looked for in a window, not only next to the line */
const PLACE_WINDOW = 12

/**
 * GUARD FIX28 (R8-04, REVIEW8, RULED 11 Dec 2026): a short line (one or two words) of the page passes only at its OWN PLACE in the twin: the word the line before it ends with must stand just before it, and the word the line
 * after it begins with just after it (within PLACE_WINDOW words: the twin text has the link addresses in between), at one and the same occurrence of the line in the twin ("Inbox" / "5" is not "4" / "5" of a pagination).
 * A side with no neighbouring line (the first or last line of the result), or whose neighbour is a script written without spaces, binds nothing on that side. A short line with no neighbour at all cannot be placed:
 * not proven (a grep of one short line). A line of three words or more is not short: the order check and the strict token check decide it as before. Pure.
 */
function shortLineBound(ord: readonly Piece[], piece: Piece, twin: TwinWords): boolean {
  const own = orderWords(piece.text)
  if (own.length === 0 || own.length >= 3 || UNSPACED.test(piece.text)) return true
  const at = ord.indexOf(piece)
  if (at < 0) return true
  const side = (q: Piece | undefined, last: boolean): string | undefined => {
    if (!q || UNSPACED.test(q.text)) return undefined
    const w = orderWords(q.text)
    return last ? w[w.length - 1] : w[0]
  }
  if (!ord[at - 1] && !ord[at + 1]) return false
  const before = side(ord[at - 1], true)
  const after = side(ord[at + 1], false)
  for (const j of twin.at.get(own[0]!) ?? []) {
    if (own.length === 2 && twin.tw[j + 1] !== own[1]) continue
    if (before !== undefined && !twin.tw.slice(Math.max(0, j - PLACE_WINDOW), j).includes(before)) continue
    const end = j + own.length
    if (after !== undefined && !twin.tw.slice(end, end + PLACE_WINDOW).includes(after)) continue
    return true
  }
  return false
}
/** Compares the page text (and every other string of the result the model reads) with the plain text of the anonymous twin. */
/**
 * `opts.minWords` (GUARD FIX22): the least number of words in common that "the same document" needs. Default MIN_WORDS (a first proof of a page). ONLY a later read of a document THIS run already proved
 * the same (policy: dispatcher compareTwin, same tab, same address) passes less (a grep returns a few lines): every other rule here is unchanged (zero uncovered words, the twin's word order).
 */
/** QA only (ACIRA_QA_TWIN_DEBUG=1, a development / test run): the QA log lists more of the page's differing segments (still never shown to anyone) */
const OPEN_MAX = process.env.ACIRA_QA_TWIN_DEBUG === '1' ? 80 : 6
const OPEN_CHARS = process.env.ACIRA_QA_TWIN_DEBUG === '1' ? 140 : 50
export function compareToTwin(pageText: string, twinText: string, otherStrings: readonly string[] = [], opts: { minWords?: number; framing?: boolean } = {}): TwinComparison {
  const twin = cut(twinText).tokens
  if (twin.length === 0) return { same: false, words: 0, uncovered: 0, why: 'twin_empty' }
  const have = new Set(twin)
  const flat = ` ${twin.join(' ')}`
  let common = 0
  let uncovered = 0
  const open: string[] = []
  const check = (txt: string): void => {
    const { tokens, prefixLast } = cut(txt)
    let miss = 0
    tokens.forEach((t, i) => {
      const ok = have.has(t) || (prefixLast && i === tokens.length - 1 && flat.includes(` ${t}`))
      if (ok) common++
      else miss++
    })
    uncovered += miss
    if (miss && open.length < OPEN_MAX) open.push(txt.slice(0, OPEN_CHARS))
  }
  const pieces = piecesOf(pageText, opts.framing !== false)
  for (const p of pieces) check(p.text)
  for (const s of otherStrings) if (typeof s === 'string' && s) check(s)
  // order: the page's ordinary lines follow the twin's words (no allowance)
  const tw = wordsOf(twinText)
  const twinIdx = indexTwin(tw)
  const grams = new Set<string>()
  for (let i = 0; i + 2 < tw.length; i++) grams.add(`${tw[i]} ${tw[i + 1]} ${tw[i + 2]}`)
  const flatWords = ` ${tw.join(' ')} `
  const ordered = pieces.filter((x) => x.ordered)
  for (const p of pieces) {
    if (!p.ordered) continue
    const w = wordsOf(p.text.replace(/\s*\S*(?:\.\.\.|…)\s*$/u, ' '))
    if (!w.length) continue
    if (!shortLineBound(ordered, p, twinIdx)) {
      // GUARD FIX28 (R8-04): a short line out of its own place in the twin (see shortLineBound)
      uncovered += w.length
      if (open.length < 6) open.push(`place: ${p.text.slice(0, 40)}`)
      continue
    }
    if (w.length < 3) {
      if (!flatWords.includes(` ${w.join(' ')} `) && !UNSPACED.test(p.text)) {
        uncovered += w.length
        if (open.length < OPEN_MAX) open.push(`order: ${p.text.slice(0, OPEN_CHARS)}`)
      }
      continue
    }
    if (UNSPACED.test(p.text)) continue // the 3-character pieces above already hold every piece of an unspaced script
    const covered = new Array<boolean>(w.length).fill(false)
    for (let i = 0; i + 2 < w.length; i++) if (grams.has(`${w[i]} ${w[i + 1]} ${w[i + 2]}`)) covered[i] = covered[i + 1] = covered[i + 2] = true
    const bad = covered.filter((c) => !c).length
    if (bad) {
      uncovered += bad
      if (open.length < OPEN_MAX) open.push(`order: ${p.text.slice(0, OPEN_CHARS)}`)
    }
  }
  if (common < Math.max(0, opts.minWords ?? MIN_WORDS)) return { same: false, words: common, uncovered, why: uncovered ? 'differs' : 'too_little_text', ...(uncovered ? { open } : {}) }
  return uncovered === 0 ? { same: true, words: common, uncovered, why: 'same' } : { same: false, words: common, uncovered, why: 'differs', open }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// RES12 (RULED 13 Dec 2026, the team): the TOLERANT proof, for the agent's web SEARCH to the fixed search providers only (runtime/dispatcher.ts tolerantSearchOpen). The strict comparison above says "differs" on ONE
// uncovered word or 3-gram order, and the live web is never that exact. Measured 13 Dec 2026 (the real twin fetcher against a real Chromium page text; share of the page's informative words present in the twin):
//
//   page shape                      | in twin | what differs
//   --------------------------------+---------+-------------------------------------------------------------
//   encyclopedia article            |  97.8 % | digit grouping "362600" vs "362,600", infobox values
//   portal main page                |  96.8 % | live counters ("248,306 active editors"), featured / news blocks
//   docs page                       | 100   % | word ORDER only (the strict 3-gram check failed)
//   code-host README                |  89.4 % | star / fork counts, the latest commit line
//   government page                 |    -    | twin refused (address): no proof
//
// So "differs" is the normal state of a public page and is not evidence of anything private. What a signed-in page adds is a small RESIDUE of tokens the anonymous twin lacks (a name, a balance, an order number): the
// page is public EXCEPT that residue, which stays private. Pure.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
/** the share of the page's distinct informative tokens the twin must contain (measured 89.4 % to 100 % on public pages; a login wall or another page is far below) */
export const TOLERANT_MIN_COVERAGE = 0.85
/**
 * EFF-U8 (RULED 14 Dec 2026 by the team): a page read with cookies whose twin was fetched (200, no redirect) and DIFFERS stays merely UNPROVEN (never public) instead of proven private when the twin still holds at least
 * this share of the page's distinct informative tokens and every sign-in fact is false: a personalised public page differs a little from its cookie-less copy, a signed-in-only page differs fundamentally (a login wall
 * measured far below TOLERANT_MIN_COVERAGE). Below the tolerant proof's own 0.85 (which also bounds the residue) and at the team's floor of 0.7.
 */
export const UNPROVEN_TWIN_MIN_COVERAGE = 0.7
/**
 * the most distinct residue tokens a page may have (RULED 13 Dec 2026, the team, security review: at most 25 AND at most 15 % of the page's tokens). What a signed-in page adds is a handful of values; a page with
 * more differing tokens is a different page: no proof, i.e. today's behaviour.
 */
export const TOLERANT_MAX_RESIDUE = 25
/** the residue may also be at most this share of the page's distinct informative tokens (checked on its own, next to TOLERANT_MIN_COVERAGE) */
export const TOLERANT_MAX_RESIDUE_SHARE = 0.15
/**
 * the twin's text may be at most this many times the page's text (RULED: "no longer than 3x"): a giant word-list twin proves nothing. Counted in DISTINCT informative tokens: the twin comes back as two renderings of
 * the same document (its plain text and the read tool's form with link addresses, twin.ts), a repeated word adds no coverage, and the vocabulary is what a word list needs. No slack.
 */
export const TOLERANT_TWIN_FACTOR = 3
/** the least distinct informative tokens a page needs for its coverage to mean anything (fewer: no proof) */
export const TOLERANT_MIN_TOKENS = 40
/** the most neighbouring-token pairs one page may have that its twin lacks: above it the proof fails (a cut list would let a pair through) */
export const TOLERANT_MAX_PAIRS = 20_000
/**
 * RES16: one exception, measured on a real article: a `read` cut ONLY by its own paging (readPagingOf: the tool's structured length, its exact note) is a PART of one document, compared with the twin-size bound scaled
 * to the whole document (docScale) and with the residue bound held per document across its parts (the dispatcher).
 * A twin cut at TWIN_MAX_BYTES by the transport, a read the tool cut (resultWasCut), or a result with more strings than were compared, gives NO proof (RULED: "nothing was cut"): the caller checks those
 * (runtime/dispatcher.ts compareTwin), this function only compares what it is given.
 */
export interface TolerantProof {
  /** the proof holds: coverage and residue size within the limits above */
  ok: boolean
  /** which limit failed ('ok' when none) */
  why: 'ok' | 'too_few_tokens' | 'twin_too_large' | 'coverage' | 'residue' | 'pairs_cap'
  coverage: number
  tokens: number
  /** the page's informative tokens the twin does not contain (normalised): they stay private */
  residue: string[]
  /** the digit-containing tokens the twin DOES contain (so a composed number can be told from a made-up one) */
  publicNumbers: string[]
  /**
   * RES12 (b): the pairs of neighbouring tokens ("a b") the page has and the twin does NOT. Tokens present in both but apart in the twin ("rose" "hill" of a name the page shows together) are residue as a PAIR: a composed
   * query that puts them next to each other is held. RES14 F2: pairs within TOLERANT_PAIR_WINDOW (adjacent or one token between), kept unordered ("a b", a < b). RES24: taken inside one text run of the view only,
   * and kept only when the twin never shows the two near each other (either order, anywhere).
   */
  residuePairs: string[]
  /** RES27 (A): for each residue pair (same index), where it was taken and in which view, as a code ("child:s", "line:r"; PairWhere + r read / s tree): kinds only, never words */
  pairWhere: string[]
}

/** case, compatibility forms, and digit grouping ("362,600" / "362 600" / "362.600" / "362'600" between groups of three) normalised; split on anything that is not a letter or digit (whitespace, punctuation) */
/** RES21: the renderer's own cut (`${text.slice(0, N)}...`, cdp/snapshot/render.ts): the word right before it is a cut word; it is taken out of the text when a twin word begins with it (it is that word's public start) */
function cutWordsCovered(text: string, twinToks: readonly string[]): string {
  const starts = new Set<string>()
  return text.replace(/([\p{L}\p{N}]+)\.\.\.(?=["\s]|$)/gu, (whole, word: string) => {
    const toks = tolerantTokens(word)
    const cut = toks.at(-1)
    if (!cut || toks.length !== 1) return whole
    if (starts.has(cut) || twinToks.some((t) => t.length > cut.length && t.startsWith(cut))) {
      starts.add(cut)
      return ' '
    }
    return whole
  })
}

export function tolerantTokens(text: string): string[] {
  const t = text.normalize('NFKC').toLowerCase().replace(/(?<=\d)[,\u202f\u00a0\u2009.'\u2019_](?=\d{3}(?!\d))/gu, '').replace(/(?<=\d) (?=\d{3}(?!\d))/gu, '')
  // RES14 F1: look-alike Cyrillic / Greek letters folded to Latin (policy/tokens.ts, the codebase's one confusables map), the same on the page, the twin and the query
  return t.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(foldConfusables)
}
/** RES14 F2: two tokens of a text near each other (adjacent, or one token between). `exact` keeps the order and the distance (the page is compared with the twin on it: strict as before);
 *  `key` is the unordered pair the query check looks up (either order, any distance up to the window) */
function nearPairs(toks: readonly string[]): Array<{ exact: string; ord: string; key: string }> {
  const out: Array<{ exact: string; ord: string; key: string }> = []
  for (let i = 0; i < toks.length; i++) {
    for (let d = 1; d <= TOLERANT_PAIR_WINDOW && i + d < toks.length; d++) {
      const a = toks[i]!
      const b = toks[i + d]!
      if (a !== b) out.push({ exact: `${d} ${a} ${b}`, ord: `${a} ${b}`, key: unorderedPair(a, b) })
    }
  }
  return out
}
/**
 * RES24: one line of a view cut at the markdown / table syntax the read tool writes: a link's or image's text and its address are two runs (and two links side by side are not one), a table cell, inline
 * code and bold are runs of their own, a list or heading marker at the start is none. Words inside a run keep their order; nothing is dropped from the residue check (pairs only).
 */
function syntaxRuns(line: string): { shown: string[]; addresses: string[] } {
  const cut = line
    .replace(/^\s*(?:#{1,6}|>+|[-*+]|\d{1,3}[.)])\s+/u, '\u0000')
    .replace(/!?\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))*)(?:\s+"[^"]*")?\)/gu, '\u0000$1\u0000\u0001$2\u0000')
  const runs = cut.split(/\u0000|\||`+|\*\*|__|\]\(|!?\[|\]/u).filter((r) => /[\p{L}\p{N}]/u.test(r))
  // RES25: a link's address is not shown text: it is a run of its own and no neighbour of the text around it ("[Rose](x) Hill": "Rose" and "Hill" are neighbours)
  return { shown: runs.filter((r) => !r.startsWith('\u0001')), addresses: runs.filter((r) => r.startsWith('\u0001')).map((r) => r.slice(1)) }
}
/**
 * RES24 / RES25: the runs of a view in NEIGHBOUR sequences (two consecutive runs of a sequence are neighbours: a pair across their boundary counts). One sequence per line (its shown runs in order; a
 * link's address alone); in a tree (opts.tree): a line's runs (its name cut where a descendant's name sits: the pieces on both sides of a cut are neighbours), plus [a node's last run, its direct child's
 * first run] and [a node's last run, its next sibling's first run]. RES26: outside a tree, [a line's last run, the next line's first run] (a name wrapped over a line break: "Rose\nHill").
 */
/** RES27: where a pair was taken (a kind, never the words): inside one run, neighbouring runs of a line / row, a line break, a container's cut, a node and its child, a node and its next sibling */
export type PairWhere = 'run' | 'near' | 'line' | 'cut' | 'child' | 'sibling'
interface PairSeq {
  runs: string[]
  /** kinds[i]: the boundary between runs[i] and runs[i + 1] */
  kinds: PairWhere[]
}
function pairSequences(pageText: string, otherStrings: readonly string[], twinToks: readonly string[], opts: { framing?: boolean; tree?: boolean }): PairSeq[] {
  const seqs: PairSeq[] = []
  const ofLine = (runs: readonly string[], cuts: readonly boolean[] = []): string[] => {
    const shown: string[] = []
    const kinds: PairWhere[] = []
    runs.forEach((r, j) => {
      const s = syntaxRuns(r)
      s.shown.forEach((x, k) => {
        if (shown.length) kinds.push(k === 0 && cuts[j] ? 'cut' : 'near')
        shown.push(x)
      })
      for (const a of s.addresses) seqs.push({ runs: [a], kinds: [] })
    })
    if (shown.length) seqs.push({ runs: shown, kinds })
    return shown
  }
  const link = (a: string[], b: string[], kind: PairWhere): void => {
    seqs.push({ runs: [a.at(-1)!, b[0]!], kinds: [kind] })
  }
  const bare = (s: string): string => s.replace(/\.\.\.$/u, '').trim()
  const open: Array<{ indent: number; shown: string[]; own: string; last?: { shown: string[]; inside: boolean } }> = []
  let topLast: string[] | undefined
  let lineBefore: string[] | undefined
  for (const p of piecesOf(pageText, opts.framing ?? false, opts.tree ?? false)) {
    const shown = ofLine((p.runs ?? [p.text]).map((r) => (opts.tree ? cutWordsCovered(r, twinToks) : r)), p.cuts)
    if (!opts.tree && shown.length) {
      if (lineBefore) link(lineBefore, shown, 'line')
      lineBefore = shown
    }
    if (!opts.tree || p.indent === undefined || !shown.length) continue
    while (open.length && open.at(-1)!.indent >= p.indent) open.pop()
    const parent = open.at(-1)
    const own = p.own ?? p.text
    if (parent) {
      // RES27 (B): a child whose text sits INSIDE its node's own text is a piece of it: the container's cut already pairs the words on both sides of it with the child's (those are the true neighbours);
      // the node's last words next to such a child are no neighbours a reader sees. A child whose text is not in the node's text (a node "Rose" with its child "Hill") is the node's neighbour.
      const inside = bare(own).length > 0 && parent.own.includes(bare(own))
      if (!inside) link(parent.shown, shown, 'child')
      // the same for two children both inside the node's text: the node's text between them is their neighbour (the cut); otherwise the next sibling is
      if (parent.last && !(inside && parent.last.inside)) link(parent.last.shown, shown, 'sibling')
      parent.last = { shown, inside }
    } else if (topLast) link(topLast, shown, 'sibling')
    if (!parent) topLast = shown
    open.push({ indent: p.indent, shown, own })
  }
  for (const s of otherStrings) {
    if (typeof s !== 'string') continue
    let before: string[] | undefined
    for (const line of s.split('\n')) {
      const shown = ofLine([line])
      if (!shown.length) continue
      if (before) link(before, shown, 'line')
      before = shown
    }
  }
  return seqs
}
function unorderedPair(a: string, b: string): string {
  return a < b ? `${a} ${b}` : `${b} ${a}`
}
/** RES14 F2: two words count as a pair within this many positions (adjacent = 1, one word between = 2), in either order */
export const TOLERANT_PAIR_WINDOW = 2
/** a token that carries information: a number of two digits or more, or a word of three letters or more (short common words carry none) */
export function informativeToken(t: string): boolean {
  return t.length <= 64 && (/\d/u.test(t) ? t.length >= 2 : t.length >= 3)
}

/**
 * Compares the distinct informative tokens of the page (and of every other string the model reads) with the twin's: order ignored at this level (pairs are kept for the query check). Like with like: the page text is
 * taken as the strict comparison takes it (piecesOf: the tool's own syntax, roles, refs and framing line off; every page word kept), its pieces joined in order (neighbours across two lines count as a pair: stricter).
 */
export function tolerantProof(pageText: string, otherStrings: readonly string[], twinText: string, opts: { framing?: boolean; docScale?: number; tree?: boolean } = {}): TolerantProof {
  // RES16: the page is one PART of a document of docScale times its size (a paged read: the tool's own total / shown characters); the twin is the whole document. Never below 1.
  const docScale = Number.isFinite(opts.docScale) ? Math.min(Math.max(1, opts.docScale!), 1000) : 1
  // RES26: the twin's words are read from its text unmarked (unmarkTwin: the same string as before the marks); the marks are read by the pair check only (below)
  const twinToks = tolerantTokens(unmarkTwin(twinText))
  const twin = new Set(twinToks)
  // RES21: a tree result's text is compared by its CONTENT words (names, text) only: the role word is the renderer's; a name the renderer cut short ("…absorbe...") ends in a cut word, which is covered
  // when a word of the twin begins with it (the start of a word the anonymous page shows) and stays residue otherwise
  const pageMain = opts.tree ? cutWordsCovered(piecesOf(pageText, opts.framing ?? false, true).map((p) => p.text).join('\n'), twinToks) : piecesOf(pageText, opts.framing ?? false).map((p) => p.text).join('\n')
  const strings = [pageMain, ...otherStrings].filter((s): s is string => typeof s === 'string')
  const page = new Set<string>()
  for (const s of strings) for (const t of tolerantTokens(s)) if (informativeToken(t)) page.add(t)
  const residue: string[] = []
  let covered = 0
  for (const t of page) {
    if (twin.has(t)) covered++
    else residue.push(t)
  }
  const coverage = page.size === 0 ? 0 : covered / page.size
  const twinInformative = [...twin].filter(informativeToken).length
  // RES24 / RES25 (RULED 14 Dec 2026, the team): a pair is taken inside one text run of the view (one line of prose, one node's name or value, a link's text) and across the boundary to its NEIGHBOUR
  // run (pairSequences: "| Rose | Hill |", "**Rose** Hill", "[Rose](x) Hill", a node "Rose" with its child "Hill"); never across a line join otherwise. It is private unless the twin shows the two words
  // in the SAME order within the window somewhere ("hill rose" in the twin does not make "Rose Hill" public). The page's FORM recorded thousands of public pairs before (RES23 / RES24 measurements).
  const twinPairs = new Set(nearPairs(twinToks).map((p) => p.ord))
  // RES26: also the twin as a visitor reads it: the attribute runs the twin text marks (twin.ts TWIN_ATTR_MARK: a title, an alt, a link's address) taken out of the sentence, so "Old English catt, is
  // thought" is near in the twin as on the page. Only pairs are GAINED here: the twin's words (residue, coverage, the verdict) are those of the whole text above.
  if (twinText.includes('\u001F')) for (const p of nearPairs(tolerantTokens(twinText.split('\u001F').filter((_s, i) => i % 2 === 0).join(' ')))) twinPairs.add(p.ord)
  const residuePairs = new Set<string>()
  const pairWhere = new Map<string, string>()
  const view = opts.tree ? 's' : 'r'
  let pairsCut = false
  for (const seq of pairSequences(pageText, otherStrings, twinToks, opts)) {
    // RES25: inside a run, and across the boundary to its NEIGHBOUR (the next run of the same line / table row, the piece on the other side of a container's cut, a node and its child or next sibling);
    // RES27: the window runs over the whole sequence, so "Rose Hill Road" cut around "Hill" still pairs "Rose ... Road" (one word between)
    const toks: string[] = []
    const runOf: number[] = []
    seq.runs.forEach((r, j) => {
      for (const t of tolerantTokens(r)) {
        toks.push(t)
        runOf.push(j)
      }
    })
    for (let i = 0; i < toks.length; i++) {
      for (let d = 1; d <= TOLERANT_PAIR_WINDOW && i + d < toks.length; d++) {
        const a = toks[i]!
        const b = toks[i + d]!
        if (a === b) continue
        const key = unorderedPair(a, b)
        if (twinPairs.has(`${a} ${b}`) || residuePairs.has(key)) continue
        if (residuePairs.size >= TOLERANT_MAX_PAIRS) pairsCut = true
        else {
          residuePairs.add(key)
          // RES27 (A): where it was taken (the boundary right after the first word's run), as a kind code, never the words
          pairWhere.set(key, `${runOf[i] === runOf[i + d] ? 'run' : (seq.kinds[runOf[i]!] ?? 'near')}:${view}`)
        }
      }
    }
  }
  const why: TolerantProof['why'] =
    page.size < TOLERANT_MIN_TOKENS ? 'too_few_tokens'
    : twinInformative > TOLERANT_TWIN_FACTOR * page.size * docScale ? 'twin_too_large'
    : coverage < TOLERANT_MIN_COVERAGE ? 'coverage'
    : residue.length > TOLERANT_MAX_RESIDUE || residue.length > TOLERANT_MAX_RESIDUE_SHARE * page.size ? 'residue'
    : pairsCut ? 'pairs_cap'
    : 'ok'
  const ok = why === 'ok'
  // a cut list of public numbers only makes a composed number held (stricter); residue and pairs are never cut (above)
  const publicNumbers = ok ? [...twin].filter((t) => /\d/u.test(t) && t.length >= 2 && t.length <= 40).slice(0, 20_000) : []
  return { ok, why, coverage, tokens: page.size, residue: ok ? residue : [], publicNumbers, residuePairs: ok ? [...residuePairs] : [], pairWhere: ok ? [...residuePairs].map((k) => pairWhere.get(k) ?? 'run') : [] }
}

/** a and b differ by at most one inserted, deleted or replaced character (or are equal) */
export function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1)
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}

/** what the tolerantly proven pages of a run keep private (runtime/run.ts privacy) */
export interface TolerantHeld {
  residue: ReadonlySet<string>
  publicNumbers: ReadonlySet<string>
  residuePairs: ReadonlySet<string>
  /** RES27 (A): where each residue pair was taken (TolerantProof.pairWhere), for the step's diagnostic code only */
  pairWhere?: ReadonlyMap<string, string>
}
/** a run of digits split only by spaces / punctuation ("48 21", "4-8-2-1", "4.821"): the digits, joined */
/**
 * RES16: a `read` result cut ONLY by the read tool's own paging: its last line is exactly the tool's paging note ("Content truncated: characters S-E of N. Call read again with offset E ..." or
 * "(characters S-E of N: the end.)"), N is the tool's structured `contentLength`, the text before the note is exactly E - S characters, and the structured `nextOffset` is E when the note says more follows.
 * Returns the result without that note (still checked for every other cut) and the shown / total characters; undefined = not a plain paged read (a cut stays a cut). Pure.
 */
export function readPagingOf(raw: string, data: unknown): { rest: string; shown: number; total: number } | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const d = data as { contentLength?: unknown; nextOffset?: unknown }
  if (typeof d.contentLength !== 'number' || !Number.isInteger(d.contentLength)) return undefined
  const m = /\n(?:Content truncated: characters (\d+)-(\d+) of (\d+)\. Call read again with offset (\d+) to continue, [^\n]*|\(characters (\d+)-(\d+) of (\d+): the end\.\))$/u.exec(raw)
  if (!m) return undefined
  const more = m[1] !== undefined
  const start = Number(more ? m[1] : m[5])
  const end = Number(more ? m[2] : m[6])
  const total = Number(more ? m[3] : m[7])
  if (total !== d.contentLength || end <= start || end > total) return undefined
  if (more ? Number(m[4]) !== end || d.nextOffset !== end : end !== total || start === 0) return undefined
  const rest = raw.slice(0, m.index)
  if (rest.length !== end - start) return undefined
  return { rest, shown: end - start, total }
}

/**
 * RES28: a `snapshot` result is one chunk of the page's outline (tools/snapshot-present.ts: 8,000 tokens by default, the rest by `more`). Its share of the whole document, from the tool's own structured `stats`
 * (fullTokens: the whole outline; shownTokens: this chunk), never from page text: fullTokens / shownTokens (>= 1). undefined when the fields are missing or inconsistent (no share known: the view is judged
 * against the whole copy, as before). Pure.
 */
export function snapshotShareOf(data: unknown): number | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const st = (data as { stats?: unknown }).stats
  if (typeof st !== 'object' || st === null) return undefined
  const { fullTokens, shownTokens } = st as { fullTokens?: unknown; shownTokens?: unknown }
  if (typeof fullTokens !== 'number' || typeof shownTokens !== 'number' || !Number.isInteger(fullTokens) || !Number.isInteger(shownTokens)) return undefined
  if (shownTokens <= 0 || fullTokens < shownTokens) return undefined
  return fullTokens / shownTokens
}

/** RES15: every number the "number" rule of residueInQuery looks at in these queries (a token with a digit, the joined digits of a digit run), so a caller can say which of them a public page shows. Pure. */
export function queryNumbers(queries: readonly string[]): string[] {
  const out = new Set<string>()
  for (const raw of queries) {
    for (const t of tolerantTokens(raw)) if (/\d/u.test(t)) out.add(t)
    for (const m of raw.normalize('NFKC').matchAll(DIGIT_RUN)) out.add(m[0].replace(/\D/gu, ''))
  }
  return [...out]
}
const DIGIT_RUN = /\d(?:[\s.,'’_\-/   ]*\d)+/gu

/**
 * RES12 (2) (RULED 13 Dec 2026, the team): why these composed search strings stay HELD by the residue of tolerantly proven pages (undefined = nothing of the residue). `own` = the person's own tokens (tolerantTokens
 * of their words): never residue, and a number they wrote may be sent. Held when:
 *   'residue'      a query token IS a residue token (after normalisation: case, digit grouping, punctuation);
 *   'near_residue' a query token is within one edit of a residue token, or contains a residue token of 4+ characters; RES14 F1: or the query with every non-letter / non-digit removed ("h a r t m a n n",
 *                  "hart mann") contains a residue token of 4+ characters (look-alike letters folded on both sides: tolerantTokens);
 *   'regrouped'    the digits of a digit run of the query ("48 21", "4-8-2-1") equal, contain or are one edit from the digits of a residue token;
 *   'pair'         two query tokens near each other (adjacent or one word between, either order: RES14 F2) are near each other inside one text run of the live page and NEVER so anywhere in the twin (RES24: a
 *                  name the twin shows only apart, "Rose Hill");
 *   'number'       a composed number (a token with a digit, or a digit run of single digits) is neither the person's nor one the twins show.
 * Words with none of these are not held by those pages. A paraphrase or an encoding of a residue value is NOT caught (RES8.md: the honest limit). Pure.
 */
export function residueInQuery(queries: readonly string[], own: ReadonlySet<string>, held: TolerantHeld, hit?: { pairWhere?: string }): 'residue' | 'near_residue' | 'regrouped' | 'pair' | 'number' | undefined {
  const residue = [...held.residue]
  const residueDigits = residue.map((r) => r.replace(/\D/gu, '')).filter((d) => d.length >= 2)
  const strings = queries.map((raw) => ({ toks: tolerantTokens(raw), runs: [...raw.normalize('NFKC').matchAll(DIGIT_RUN)].map((m) => ({ digits: m[0].replace(/\D/gu, ''), parts: m[0].split(/\D+/u).filter(Boolean) })) }))
  const mine = (t: string): boolean => own.has(t)
  // the order only names the reason; every check runs on every string
  for (const { toks } of strings) for (const t of toks) if (!mine(t) && held.residue.has(t)) return 'residue'
  for (const { toks } of strings) for (const t of toks) if (!mine(t) && informativeToken(t)) for (const r of residue) if (editDistanceAtMostOne(r, t) || (r.length >= 4 && t.includes(r))) return 'near_residue'
  for (const { runs } of strings) for (const { digits } of runs) if (!mine(digits)) for (const d of residueDigits) if (digits === d || (d.length >= 4 && digits.includes(d)) || editDistanceAtMostOne(d, digits)) return 'regrouped'
  // RES14 F1: the query with every character that is not a letter or digit removed (spaced letters "h a r t m a n n", a split word "hart mann") contains a residue token of 4+ characters that is not the person's own
  for (const { toks } of strings) {
    const compact = toks.join('')
    for (const r of residue) if (r.length >= 4 && !mine(r) && compact.includes(r)) return 'near_residue'
  }
  // RES14 F2: two query tokens near each other (adjacent or one word between, either order) that are near each other on the live page and not in the twin
  for (const { toks } of strings) {
    for (let i = 0; i < toks.length; i++) {
      for (let d = 1; d <= TOLERANT_PAIR_WINDOW && i + d < toks.length; d++) {
        const a = toks[i]!
        const b = toks[i + d]!
        if (a === b || (mine(a) && mine(b))) continue
        if (held.residuePairs.has(unorderedPair(a, b))) {
          if (hit) hit.pairWhere = held.pairWhere?.get(unorderedPair(a, b)) ?? 'unknown' // RES27 (A): a kind code, never the words
          return 'pair'
        }
      }
    }
  }
  for (const { toks, runs } of strings) {
    for (const t of toks) if (!mine(t) && informativeToken(t) && /\d/u.test(t) && !held.publicNumbers.has(t)) return 'number'
    for (const { digits, parts } of runs) if (!mine(digits) && parts.some((p) => p.length < 2) && !held.publicNumbers.has(digits)) return 'number'
  }
  return undefined
}
