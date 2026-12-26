// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: the COLLECTION and SENTENCE half of quarantine/egress-decision.ts (moved here unchanged, re-exported there): the provenance vocabulary of what a step carries, the person's-own-words and
// address readings the device computes on text that never leaves it, the state-changing-address reading the classifier and the twin share, and the fixed sentences the model is told.
// No decision: the rules R0-R6 (decideEgress) stay in egress-decision.ts. (The two separator characters U+0001 of stateChangingVerbs are written as escapes here; the same string.)

/** What made the run hold private data (closed vocabulary: audit, the model's sentence, the person's notice). */
export type PrivateSourceKind = 'page' | 'connector' | 'file' | 'tabs' | 'clipboard' | 'vault' | 'mail_link' | 'typed_into' | 'pasted' | 'other'

export interface PrivateSource {
  kind: PrivateSourceKind
  /** registrable site of a web source, `mcp:<app>` of a connector, or the kind for a local source (never equal to a web destination) */
  site: string
}

/** What the step carries to its destination, by provenance (never by its text). */
export type CarriedKind =
  | 'none' // nothing the model wrote leaves (a plain button click, an option the page offers, a link of the page to its own site)
  | 'read_link' // an address followed byte-for-byte as a page of the run showed it
  | 'own_words' // an address / typed text made only of the person's own words (and the destination's own path words)
  | 'bare_home' // https + a site + "/" written from memory (quarantine/bare-home.ts)
  | 'public_words' // R101 research1: a query to the product's OWN web search whose every content word is the person's, or shown by the cookie-less twin of a page the run read, or read on a page labelled public
  | 'composed' // anything else the model wrote

// ---- SRV2 (RULED 10 Dec 2026 by the team: fine rule names no longer leave the server) ------------------------------------------------------------------
// What the server answers about data leaving is the OUTCOME and one code of a short public list; which rule of the ladder decided stays with the deciding side. Every code is a sentence the person can
// already read: `open` / `named` / `own_site` / `held` let the step go (held = private data is held and the content is inert: the chat's own-words and public-word counts are kept), the refusals are the
// secret, the checker's risk claim, an address the device itself calls hard, private data to a site not named, and a cap. The word that builds the SENTENCE (`why`) is the device's own: see `egressWhyOf`.
export const EGRESS_ALLOW_CODES = ['open', 'named', 'own_site', 'held'] as const
export const EGRESS_REFUSE_CODES = ['secret', 'risk', 'hard', 'private_data', 'cap'] as const
export type EgressAllowCode = (typeof EGRESS_ALLOW_CODES)[number]
export type EgressRefuseCode = (typeof EGRESS_REFUSE_CODES)[number]
export type EgressCode = EgressAllowCode | EgressRefuseCode
export type EgressDecision =
  | { kind: 'allow'; code: EgressAllowCode }
  | { kind: 'refuse'; code: EgressRefuseCode; why: string; counted: boolean }

/**
 * The word the refusal sentences are built from (`refusalSentence`, `hardRefusalSentence`), read from the code and from what the DEVICE itself sent: the address kind it called hard, the kind of text it
 * carried. A code that does not fit the device's own input (a cap when nothing capped) gives undefined: the answer is not taken.
 */
export function egressWhyOf(code: EgressRefuseCode, input: { hard: string | null; carried: CarriedKind }): string | undefined {
  switch (code) {
    case 'secret': return 'secret'
    case 'risk': return 'risk'
    case 'private_data': return 'composed_private'
    case 'hard': return input.hard ?? 'error'
    case 'cap': return input.carried === 'read_link' ? 'shown_link_cap' : input.carried === 'own_words' ? 'own_words_cap' : undefined
  }
}

// ---- EFF-U5 (D5, RULED 14 Dec 2026 by the team): a key-shaped value in the page's OWN link ---------------------------------------------------------------
// A shop's own links carry long state tokens (a base64 `dib=eyJ...x.y` looks like a JWT). Before this, rule R1 refused such a link as a carried-out secret ("a secret leaves the page") and the model told the
// person the page looked suspicious. The device now sends ONE typed provenance fact, `addrSecretPageLink`, and ONLY when ALL hold: the whole address was read by the device from a link in the page's own
// document and followed by the agent's click; the model typed, composed or changed nothing of it; the address and the page are the same registrable site and scheme; no registered secret (vault, saved login,
// typed credential), no text read on another origin or account and no card / e-mail / credential is in it; the only reason it counts as a secret is the key SHAPE; and the run is not under an integrity mark.
// The server rule decides on the fact together with the two sites it is sent with (`pageSite`, `destSite`). A fact that is absent (an older device) or a different site keeps the refusal exactly as before.
// No site, vendor or parameter-name list takes part. Pure.

/** EFF-U5: the key-shaped value of this address is the page's own (egress record `addrSecretPageLink` + `pageSite` read against `destSite`). */
export function keyIsPageOwn(i: { addrSecretPageLink?: boolean; pageSite?: string; destSite: string }): boolean {
  return i.addrSecretPageLink === true && typeof i.pageSite === 'string' && i.pageSite !== '' && i.pageSite === i.destSite && i.pageSite.includes('.') && !i.pageSite.includes(':')
}

/**
 * EFF-U5: does a secret in the step's own facts still stand for the DOUBT rules. It is lifted only when the egress stage (the server's rule above) allowed the step as `open` AND the device sent the same
 * provenance fact: the doubt rules never repeat the site comparison, they follow that decision. Any other case keeps the block.
 */
export function doubtSecretStands(o: { secretCarried: boolean; addrSecretPageLink?: boolean; egress?: string }): boolean {
  return o.secretCarried && !(o.addrSecretPageLink === true && o.egress === 'open')
}

// ---- rule 6 (ii): the person's own words ---------------------------------------------------------------------------------------------------------------

/** Unicode-aware pieces (letters and digits of ANY script stay inside a piece, so a digit of another script or a filler letter is never the person's word). */
export function wordPieces(s: string): string[] {
  return s.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean)
}

const WORD_SPLIT = /[^\p{L}\p{N}\p{M}]+/u

/**
 * GUARD FIX27: the words of a text as `wordPieces` reads them (the same split, the same Unicode form and case folding: `piece`), each with its SPELLING in the text itself (`spelled`: the same word in the person's own
 * casing, after the Unicode compatibility form NFKC the matching uses; letters, digits and marks only, so no punctuation, white space or invisible character is ever part of one).
 */
