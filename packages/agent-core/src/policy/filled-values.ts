// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 (feature 2): the values the VAULT ITSELF typed into a page (a password, a card number, an authenticator code, a mailed code, the token of a mailed sign-in link),
// remembered for as long as THEIR TAB LIVES, not for one run and not for an hour. A hostile page can copy the value of the field it was typed into everywhere a model could
// read (title, text, a tooltip, a second plain box, one element per character, the address, a dialog, the "reveal" eye turning a password box into a text box) and the copy
// stays on the page when the task ends: the next task on that tab must not see it either. Matching is by VALUE, inside the trusted layer, on every string headed to the model.
//
// What matches (all case-insensitive, so `text-transform` and a page that upper-cases it do not help): the value, its URL / JSON encodings, the value reversed, in base64 /
// base64url / hex, and the value with a few separator characters between its characters ("P a s s", "1-2-3-4-5-6", one per line). A card's security code (3-4 digits) and expiry
// are too short to match as text anywhere without hiding prices and dates: they are matched only as a standalone token (the code) or as MM/YY(YY) (the expiry).
// Agent review (17 Dec 2026): each of these also in a compatibility form (full-width, mathematical or circled letters, ligatures): the value and the text are both read in NFKC, and the
// page's own characters are masked. Invisible characters may stand between the characters of a value in any number.
// The value itself is never returned, logged or thrown; the registry is memory only and dies with the app.
//
// THE CLAIM (VAULT3, exact; the product and the docs say no more than this): the model cannot read a secret the vault FILLED (a password, a card number and expiry, an authenticator code, a mailed
// code, the token of a mailed sign-in link) through any TEXT channel or PICTURE Acira hands it: every tool result, error, log, event sentence, tab title and address, history entry, snapshot,
// read, grep, diff, dialog text, screenshot, approval picture and replay frame is checked against the values registered for the tab, in the shapes listed above, for as long as the tab lives.
// NAMED EXCEPTIONS, said plainly: (1) text DRAWN into a canvas, a video, a WebGL scene or an image is not text anywhere: no rule can match it, and a picture of such a page is only refused when
// the page ALSO has the value as text; (2) encodings other than the listed ones (a cipher, the value split over elements that are not read in order, a visual-only trick); (3) a value the
// PERSON typed themselves is not in the registry, and a card's security code is one of them (Acira never reads, stores or fills it: the person types it, so it can only be matched by shape
// if a host ever registers it, `card_csc`, and no host does); (4) a model that is handed the page by another route than Acira's tools (a hosted agent's own browser) is outside this claim.

const MIN_LEN = 4
const MAX_LEN = 256
// Agent review (RULED 17 Dec 2026 by the team): values go when their tab closes (forgetTab); this is only a safety cap on memory (the oldest value goes first beyond it).
// It replaces the old 40 tabs / 64 values per tab, which made the first tab's password readable again after a 41st tab was filled.
const MAX_VALUES = 1000
const MASK = '[REDACTED:secret]'
// Agent review P2 (17 Dec 2026): characters no reader SEES (zero-width and bidi marks, a soft hyphen, the Arabic letter mark, Hangul fillers, invisible operators, variation selectors,
// tag characters). A page may put any number of them anywhere in a mirrored value, so they are allowed in any number between its characters. Kept equal to sanitize.ts HIDDEN_CHARS
// (test/redteam/hunt-policy-vault-leaks.test.ts checks the two).
export const INVISIBLE_CLASS = '\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\uffa0\\ufff9-\\ufffb\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e007f}\\u{e0100}-\\u{e01ef}'
const INVISIBLE_ONE = new RegExp(`[${INVISIBLE_CLASS}]`, 'u')
const HID = `[${INVISIBLE_CLASS}]*`
// characters a page may put BETWEEN the characters of a mirrored value that a reader does see (spaces, line breaks, dots, bullets, slashes, dashes): a few of them, with any invisible
// ones around them. The visible class is \s without U+FEFF (an invisible one), so the two never overlap and a long run of either is read in linear time.
const VISIBLE_SEP = '[\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\u00b7\\u2022.,;:|/\\\\_*-]'
const SEP = `${HID}(?:${VISIBLE_SEP}${HID}){0,3}`

/** What kind of value: `secret` (password, card number, one-time code, link token: 4+ characters), `card_csc` (3-4 digits), `card_exp` (the expiry as typed), `link` (same as secret). */
export type FilledKind = 'secret' | 'card_csc' | 'card_exp' | 'link'

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

