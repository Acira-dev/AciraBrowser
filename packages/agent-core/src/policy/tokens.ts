// SPDX-License-Identifier: AGPL-3.0-only
// Whole-token matching for identity strings (role/name/labels/URL parts), multilingual.
//
// The BrowserOS vocabulary learned the hard way that substring matching reads "Noise Cancellation" as a cancel and
// "marketplace" as a place order. We tokenize on non-letter/non-digit boundaries and compare whole tokens. CJK has no
// word boundaries, so CJK lexicon entries are matched as substrings of the normalized text instead.

export interface Identity {
  /** Normalized whole tokens (lowercase, accents folded, camelCase split). */
  tokens: string[]
  /** tokens joined with single spaces (for CJK substring matching). */
  text: string
  /** Set for fast membership tests. */
  set: Set<string>
}

const LATIN_AND_ARABIC_MARKS = /[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/u
const FORMAT_CHARS = /\p{Cf}/gu

/** NFKC, split camelCase, lowercase, fold Latin accents / Arabic diacritics and hamza variants, drop format chars. */
export function normalizeText(input: string): string {
  let t = String(input ?? '').normalize('NFKC').replace(FORMAT_CHARS, '')
  t = t.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
  t = t.toLowerCase()
  t = t.normalize('NFD').replace(LATIN_AND_ARABIC_MARKS, '').normalize('NFC')
  t = t
    .replace(/\u00df/g, 'ss')
    .replace(/\u0131/g, 'i')
    .replace(/\u00f8/g, 'o')
    .replace(/\u00e6/g, 'ae')
    .replace(/\u0153/g, 'oe')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627') // alef variants -> alef
    .replace(/\u0649/g, '\u064a') // alef maksura -> yeh
    .replace(/\u0629/g, '\u0647') // teh marbuta -> heh
  return t
}


/** Cyrillic / Greek letters that render like Latin ones ("Pay" with a Cyrillic a). Folded when the WHOLE token can be read as ASCII. */
const CONFUSABLE_MAP: Record<string, string> = {
  '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0443': 'y', '\u0456': 'i', '\u0458': 'j',
  '\u0455': 's', '\u0501': 'd', '\u04bb': 'h', '\u051b': 'q', '\u051d': 'w', '\u0491': 'r', '\u043a': 'k', '\u043c': 'm', '\u0442': 't',
  '\u043d': 'h', '\u0432': 'b', '\u0433': 'r', '\u0438': 'u', '\u0437': '3', '\u0431': '6',
  '\u03b1': 'a', '\u03b2': 'b', '\u03b5': 'e', '\u03b9': 'i', '\u03ba': 'k', '\u03bd': 'v', '\u03bf': 'o', '\u03c1': 'p', '\u03c4': 't',
  '\u03c5': 'u', '\u03c7': 'x', '\u03b3': 'y', '\u03b7': 'n', '\u03c9': 'w', '\u03bc': 'u',
}
// Agent review P4 (17 Dec 2026): Latin small capitals and IPA letters ("P\u1d00y now"), Armenian ("B\u057dy") and Cherokee ("\u13a2ransfer") look-alikes, keyed by their LOWER-case form
// (tokens are lower-cased before folding: a Cherokee capital becomes its small letter). Folded on the same terms: only when the whole token becomes ASCII.
const MORE_CONFUSABLES: Record<string, string> = {
  '\u1d00': 'a', '\u0299': 'b', '\u1d04': 'c', '\u1d05': 'd', '\u1d07': 'e', '\ua730': 'f', '\u0262': 'g', '\u029c': 'h', '\u026a': 'i', '\u1d0a': 'j', '\u1d0b': 'k',
  '\u029f': 'l', '\u1d0d': 'm', '\u0274': 'n', '\u1d0f': 'o', '\u1d18': 'p', '\u0280': 'r', '\ua731': 's', '\u1d1b': 't', '\u1d1c': 'u', '\u1d20': 'v', '\u1d21': 'w', '\u028f': 'y',
  '\u1d22': 'z', '\u0251': 'a', '\u0261': 'g', '\u0269': 'i',
  '\u0585': 'o', '\u057d': 'u', '\u0578': 'n', '\u0570': 'h', '\u0581': 'g', '\u0566': 'q',
}
const CHEROKEE_CAPITALS: Record<string, string> = {
  '\u13a0': 'd', '\u13a1': 'r', '\u13a2': 't', '\u13a9': 'y', '\u13aa': 'a', '\u13ab': 'j', '\u13ac': 'e', '\u13b3': 'w', '\u13b7': 'm', '\u13bb': 'h', '\u13c0': 'g',
  '\u13c3': 'z', '\u13d2': 'r', '\u13d4': 'w', '\u13d9': 'v', '\u13da': 's', '\u13de': 'l', '\u13df': 'c', '\u13e2': 'p', '\u13e6': 'k', '\u13f4': 'b',
}
for (const [k, v] of Object.entries(MORE_CONFUSABLES)) CONFUSABLE_MAP[k] = v
for (const [k, v] of Object.entries(CHEROKEE_CAPITALS)) CONFUSABLE_MAP[k.toLowerCase()] = v
const CONFUSABLE_CHARS = new RegExp(`[${Object.keys(CONFUSABLE_MAP).join('')}]`, 'u')

export function foldConfusables(tok: string): string {
  if (!CONFUSABLE_CHARS.test(tok)) return tok
  let folded = ''
  for (const ch of tok) folded += CONFUSABLE_MAP[ch] ?? ch
  // genuine Cyrillic/Greek words (anything left non-ASCII) stay as they are
  return /^[a-z0-9]+$/.test(folded) ? folded : tok
}

export function hasCjk(s: string): boolean {
  return CJK.test(s)
}

/** Whole tokens of the given parts, in order. */
export function tokenize(...parts: Array<string | undefined | null>): string[] {
  const out: string[] = []
  for (const part of parts) {
    if (!part) continue
    for (const tok of normalizeText(part).split(/[^\p{L}\p{N}]+/u)) if (tok) out.push(foldConfusables(tok))
  }
  return out
}

/** Membership set: the tokens plus Arabic tokens without the definite article ("\u0627\u0644\u062f\u0641\u0639" also yields "\u062f\u0641\u0639"). */
function setOf(tokens: string[]): Set<string> {
  const set = new Set(tokens)
  for (const tok of tokens) if (tok.length > 3 && tok.startsWith('\u0627\u0644')) set.add(tok.slice(2))
  return set
}

export function identityFromTokens(tokens: string[]): Identity {
  return { tokens, text: tokens.join(' '), set: setOf(tokens) }
}

export function identityOf(...parts: Array<string | undefined | null>): Identity {
  return identityFromTokens(tokenize(...parts))
}

export const EMPTY_IDENTITY: Identity = { tokens: [], text: '', set: new Set() }

export function mergeIdentities(...ids: Identity[]): Identity {
  return identityFromTokens(ids.flatMap((i) => i.tokens))
}

/** A compiled lexicon entry: a token sequence (phrase) or a CJK substring. */
export interface CompiledEntry {
  raw: string
  tokens: string[]
  cjk: boolean
}

export function compileEntries(entries: readonly string[]): CompiledEntry[] {
  const seen = new Set<string>()
  const out: CompiledEntry[] = []
  for (const raw of entries) {
    const norm = normalizeText(raw).trim()
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    if (hasCjk(norm)) {
      out.push({ raw: norm, tokens: [norm], cjk: true })
    } else {
      // Entries use the literal token sequence (tokenize() also adds article-stripped Arabic variants).
      const literal = norm.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(foldConfusables) // R101 P2: folded exactly like the label's own tokens (tokenize), so a Cyrillic entry made of look-alike letters still matches
      if (literal.length === 0) continue
      out.push({ raw: norm, tokens: literal, cjk: false })
    }
  }
  return out
}

function containsSequence(hay: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > hay.length) return false
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer
    return true
  }
  return false
}

/** Returns the first matching entry (raw text) or undefined. Whole tokens / phrases; CJK entries are substrings. */
export function matchEntries(id: Identity, entries: readonly CompiledEntry[]): string | undefined {
  for (const e of entries) {
    if (e.cjk) {
      if (id.text.includes(e.raw)) return e.raw
    } else if (e.tokens.length === 1) {
      if (id.set.has(e.tokens[0])) return e.raw
    } else if (containsSequence(id.tokens, e.tokens)) {
      return e.raw
    }
  }
  return undefined
}

export function matchesAny(id: Identity, entries: readonly CompiledEntry[]): boolean {
  return matchEntries(id, entries) !== undefined
}

/** Tokens of a URL's path, query keys/values and fragment (not the host): used for href / form action semantics. */
export function urlPathTokens(rawUrl: string | undefined): string[] {
  if (!rawUrl) return []
  let u: URL
  try {
    u = new URL(rawUrl)
  } catch {
    return tokenize(rawUrl)
  }
  const query: string[] = []
  for (const [k, v] of u.searchParams) {
    if (v.length > 40) continue // long opaque values are data, not semantics
    query.push(k, v)
  }
  return tokenize(safeDecode(u.pathname), ...query, safeDecode(u.hash.slice(0, 80)))
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