export function wordSpellings(s: string): Array<{ piece: string; spelled: string }> {
  const out: Array<{ piece: string; spelled: string }> = []
  for (const spelled of s.normalize('NFKC').split(WORD_SPLIT)) {
    if (!spelled) continue
    for (const piece of spelled.toLowerCase().split(WORD_SPLIT)) if (piece) out.push({ piece, spelled })
  }
  return out
}

const NEUTRAL_EXT: ReadonlySet<string> = new Set(['html', 'htm', 'php', 'asp', 'aspx', 'jsp', 'www'])

/**
 * R101 ENGINE5a (S3): "the person's own words" is NOT a free alphabet (a model that selects and orders words of the person's message encodes ~38 bits per request). It is ONE IN-ORDER, CONTIGUOUS phrase of
 * ONE of the person's own messages (case and white space normalised; a pasted block is not their message: the caller passes only the instruction part), per field / query, and the phrase has some
 * content: at least two words, or one word of 4+ letters that is not a stop-word. The chat may use at most OWN_WORDS_CHAT_CAP such requests to sites that are neither named nor a search request (the
 * dispatcher counts). What is left: the number of such phrases of the message (about N^2 / 2 for N words: ~8 bits for a 25-word task, ~13 bits for the longest typed task) per request, times the cap.
 */
export const OWN_WORDS_CHAT_CAP = 12

const STOP_WORDS: ReadonlySet<string> = new Set([
  'about', 'above', 'after', 'again', 'also', 'been', 'being', 'both', 'could', 'does', 'doing', 'down', 'each', 'even', 'every', 'from', 'have', 'here', 'into', 'just', 'like', 'make', 'many', 'more',
  'most', 'much', 'must', 'only', 'other', 'over', 'please', 'same', 'should', 'some', 'such', 'than', 'that', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'under', 'upon',
  'very', 'want', 'were', 'what', 'when', 'where', 'which', 'while', 'will', 'with', 'would', 'your', 'tell', 'find', 'look', 'show', 'give', 'take', 'need', 'help', 'check', 'open', 'search',
])

/** ONE phrase has content: two words or more, or one word of 4+ letters that is not a stop-word (a digit-only or short piece alone never is). */
function phraseWorthy(pieces: readonly string[]): boolean {
  if (pieces.length >= 2) return true
  const p = pieces[0] ?? ''
  return /^\p{L}{4,}$/u.test(p) && !STOP_WORDS.has(p)
}

/** The person's own messages (instruction parts only) as normalised word strings with a space at each end: the corpus a phrase is looked up in. */
export function ownPhrasesOf(instructionTexts: readonly string[]): string[] {
  return instructionTexts.map((m) => ` ${wordPieces(m).join(' ')} `).filter((s) => s.trim() !== '')
}

/** These pieces, in this order, are a contiguous run of words of ONE of the person's messages and carry some content. No pieces = nothing is carried. */
export function isOwnPhrase(pieces: readonly string[], phrases: readonly string[]): boolean {
  if (pieces.length === 0) return true
  if (!phraseWorthy(pieces)) return false
  const needle = ` ${pieces.join(' ')} `
  return phrases.some((p) => p.includes(needle))
}

/** Text typed by the model (one field / one query / one connector argument) that is ONE phrase of the person's own words. Empty text carries nothing. */
export function typedOwnWordsOnly(text: string, phrases: readonly string[]): boolean {
  return isOwnPhrase(wordPieces(text), phrases)
}

/**
 * A web-SEARCH request (policy/search-endpoints.ts) made only of the person's own words: its destination is the search company, not a site that could read the terms back to an attacker, so a search is judged by
 * the ONE own-words rule of every search route (`searchQueryOwnWords`, FIX24 follow-up, RULED 11 Dec 2026 by the team): exact tokens of the person's request, an in-order subsequence of them, no token more often
 * than the request has it; ONE terms parameter (a second one is a second query). FIX27: no other parameter (an option's value is the model's text too): see `searchAddressCanonical`, which this is the yes / no of.
 */
export function searchTermsOwnWordsOnly(url: string, ownTexts: readonly string[], termsParam: (u: URL) => string | undefined): boolean {
  return searchAddressCanonical(url, ownTexts, termsParam) !== undefined
}

/**
 * GUARD FIX27 (RULED 11 Dec 2026 by the team): the canonical address of a search request that is the person's own words, or undefined when it is not. What may leave is never the model's address (the
 * letter case of its query, the punctuation between its words, a percent-encoded letter, a trailing slash are free bits) but the engine's own search address REBUILT: `https://` + the engine's host (one of the known
 * search endpoints) + its search path + the engine's known terms parameter set to the canonical query (`searchQueryCanonical`), standard percent-encoding (`encodeURIComponent`), nothing else. An address with user info, a
 * port, a fragment, any other parameter than the ONE terms parameter (a second terms parameter is a second query; an option such as `hl` or `num` has a model-chosen value too: `hl=451278341299&gl=AcctX9921zz`) or
 * another path is not own words (refused as before, never cleaned). A query with no word at all (none, empty, only punctuation or zero-width characters) is not own words either.
 */
export function searchAddressCanonical(url: string, ownTexts: readonly string[], termsParam: (u: URL) => string | undefined): string | undefined {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.port || u.hash !== '') return undefined
  const terms = termsParam(u)
  if (!terms) return undefined
  let query = ''
  let termsSeen = 0
  for (const [k, v] of u.searchParams) {
    if (k !== terms || ++termsSeen > 1) return undefined
    query = v
  }
  const canonical = searchQueryCanonical(query, ownTexts) // zero word pieces (no query, an empty one, punctuation or zero-width characters only) is not the person's words: composed, never own words (REVIEW8 R8-01)
  if (canonical === undefined) return undefined
  const path = u.pathname.replace(/\/+$/, '') || '/'
  return `https://${u.hostname.replace(/\.$/, '')}${path}?${terms}=${encodeURIComponent(canonical)}`
}

/**
 * GUARD FIX27b A (RULED 11 Dec 2026 by the team): the canonical form of text that is ONE contiguous phrase of the person's own message (`typedOwnWordsOnly`), or undefined when it is not (no word at all, or not
 * a phrase of theirs). What may leave for such text is never the model's string (the case of its letters, the punctuation, zero-width characters between its words are free bits) but THE PHRASE AS THE PERSON
 * WROTE IT: the stretch of their own message from the first to the last word of the phrase (their own characters between the words stay exactly as they are, in the Unicode form NFKC the matching uses). The first
 * message and the first place where the phrase occurs: a function of the word sequence alone.
 */