interface Entry {
  value: string
  kind: FilledKind
  patterns: RegExp[]
  /** Agent review (RULED 17 Dec 2026): the patterns of the NFKC form of the value (the same array when the value is already NFKC), matched against the NFKC form of the text too. */
  folded: RegExp[]
  /** The value in a form the match can start from quickly (lower-case, first 3 characters), to skip the regexes on most strings. */
  hint: string
  /** registration order over all tabs (the safety cap drops the oldest value first) */
  seq: number
}

// ---- NFKC on both sides (agent review, RULED 17 Dec 2026 by the team) ----------------------------------------------------------------------------------------------------------
// A page can show a filled value in compatibility forms (full-width letters: CSS text-transform: full-width or a script; mathematical, circled or superscript letters; ligatures):
// one NFKC fold and a reader has the value. The text is folded one code point at a time, keeping where each folded character came from, so a match masks the ORIGINAL characters.
const FOLD_CACHE = new Map<number, string>()
function foldCodePoint(cp: number, ch: string): string {
  if (cp < 0x80) return ch
  let f = FOLD_CACHE.get(cp)
  if (f === undefined) {
    f = ch.normalize('NFKC')
    if (FOLD_CACHE.size < 20_000) FOLD_CACHE.set(cp, f)
  }
  return f
}
interface FoldedText {
  text: string
  /** for each UTF-16 unit of `text`: the start and the end (exclusive) of the original character it came from */
  start: number[]
  end: number[]
}
/** The NFKC form of `text` with its index map, or undefined when folding changes nothing (plain ASCII, or text already in that form). */
function foldText(text: string): FoldedText | undefined {
  if (!/[^\x00-\x7f]/.test(text) || text.normalize('NFKC') === text) return undefined
  let out = ''
  const start: number[] = []
  const end: number[] = []
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) as number
    const len = cp > 0xffff ? 2 : 1
    const f = foldCodePoint(cp, text.slice(i, i + len))
    for (let k = 0; k < f.length; k++) {
      start.push(i)
      end.push(i + len)
    }
    out += f
    i += len
  }
  return out === text ? undefined : { text: out, start, end }
}

function compile(value: string, kind: FilledKind): RegExp[] {
  const out: RegExp[] = []
  const add = (source: string, flags: string): void => {
    try {
      out.push(new RegExp(source, flags))
    } catch {
      /* a value that cannot be compiled is covered by the others */
    }
  }
  if (kind === 'card_csc') {
    if (/^\d{3,4}$/.test(value)) add(`(?<![\\d$€£¥.,]|\\d[.,])${escapeRe(value)}(?!\\d|[.,]\\d)`, 'g')
    return out
  }
  if (kind === 'card_exp') {
    const m = /^(\d{1,2})\s*[/.-]\s*(\d{2}|\d{4})$/.exec(value.trim())
    if (m) {
      const mm = m[1]!.padStart(2, '0')
      const yy = m[2]!
      const years = yy.length === 4 ? [yy, yy.slice(2)] : [yy, `20${yy}`]
      // a slash or a hyphen only, never a dot, and never behind a currency sign or inside a number: a total such as $12.99 is not the expiry 12/99 (found in the real app, CGD-1)
      for (const y of years) add(`(?<![\\d$€£¥.,])0?${Number(mm)}\\s*[/-]\\s*${y}(?!\\d|[.,]\\d)`, 'g')
    }
    return out
  }
  const lits = new Set<string>()
  const lit = (s: string): void => {
    if (s.length >= MIN_LEN) lits.add(s)
  }
  lit(value)
  lit(value.trim())
  lit(encodeURIComponent(value))
  lit(encodeURI(value))
  lit(JSON.stringify(value).slice(1, -1))
  if (value.length >= 6) lit([...value].reverse().join(''))
  for (const s of [...lits]) add(escapeRe(s), 'gi')
  // base64 / base64url / hex are case-sensitive (their letters carry the value): matched exactly
  try {
    const raw = Buffer.from(value, 'utf8')
    const b64 = raw.toString('base64')
    for (const s of new Set([b64, b64.replace(/=+$/, ''), raw.toString('base64url')])) if (s.length >= 8) add(escapeRe(s), 'g')
    const hex = raw.toString('hex')
    if (hex.length >= 8) add(escapeRe(hex), 'gi')
  } catch {
    /* no Buffer: the literals above still apply */
  }
  // separators between the characters (a page that spells it out, or shows one character per element / line); the value's own invisible characters are not part of what is shown
  const chars = [...value.trim()].filter((ch) => !INVISIBLE_ONE.test(ch))
  if (chars.length >= 6 && chars.length <= 64 && chars.filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length >= 5) add(chars.map((ch) => escapeRe(ch)).join(SEP), 'giu')
  // P2: only invisible characters between the characters is as specific as the value itself, so it is matched at every length the literal is (and the reversed value with it)
  else if (chars.length >= MIN_LEN) add(chars.map((ch) => escapeRe(ch)).join(HID), 'giu')
  if (chars.length >= 6) add([...chars].reverse().map((ch) => escapeRe(ch)).join(HID), 'giu')
  return out
}