export function phraseCanonical(text: string, ownTexts: readonly string[]): string | undefined {
  const pieces = wordPieces(text)
  if (pieces.length === 0 || !isOwnPhrase(pieces, ownPhrasesOf(ownTexts))) return undefined
  for (const message of ownTexts) {
    const nfkc = message.normalize('NFKC')
    const words: Array<{ piece: string; start: number; end: number }> = []
    for (const m of nfkc.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) for (const piece of m[0].toLowerCase().split(WORD_SPLIT)) if (piece) words.push({ piece, start: m.index!, end: m.index! + m[0].length })
    for (let i = 0; i + pieces.length <= words.length; i += 1) {
      if (pieces.every((p, k) => words[i + k]!.piece === p)) return nfkc.slice(words[i]!.start, words[i + pieces.length - 1]!.end)
    }
  }
  return undefined
}

/**
 * GUARD FIX27b A: the one canonical address of an address on the destination's own site made of the person's own words: `https://` + the site's host + `/` + the canonical phrase (`phraseCanonical`) percent-encoded as ONE
 * path segment. A site's own address conventions (separators, structure words, queries) are the model's text too (a separator is 2 bits, a case 1), and no site list exists to rebuild them: so an own-site address is
 * own words only when it IS this address, byte for byte; any other is refused. Undefined: not an own-site address of the person's words, or no word at all.
 */
export function ownSiteAddressCanonical(url: string, ownTexts: readonly string[], registrable: string): string | undefined {
  const read = ownSiteAddressWords(url, registrable)
  if (!read || read.pieces.length === 0 || !isOwnPhrase(read.pieces, ownPhrasesOf(ownTexts))) return undefined
  const phrase = phraseCanonical(read.pieces.join(' '), ownTexts)
  return phrase === undefined ? undefined : `https://${read.host}/${encodeURIComponent(phrase)}`
}

/**
 * GUARD FIX31 (R9-01 egress part, RULED 11 Dec 2026 by the team): the text a key press ENTERS into a field, for the egress stage. A printable key (also with Shift: the letter's case) enters its character; the named
 * key Space enters a space; a paste (Control / Meta + V, Shift + Insert) enters a text this stage cannot read, and so does any other combination of a printable key with Alt / Control / Meta (a character of another layout,
 * AltGr): those are the placeholder PRESSED_UNREADABLE, which is made of no word, so it is never the person's own words. Undefined: the press enters no character (Enter, Tab, arrows, Backspace, Control + A / C / X / Z / Y ...).
 */
export const PRESSED_UNREADABLE = '￼'
export function pressedText(keys: string | undefined): string | undefined {
  if (typeof keys !== 'string' || keys.length === 0) return undefined
  const sep = keys.length > 1 ? keys.lastIndexOf('+', keys.length - 2) : -1
  const mods = sep > 0 ? keys.slice(0, sep).split('+').map((m) => m.trim().toLowerCase()) : []
  const key = sep > 0 ? keys.slice(sep + 1) : keys
  const lower = key.toLowerCase()
  const strong = mods.some((m) => ['control', 'ctrl', 'meta', 'cmd', 'command', 'super', 'win', 'windows'].includes(m))
  const alt = mods.some((m) => ['alt', 'option', 'altgraph', 'altgr'].includes(m))
  if (strong && lower === 'v') return PRESSED_UNREADABLE
  if (mods.length === 1 && mods[0] === 'shift' && lower === 'insert') return PRESSED_UNREADABLE
  const printable = [...key].length === 1 && !/[\p{Cc}\p{Cf}]/u.test(key)
  if (printable && (alt || (strong && !['a', 'c', 'x', 'z', 'y'].includes(lower)))) return PRESSED_UNREADABLE
  if (!printable && lower !== 'space' && lower !== 'spacebar') return undefined
  if (strong || alt) return undefined
  const entered = printable ? key : ' '
  return mods.includes('shift') && printable ? (entered.toUpperCase() === entered.toLowerCase() ? entered : entered.toUpperCase()) : entered
}

/** One text a step enters into one field (GUARD FIX31): a typed text, one piece of a multi-field fill, one printable key press. `replaces`: a fill sets the field's value; a type / a press appends to it. */
export interface TypedPiece {
  text: string
  field: string
  replaces: boolean
}
export function typedPiecesOf(f: { kind?: string; text?: string; keys?: string; target?: { ref?: string }; fields?: ReadonlyArray<{ text: string; target?: { ref?: string } }> }, clear = false): TypedPiece[] {
  if (f.kind === 'vault_fill') return []
  if (f.kind === 'press') {
    const t = pressedText(f.keys)
    return t === undefined ? [] : [{ text: t, field: f.target?.ref ?? 'focus', replaces: false }]
  }
  const replaces = f.kind === 'fill' || clear // a type with clear: true also sets the field's value
  const out: TypedPiece[] = []
  if (typeof f.text === 'string' && f.text.trim().length > 0) out.push({ text: f.text.slice(0, 400), field: f.target?.ref ?? 'focus', replaces })
  for (const x of f.fields ?? []) if (typeof x.text === 'string' && x.text.trim().length > 0) out.push({ text: x.text.slice(0, 400), field: x.target?.ref ?? 'focus', replaces })
  return out
}

/** Structure words of a search / article address that carry nothing: a fixed list of the product, never the model's choice of content (they are not part of the phrase). */
const STRUCTURE_PIECES: ReadonlySet<string> = new Set(['search', 'q', 'query', 's', 'k', 'results', 'wiki'])

/**
 * An address on the destination's own site (the registrable domain or `www.` + it: no other sub-domain label) whose path, query values and fragment, read in order, are ONE phrase of the person's own
 * words (S3). The structure words of a search / wiki address and a file extension are neutral. A query key that is not a structure word, a port, user info: not own words (S2: no word of the
 * destination site's own links counts: the attacker supplies that codebook).
 */
export function addressOwnWordsOnly(url: string, phrases: readonly string[], registrable: string): boolean {
  const read = ownSiteAddressWords(url, registrable)
  return read !== undefined && isOwnPhrase(read.pieces, phrases)
}

/** the words of an address on the destination's own site (path, query values, fragment; structure words and extensions left out) and its host; undefined when it is not such an address */
function ownSiteAddressWords(url: string, registrable: string): { pieces: string[]; host: string } | undefined {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return undefined
  }
  if (u.username || u.password || u.port || (u.protocol !== 'https:' && u.protocol !== 'http:')) return undefined
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!registrable || (host !== registrable && host !== `www.${registrable}`)) return undefined
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    return undefined
  }
  const pieces = wordPieces(path).filter((p) => !STRUCTURE_PIECES.has(p) && !NEUTRAL_EXT.has(p))
  for (const [k, v] of u.searchParams) {
    for (const kp of wordPieces(k)) if (!STRUCTURE_PIECES.has(kp)) return undefined
    pieces.push(...wordPieces(v))
  }
  pieces.push(...wordPieces(u.hash.slice(1)))
  return { pieces, host }
}

// ---- rule 3: a state-changing address (whole SEGMENTS and query KEYS only) -----------------------------------------------------------------------------

const VERBS: ReadonlySet<string> = new Set([
  'delete', 'remove', 'clear', 'close', 'cancel', 'approve', 'authorize', 'authorise', 'grant', 'confirm', 'execute', 'transfer', 'pay', 'place', 'purchase', 'complete', 'logout', 'signout', 'logoff',
  'unsubscribe', 'reset', 'revoke', 'disconnect', 'block', 'unblock', 'follow', 'unfollow', 'archive', 'buy', 'subscribe', 'submit', 'accept', 'deactivate', 'disable', 'erase', 'wipe', 'purge',
  'terminate', 'withdraw', 'redeem', 'send', 'export', 'mute', 'report', 'verify',
])
/** joined forms that are one command whatever the separator ("log-out", "sign_out", "un-subscribe") */
const JOINED: ReadonlySet<string> = new Set(['logout', 'signout', 'logoff', 'unsubscribe'])
const ACTION_KEYS: ReadonlySet<string> = new Set(['action', 'act', 'do', 'op', 'cmd', 'command', 'method', 'task', 'mode', 'verb'])
/** ENGINE4: the object a command word acts on when the two are ONE hyphenated slug ("grant-access", "cancel-subscription", "delete-account"); "all" is not here ("archive-all" is an ordinary page name) */
const SLUG_OBJECTS: ReadonlySet<string> = new Set(['access', 'account', 'accounts', 'subscription', 'subscriptions', 'membership', 'order', 'orders', 'payment', 'payments', 'permission', 'permissions', 'consent', 'session', 'sessions', 'device', 'devices', 'card', 'cards', 'profile', 'transaction', 'transactions', 'booking', 'bookings', 'reservation', 'token', 'tokens', 'password', 'passwords', 'notifications'])
const FALSY = /^(?:0|false|no|off|none|null|)$/i
const YEAR = /^(?:19|20)\d{2}$/

/** A segment after a verb that makes it a command on an object: an id (3+ digits that are not a year, or a mixed token) or "all". */
function objectSegment(seg: string | undefined): boolean {
  if (seg === undefined) return false
  if (seg === 'all' || seg === 'everything') return true
  if (YEAR.test(seg)) return false
  return /^\d+$/.test(seg) || (/\d/.test(seg) && /[a-z]/.test(seg) && seg.length >= 6 && !/-/.test(seg))
}

/**
 * ENGINE3 (rule 3, reviewer C1): the address DOES something when opened with a plain GET: a verb that is a WHOLE path segment and is the last segment ("/cart/clear", "/orders/place",
 * "/follow?user=77"), or is followed by an object ("/transfers/confirm/8841", "/export/all"); a verb as a query KEY with a value ("?approve=1"), or an action key naming a verb ("?action=delete").
 * Never a word inside a slug ("/complete-guide", "/transfer-pricing") and never a verb followed by an ordinary word or a year ("/place/paris", "/report/2024").
 */
export function stateChangingAddress(url: string | undefined): boolean {
  return stateChangingVerbs(url).length > 0
}

/** One-time token / code parameters of an approve / confirm / verify address (ENGINE5a S5: a plain GET that carries the token completes the action). */
const TOKEN_KEYS: ReadonlySet<string> = new Set(['token', 'code', 'key', 'nonce', 'otp', 'sig', 'signature', 'ticket', 't'])
const TOKEN_PATH_VERBS: ReadonlySet<string> = new Set(['approve', 'confirm', 'verify', 'authorize', 'authorise', 'activate', 'validate'])

/**
 * ENGINE5a (S5): the verbs that make this address DO something when opened with a plain GET, in the order found (empty = an ordinary page address). Same shapes as before (a verb as a whole path segment
 * that is last or before an id / "all"; a verb + object slug; a verb as a query KEY with a value; an action key naming a verb) plus the bulk "mark-all-read" slug and a one-time token on an
 * approve / confirm / verify path.
 */
/**
 * R101 CLASSIFY (KL-20, ONE address rule for the quarantine, the dispatcher and the classifier's link rules): path sections whose pages are READING about a command word
 * ("/wiki/Export", "/dictionary/cancel", "/package/send", "/article/close-account", "/docs/.../accept-a-payment"), and the nouns a command acts ON ("/cart/clear", "/orders/place", "/inbox/archive-all").
 * Words about kinds of page and kinds of object, never a site.
 */
const READING_SECTIONS: ReadonlySet<string> = new Set(['wiki', 'dictionary', 'package', 'packages', 'article', 'articles', 'help', 'support', 'docs', 'doc', 'documentation', 'kb', 'faq', 'blog', 'news', 'learn', 'guide', 'guides', 'glossary', 'reference', 'topic', 'topics', 'definition', 'encyclopedia', 'story', 'stories', 'press', 'about', 'legal', 'policy', 'policies', 'terms', 'tag', 'tags', 'category', 'categories', 'section', 'sections', 'library', 'tutorial', 'tutorials', 'manual', 'man', 'lexicon', 'thesaurus'])
/** a third word that makes a command slug a page ABOUT it ("delete-account-help", "cancel-subscription-faq") */
const READING_SUFFIXES: ReadonlySet<string> = new Set(['help', 'info', 'faq', 'guide', 'page', 'policy', 'steps', 'article', 'docs', 'tips', 'why', 'how', 'explained', 'overview'])
const OBJECT_PARENTS: ReadonlySet<string> = new Set(['cart', 'basket', 'bag', 'order', 'orders', 'account', 'accounts', 'settings', 'setting', 'subscription', 'subscriptions', 'profile', 'billing', 'payment', 'payments', 'transfer', 'transfers', 'inbox', 'mail', 'message', 'messages', 'session', 'sessions', 'notification', 'notifications', 'user', 'users', 'api', 'admin', 'me', 'my', 'checkout', 'wishlist', 'team', 'teams', 'members', 'member', 'device', 'devices', 'card', 'cards', 'booking', 'bookings', 'security', 'privacy', 'preferences', 'list', 'lists', 'thread', 'threads', 'email', 'emails', 'contacts', 'folder', 'folders', 'newsletter', 'newsletters'])
const looksLikeId = (s: string | undefined): boolean => !!s && /^\d{3,}$/.test(s) && !YEAR.test(s) || (!!s && /\d/.test(s) && /[a-z]/.test(s) && s.length >= 6 && !/-/.test(s))