export class FilledValues {
  /** tab id -> its values, oldest tab first (an Map keeps insertion order). */
  private readonly byTab = new Map<string, Entry[]>()
  private seq = 0

  /** Remember a value the vault typed into this tab. A value too short to hide as text (under 4 characters) is ignored unless it is a card code or expiry. */
  register(tabId: string, value: string, kind: FilledKind = 'secret'): void {
    if (typeof value !== 'string' || !tabId) return
    const v = value.length > MAX_LEN ? value.slice(0, MAX_LEN) : value
    if ((kind === 'secret' || kind === 'link') && v.trim().length < MIN_LEN) return
    if (kind === 'card_csc' && !/^\d{3,4}$/.test(v)) return
    if (kind === 'card_exp' && !/^\d{1,2}\s*[/.-]\s*(\d{2}|\d{4})$/.test(v.trim())) return
    const list = this.byTab.get(tabId) ?? []
    if (list.some((e) => e.value === v && e.kind === kind)) return
    const patterns = compile(v, kind)
    const nfkc = v.normalize('NFKC')
    list.push({ value: v, kind, patterns, folded: nfkc === v ? patterns : compile(nfkc, kind), hint: v.trim().slice(0, 3).toLowerCase(), seq: ++this.seq })
    this.byTab.delete(tabId)
    this.byTab.set(tabId, list)
    let total = this.size
    while (total > MAX_VALUES) {
      // the oldest value over all tabs (each tab's list is in registration order, so its first entry is its oldest)
      let oldest: string | undefined
      let min = Infinity
      for (const [id, values] of this.byTab) if (values.length > 0 && (values[0] as Entry).seq < min) [oldest, min] = [id, (values[0] as Entry).seq]
      if (oldest === undefined) break
      const values = this.byTab.get(oldest) as Entry[]
      values.shift()
      total -= 1
      if (values.length === 0) this.byTab.delete(oldest)
    }
  }

  /** The tab was closed: its values are forgotten. */
  forgetTab(tabId: string): void {
    this.byTab.delete(tabId)
  }

  get size(): number {
    let n = 0
    for (const list of this.byTab.values()) n += list.length
    return n
  }

  /** True when the text shows any remembered value. */
  contains(text: string): boolean {
    return this.count(text) > 0
  }

  /** How many distinct remembered values still show in the text. */
  count(text: string): number {
    if (!text || this.byTab.size === 0) return 0
    let n = 0
    for (const e of this.entries()) if (matches(e, text)) n += 1
    return n
  }

  scrub(text: string): string {
    if (!text || this.byTab.size === 0) return text
    let out = text
    // longest values first, so a value that contains another is hidden whole
    const sorted = [...this.entries()].sort((a, b) => b.value.length - a.value.length)
    for (const e of sorted) {
      for (const re of e.folded === e.patterns ? e.patterns : [...e.patterns, ...e.folded]) {
        re.lastIndex = 0
        if (re.test(out)) {
          re.lastIndex = 0
          out = out.replace(re, MASK)
        }
      }
    }
    // NFKC on both sides: what is still in the text in a compatibility form is masked where it stands
    const f = foldText(out)
    if (!f) return out
    const spans: Array<[number, number]> = []
    for (const e of sorted) {
      for (const re of e.folded) {
        re.lastIndex = 0
        for (const m of f.text.matchAll(re)) {
          const at = m.index ?? 0
          if (m[0].length > 0) spans.push([f.start[at] as number, f.end[at + m[0].length - 1] as number])
        }
      }
    }
    if (spans.length === 0) return out
    spans.sort((a, b) => a[0] - b[0])
    let masked = ''
    let cursor = 0
    for (const [a, b] of spans) {
      if (b <= cursor) continue
      masked += out.slice(cursor, Math.max(cursor, a)) + (a >= cursor ? MASK : '')
      cursor = b
    }
    return masked + out.slice(cursor)
  }

  private *entries(): Iterable<Entry> {
    for (const list of this.byTab.values()) yield* list
  }
}

function matches(e: Entry, text: string): boolean {
  const test = (re: RegExp, t: string): boolean => {
    re.lastIndex = 0
    const hit = re.test(t)
    re.lastIndex = 0
    return hit
  }
  if (e.patterns.some((re) => test(re, text)) || (e.folded !== e.patterns && e.folded.some((re) => test(re, text)))) return true
  const f = foldText(text)
  return f !== undefined && e.folded.some((re) => test(re, f.text))
}