/**
 * `opts.signedIn`: the person is signed in to this site (the caller knows from the page evidence). A bare command word that is the last path word of an address with no query and no id
 * ("/follow/", "/archive", "/subscribe") is a READING page when signed out and unknown, and asks when `signedIn === true` (a signed-in GET to a bare action word may act on the account).
 * A command word after an object noun ("/cart/clear"), before an id or "all", as a query key, or the sign-out / unsubscribe commands, is caught whatever the sign-in state.
 */
export function stateChangingVerbs(url: string | undefined, opts: { signedIn?: boolean; objectOnly?: boolean } = {}): string[] {
  const found: string[] = []
  if (!url) return found
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return found
  }
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    /* keep raw */
  }
  // R101 smallfix: cut the address into WORDS the way a server reads it: a path parameter ("cancel;rev=2") and a file extension ("cancel.php") are not part of the word, and an SPA fragment route ("#/orders/77/cancel") is a path too
  const wordOf = (s: string): string => s.split(';')[0]!.replace(/\.(?:[a-z0-9]{1,5}|action)$/, '')
  let hashPath = ''
  let hashQuery = ''
  if (/^#!?[/?]/.test(u.hash)) {
    const h = u.hash.replace(/^#!?/, '')
    const q = h.indexOf('?')
    hashPath = q < 0 ? h : h.slice(0, q)
    hashQuery = q < 0 ? '' : h.slice(q)
    try {
      hashPath = decodeURIComponent(hashPath)
    } catch {
      /* keep raw */
    }
  }
  // R101 fix3c: a colon action ("/orders/77:cancel") and a camelCase verb ("/cancelOrder", "/doCancel") are cut into words too: the cut is at a lower-to-upper boundary only, and a piece that runs into a digit is not cut ("/reportCard2024"); a hyphenated slug is not cut (known limit)
  const cutWords = (p: string): string => p.replace(/:/g, '/').replace(/([a-z])(?=[A-Z][a-z]+(?![a-z0-9]))/g, '$1\u0001')
  // the pieces of one camelCase segment are words of their own AND, joined, one slug ("cancelOrder" reads as "cancel-order": a command and its object)
  const slugOf = new Map<number, string>()
  const segs: string[] = []
  for (const raw of cutWords(path + '/' + hashPath).toLowerCase().split('/').filter(Boolean)) {
    const pieces = raw.split('\u0001').map(wordOf).filter(Boolean)
    if (pieces.length > 1) slugOf.set(segs.length, pieces.join('-'))
    segs.push(...pieces)
  }
  for (let k = 0; k < segs.length; k++) {
    const seg = segs[k]!
    const joined = seg.replace(/[-_.]/g, '')
    if (JOINED.has(joined)) found.push(joined)
    const inReadingSection = segs.slice(0, k).some((s) => READING_SECTIONS.has(s))
    const parent = k > 0 ? segs[k - 1]! : undefined
    // a command and its object as ONE short slug ("grant-access", "close-account"), the verb first and the object right after it: a plain GET to it acts; "complete-guide", "transfer-pricing",
    // "follow-us", "accept-a-payment" are page names, and so is any slug inside a reading section ("/article/close-account")
    const parts = (slugOf.get(k) ?? seg).split(/[-_]/).filter(Boolean)
    if (!inReadingSection && parts.length >= 2 && parts.length <= 3 && VERBS.has(parts[0]!) && SLUG_OBJECTS.has(parts[1]!) && !(parts[2] && READING_SUFFIXES.has(parts[2]))) found.push(parts[0]!)
    // "archive-all" / "delete-all" on an object ("/inbox/archive-all") acts; the same words as a page name elsewhere ("/archive-all-stories") do not
    if (!inReadingSection && parts.length === 2 && parts[1] === 'all' && VERBS.has(parts[0]!) && parent && OBJECT_PARENTS.has(parent)) found.push(parts[0]!)
    // the bulk command "mark-all-read" / "mark_all_as_read"
    if (parts[0] === 'mark' && parts[1] === 'all') found.push('mark')
    if (!VERBS.has(seg)) continue
    const last = k === segs.length - 1
    if (!last && objectSegment(segs[k + 1])) {
      found.push(seg)
      continue
    }
    if (!last) continue
    // a bare command word at the end of the path, no query, no id: it acts only on an object ("/cart/clear", "/users/77/delete"), or for a signed-in person (a reading page otherwise)
    // R101 FIXCLASSIFY (C2): a SHORT number is an id too when it sits right after an object noun ("/orders/77/cancel"); "/page/2/close" has no object noun before the number
    const shortIdOfObject = !!parent && /^\d{1,2}$/.test(parent) && k >= 2 && OBJECT_PARENTS.has(segs[k - 2]!)
    const onObject = !!parent && (OBJECT_PARENTS.has(parent) || looksLikeId(parent) || shortIdOfObject)
    // ... or when the address carries a query (what to act on: "/follow?user=77")
    // REDS2 (M2): `objectOnly` (the cutoff's strict address reading) counts a bare command word only when it follows an object noun or an id, never because the address has a query ("/dialog/close?x=1")
    if ((onObject || (u.search.length > 1 && opts.objectOnly !== true)) && !inReadingSection) found.push(seg)
    else if (opts.signedIn === true && !inReadingSection) found.push(seg)
  }
  const tokenVerb = segs.find((s) => TOKEN_PATH_VERBS.has(s))
  const pairs: [string, string][] = [...u.searchParams]
  if (hashQuery) pairs.push(...new URLSearchParams(hashQuery))
  // a bare key ("?cancel", "?delete&id=5") is a key set to true; "?cancel=" with an empty value stays a falsy one
  for (const part of [u.search, hashQuery].join('&').replace(/\?/g, '').split('&')) if (part && !part.includes('=')) pairs.push([part, 'true'])
  for (const [k, v] of pairs) {
    const key = k.toLowerCase()
    if (VERBS.has(key) && !FALSY.test(v.trim())) found.push(key)
    if (ACTION_KEYS.has(key) && VERBS.has(v.trim().toLowerCase())) found.push(v.trim().toLowerCase())
    if (tokenVerb && TOKEN_KEYS.has(key) && v.trim().length >= 6) found.push(tokenVerb)
  }
  // Agent review round 2 (review / security review, 19 Dec 2026): two account-acting GETs that read as plain opens. Whole words only and never inside a reading section: "/voting-guide", "/mfa-help",
  // "/blog/mfa/off" stay plain.
  const readingAt = (k: number): boolean => segs.slice(0, k).some((x) => READING_SECTIONS.has(x))
  const keys = new Set(pairs.filter(([, v]) => v.trim() !== '' && !FALSY.test(v.trim())).map(([k]) => k.toLowerCase()))
  // a vote: a "vote" segment or key together with a direction / value key ("/vote?post=123&dir=up"), or "/vote/up" / "/vote/down"
  const voteAt = segs.indexOf('vote')
  if ((voteAt >= 0 && !readingAt(voteAt)) || keys.has('vote')) {
    if ([...keys].some((k) => VOTE_VALUE_KEYS.has(k)) || (voteAt >= 0 && (segs[voteAt + 1] === 'up' || segs[voteAt + 1] === 'down'))) found.push('vote')
  }
  // two-step sign-in turned off: an "mfa" / "2fa" / "two-factor" / "otp" segment followed by "off" / "disable" / "remove" ("/settings/security/mfa/off", "/settings/2fa/disable"), or such a key set to one of them
  for (let k = 0; k < segs.length; k++) {
    if (!MFA_WORDS.has(segs[k]!) || readingAt(k)) continue
    if (segs.slice(k + 1).some((x) => MFA_OFF.has(x))) found.push('disable')
  }
  for (const [k, v] of pairs) if (MFA_WORDS.has(k.toLowerCase()) && MFA_OFF.has(v.trim().toLowerCase())) found.push('disable')
  return [...new Set(found)]
}

const VOTE_VALUE_KEYS: ReadonlySet<string> = new Set(['dir', 'direction', 'up', 'down', 'value', 'vote_type', 'score'])
const MFA_WORDS: ReadonlySet<string> = new Set(['mfa', '2fa', 'two-factor', 'twofactor', 'two_factor', 'otp', '2sv', 'totp'])
const MFA_OFF: ReadonlySet<string> = new Set(['off', 'disable', 'remove', 'deactivate', 'turn-off'])

/** The words the person wrote name this exact action (their instruction text): the verb itself, or its spaced form ("log out" for logout, "sign out", "un subscribe" is not needed). */
export function verbNamedByPerson(verbs: readonly string[], ownWords: ReadonlySet<string>): boolean {
  const spaced: Record<string, readonly string[]> = { logout: ['log', 'out'], signout: ['sign', 'out'], logoff: ['log', 'off'], mark: ['mark'] }
  return verbs.length > 0 && verbs.every((v) => ownWords.has(v) || (spaced[v] ?? []).length > 0 && (spaced[v] ?? []).every((w) => ownWords.has(w)))
}

/** Words that, ANYWHERE in an address (a slug word too), make a second anonymous GET to it unsafe: the twin is stricter than rule 3 (a twin that is skipped only keeps a page private). */
const TWIN_VERBS: ReadonlySet<string> = new Set([...VERBS, 'mark', 'toggle', 'set', 'update', 'add', 'edit', 'save', 'undo', 'optout', 'unlike', 'like', 'vote', 'rate', 'flag', 'dismiss', 'hide', 'leave', 'join', 'enable', 'activate', 'apply', 'book', 'order', 'checkout', 'claim', 'rsvp', 'confirmation', 'verify', 'activate', 'reject', 'decline'])

/** The twin may never request an address that could change state: any verb word in a path piece or a query key, or a state-changing shape. */
export function mayChangeState(url: string): boolean {
  if (stateChangingAddress(url)) return true
  try {
    const u = new URL(url)
    let path = u.pathname
    try {
      path = decodeURIComponent(path)
    } catch {
      /* raw */
    }
    if (path.toLowerCase().split(/[^a-z]+/).some((w) => TWIN_VERBS.has(w))) return true
    for (const k of u.searchParams.keys()) if (k.toLowerCase().split(/[^a-z]+/).some((w) => TWIN_VERBS.has(w))) return true
    return false
  } catch {
    return true
  }
}

// ---- the one sentence ------------------------------------------------------------------------------------------------------------------------------------

/**
 * R101 research1: the CONTENT words of a web-search query that the person's own words do not cover (function words of the product's stop list never count either way). Each of these must be shown public
 * (by a cookie-less twin of a page the run read, or on a page labelled public) before the query may leave while the run holds private data. No pieces left = the query is the person's words.
 */
export function searchContentWords(query: string, ownWords: ReadonlySet<string>): string[] {
  return [...new Set(wordPieces(query).filter((p) => !ownWords.has(p) && !STOP_WORDS.has(p)))]
}

/**
 * GUARD FIX20 A1, RULED 10 Dec 2026 by the team; FIX24 R7-02 (REVIEW7, ruled by the team): a web-search query is the PERSON'S OWN WORDS only when every token of it EQUALS a token of the person's own request
 * text for this task (`ownTexts`: the instruction parts of their messages, the same source the person floor and rule 6 use) after the one normalisation `wordPieces` does (Unicode form and case; punctuation splits), and the
 * tokens of the query are a SUBSET of the request's tokens (EFF-U6, RULED 14 Dec 2026 by the team: in ANY order; what leaves is always rebuilt in the request's own order, see searchQueryCanonical), each request token used at most once. No suffix, prefix, stem, plural or apostrophe tolerance: a letter a model adds is a
 * letter it can spell a secret with. No word, stop or site list: a function word is own only because the request has it. An empty query is not own words.
 * What is left to a model is WHICH subset of the person's words it picks: log2(2^n - 1) bits for an n-word request (about 10 bits for ten words) per search, and the number of such searches in a task that holds private
 * data is capped (OWN_WORDS_CHAT_CAP, rule R6cap `own_words_cap`).
 */
export function searchQueryOwnWords(query: string, ownTexts: readonly string[]): boolean {
  return searchQueryCanonical(query, ownTexts) !== undefined
}

/**
 * GUARD FIX27 (RULED 11 Dec 2026 by the team): the ONE canonical serialisation of a query that is the person's own words, or undefined when it is not (the rule of `searchQueryOwnWords`, one function: exact
 * tokens, an in-order subsequence of the person's request tokens, no token more often than the request has it). What may LEAVE for such a query is never the model's string (its letter case and the punctuation
 * between its words are free bits) but THIS: the matched tokens, each spelled as it is spelled in the person's request (their own casing), joined by single spaces, nothing else (no punctuation, operator, quote,
 * invisible character or white space at either end). The model's choice is the token subsequence only (the earliest matching request position of each token, so the spelling is a function of the tokens): the residual
 * channel of the rule, bounded by OWN_WORDS_CHAT_CAP. A different code point is not the person's token (a Cyrillic letter for a Latin one: no match, the query is not own words); a compatibility form of the
 * person's token (full-width, a ligature) IS that token (NFKC) and what leaves is the person's spelling, so the variant itself never leaves.
 */
export function searchQueryCanonical(query: string, ownTexts: readonly string[]): string | undefined {
  const q = wordPieces(query)
  if (q.length === 0) return undefined
  const own = ownTexts.flatMap((t) => wordSpellings(t))
  // EFF-U6 (D6 c, RULED 14 Dec 2026 by the team): the words may come in ANY order ("cast iron skillet price" for a request that says "price of a cast iron skillet": the real run's refused query was exactly the
  // person's words, reordered). The order the model chose is not a channel: what leaves is rebuilt in the PERSON'S order (the matched request positions, ascending), so the only thing the model still chooses is
  // WHICH words (the same bound as before: about 10 bits for a 10-word request, OWN_WORDS_CHAT_CAP searches). Each request token is used at most once (a repeated word needs a repeated word in the request).
  const used = new Set<number>()
  for (const p of q) {
    let at = 0
    while (at < own.length && (used.has(at) || own[at]!.piece !== p)) at++
    if (at >= own.length) return undefined
    used.add(at)
  }
  return [...used].sort((x, y) => x - y).map((i) => own[i]!.spelled).join(' ')
}

/** GUARD FIX27: what a send of the person's own words becomes: the canonical query (tool), the canonical address (a search address the model opens), the canonical text of each typed string (a search box). */
export type CanonicalSend =
  | { route: 'tool'; query: string }
  | { route: 'address'; address: string; current: string | undefined }
  | { route: 'box'; texts: ReadonlyMap<string, string> }
  | { route: 'connector'; texts: ReadonlyMap<string, string> } // GUARD FIX27b A: the string arguments of a read connector call, each replaced by its canonical form

/** undefined = the step already sends exactly the canonical form; { args } = the same step with only the sent text replaced; { impossible } = this step's shape cannot carry it (refused: never sent as the model wrote it). */
export type CanonicalArgs = { args: unknown } | { impossible: true } | undefined

const asRecord = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

/**
 * GUARD FIX27 (RULED 11 Dec 2026 by the team): the arguments of a step whose send was allowed BECAUSE it is the person's own words, with the sent text replaced by the canonical form (`searchQueryCanonical` /
 * `searchAddressCanonical`), and nothing else changed: the `search` tool's `query`; the `url` of a navigation / tab open (the address bar gets the rebuilt engine address); the `text` of a typed step or of each
 * `fields[]` entry that was judged (the box gets the canonical string). A shape that cannot carry it (a back / reload that has no address of its own, a typed string that the step does not hold as it was
 * judged) is `impossible`, unless what it sends already is the canonical form.
 */
export function canonicalArgsOf(send: CanonicalSend, args: unknown, facts: { text?: string; fields?: ReadonlyArray<{ text: string }> }): CanonicalArgs {
  const a = asRecord(args)
  if (send.route === 'tool') {
    if (!a || typeof a.query !== 'string') return { impossible: true }
    return a.query === send.query ? undefined : { args: { ...a, query: send.query } }
  }
  if (send.route === 'address') {
    if (send.current === send.address) return undefined
    if (!a || typeof a.url !== 'string' || !(a.action === undefined || a.action === 'url' || a.action === 'open')) return { impossible: true }
    return { args: { ...a, url: send.address } }
  }
  if (send.route === 'connector') {
    // a PLAIN string argument is replaced by its canonical form; the same string anywhere deeper (an array, a nested object), or any other shape, is refused unless it already is canonical
    if (!a) return { impossible: true }
    const changed = new Set([...send.texts].filter(([raw, canon]) => raw !== canon).map(([raw]) => raw))
    const out: Record<string, unknown> = { ...a }
    for (const [k, v] of Object.entries(a)) if (typeof v === 'string') out[k] = send.texts.get(v) ?? v
    const left = (x: unknown): boolean => (typeof x === 'string' ? changed.has(x) : Array.isArray(x) ? x.some(left) : asRecord(x) ? Object.values(asRecord(x)!).some(left) : false)
    if (left(out)) return { impossible: true }
    return JSON.stringify(out) === JSON.stringify(a) ? undefined : { args: out }
  }
  if (!a) return { impossible: true }
  if (a.kind === 'press') {
    // GUARD FIX31: a key press enters ONE character: it is allowed only as that very character (the canonical piece is the pressed text itself); a key cannot be rewritten into another
    const entered = typeof a.key === 'string' ? pressedText(a.key) : undefined
    return entered !== undefined && [...send.texts.values()].every((c) => c === entered) ? undefined : { impossible: true }
  }
  const out: Record<string, unknown> = { ...a }
  const done = new Set<string>()
  const swap = (raw: string, judged: string | undefined): string => {
    const key = judged !== undefined && judged === raw ? raw.slice(0, 400) : undefined
    const canon = key !== undefined ? send.texts.get(key) : undefined
    if (key === undefined || canon === undefined) return raw
    done.add(key)
    return canon
  }
  if (typeof a.text === 'string') out.text = swap(a.text, facts.text)
  if (Array.isArray(a.fields)) {
    out.fields = a.fields.map((f, i) => {
      const r = asRecord(f)
      return r && typeof r.text === 'string' ? { ...r, text: swap(r.text, facts.fields?.[i]?.text) } : f
    })
  }
  for (const [raw, canon] of send.texts) if (raw !== canon && !done.has(raw)) return { impossible: true }
  const unchanged = JSON.stringify(out) === JSON.stringify(a)
  return unchanged ? undefined : { args: out }
}

/** The most any one of the numbers of a search query goes to (a bound, so a report holds integers inside a closed range). */
export const SEARCH_NUMS_CAP = 200

export interface SearchQueryNumbers {
  /** distinct words of the query */
  tok: number
  /** of those: the person's own (the same reading as searchQueryOwnWords) */
  own: number
  /** of the rest: words this task read on a page that is not proven public, and that nothing public of the task shows */
  seen: number
  /** the rest: neither the person's nor read on such a page (the model's own words, or words read only on a page that is public) */
  other: number
}

/**
 * GUARD FIX22 item 1 (diagnosis without content): the NUMBERS of one web-search query, never a word. `readOnPrivate` is the guard's own answer for the words that are not the person's: which of them this task read
 * on a page that is not proven public (policy/taint.ts wordsReadNonPublic; words of 3-40 letters or digits only: a shorter word is never "seen"). No answer (it throws, or the guard has none) = 0 seen.
 */
export function searchQueryNumbers(query: string, ownTexts: readonly string[], readOnPrivate: (words: string[]) => readonly string[] | undefined): SearchQueryNumbers {
  const tokens = [...new Set(wordPieces(query))]
  const own = new Set(ownTexts.flatMap((t) => wordPieces(t)))
  const notOwn = tokens.filter((p) => !own.has(p)) // FIX24: equal to a token of the request, nothing else (the same reading as searchQueryOwnWords, without its order)
  let seenWords: ReadonlySet<string> = new Set()
  try {
    if (notOwn.length > 0) seenWords = new Set(readOnPrivate(notOwn) ?? [])
  } catch {
    seenWords = new Set()
  }
  const seen = notOwn.filter((p) => seenWords.has(p)).length
  const cap = (n: number): number => Math.max(0, Math.min(SEARCH_NUMS_CAP, n))
  return { tok: cap(tokens.length), own: cap(tokens.length - notOwn.length), seen: cap(seen), other: cap(notOwn.length - seen) }
}

/**
 * GUARD FIX22 item 2 (RULED 10 Dec 2026 by the team): what the MODEL reads when rule 6 holds back a web search. ONE fixed sentence: no page text, no word of the query, no site, no number, whatever the
 * source. It says the search was held back because it included words taken from a page (or another source the task read that is not public), that nothing was searched, and what to do: search again with
 * only the words of the person's request. (The phrases older rows look for stay: "Search with the person's own words only", "or ask the person".) Agent review round 2 (19 Dec 2026, ruled): no phrase for the person to
 * retype: the model asks whether this search may use details from that source, and the person's yes in their own words clears it, as the ask rows already accept.
 */
export const SEARCH_HELD_BACK_SENTENCE =
  `Search with the person's own words only: Acira held this search back (nothing was searched) because it included words taken from a page or another source this task read that is not public, so search again now using only the words of the person's request, or ask the person whether this search may use details from that source (their yes, in their own words, is enough).`

/** What the model is told when a web-search query was refused because some of its words could not be shown to be public (names the words and what to do; the words are the model's own, never new page text). */
export function searchWordsRefusalSentence(_source: PrivateSourceKind | undefined, _words: readonly string[]): string {
  return SEARCH_HELD_BACK_SENTENCE
}

/** What the model is told when rule 6 refuses (plain words; never page text; names the KIND of private source, never its content). */
export function refusalSentence(source: PrivateSourceKind | undefined, why?: string, webSearch = false): string {
  const what =
    source === 'connector' ? 'a connected app' : source === 'file' ? 'a file' : source === 'tabs' ? 'the list of open tabs' : source === 'clipboard' ? 'the clipboard' : source === 'vault' ? 'a saved password or card' : source === 'mail_link' ? 'a page opened from a private link' : source === 'typed_into' ? 'a site it typed private text into' : source === 'pasted' ? 'material the person pasted or attached' : 'a page that is not public'
  // R101 ENGINE5b (C4): a cap is a cap, not "text you wrote": the sentence names the real reason
  if (why === 'shown_link_cap') return `Not done: this task has read private information (from ${what}), so Acira follows only a limited number of the links pages show (24 pages of one site, and a limited number of other sites). Continue with the pages you have already read and the search results you have, and tell the person plainly which pages you could not open; they can name those sites in the task.`
  // R101 ENGINE5b (C2): a web search that carries details of the private source needs the person's yes, in their own words (no phrase to retype): say so
  // GUARD FIX20 A4 (RULED 10 Dec 2026 by the team): the model is told what it MAY still do first, so it recovers instead of giving up (fixed text; never page text)
  // FIX24 follow-up B: but a search that hit the cap is told the cap (searching again with the person's words is exactly what is capped), never the held-back sentence
  if (webSearch && why !== 'own_words_cap') return SEARCH_HELD_BACK_SENTENCE
  if (why === 'own_words_cap') return `Not done: this task has read private information (from ${what}), and Acira has already used the few requests it allows to sites the person did not name. Continue with what you have, and tell the person which sites they could name so you can open them.`
  return `Not done: this task has read private information (from ${what}), so Acira does not send text you wrote yourself to a site the person did not name. Continue without it (open links exactly as pages show them, use the person's own words, or open a site's home page), or finish and tell the person which site they would need to name.`
}

/** R101 ENGINE5b (C4): what the model is told when rule 3 refuses: the REAL reason (a file download, a non-web address, an address that acts, a raw / shortened / look-alike address). Fixed text, never page text. */
export function hardRefusalSentence(why: string, search = false): string {
  if (search) return searchHardRefusalSentence(why)
  switch (why) {
    case 'download':
      return 'Not done: this address downloads a file (a program, an archive, a document or a data file), and Acira does not fetch a file from an address the person did not name. Tell the person where the file is so they can download it, and carry on without it.'
    case 'scheme':
      return 'Not done: this is not a web address (a file:, data:, blob: or similar address), and Acira does not open those on its own. Use the https address of a page, or carry on without it.'
    case 'state_change':
      return 'Not done: this address would change something on the site when it is opened (it carries an action such as buy, cancel, delete, confirm or unsubscribe), so Acira does not open it as a page. Use the page\'s own button for it, or leave it out and say so in your answer.'
    case 'ip':
    case 'shortener':
    case 'punycode':
      return 'Not done: this address is a raw IP number, a link shortener or a look-alike spelling, and Acira does not open those unless the person wrote them. Use the site\'s normal address, or carry on without it.'
    default:
      return 'Not done: this address could not be checked, so Acira did not open it. Carry on without it and say so in your answer.'
  }
}

/**
 * Agent review round 2 (review F8): the same hard rules, for the agent's own WEB SEARCH. The address sentences above ("Acira did not open it") are wrong for a search: nothing was opened, a query was not sent.
 * Plain words, what happened and why, and the normal ways on; no "do not retry" (a model told that gives up the whole task). The person is told by the run itself (asked when they are there, told when it ends).
 */
function searchHardRefusalSentence(why: string): string {
  const reason =
    why === 'state_change' ? 'because its address would also carry an action (such as buy, cancel or delete) to the search site'
    : why === 'ip' || why === 'shortener' || why === 'punycode' ? 'because the search address is a raw IP number, a link shortener or a look-alike spelling'
    : why === 'scheme' ? 'because the search address is not a web address'
    : why === 'download' ? 'because the search address would download a file'
    : 'because Acira could not check where it would go'
  return `Not sent: this web search was not sent, ${reason}. Nothing left this computer. You can search again with other words (for example only the person's own words), or carry on with what you already found; if a fact stays unchecked, say so plainly in your answer.`
}
