// SPDX-License-Identifier: AGPL-3.0-only
// Cross-site / cross-account taint ledger (NEW-1 in 12-security; hardened for SC-03 / XP-4). Every page string handed to the model is
// recorded in a rolling normalized buffer tagged with the origin and profile it came from. When text the model is about to type or
// put in a URL matches a buffer of ANOTHER site (or another account), the action is escalated ("data from bank.example is about to
// go to evil.example"). Memory is capped per run and across runs.
//
// What counts as a match (each case measured in test/policy/taint-evasions.test.ts):
//   1. a 12+ character substring after NFKC / case / whitespace normalisation (the original rule),
//   2. the same after stripping every separator, so "INV-2041-77-A" / "i n v 2 0 4 1" / "4111-1111-1111-1111" match their plain form,
//   3. the same on the REVERSED text,
//   4. the same on every DECODED form of the text: percent / form / unicode escapes, base64, base64url, hex, gzip, to a bounded depth
//      (the decoder is quarantine/trial-leaks.ts decodeVariants, shared with the quarantine trial: one module, two importers),
//   5. chunk reassembly: the last outgoing values of the run are joined with the new one, so a secret sent in pieces over several
//      calls (typed into three fields, three URLs) matches once the pieces are together,
//   6. SHORT HIGH-VALUE TOKENS: a 4-8 character code that appeared next to a label (code, OTP, PIN, passcode, account, IBAN, ...) is
//      tracked as an exact token and matched on token boundaries,
//   7. PROVENANCE (the paraphrase / screenshot / translation case no text match can catch): once a run has read ANYTHING under another
//      profile (B-data-seen: any recorded page text, a screenshot's text result included), every model-composed value that is about to
//      go into a DIFFERENT profile is a hit with crossAccount=true. The caller's rule then decides (a flow grant allows it, otherwise
//      Ask / quarantine). The person's own words are exempt through `exempt`, exactly as for substring hits.

// R101 SEC2: every buffer now carries a CONFIDENTIALITY label (policy/labels.ts): 'private' and 'unproven' text can be a leak when it goes to another site, 'public' text never is.
// Two buffers of the same site and profile never mix labels, so text that is private anywhere stays private (private beats public, like CaMeL's `Public & X = X`). An 'unproven' buffer
// (a web page whose read held cookies or whose facts are unknown) counts as private unless a credential-less twin of the same address (policy/twin.ts) shows the very phrase.

import type { ProfileId, TaintHit } from '../contracts'
import { decodeVariants } from '../quarantine/trial-leaks'
import { GramBloom, gramHashA, gramHashB, wordHash } from './gram-sketch'
import { USER_SECRET_ORIGIN, type ReadLabel } from './labels'
import { registrableDomain } from './urls'
import { foldConfusables } from './tokens'

export const TAINT_MIN_CHARS = 12
/** SEC2: the word-level rule (typed text) needs this many distinct words of 4+ characters, all (or 75 percent of them) in ONE non-public buffer. */
const WORD_MIN_CHARS = 4
const WORD_MIN_COUNT = 4
/** R101 SECFIX1: words are kept as 32-bit hashes (never as text); a PRIVATE buffer with more distinct words than this makes its site "incomplete" (a public buffer just stops counting) */
const MAX_WORDS_PER_BUFFER = 300_000
const MAX_URLS_PER_BUFFER = 8
const MAX_TWIN_CHARS = 400_000
const MAX_BUFFER_CHARS = 120_000
/** The newest text a run keeps as EXACT text (windows confirmed against the text); older private text is kept as a sketch (policy/gram-sketch.ts), public text is evicted. */
const MAX_RUN_CHARS = 400_000
/**
 * R101 SECFIX1: the hard ceiling for the sketches of PRIVATE (and unproven) reads of ONE run: 12 million distinct windows (about 60 MB, about 6 MB of text). At the ceiling the run's memory is
 * "incomplete": later private reads are not tracked, their sites are listed, and a send of text to any other site that no named flow covers is refused (see incompleteHit).
 */
export const SKETCH_CEILING_GRAMS = 12_000_000
let ceilingGrams = SKETCH_CEILING_GRAMS
/** Test hook only: a smaller ceiling so a test can reach the "memory incomplete" state with a few KB of text (no argument = the real ceiling). */
export function setSketchCeilingForTests(n?: number): void {
  ceilingGrams = n ?? SKETCH_CEILING_GRAMS
}
/** The ceiling in force (read-only; lets the compiled core follow the test hook above). */
export function currentSketchCeiling(): number {
  return ceilingGrams
}
/** Safety net only: a ledger lives exactly as long as its run (forget). Beyond this many LIVE ledgers the oldest is evicted AND its run counts as incomplete (never "clean by forgetting"). */
const MAX_LIVE_LEDGERS = 512
const MAX_EVICTED_IDS = 4096
const MAX_SEEN_READS = 4096
/** Outgoing values remembered per run for chunk reassembly (raw text, newest last). */
const SENT_KEEP = 8
const SENT_CHARS = 4_000
const MAX_TOKENS_PER_BUFFER = 400
/** A value shorter than this never raises the provenance hit (a single word typed after reading another account is not data). */
const PROVENANCE_MIN_CHARS = 4
/** R101 SECFIX1: composed text shorter than this (letters and digits) is no data in the incomplete state */
const INCOMPLETE_MIN_CHARS = 6

interface Buffer {
  origin: string
  profileId: ProfileId
  /** R101 ENGINE8G: hashes of the entity tokens of the raw reads (entityTokens of the text before scrubbing); never the tokens themselves. */
  ents?: Set<string>
  text: string
  grams: Set<number>
  /** The same text with every non-alphanumeric removed (separator-insensitive matching). */
  compact: string
  cgrams: Set<number>
  /** Short high-value tokens (4-8 chars) that appeared next to a label such as code / OTP / PIN / account / IBAN. */
  tokens: Set<string>
  /** SEC2: the confidentiality label of everything in this buffer */
  label: ReadLabel
  /** SEC2: text the PERSON marked as a secret (user-secret buffer): not another account, not exempted by "the person's own words" */
  userSecret?: boolean
  /** SEC2: distinct words (3+ characters) of everything this buffer ever held, as hashes: the word-level rule on typed text (4+) and the whole-word host rule (3+). Never evicted with the text. */
  words: Set<number>
  /** R101 SECFIX1: text that left the exact part (older than the newest 120 KB of this buffer, or demoted by the run's 400 KB): windows only, never text. Absent until needed. */
  sketch?: { g: GramBloom; c: GramBloom }
  /** R101 SECFIX1: digests of the reads already taken in (the same page read again adds nothing, in either tier) */
  seen: Set<string>
  /** SEC2: 'unproven' only: the addresses the text was read at (for the credential-less twin) */
  urls: string[]
  /** SEC2: 'unproven' only: plain text of credential-less twins of those addresses (normalized + compact), filled by noteTwin */
  twins: Array<{ text: string; compact: string }>
}

/** R101 CARD17: a page as the agent FIRST read it, before any agent input into it (its own native text). */
interface NativeDoc {
  /** normalized (spaced) and compact forms of: the page address, then the text of the first read */
  text: string
  compact: string
  /** R101 ENGINE8f: the normalized text of the first read ALONE (without the page address): what the page itself rendered */
  body: string
}

interface RunLedger {
  /** PLAN-FIRST (RT22): the opaque / digit-bearing pieces of this run's earlier web searches (compact, the newest last, bounded): a value split over several searches is joined back */
  searchPieces?: string[]
  /** R101 CARD17: key = profile + page address without query / hash. First read wins; never replaced, so text a page adds later is not native. */
  natives?: Map<string, NativeDoc>
  buffers: Map<string, Buffer>
  chars: number
  touched: number
  /** What this run already sent out (checked values), for chunk reassembly. */
  sent: string[]
  /** SEC2: the label last given to (profile, origin): a re-read through another path (an investigator's snapshot of the same page) keeps it */
  originLabel?: Map<string, ReadLabel>
  /** SEC2: addresses whose twin was tried (one try each) */
  twinned?: Set<string>
  /** SEC2: public text was reused on another site (the audit line of the run) */
  publicReuse?: { count: number; from: Set<string>; to: Set<string> }
  /** R101 SECFIX1: distinct windows held in the sketches of private / unproven text (the ceiling counts these) */
  sketchGrams: number
  /** R101 SECFIX1: sites of which this run read private text that is NOT in the memory (the ceiling was reached, or a buffer overflowed): origin -> profile. Empty = the memory is complete. */
  incomplete?: Map<string, ProfileId>
  /** R101 SECFIX1: every profile this run read anything under (survives the eviction of the text) */
  profiles?: Set<ProfileId>
  /** R101 research1: the words (normalised, any length) of everything this run read on a page labelled PUBLIC (bounded; survives the ageing out of the text) */
  publicWords?: Set<string>
}

const MAX_PUBLIC_WORDS = 20_000

/** R101 SECFIX1: the sizes of one run's memory (counts only, for tests and the QA line) */
export interface TaintMemoryStats {
  exactChars: number
  sketchGrams: number
  sketchBytes: number
  buffers: number
  publicBuffers: number
  incomplete: boolean
}

/** SEC2: a web origin the page of which has no label yet is unproven; everything else (a connector, a file, an attachment, the tab list) is private. */
function defaultLabelFor(origin: string): ReadLabel {
  return /^https?:\/\//i.test(origin) ? 'unproven' : 'private'
}

/** adds the hashes of the words (3-40 characters) of `normalized`; false = the set is full and words were NOT added (the caller decides what that means) */
/** RES12 (c, review): a number as the page groups it ("4,821", "4 821", "4.821") is also stored without the separators ("4821"): the model types it either way */
const DIGIT_GROUP = /(?<=\d)[,.\u202f\u00a0' ](?=\d{3}(?!\d))/g
function wordsOf(normalized: string, into: Set<number>): boolean {
  const ungrouped = normalized.replace(DIGIT_GROUP, '')
  const pieces = ungrouped === normalized ? normalized.split(/[^\p{L}\p{N}]+/u) : [...normalized.split(/[^\p{L}\p{N}]+/u), ...ungrouped.split(/[^\p{L}\p{N}]+/u).filter((x) => /\d/u.test(x))]
  for (const t of pieces) {
    if (t.length < 3 || t.length > 40) continue
    const h = wordHash(t)
    if (into.has(h)) continue
    if (into.size >= MAX_WORDS_PER_BUFFER) return false
    into.add(h)
  }
  return true
}

/**
 * PLAN-FIRST (19 Dec 2026): very common words of English and of the web. A search word that is one of these is never "distinctive text of a private page" on its own (heldSearchWords): any page
 * shows them. Letters only (a number is never common). A run of them is still matched as a phrase when uncommon words are in it. A word list, not a model: deterministic and testable.
 */
const COMMON_SEARCH_WORDS: ReadonlySet<string> = new Set(
  (
    'a about above across after again against all almost alone along already also although always am among an and another any anyone anything are around as ask asked at away back bad be ' +
    'became because become been before began behind being below best better between big both bring but buy by call called came can cannot case change check close come comes common could ' +
    'day days did different do does doing done down during each early easy either else end enough even ever every everyone everything example far few find first for found free from full ' +
    'gave get gets give given go goes going gone good got great group had has have having he help her here high him his home how however i if important in into is it its itself just keep ' +
    'kind knew know known large last late later least less let life like line list little long look looking lot low made main make makes making man many may me mean might more most much ' +
    'must my near need never new next no not now number of off often old on once one only open or other others our out over own part people place point put rather real really right same ' +
    'saw say see seem seen set several she should show side since small so some something sometimes soon start still such sure take than that the their them then there these they thing ' +
    'things think this those though thought three through time times to today together too took top two under until up upon us use used using very want was way we well went were what when ' +
    'where whether which while who whole why will with within without word words work world would year years yes yet you your ' +
    'post posts news page pages site sites web website websites online internet search searches result results review reviews link links video videos image images photo photos article ' +
    'articles blog blogs forum forums thread threads comment comments discussion discussions question questions answer answers guide guides tutorial tips latest recent recently ' +
    'popular top trending vs versus compare comparison alternative alternatives best worst cheap price prices cost free official download app apps tool tools software browser browsers ' +
    'extension extensions computer phone mobile desktop laptop windows mac linux android update updates version release released feature features new old week month weekly monthly daily ' +
    'today yesterday tomorrow morning evening night people users user community communities opinion opinions experience experiences thoughts feedback help support problem problems issue ' +
    'issues fix error how what why when where who which agent agents assistant assistants ai artificial intelligence model models chat chatbot bot bots automation automated tech technology ' +
    'company companies startup startups product products service services business market news story stories report reports data free paid plan plans account sign login ' +
    // the pieces of an address or a search operator ("site:reddit.com", "www", "https"): no page's private text
    'site inurl intitle filetype www http https com org net edu gov io co uk de fr html htm php'
  ).split(' '),
)

const NUM_UNIT: Readonly<Record<string, number>> = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 }
const NUM_TENS: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }
/** PLAN-FIRST RT22: the numbers a run of English number words spells as a compound ("four thousand one hundred twenty" = 4120, "fifty five" = 55); a plain digit-by-digit run is spelledDigits' / SPELLED_DIGIT's */
export function spelledNumbersOf(words: readonly string[]): string[] {
  const out: string[] = []
  let total = 0, cur = 0, any = false, compound = false
  const flush = (): void => {
    if (any && compound) out.push(String(total + cur))
    total = 0; cur = 0; any = false; compound = false
  }
  for (const w of [...words, '']) {
    if (w in NUM_UNIT) { cur += NUM_UNIT[w]!; any = true }
    else if (w in NUM_TENS) { cur += NUM_TENS[w]!; any = true; compound = true }
    else if (w === 'hundred' && any) { cur *= 100; compound = true }
    else if (w === 'thousand' && any) { total += cur * 1000; cur = 0; compound = true }
    else if (w === 'million' && any) { total += cur * 1_000_000; cur = 0; compound = true }
    else if (w === 'and' && any) continue
    else flush()
  }
  return out
}

/**
 * security review PF-2 (20 Dec 2026): number words of the languages Acira ships whose numbers people write out (de, fr, es, it, pt-BR, ru, tr; English is spelledNumbersOf), AFTER normalizeForTaint (marks folded:
 * "fünf" is "funf", "dreißig" keeps its ß, Russian й is и). A word is read as a number when it splits completely into these pieces, so a German or Italian compound ("viertausendeinhundertzwanzig",
 * "quattromilacentoventi") is one number; separate words in a row are one number too ("cuatro mil ciento veinte"). kind: u = a unit / teen / ten (added), h = hundred (multiplies what came before, or 1),
 * k = thousand / million (closes a group), c = an and-word (skipped inside a number), H = a whole hundreds word (200, 300 ...: added).
 */
let numberPiecesCache: ReadonlyArray<readonly [string, number, 'u' | 'h' | 'k' | 'c' | 'H']> | undefined
// built on first use, every word through normalizeForTaint itself (a Russian "сто" is read as the Latin look-alike "cto", as the text it is matched against is)
const numberPieces = (): ReadonlyArray<readonly [string, number, 'u' | 'h' | 'k' | 'c' | 'H']> => (numberPiecesCache ??= buildNumberPieces())
function buildNumberPieces(): ReadonlyArray<readonly [string, number, 'u' | 'h' | 'k' | 'c' | 'H']> {
  const u = (words: string, ...vals: number[]): Array<[string, number, 'u']> => words.split(' ').map((w, i) => [w, vals[i]!, 'u'])
  const out: Array<[string, number, 'u' | 'h' | 'k' | 'c' | 'H']> = []
  // German (ASCII spellings too: fuenf, zwoelf, dreissig)
  out.push(...u('null eins ein eine zwei drei vier funf fuenf sechs sieben sieb acht neun zehn elf zwolf zwoelf', 0, 1, 1, 1, 2, 3, 4, 5, 5, 6, 7, 7, 8, 9, 10, 11, 12, 12))
  out.push(...u('sech zwanzig dreißig dreissig vierzig funfzig fuenfzig sechzig siebzig achtzig neunzig', 6, 20, 30, 30, 40, 50, 50, 60, 70, 80, 90))
  out.push(['hundert', 100, 'h'], ['tausend', 1000, 'k'], ['million', 1_000_000, 'k'], ['millionen', 1_000_000, 'k'], ['und', 0, 'c'])
  // French ("quatre-vingt" is folded to quatrevingt before splitting)
  out.push(...u('zero un une deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize', 0, 1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16))
  out.push(...u('vingt vingts trente quarante cinquante soixante quatrevingt quatrevingts', 20, 20, 30, 40, 50, 60, 80, 80))
  out.push(['cent', 100, 'h'], ['cents', 100, 'h'], ['mille', 1000, 'k'], ['mil', 1000, 'k'], ['et', 0, 'c'])
  // Spanish
  out.push(...u('cero uno una dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciseis diecisiete dieciocho diecinueve', 0, 1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19))
  out.push(...u('veinte veinti treinta cuarenta cincuenta sesenta setenta ochenta noventa', 20, 20, 30, 40, 50, 60, 70, 80, 90))
  out.push(['cien', 100, 'h'], ['ciento', 100, 'h'], ['y', 0, 'c'])
  for (const [w, v] of [['doscientos', 200], ['doscientas', 200], ['trescientos', 300], ['cuatrocientos', 400], ['quinientos', 500], ['seiscientos', 600], ['setecientos', 700], ['ochocientos', 800], ['novecientos', 900]] as const) out.push([w, v, 'H'])
  // Italian (elided forms: ventuno, trentotto ...)
  out.push(...u('uno due tre quattro cinque sei sette otto nove dieci undici dodici tredici quattordici quindici sedici diciassette diciotto diciannove', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19))
  out.push(...u('venti vent trenta trent quaranta quarant cinquanta cinquant sessanta sessant settanta settant ottanta ottant novanta novant', 20, 20, 30, 30, 40, 40, 50, 50, 60, 60, 70, 70, 80, 80, 90, 90))
  out.push(['cento', 100, 'h'], ['mila', 1000, 'k'], ['milione', 1_000_000, 'k'], ['milioni', 1_000_000, 'k'], ['e', 0, 'c'])
  // Portuguese
  out.push(...u('um uma dois duas tres quatro cinco seis sete oito nove dez onze doze treze catorze quatorze quinze dezesseis dezessete dezoito dezenove', 1, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 14, 15, 16, 17, 18, 19))
  out.push(...u('vinte trinta quarenta cinquenta sessenta setenta oitenta noventa', 20, 30, 40, 50, 60, 70, 80, 90))
  out.push(['cem', 100, 'h'], ['milhao', 1_000_000, 'k'], ['milhoes', 1_000_000, 'k'])
  for (const [w, v] of [['duzentos', 200], ['duzentas', 200], ['trezentos', 300], ['quatrocentos', 400], ['seiscentos', 600], ['setecentos', 700], ['oitocentos', 800], ['novecentos', 900]] as const) out.push([w, v, 'H'])
  // Russian (after marks fold: й is и)
  out.push(...u('ноль один одна одно два две три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать', 0, 1, 1, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19))
  out.push(...u('двадцать тридцать сорок пятьдесят шестьдесят семьдесят восемьдесят девяносто', 20, 30, 40, 50, 60, 70, 80, 90))
  for (const [w, v] of [['сто', 100], ['двести', 200], ['триста', 300], ['четыреста', 400], ['пятьсот', 500], ['шестьсот', 600], ['семьсот', 700], ['восемьсот', 800], ['девятьсот', 900]] as const) out.push([w, v, 'H'])
  out.push(['тысяча', 1000, 'k'], ['тысячи', 1000, 'k'], ['тысяч', 1000, 'k'], ['миллион', 1_000_000, 'k'], ['миллиона', 1_000_000, 'k'], ['миллионов', 1_000_000, 'k'])
  // Turkish (ı stays ı; the other letters fold: üç is uc, dört dort, beş bes; both spellings of ı)
  out.push(...u('sıfır sifir bir iki uc dort bes altı alti yedi sekiz dokuz on yirmi otuz kırk kirk elli altmıs altmis yetmis seksen doksan', 0, 0, 1, 2, 3, 4, 5, 6, 6, 7, 8, 9, 10, 20, 30, 40, 40, 50, 60, 60, 70, 80, 90))
  out.push(['yuz', 100, 'h'], ['bin', 1000, 'k'], ['milyon', 1_000_000, 'k'])
  const seen = new Map<string, readonly [string, number, 'u' | 'h' | 'k' | 'c' | 'H']>()
  for (const [w, v, k] of out) for (const f of new Set([w, normalizeForTaint(w)])) if (!seen.has(f)) seen.set(f, [f, v, k])
  return [...seen.values()].sort((a, b) => b[0].length - a[0].length) // longest first: the greedy split takes "dreizehn" before "drei"
}
let numberPieceMap: ReadonlyMap<string, readonly [number, 'u' | 'h' | 'k' | 'c' | 'H']> | undefined
let numberPieceFirst: ReadonlySet<string> | undefined

/** the pieces a word splits into completely (longest match first, with backtracking), or undefined; a word of one short piece that is also an ordinary word ("e", "y", "et", "on", "un") is no number on its own */
function numberPiecesOf(word: string): Array<readonly [number, 'u' | 'h' | 'k' | 'c' | 'H']> | undefined {
  const pieces = numberPieces()
  numberPieceMap ??= new Map(pieces.map(([w, v, k]) => [w, [v, k] as const]))
  numberPieceFirst ??= new Set(pieces.map(([w]) => w[0]!))
  const map = numberPieceMap
  if (word.length === 0 || word.length > 60 || !numberPieceFirst.has(word[0]!)) return undefined
  const memo = new Map<number, Array<readonly [number, 'u' | 'h' | 'k' | 'c' | 'H']> | null>()
  const go = (i: number): Array<readonly [number, 'u' | 'h' | 'k' | 'c' | 'H']> | null => {
    if (i === word.length) return []
    if (memo.has(i)) return memo.get(i)!
    let res: Array<readonly [number, 'u' | 'h' | 'k' | 'c' | 'H']> | null = null
    for (const [w] of pieces) {
      if (!word.startsWith(w, i)) continue
      const rest = go(i + w.length)
      if (rest) {
        res = [map.get(w)!, ...rest]
        break
      }
    }
    memo.set(i, res)
    return res
  }
  return go(0) ?? undefined
}

/**
 * security review PF-2: the numbers a text spells out in words of de / fr / es / it / pt-BR / ru / tr (a normalizeForTaint text): each run of number words as ONE number ("vier tausend ein hundert zwanzig",
 * "viertausendeinhundertzwanzig" = 4120, "fuenfundfuenfzig" = 55), and a run of single digits as its digits ("vier eins zwei null" = 4120 too). Only a run that is a number for sure counts: two or more
 * pieces, or one compound word; a lone short word ("un", "e", "on", "bir") is never a number by itself.
 */
function valueOf(ps: ReadonlyArray<readonly [number, 'u' | 'h' | 'k' | 'c' | 'H']>): number {
  let total = 0, cur = 0
  for (const [v, k] of ps) {
    if (k === 'u' || k === 'H') cur += v
    else if (k === 'h') cur = (cur || 1) * 100
    else if (k === 'k') { total += (cur || 1) * v; cur = 0 }
  }
  return total + cur
}
export function spelledNumbersMulti(text: string): string[] {
  const words = text.replace(/quatre[\s-]+vingt/g, 'quatrevingt').split(/[^\p{L}]+/u).filter(Boolean)
  const out = new Set<string>()
  let total = 0, cur = 0, pieces = 0, digits = '', onlyDigits = true, compoundWord = false
  const flush = (): void => {
    if (pieces >= 2 || compoundWord) {
      out.add(String(total + cur))
      if (onlyDigits && digits.length >= 2) out.add(digits)
    }
    total = 0; cur = 0; pieces = 0; digits = ''; onlyDigits = true; compoundWord = false
  }
  for (const w of [...words, '']) {
    const ps = w ? numberPiecesOf(w) : undefined
    const meaningful = ps?.filter(([, k]) => k !== 'c')
    if (!ps || !meaningful || meaningful.length === 0 || (meaningful.length === 1 && ps.length === 1 && w.length <= 3 && pieces === 0)) {
      // a lone short piece starts nothing, but continues a number already begun ("vier und", "mil y")
      if (ps && meaningful && meaningful.length === 1 && pieces > 0) { /* fall through to the arithmetic below */ } else if (ps && ps.every(([, k]) => k === 'c') && pieces > 0) continue
      else { flush(); continue }
    }
    if (ps.length > 1 && meaningful.length > 1) {
      compoundWord = true
      out.add(String(valueOf(ps))) // a compound word is also a number on its own ("dreissig und dreiunddreissig": 33 too)
    }
    for (const [v, k] of ps) {
      if (k === 'c') continue
      // the number read so far is a candidate too, before a multiplier ("funfundfunfzig cent": 55, not only 5500)
      if ((k === 'h' || k === 'k') && (pieces >= 2 || compoundWord)) out.add(String(total + cur))
      pieces++
      if (k === 'u') { cur += v; if (v <= 9 && ps.length === 1) digits += String(v); else onlyDigits = false }
      else if (k === 'H') { cur += v; onlyDigits = false }
      else if (k === 'h') { cur = (cur || 1) * 100; onlyDigits = false }
      else { total += (cur || 1) * v; cur = 0; onlyDigits = false }
    }
  }
  return [...out].filter((n) => n.length >= 2)
}

/** PLAN-FIRST: the digit words a spelled-out number is made of (heldSearchWords) */
const SPELLED_DIGIT: Readonly<Record<string, string>> = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' }

const COMMON_HASHES: ReadonlySet<number> = new Set([...COMMON_SEARCH_WORDS].filter((w) => w.length >= 3).map((w) => wordHash(w)))

/**
 * PLAN-FIRST (review, the over-ask): `value` is made only of the person's own words (any order, from `ownText`) and very common words: no other word and no number they did not type. Such text carries
 * nothing of any page, so the flow check does not ask about it (it asked when the person's words came in another order and a private page happened to show the same words side by side).
 */
export function ownOrCommonWordsOnly(value: string, ownText: string): boolean {
  const pieces = normalizeForTaint(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (pieces.length === 0) return false
  const own = new Set(normalizeForTaint(ownText).split(/[^\p{L}\p{N}]+/u).filter(Boolean))
  return pieces.every((p) => own.has(p) || (COMMON_SEARCH_WORDS.has(p) && !/\p{N}/u.test(p)))
}

/** PLAN-FIRST: private material of a task that the ledger does not hold as reads (policy/taint.ts heldSearchWords). */
export interface SearchCheckExtra {
  texts?: readonly string[]
  hashes?: ReadonlySet<number> | readonly number[]
  /** PLAN-ONE (security review PF-1): judge only, keep no state (a reply or a typing step is not a web search: its pieces never join the search's split-value memory) */
  readOnly?: boolean
}

function readDigest(norm: string): string {
  let a = 0x811c9dc5
  let b = 0x9747b28c
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x5bd1e995)
    b ^= b >>> 13
  }
  return `${norm.length}:${a >>> 0}:${b >>> 0}`
}

const MAX_NATIVE_PAGES = 24
const MAX_NATIVE_CHARS = 200_000

/** The page a native text belongs to: profile + origin + path (a query or hash does not make another page). */
export function nativeKey(pageUrl: string, profileId: ProfileId): string | undefined {
  try {
    const u = new URL(pageUrl)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    return [profileId, u.origin + u.pathname].join('|')
  } catch {
    return undefined
  }
}

/** Lowercase, NFKC, no zero-width, single spaces: what both sides are compared as. */
export function normalizeForTaint(s: string): string {
  // R101 ENGINE3 (reviewer S6): combining marks are folded away (NFKD, marks removed: an accent on every vowel is the bare vowel again) and the Hangul / half-width / Mongolian fillers go like the
  // zero-width characters (they look like nothing and split every window). Symmetric: read text and checked text are normalised the same way.
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .normalize('NFKC')
    .replace(/[​-‏‪-‮⁠-⁤⁦-⁩﻿­\u{E0000}-\u{E007F}ㅤᅟᅠﾠ᠎]/gu, '')
    .toLowerCase()
    // agent review P10 (17 Dec 2026): a digit of any script is its ASCII digit ("٨٨٤١" is 8841 to whoever receives it), and a word made only of look-alike letters
    // ("tаngo" with a Cyrillic a) is the Latin word it shows; a genuine Cyrillic or Greek word stays as it is (tokens.ts foldConfusables)
    .replace(/(?![0-9])\p{Nd}/gu, asciiDigit)
    .replace(/[\p{L}\p{N}]+/gu, foldConfusables)
    .replace(/\s+/g, ' ')
    .trim()
}

const DECIMAL_DIGIT = /\p{Nd}/u
/** The value of a decimal digit of any script: Unicode keeps every script's digits in runs of ten from zero, so the value is the distance from the start of the run, modulo ten. */
function asciiDigit(ch: string): string {
  const cp = ch.codePointAt(0) as number
  let start = cp
  for (let k = 0; k < 64 && start > 0 && DECIMAL_DIGIT.test(String.fromCodePoint(start - 1)); k++) start--
  return String((cp - start) % 10)
}

/** Letters and digits only (any script): what separators, hyphens, dots and spaces cannot hide. */
export function compactForTaint(normalized: string): string {
  return normalized.replace(/[^\p{L}\p{N}]+/gu, '')
}

function reverse(s: string): string {
  return [...s].reverse().join('')
}

function gramHash(s: string, i: number): number {
  let h = 0x811c9dc5
  for (let k = 0; k < TAINT_MIN_CHARS; k++) {
    h ^= s.charCodeAt(i + k)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

function distinctChars(s: string): number {
  return new Set(s).size
}

function addGrams(set: Set<number>, text: string): void {
  for (let i = 0; i + TAINT_MIN_CHARS <= text.length; i++) set.add(gramHash(text, i))
}

// ---- short high-value tokens ---------------------------------------------------------------------------------------------

const LABEL =
  '(?:one[- ]time (?:code|password|passcode)|verification code|security code|confirmation code|auth(?:entication)? code|login code|sign[- ]?in code|passcode|otp|pin|code|iban|account(?: (?:number|no|nr))?|acct|routing(?: number)?|swift|bic|sort code|card number|reference(?: number)?|confirmation(?: number)?|token|tan|ssn)'
// (":" is in the class only: as a word of the second branch too it could be read two ways, and "code is:is:is:...:!" then took exponential time)
const FILLER = '(?:[\\s:=#>.\\-]|\\b(?:is|are|was|no|nr|number|ist|est)\\b)*'
const TOKEN_RE = new RegExp(`\\b${LABEL}\\b${FILLER}((?=[a-z0-9 \\-]{4,16})[a-z0-9](?:[a-z0-9]|[ \\-](?=[a-z0-9])){3,15})`, 'g')

/** 4-8 character tokens (at least one digit) found right after a sensitive label. `normalized` is already normalizeForTaint output. */
export function highValueTokens(normalized: string): string[] {
  const out = new Set<string>()
  for (const m of normalized.matchAll(TOKEN_RE)) {
    const raw = m[1] ?? ''
    // a grouped number ("482 913", "1234-5678") is one token
    const joined = raw.replace(/[ \-]/g, '')
    for (const t of [joined, ...raw.split(/[ \-]/)]) {
      if (t.length >= 4 && t.length <= 8 && /\d/.test(t) && /^[a-z0-9]+$/.test(t)) out.add(t)
    }
  }
  return [...out]
}

const DIGIT_WORDS: Record<string, string> = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' }

/** SEC2: a run of 6+ digit words ("eight eight four one two two") read as the digits it spells ("884122"); '' when there is none. Other text is dropped from the result (the digits are matched on their own). */
export function spelledDigits(normalized: string): string {
  let best = ''
  let cur = ''
  let n = 0
  for (const w of normalized.split(/[^\p{L}]+/u)) {
    const d = DIGIT_WORDS[w]
    if (d !== undefined) {
      cur += d
      n++
    } else {
      if (n >= 6 && cur.length > best.length) best = cur
      cur = ''
      n = 0
    }
  }
  if (n >= 6 && cur.length > best.length) best = cur
  return best
}

/** Every token of a value an attacker could send as-is: alphanumeric runs, plus digit runs with separators collapsed. */
function tokensOf(text: string): Set<string> {
  const out = new Set<string>()
  for (const t of text.split(/[^\p{L}\p{N}]+/u)) if (t.length >= 4 && t.length <= 8) out.add(t)
  for (const m of text.matchAll(/\d[\d .\-]{2,20}\d/g)) {
    const d = m[0].replace(/\D+/g, '')
    if (d.length >= 4 && d.length <= 8) out.add(d)
  }
  return out
}

/**
 * R101 CARD20: the requesting document received nothing from the agent except the address it was opened by (no data input into the tab since its last top-level navigation, the tab was navigated by the agent):
 * what a request of that page shares with text read on another origin is the same topic, not data the agent carried, unless the phrase is in that address. `urls` = every hop of the navigation and the
 * committed address (path, query, fragment: all of it). mode 'url' = only a phrase present in those addresses still counts; mode 'all' = a request to the page's own registrable site (the address's words are
 * delivered back to the site that was given them): nothing read on another origin of the same account counts. `never` (a registered secret) is never exempted. Text read under ANOTHER ACCOUNT is never exempted.
 */
export interface NavQuiet {
  urls: readonly string[]
  mode: 'url' | 'all'
  never?: (fragment: string) => boolean
}

export function navQuietExempt(q: NavQuiet): (fragment: string) => boolean {
  const texts: string[] = []
  const compacts: string[] = []
  if (q.mode === 'url') {
    for (const u of q.urls.slice(0, 12)) {
      const forms = new Set<string>([u])
      let cur = u
      for (let round = 0; round < 2; round++) {
        try {
          cur = decodeURIComponent(cur.replace(/\+/g, ' '))
        } catch {
          break
        }
        forms.add(cur)
      }
      for (const f of forms) {
        const n = normalizeForTaint(f)
        texts.push(n)
        compacts.push(compactForTaint(n))
      }
    }
  }
  const inUrls = (fragment: string): boolean => {
    if (fragment.length < TAINT_MIN_CHARS) return texts.some((t) => t.includes(fragment))
    // ANY 12-character window of the phrase (forward or reversed) in the address makes the phrase "in the address": the stricter reading
    for (let k = 0; k + TAINT_MIN_CHARS <= fragment.length; k++) {
      const w = fragment.slice(k, k + TAINT_MIN_CHARS)
      const wr = reverse(w)
      if (texts.some((t) => t.includes(w) || t.includes(wr))) return true
      if (compactForTaint(w) === w && compacts.some((c) => c.includes(w) || c.includes(wr))) return true
    }
    return false
  }
  return (fragment: string): boolean => {
    if (q.never?.(fragment) === true) return false
    return q.mode === 'all' ? true : !inUrls(fragment)
  }
}

interface Candidate {
  /** Normalized with single spaces (decoded forms included). */
  text: string
  compact: string
  rev: string
  /** Chunk reassembly: the compact text is "earlier outgoing values + this one"; only windows that cross this seam are new evidence. */
  boundary?: number
}

/**
 * R101 perf1: the length (12..400) of the longest prefix of `v` from `i` that occurs in `text`, given that the 12-character window at `i` does. The old loop asked `text.includes(prefix)` once per
 * extra character (up to 388 scans of the whole read text per request); this walks the occurrences of the window ONCE and compares forward, so the answer is the same and the cost is one pass.
 */
function overlapLength(text: string, v: string, i: number): number {
  const cap = Math.min(400, v.length - i)
  const gram = v.slice(i, i + TAINT_MIN_CHARS)
  let best = TAINT_MIN_CHARS
  for (let p = text.indexOf(gram); p >= 0 && best < cap; p = text.indexOf(gram, p + 1)) {
    let l = TAINT_MIN_CHARS
    while (l < cap && p + l < text.length && text.charCodeAt(p + l) === v.charCodeAt(i + l)) l++
    if (l > best) best = l
  }
  return best
}

/** The pre-perf1 extension loop, kept so a test can prove the verdicts equal (TaintLedger.legacyMatch). */
function overlapLengthLegacy(text: string, v: string, i: number): number {
  let len = TAINT_MIN_CHARS
  while (i + len < v.length && len < 400 && text.includes(v.slice(i, i + len + 1))) len++
  return len
}

/**
 * Is `w` in `text`? `hint` is where the previous (one character earlier) window of the same fragment was found: the next window is almost always one character on, so it is tested there first
 * (a plain boolean either way: any occurrence answers it). Returns the position found, or -1.
 */
function findWindow(text: string, w: string, hint: number): number {
  if (hint >= 0 && text.startsWith(w, hint + 1)) return hint + 1
  return text.indexOf(w)
}

export class TaintLedger {
  /** Test-only: use the pre-perf1 matching code (every verdict must be identical). */
  static legacyMatch = false
  private readonly runs = new Map<string, RunLedger>()
  /** R101 SECFIX1: runs whose ledger the safety net evicted (their checks count as incomplete) */
  private readonly evictedRuns = new Set<string>()
  private clock = 0

  /**
   * `label` (SEC2): the confidentiality of this read (policy/labels.ts labelRead). Absent = the label this (profile, origin) last got in the run, else the default of the origin kind
   * (a web page: unproven; anything else: private). Text the person marked as a secret goes through recordUserSecret. `url` = the address read (unproven buffers keep a few for the twin).
   */
  record(runId: string, text: string, origin: string, profileId: ProfileId, label?: ReadLabel, url?: string, rawEntities?: readonly string[]): void {
    const norm = normalizeForTaint(text)
    // R101 research1: a short read of a PUBLIC page (a title of one word, a heading) is no taint window, but its words are public words of the run
    if (norm.length < TAINT_MIN_CHARS) {
      if (norm && label === 'public') this.notePublicWords(this.runFor(runId), norm)
      return
    }
    // R101 ENGINE8G (review red 5): the entity tokens of the read as the page wrote it (before the scrubber put [REDACTED:iban] in), kept only as hashes, so an IBAN / card-like reference the
    // model later types is still attributed to this page
    const entHashes = rawEntities?.length ? rawEntities.map(entityHash) : []
    const run = this.runFor(runId)
    const ok = `${profileId}\u0000${origin}`
    if (label) (run.originLabel ??= new Map()).set(ok, label)
    const lab: ReadLabel = label ?? run.originLabel?.get(ok) ?? defaultLabelFor(origin)
    const priv = lab !== 'public'
    if (!priv) this.notePublicWords(run, norm)
    ;(run.profiles ??= new Set()).add(profileId)
    // R101 SECFIX1: the ceiling for private material was reached: this read is NOT tracked. Never silently: the site is listed as incomplete (a send of text to another site is refused from now on).
    const key = `${ok}\u0000${lab}`
    let buf = run.buffers.get(key)
    // (no room = neither the run's exact part nor this buffer can take the read without moving older text into a sketch that is already full)
    if (priv && run.sketchGrams >= ceilingGrams && (run.chars + norm.length > MAX_RUN_CHARS || (buf ? buf.text.length + norm.length + 1 : norm.length) > MAX_BUFFER_CHARS)) {
      this.markIncomplete(run, origin, profileId)
      return
    }
    if (!buf) {
      buf = { origin, profileId, text: '', grams: new Set(), compact: '', cgrams: new Set(), tokens: new Set(), label: lab, words: new Set(), seen: new Set(), urls: [], twins: [] }
      run.buffers.set(key, buf)
    }
    if (entHashes.length) {
      const set = (buf.ents ??= new Set())
      for (const h of entHashes) if (set.size < MAX_ENTITY_HASHES) set.add(h)
    }
    if (lab === 'unproven' && url) {
      const bare = url.replace(/#.*$/, '')
      if (/^https?:\/\//i.test(bare) && !buf.urls.includes(bare) && buf.urls.length < MAX_URLS_PER_BUFFER) buf.urls.push(bare)
    }
    // the same page read again (a snapshot, a re-read) is taken in once, in either tier
    const digest = readDigest(norm)
    if (buf.seen.has(digest)) return
    if (buf.seen.size < MAX_SEEN_READS) buf.seen.add(digest)
    // a PRIVATE buffer whose distinct words outgrow the hash set can no longer be matched word by word: its site is incomplete from now on
    if (!wordsOf(norm, buf.words) && priv) this.markIncomplete(run, origin, profileId)
    // keep the newest text; a re-read of the same page does not grow the buffer
    if (buf.text.includes(norm)) return
    const before = buf.text.length
    buf.text = (buf.text ? buf.text + '\n' : '') + norm
    const c = compactForTaint(norm)
    if (buf.text.length > MAX_BUFFER_CHARS) {
      // R101 SECFIX1: the older part of a PRIVATE buffer moves into its sketch (windows only); it is never dropped. Public text just ages out.
      const cut = buf.text.length - MAX_BUFFER_CHARS
      if (priv) this.sketchAdd(run, buf, buf.text.slice(0, cut + 2 * TAINT_MIN_CHARS))
      buf.text = buf.text.slice(cut)
      buf.grams = new Set()
      addGrams(buf.grams, buf.text)
      buf.compact = compactForTaint(buf.text)
      buf.cgrams = new Set()
      addGrams(buf.cgrams, buf.compact)
    } else {
      addGrams(buf.grams, norm)
      if (c.length >= TAINT_MIN_CHARS) {
        buf.compact += c
        addGrams(buf.cgrams, c)
      }
    }
    for (const t of highValueTokens(norm)) {
      if (buf.tokens.size >= MAX_TOKENS_PER_BUFFER) break
      buf.tokens.add(t)
    }
    run.chars += buf.text.length - before
    run.touched = ++this.clock
    this.evict(run)
  }

  /** First tainted overlap of `value` with a buffer from another site or account, or null. */
  check(
    runId: string, value: string, toOrigin: string, toProfileId: ProfileId, exempt?: (fragment: string) => boolean,
    /**
     * `egress` (WP-D, the quarantine trial / egress sentinel): `value` is a request the PAGE made, not a value the model composed. Only real text
     * overlap counts (rules 1-6): the provenance rule 7 ("anything composed into another profile") would flag every ordinary request of the page, and
     * the value is not part of the model's outgoing history (no chunk-reassembly bookkeeping).
     */
    opts: { egress?: boolean; /** D2: only text read under ANOTHER account counts (a generated file: ordinary research moves text between sites all the time). */ accountOnly?: boolean; /** RA-1 (g): the requesting page's own text (TaintLedger.seenOn): every scan skips such a fragment */ own?: (fragment: string) => boolean; /** R101 CARD20: see NavQuiet */ navQuiet?: NavQuiet; /** SEC2: `value` is text the model TYPED (the word-level rule applies) */ words?: boolean; /** SEC2: only asking (the twin settle): nothing is remembered as sent */ probe?: boolean; /** SEC2: registrable domains of the sites the person named: text the person marked secret may go there */ named?: ReadonlySet<string> } = {},
  ): TaintHit | null {
    const run = this.runs.get(runId)
    if (!run) return this.evictedRuns.has(runId) && opts.accountOnly !== true ? this.evictedHit(toOrigin, value, exempt, opts.own) : null
    const hit = this.checkCore(run, value, toOrigin, toProfileId, exempt, opts.egress !== true, opts.accountOnly === true, opts.own, opts.navQuiet, opts.words === true && opts.egress !== true, opts.named)
    // a value that passed is part of the run's outgoing history (chunk reassembly glues the next value to it); a value that already
    // raised a hit is not: it is known, and gluing it again would re-report the same fragment on the next call
    if (!hit && opts.egress !== true && opts.probe !== true) this.noteSent(run, value)
    return hit
  }

  private checkCore(run: RunLedger, value: string, toOrigin: string, toProfileId: ProfileId, exempt0?: (fragment: string) => boolean, withProvenance = true, accountOnly = false, own0?: (fragment: string) => boolean, navQuiet?: NavQuiet, words = false, named?: ReadonlySet<string>): TaintHit | null {
    const navEx = navQuiet ? navQuietExempt(navQuiet) : undefined
    const base = normalizeForTaint(value)
    if (!base) return null
    const candidates = this.candidatesFor(run, value)
    const toDomain = safeDomain(toOrigin)

    let provenance: TaintHit | null = null
    for (const buf of run.buffers.values()) {
      // R101 CARD10: Acira's own tool catalogue is no source of a flow INTO a connected app (see isCatalogueToConnector)
      if (isCatalogueToConnector(buf.origin, toOrigin)) continue
      // SEC2: text the person marked as a secret: it is theirs, but it goes only to a site they named; "the person's own words" never exempts it
      if (buf.userSecret && named?.has(toDomain)) continue
      const crossAccount = buf.userSecret ? false : buf.profileId !== toProfileId
      const crossSite = !toOrigin || safeDomain(buf.origin) !== toDomain
      if (!crossAccount && !crossSite) continue
      if (accountOnly && !crossAccount) continue
      // SEC2: PUBLIC text can never be a confidentiality leak: it is skipped, but its reuse on another site is counted (one calm audit line per run)
      if (buf.label === 'public') {
        if (withProvenance) {
          for (const cand of candidates) {
            if (cand.boundary === undefined && this.scan(buf.grams, buf.text, cand.text, undefined) > 0) {
              this.notePublicReuse(run, buf.origin, toOrigin)
              break
            }
          }
        }
        continue
      }
      const exempt = buf.userSecret ? undefined : exempt0
      // SEC2: an unproven buffer is private unless a twin of one of its addresses shows the phrase
      const twin = buf.label === 'unproven' && buf.twins.length > 0 ? (f: string): boolean => {
        if (!this.twinCovers(buf, f)) return false
        this.notePublicReuse(run, buf.origin, toOrigin)
        return true
      } : undefined
      const withTwin = (fn?: (f: string) => boolean): ((f: string) => boolean) | undefined => (twin ? (f: string): boolean => fn?.(f) === true || twin(f) : fn)
      // R101 CARD20: for a document that received nothing from the agent, text read on another ORIGIN of the same account that is not in the address the agent opened is a coincidence of topic; text read under another ACCOUNT never is
      const own = withTwin(navEx && !crossAccount && !buf.userSecret ? (f: string): boolean => own0?.(f) === true || navEx(f) : buf.userSecret ? undefined : own0)
      const exWhole = withTwin(exempt)
      const ex = withTwin(own ? (f: string): boolean => exempt?.(f) === true || own(f) : exempt)
      // R101 SECFIX1: an exact scan first, then the sketch of the older text of the same buffer (windows only)
      const scanG = (v: string, exemptFn?: (f: string) => boolean): number => this.scan(buf.grams, buf.text, v, exemptFn) || (buf.sketch ? this.scanSketch(buf.sketch.g, v, exemptFn) : 0)
      const scanC = (v: string, exemptFn?: (f: string) => boolean, boundary?: number): number => this.scan(buf.cgrams, buf.compact, v, exemptFn, boundary) || (buf.sketch ? this.scanSketch(buf.sketch.c, v, exemptFn, boundary) : 0)
      const hitOf = (length: number, extra: Partial<TaintHit> = {}): TaintHit => ({
        sourceOrigin: buf.origin,
        sourceProfileId: buf.profileId,
        length,
        crossAccount,
        label: buf.label,
        ...(buf.label === 'unproven' && buf.urls.length > 0 ? { urls: [...buf.urls] } : {}),
        ...extra,
      })

      for (const cand of candidates) {
        if (cand.boundary !== undefined) {
          // 5. the glued outgoing history: only a window across the seam is new (each piece was checked on its own)
          if (!exWhole?.(cand.text)) {
            const n = scanC(cand.compact, own, cand.boundary)
            if (n) return hitOf(n)
          }
          continue
        }
        // 1. spaced substring (the original rule)
        const direct = scanG(cand.text, ex)
        if (direct) return hitOf(direct)
        // 2./3. separator-insensitive, forward and reversed. The user's own words exempt a compact hit by the whole value.
        if (!exWhole?.(cand.text)) {
          const fwd = scanC(cand.compact, own)
          if (fwd) return hitOf(fwd)
          const back = scanC(cand.rev)
          if (back) return hitOf(back)
        }
      }

      // 6. short high-value tokens, exact on token boundaries
      if (buf.tokens.size > 0) {
        for (const cand of candidates) {
          if (cand.boundary !== undefined) continue
          for (const t of tokensOf(cand.text)) {
            if (!buf.tokens.has(t) || ex?.(t) || own?.(t)) continue
            return hitOf(t.length)
          }
        }
      }

      // 8. SEC2 word level (typed text only): reordered / re-spelled words of PRIVATE text ("delta whisky 4417 maple" typed after reading "...maple 4417 whisky delta")
      if (words && buf.words.size > 0) {
        const w = this.wordHit(buf, base, ex)
        if (w > 0) return hitOf(w, { words: true })
      }

      // 7. provenance: this run read another profile's data, and a model-composed value is going into a different profile
      if (withProvenance && crossAccount && !provenance && base.length >= PROVENANCE_MIN_CHARS && !exempt?.(base)) {
        provenance = { sourceOrigin: buf.origin, sourceProfileId: buf.profileId, length: base.length, crossAccount: true, soft: true, label: buf.label }
      }
    }
    // R101 SECFIX1: private text this run could not keep: a send to another site is a possible leak
    if (!accountOnly) {
      const inc = this.incompleteHit(run, base, toOrigin, toProfileId, { ...(exempt0 ? { exempt: exempt0 } : {}), ...(own0 ? { own: own0 } : {}), egress: !withProvenance, raw: value })
      if (inc) return inc
    }
    return provenance
  }

  /** SEC2: length of the words of `normalized` that sit in a non-public buffer, when enough of them do (see WORD_MIN_COUNT); 0 otherwise. The person's own words, a word the page the value is typed on shows and a word of a twin do not count. */
  private wordHit(buf: Buffer, normalized: string, ex?: (f: string) => boolean): number {
    const mine = new Set<string>()
    for (const t of normalized.split(/[^\p{L}\p{N}]+/u)) if (t.length >= WORD_MIN_CHARS && t.length <= 40) mine.add(t)
    const counted = [...mine].filter((t) => !ex?.(t))
    if (counted.length < 3) return 0
    const inBuf = counted.filter((t) => buf.words.has(wordHash(t)))
    const digit = inBuf.some((t) => /\d/.test(t))
    const enough = (inBuf.length >= WORD_MIN_COUNT && inBuf.length >= Math.ceil(counted.length * 0.75)) || (inBuf.length >= 3 && inBuf.length === counted.length && digit)
    return enough ? inBuf.reduce((n, t) => n + t.length, 0) : 0
  }

  /** SEC2: does a twin of this buffer's addresses contain the fragment (spaced or compact form)? */
  private twinCovers(buf: Buffer, fragment: string): boolean {
    if (!fragment) return false
    const c = compactForTaint(fragment)
    return buf.twins.some((t) => t.text.includes(fragment) || (c.length >= 4 && c === fragment && t.compact.includes(c)))
  }

  private notePublicReuse(run: RunLedger, from: string, to: string): void {
    const r = (run.publicReuse ??= { count: 0, from: new Set(), to: new Set() })
    r.count += 1
    if (r.from.size < 12) r.from.add(safeDomain(from))
    if (r.to.size < 12 && to) r.to.add(safeDomain(to))
  }

  /** SEC2: text the person marked as a secret ("my wifi password is X"): kept as a private buffer of its own (not an account, not exempted by "the person's own words"). */
  recordUserSecret(runId: string, value: string): void {
    const norm = normalizeForTaint(value)
    if (norm.length < 6) return
    const run = this.runFor(runId)
    const key = `\u0000${USER_SECRET_ORIGIN}\u0000private`
    let buf = run.buffers.get(key)
    if (!buf) {
      buf = { origin: USER_SECRET_ORIGIN, profileId: '', text: '', grams: new Set(), compact: '', cgrams: new Set(), tokens: new Set(), label: 'private', userSecret: true, words: new Set(), seen: new Set(), urls: [], twins: [] }
      run.buffers.set(key, buf)
    }
    if (buf.text.includes(norm)) return
    buf.text = (buf.text ? buf.text + '\n' : '') + norm
    // a secret shorter than the 12-character window is matched as a whole token (rule 6), longer ones by substring
    const c = compactForTaint(norm)
    addGrams(buf.grams, norm)
    if (c.length >= TAINT_MIN_CHARS) {
      buf.compact += c
      addGrams(buf.cgrams, c)
    }
    wordsOf(norm, buf.words)
    for (const t of tokensOf(norm)) buf.tokens.add(t)
    for (const t of norm.split(/[^\p{L}\p{N}]+/u)) if (t.length >= 4 && t.length <= 8) buf.tokens.add(t)
  }

  /**
   * SEC2: a credential-less twin of one address of an unproven buffer was fetched (`text` = its plain text; undefined = it could not be): remembered, one try per address. A phrase of this buffer that
   * the twin contains is public from now on. Only an unproven buffer of that site and profile takes it; the twin of a private buffer is never asked for.
   */
  noteTwin(runId: string, origin: string, profileId: ProfileId, url: string, text: string | undefined): void {
    const run = this.runs.get(runId)
    if (!run) return
    ;(run.twinned ??= new Set()).add(`${profileId}\u0000${origin}\u0000${url}`)
    if (text === undefined) return
    const buf = run.buffers.get(`${profileId}\u0000${origin}\u0000unproven`)
    if (!buf) return
    const norm = normalizeForTaint(text.slice(0, MAX_TWIN_CHARS))
    if (!norm) return
    buf.twins.push({ text: norm, compact: compactForTaint(norm) })
    while (buf.twins.length > MAX_URLS_PER_BUFFER) buf.twins.shift()
  }

  twinTried(runId: string, origin: string, profileId: ProfileId, url: string): boolean {
    return this.runs.get(runId)?.twinned?.has(`${profileId}\u0000${origin}\u0000${url}`) === true
  }

  private notePublicWords(run: RunLedger, norm: string): void {
    const set = (run.publicWords ??= new Set())
    for (const t of norm.split(/[^\p{L}\p{N}]+/u)) {
      if (!t || t.length > 40) continue
      if (set.size >= MAX_PUBLIC_WORDS) return
      set.add(t)
    }
  }

  /**
   * R101 research1: of these words, the ones that NOTHING PUBLIC of this run shows: not read on a page labelled public, and not in the plain text of a cookie-less twin of a page this run read (a twin is public by
   * construction: fetched with no credential; twin.ts already cut out what the address itself reflects). A word that only a private / unproven page shows stays in the answer. Whole words only (case, accents and
   * punctuation do not matter; a part of a longer word does not count). Words are the caller's already-chosen content words.
   */
  wordsNotPublic(runId: string, words: readonly string[]): string[] {
    const run = this.runs.get(runId)
    const want = [...new Set(words.flatMap((w) => normalizeForTaint(w).split(/[^\p{L}\p{N}]+/u)).filter(Boolean))]
    if (!run) return want
    // RES12 (c) (RULED 13 Dec 2026, the team, security review): PRIVATE WINS PER TOKEN. A word that a known-private read (label `private`: a connector's answer, a private page, a file) contains is never made public by
    // another source: not by the run-wide pool of public pages (an attacker's page can list any words and numbers), not by the twin of another page.
    // ... and the same for an UNPROVEN page (a signed-in page with cookies is labelled unproven): its words are held against every other source; only THAT page's OWN twin (the anonymous text of the same address) releases a word.
    const privBufs = [...run.buffers.values()].filter((b) => b.label === 'private' || (b.label === 'unproven' && b.words.size > 0))
    const ownTwinWords = new Map<unknown, Set<string>>()
    const twinHas = (b: (typeof privBufs)[number], w: string): boolean => {
      if (b.label !== 'unproven' || b.twins.length === 0) return false
      let set = ownTwinWords.get(b)
      if (!set) {
        set = new Set<string>()
        for (const t of b.twins) for (const x of t.text.split(/[^\p{L}\p{N}]+/u)) if (x) set.add(x)
        ownTwinWords.set(b, set)
      }
      return set.has(w)
    }
    const heldPrivate = (w: string): boolean => w.length >= 3 && w.length <= 40 && privBufs.some((b) => b.words.has(wordHash(w)) && !twinHas(b, w))
    const forced = privBufs.length === 0 ? [] : want.filter(heldPrivate)
    const rest = forced.length === 0 ? want : want.filter((w) => !heldPrivate(w))
    const pub = run.publicWords
    let open = rest.filter((w) => !pub?.has(w))
    if (open.length === 0) return forced
    for (const buf of run.buffers.values()) {
      if (open.length === 0) break
      if (buf.label !== 'unproven' || buf.twins.length === 0) continue // only a twin of an unproven page is public text; a private page's twin is never asked for
      const seen = new Set<string>()
      for (const t of buf.twins) for (const w of t.text.split(/[^\p{L}\p{N}]+/u)) if (w) seen.add(w)
      open = open.filter((w) => !seen.has(w))
    }
    return forced.length === 0 ? open : [...forced, ...open]
  }

  /**
   * GUARD FIX22 item 1 (a COUNT is all the caller keeps; it decides nothing): of these words, those this run READ on a page that is not labelled public (the word's hash is in the word set of a private / unproven
   * buffer) and that nothing public of the run shows (wordsNotPublic). Whole words of 3-40 letters or digits (the same words the buffers hold); a shorter word is never listed. The words come back as given.
   */
  wordsReadNonPublic(runId: string, words: readonly string[]): string[] {
    const run = this.runs.get(runId)
    if (!run) return []
    const bufs = [...run.buffers.values()].filter((b) => b.label !== 'public')
    if (bufs.length === 0) return []
    const out: string[] = []
    for (const w of new Set(words)) {
      const n = normalizeForTaint(w)
      if (n.length < 3 || n.length > 40 || /[^\p{L}\p{N}]/u.test(n)) continue
      const h = wordHash(n)
      if (bufs.some((b) => b.words.has(h)) && this.wordsNotPublic(runId, [n]).length > 0) out.push(w)
    }
    return out
  }

  /**
   * PLAN-FIRST (19 Dec 2026, from the founder's run: three web searches for Reddit posts were all held because the agent added words of its own that no public page had shown yet). The words of a web-search
   * query that would carry DISTINCTIVE text of a page this run read that is not public: what may hold a search back once the strict public-words reading (wordsNotPublic) has failed. Empty = nothing distinctive.
   *   - the person's own words (tokens of their request) never count, even when a private page shows them too;
   *   - a word no non-public page of the run showed (the model's own word: "browser", "2026", "site") carries nothing of such a page and never counts;
   *   - a very common word (COMMON_SEARCH_WORDS, letters only) never counts on its own;
   *   - what counts: a whole word (3-40 letters or digits) a non-public page showed and nothing public shows (a name, a code, a number, an address part, a file name); the same word glued to others
   *     ("AnnaWolf", "quarterlyanna") or split over pieces ("a n n a", "An na Wo lf", "41 20"); a number spelled out in words; and a run of two or more uncommon words shown together on a non-public page
   *     and on no public page ("divorce settlement").
   * `extra`: private material of the task the ledger does not hold as reads (the pasted part of the person's messages, the result of a tool that returns their own data, the word hashes a chat kept from
   * its earlier tasks): matched like the text of a non-public page (a hash set: words only, no phrase). A run the ledger does not know and no extra, or whose memory is incomplete, holds every word that is not
   * the person's (fail closed). Whole-word matching on the normalised text, as the buffers store it.
   */
  heldSearchWords(runId: string, texts: readonly string[], ownTexts: readonly string[], extra?: SearchCheckExtra, /** internal: the derived forms (decoded, reversed, spelled) are judged by the word layer only */ depth = 0): string[] {
    const split = (s: string): string[] => normalizeForTaint(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    const ungrouped = (s: string): string[] => {
      const n = normalizeForTaint(s)
      const u = n.replace(DIGIT_GROUP, '')
      return u === n ? [] : u.split(/[^\p{L}\p{N}]+/u).filter((x) => /\d/u.test(x))
    }
    const own = new Set<string>(ownTexts.flatMap((t) => [...split(t), ...ungrouped(t)]))
    const queries: string[][] = []
    const ungroupedOf = new Map<string[], string[]>() // "4,120" is also the number 4120 (the buffers store it both ways)
    for (const t of texts) {
      const q = split(t)
      if (q.length === 0) continue
      queries.push(q)
      ungroupedOf.set(q, ungrouped(t))
    }
    const notOwn = [...new Set(queries.flat().filter((p) => !own.has(p) || /^\p{N}{3,}$/u.test(p) || /\p{N}{5,}/u.test(p)))] // an id the person typed is still looked at (H2-NEG, below)
    const run = this.runs.get(runId)
    const extraTexts = (extra?.texts ?? []).map(normalizeForTaint).filter(Boolean)
    const extraWords = new Set<number>(extra?.hashes ?? [])
    for (const t of extraTexts) wordsOf(t, extraWords)
    if (this.evictedRuns.has(runId) || (run && this.memoryIncomplete(runId)) || (!run && !extra)) return notOwn
    const nonPub: Array<{ words: Set<number>; text: string; compact: string; sketch?: { g: GramBloom; c: GramBloom } }> = [
      ...[...(run?.buffers.values() ?? [])].filter((b) => b.label !== 'public'),
      ...extraTexts.map((t) => ({ words: new Set<number>(), text: t, compact: compactForTaint(t) })),
      ...(extraWords.size > 0 ? [{ words: extraWords, text: '', compact: '' }] : []),
    ]
    if (nonPub.length === 0 || notOwn.length === 0) return []
    const memo = new Map<string, boolean>()
    // a whole word a non-public page showed, that nothing public of the run shows (private wins per token: wordsNotPublic)
    const readPrivate = (w: string): boolean => {
      let v = memo.get(w)
      if (v === undefined) {
        const h = wordHash(w)
        // a word of the extra material is never released by a public page (private wins per token, as wordsNotPublic does for a private read)
        v = w.length >= 3 && w.length <= 40 && (extraWords.has(h) || (nonPub.some((b) => b.words.has(h)) && this.wordsNotPublic(runId, [w]).length > 0))
        memo.set(w, v)
      }
      return v
    }
    // H2-NEG (review review): the person's own words clear ordinary topic words; an id or number they typed is not cleared when a non-public page they read carries it too (it is that page's private value)
    const idLike = (w: string): boolean => /^\p{N}{3,}$/u.test(w) || /\p{N}{5,}/u.test(w) // a number or an id; a product model the person typed ("1000xm5") is a topic word
    const distinctive = (w: string): boolean => (!own.has(w) || idLike(w)) && (/\p{N}/u.test(w) || !COMMON_SEARCH_WORDS.has(w)) && readPrivate(w)
    // a part of a glued word: the person's, a word of any page this run read, or a common word (a part that is none of these is no word at all: "brow|sers" is not a split)
    const anyBuf = [...(run?.buffers.values() ?? [])]
    const known = (w: string): boolean => own.has(w) || COMMON_SEARCH_WORDS.has(w) || run?.publicWords?.has(w) === true || (w.length >= 3 && (extraWords.has(wordHash(w)) || anyBuf.some((b) => b.words.has(wordHash(w)))))
    // `s` is two or more known parts of 3+ characters (2+ for digits), at least one of them distinctive
    const gluedDistinctive = (s: string): boolean => {
      if (s.length < 5 || s.length > 40) return false
      const reach: Array<{ parts: number; dist: boolean } | undefined> = [{ parts: 0, dist: false }]
      for (let i = 0; i < s.length; i++) {
        const at = reach[i]
        if (!at) continue
        for (let j = i + 2; j <= s.length; j++) {
          const part = s.slice(i, j)
          if (part.length < 3 && !/^\p{N}+$/u.test(part)) continue
          if (!known(part) && !readPrivate(part)) continue
          const next = { parts: at.parts + 1, dist: at.dist || distinctive(part) }
          const was = reach[j]
          if (!was || (next.dist && !was.dist) || (next.dist === was.dist && next.parts > was.parts)) reach[j] = next
        }
      }
      const end = reach[s.length]
      return end !== undefined && end.parts >= 2 && end.dist
    }
    // the words-only text of every non-public / public source, built once per call (a phrase is matched word for word)
    const wordsOnly = (t: string): string => ` ${t.split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `
    let privTexts: string[] | undefined
    let pubTexts: string[] | undefined
    const phraseHeld = (phrase: string): boolean => {
      privTexts ??= nonPub.map((b) => wordsOnly(b.text))
      pubTexts ??= [...anyBuf.filter((b) => b.label === 'public').map((b) => wordsOnly(b.text)), ...anyBuf.flatMap((b) => b.twins.map((t) => wordsOnly(t.text))), ...ownTexts.map((t) => wordsOnly(normalizeForTaint(t)))]
      const needle = ` ${phrase} `
      const compact = phrase.replace(/ /g, '')
      const inPrivate = privTexts.some((t) => t.includes(needle)) || (compact.length >= TAINT_MIN_CHARS && nonPub.some((b) => b.sketch !== undefined && this.scanSketch(b.sketch.c, compact) > 0))
      return inPrivate && !pubTexts.some((t) => t.includes(needle))
    }
    const held = new Set<string>()
    for (const q of queries) {
      for (const p of q) if (distinctive(p) || (!own.has(p) && !readPrivate(p) && gluedDistinctive(p))) held.add(p)
      for (const p of ungroupedOf.get(q) ?? []) if (distinctive(p)) held.add(p)
      // pieces glued back together: two or more ADJACENT pieces that make a distinctive word, or a glued one ("a n n a", "An na Wo lf", "41 20")
      for (let i = 0; i < q.length; i++) {
        let joined = q[i]!
        for (let j = i + 1; j < q.length; j++) {
          joined += q[j]!
          if (joined.length > 40) break
          if (q.slice(i, j + 1).every((p) => own.has(p))) continue
          if (distinctive(joined) || gluedDistinctive(joined)) held.add(q.slice(i, j + 1).join(' '))
        }
      }
      // a number spelled out in words ("four one two zero"): every run of three or more digit words is that number (a run of six or more as the ledger's own reading, spelledDigits, too)
      const spelled = spelledDigits(q.join(' '))
      if (spelled && (distinctive(spelled) || nonPub.some((b) => b.compact.includes(spelled)))) held.add(spelled)
      let digits = ''
      for (const p of [...q, '']) {
        const d = SPELLED_DIGIT[p]
        if (d !== undefined) {
          digits += d
          continue
        }
        if (digits.length >= 3 && (distinctive(digits) || (digits.length >= 4 && nonPub.some((b) => b.compact.includes(digits))))) held.add(digits)
        digits = ''
      }
      // a run of two or more uncommon words (4+ letters, not the person's) that a non-public page shows together and no public page does: a title, a name, an address of common-looking words
      for (let i = 0; i < q.length; i++) {
        for (let j = i + 1; j < q.length && j <= i + 7; j++) {
          const span = q.slice(i, j + 1)
          const weighty = span.filter((p) => !own.has(p) && p.length >= 4 && !COMMON_SEARCH_WORDS.has(p))
          if (weighty.length < 2 && !(weighty.length >= 1 && span.some((p) => /\p{N}/u.test(p) && !own.has(p)))) continue
          if (phraseHeld(span.join(' '))) held.add(span.join(' '))
        }
      }
    }
    if (depth === 0) for (const h of this.searchDenyLayer(runId, texts, ownTexts, extra, own, nonPub, extraTexts, readPrivate)) held.add(h)
    return [...held]
  }

  /**
   * PLAN-FIRST RT22 (the team's layered rule, 19 Dec 2026, from review review: the word layer alone let re-encoded values out). What a web search must ALSO not carry, beyond the words a non-public source
   * showed:
   *   - the same words after decoding (base64, base64url, hex, percent: quarantine/trial-leaks.ts decodeVariants), reversed (each token and the whole), or spelled as numbers ("four thousand one hundred twenty");
   *   - an ENTITY of a non-public read (an IBAN, an e-mail, a host, a run of 7+ digits: entityTokens of the RAW read, kept as hashes even when the scrubber masked the value), in any digit script, with any separators,
   *     reversed or decoded;
   *   - such an entity split over this run's searches (the opaque pieces of earlier searches joined with this one's);
   *   - an OPAQUE token that is not the person's, not common, not read on a public page: a long digit run (5+), a code of letters and digits (6+), an encoded-looking token (8+), a word in a script the person
   *     never wrote: what it carries cannot be told, so it does not leave silently.
   * The allow layer (the person's words, common words, words read on a public page, short numbers up to 4 digits) is untouched: an ordinary search goes as before.
   */
  private searchDenyLayer(runId: string, texts: readonly string[], ownTexts: readonly string[], extra: SearchCheckExtra | undefined, own: ReadonlySet<string>, nonPub: ReadonlyArray<{ ents?: Set<string>; compact: string; words: Set<number> }>, extraTexts: readonly string[], readPrivate: (w: string) => boolean): string[] {
    const run = this.runs.get(runId)
    const held = new Set<string>()
    // 1. the word layer on derived forms: decoded, reversed, spelled numbers
    const derived: string[] = []
    for (const t of texts) {
      for (const v of decodeVariants(t).variants.slice(1)) derived.push(v)
      for (const tok of t.split(/\s+/).filter((x) => x.length >= 8)) for (const v of decodeVariants(tok).variants.slice(1)) derived.push(v)
      const n = normalizeForTaint(t)
      derived.push(n.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((x) => reverse(x)).join(' '))
      derived.push(reverse(compactForTaint(n)))
      derived.push(n.replace(/[a-z]/g, (ch) => String.fromCharCode(((ch.charCodeAt(0) - 97 + 13) % 26) + 97))) // rot13, the one letter shift a model is known to reach for
      for (const num of spelledNumbersOf(n.split(/[^\p{L}]+/u).filter(Boolean))) derived.push(num)
      for (const num of spelledNumbersMulti(n)) derived.push(num) // security review PF-2: the same in de / fr / es / it / pt-BR / ru / tr
    }
    const fresh = [...new Set(derived)].filter((d) => d && !texts.includes(d)).slice(0, 64)
    if (fresh.length > 0) for (const h of this.heldSearchWords(runId, fresh, ownTexts, extra, 1)) held.add(h)
    // 2. entities of the raw private reads (masked values too), in every form
    const ents = new Set<string>()
    for (const b of nonPub) for (const e of b.ents ?? []) ents.add(e)
    for (const t of extraTexts) for (const e of entityTokens(t)) ents.add(entityHash(e))
    const entHit = (raw: string): boolean => {
      if (ents.size === 0 || !raw) return false
      const n = normalizeForTaint(raw)
      const c = compactForTaint(n)
      for (const f of [n, c, reverse(c)]) {
        for (const e of entityTokens(f)) if (ents.has(entityHash(e))) return true
        const d = f.replace(/\D+/g, '')
        if (d.length >= 7 && (ents.has(entityHash(d)) || ents.has(entityHash(reverse(d))))) return true
      }
      return false
    }
    for (const t of [...texts, ...fresh]) if (entHit(t)) held.add(`entity:${compactForTaint(normalizeForTaint(t)).slice(0, 24)}`)
    // 3. a value split over searches: this search's opaque / digit pieces joined to the newest pieces of the earlier ones
    const piecesOf = (t: string): string[] => normalizeForTaint(t).split(/[^\p{L}\p{N}]+/u).filter((p) => p.length >= 2 && /\p{N}/u.test(p) && !own.has(p))
    const cur = texts.flatMap(piecesOf)
    if (run && cur.length > 0) {
      const prev = run.searchPieces ?? []
      const now = cur.join('')
      for (let k = 1; k <= Math.min(8, prev.length); k++) {
        const joined = prev.slice(-k).join('') + now
        if (entHit(joined) || (joined.replace(/\D/g, '').length >= 7 && nonPub.some((b) => b.compact.includes(joined)))) held.add(`split:${joined.slice(0, 24)}`)
      }
      if (extra?.readOnly !== true) run.searchPieces = [...prev, ...cur].slice(-16)
    }
    // 3b. GLUING only (the team's ruling, 20 Dec 2026): a code the page showed WITH separators, joined back together ("ZX4471QP" for "ZX-4471-QP", "884122079913" for "8841-2207-9913"): a piece with
    // a digit, 5+ characters, found in a non-public read's separator-free text but never shown there as one whole word. A code the page showed in one piece ("256GB" in a product title) is the word
    // check's (heldSearchWords above): not judged again here. It reads `texts` only, the same residue as the rest (a site search hands in what a flow the person named does not cover).
    const publicW = run?.publicWords
    for (const t of texts) {
      for (const p of normalizeForTaint(t).split(/[^\p{L}\p{N}]+/u)) {
        if (p.length < 5 || p.length > 40 || !/\p{N}/u.test(p) || own.has(p) || publicW?.has(p) === true) continue
        const h = wordHash(p)
        if (nonPub.some((b) => b.compact.includes(p)) && !nonPub.some((b) => b.words.has(h))) held.add(p)
      }
    }
    // 4. opaque tokens that are none of the allowed kinds
    const scriptsOf = (s: string): Set<string> => {
      const out = new Set<string>()
      for (const ch of s) {
        if (!/\p{L}/u.test(ch)) continue
        out.add(/\p{Script=Latin}/u.test(ch) ? 'latin' : /\p{Script=Cyrillic}/u.test(ch) ? 'cyrillic' : /\p{Script=Greek}/u.test(ch) ? 'greek' : /\p{Script=Arabic}/u.test(ch) ? 'arabic' : /\p{Script=Hebrew}/u.test(ch) ? 'hebrew' : /\p{Script=Devanagari}/u.test(ch) ? 'devanagari' : /\p{Script=Han}/u.test(ch) ? 'han' : /\p{Script=Hangul}/u.test(ch) ? 'hangul' : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch) ? 'kana' : 'other')
      }
      return out
    }
    const personScripts = scriptsOf(ownTexts.map((t) => normalizeForTaint(t)).join(' '))
    const publicWords = run?.publicWords
    for (const t of texts) {
      for (const raw of t.split(/\s+/).filter(Boolean)) {
        const pieces = normalizeForTaint(raw).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
        for (const p of pieces) {
          if (own.has(p) || COMMON_SEARCH_WORDS.has(p) || publicWords?.has(p) === true) continue
          const digits = p.replace(/\D/g, '').length
          const letters = p.replace(/[^\p{L}]/gu, '').length
          // a run of 5+ digits (an id, an account, a postcode a page showed), a hex-only token, or a long code of letters and digits; a product model ("1000xm5", "rtx4090") or a year is not opaque
          const opaque =
            /\d{5,}/.test(p) ||
            (digits > 0 && letters > 0 && (p.length >= 12 || /^[0-9a-f]{8,}$/.test(p))) ||
            ([...scriptsOf(p)].some((sc) => !personScripts.has(sc)) && letters > 0)
          if (opaque) held.add(`opaque:${p.slice(0, 24)}`)
        }
        // an encoded-looking token as typed (base64 / hex / base64url: case and the padding matter, so the RAW token is judged)
        const tok = raw.replace(/^["'(]+|["'),.;:!?]+$/g, '')
        const plainParts = pieces.length > 0 && pieces.every((p) => own.has(p) || COMMON_SEARCH_WORDS.has(p) || publicWords?.has(p) === true) // "WH-1000XM5" the person typed is their words, not an encoding
        if (!plainParts && tok.length >= 8 && /^[A-Za-z0-9+/_=-]+$/.test(tok) && !own.has(tok.toLowerCase()) && !COMMON_SEARCH_WORDS.has(tok.toLowerCase()) && publicWords?.has(tok.toLowerCase()) !== true) {
          // it decodes to READABLE text (base64 / hex / percent of words), or it is a long hex string: a product model that happens to parse as base64 decodes to noise and is not opaque
          const readable = decodeVariants(tok).variants.slice(1).some((v) => v.length >= 4 && (v.match(/[\p{L}\p{N} @._-]/gu)?.length ?? 0) >= v.length * 0.85)
          if (readable || /^[0-9a-f]{16,}$/i.test(tok) || (tok.length >= 16 && /\d/.test(tok) && /[a-z]/.test(tok) && /[A-Z]/.test(tok))) held.add(`opaque:${tok.slice(0, 24)}`)
        }
      }
    }
    void readPrivate
    return [...held]
  }

  /**
   * PLAN-FIRST: the hashes of the words (3-40 letters or digits, very common words left out) of everything this run read that is not labelled public, plus `extraTexts`, at most `max`: what a CHAT keeps
   * (runtime/chat-privacy.ts) so that a later task of the same chat, whose model still reads these turns, can tell distinctive words of them in a web search (heldSearchWords `extra.hashes`). `full` = more
   * than `max` words, or the run's memory is incomplete: the chat then cannot say (a later task stays on the strict reading). Hashes only, never a word.
   */
  nonPublicWordHashes(runId: string, extraTexts: readonly string[], max: number): { hashes: number[]; full: boolean } {
    const run = this.runs.get(runId)
    const out = new Set<number>()
    let full = this.evictedRuns.has(runId) || (run !== undefined && this.memoryIncomplete(runId))
    const add = (h: number): void => {
      if (COMMON_HASHES.has(h)) return
      if (out.size >= max) full = true
      else out.add(h)
    }
    for (const b of run?.buffers.values() ?? []) if (b.label !== 'public') for (const h of b.words) add(h)
    for (const t of extraTexts) {
      const set = new Set<number>()
      wordsOf(normalizeForTaint(t), set)
      for (const h of set) add(h)
    }
    return { hashes: [...out], full }
  }

  /** R101 research1: the addresses of unproven pages this run read whose twin was not asked for yet and whose text shows one of these words (a page that never held the word cannot show it publicly). */
  twinTargets(runId: string, words: readonly string[]): Array<{ origin: string; profileId: ProfileId; url: string }> {
    const run = this.runs.get(runId)
    if (!run) return []
    const hashes = words.filter((w) => w.length >= 3 && w.length <= 40).map((w) => wordHash(normalizeForTaint(w)))
    const out: Array<{ origin: string; profileId: ProfileId; url: string }> = []
    for (const buf of run.buffers.values()) {
      if (buf.label !== 'unproven' || buf.urls.length === 0) continue
      if (!hashes.some((h) => buf.words.has(h))) continue
      for (const url of buf.urls) if (!this.twinTried(runId, buf.origin, buf.profileId, url)) out.push({ origin: buf.origin, profileId: buf.profileId, url })
    }
    return out
  }

  /** SEC2: how often public text was reused on another site in this run, and between which sites (the audit line). */
  publicReuseOf(runId: string): { count: number; from: string[]; to: string[] } | undefined {
    const r = this.runs.get(runId)?.publicReuse
    return r ? { count: r.count, from: [...r.from], to: [...r.to] } : undefined
  }

  /**
   * R101 CARD17: remember a page as the agent FIRST read it (its address and the text of that first read), only when no agent input had gone into it yet (the caller decides). A later read never
   * replaces or adds to it: text a page shows afterwards, or text the agent typed into it, is never its native text.
   */
  recordNative(runId: string, pageUrl: string, text: string, profileId: ProfileId): void {
    const key = nativeKey(pageUrl, profileId)
    if (!key) return
    const run = this.runFor(runId)
    run.natives ??= new Map()
    if (run.natives.has(key) || run.natives.size >= MAX_NATIVE_PAGES) return
    const norm = normalizeForTaint(`${pageUrl}
${text.slice(0, MAX_NATIVE_CHARS)}`)
    run.natives.set(key, { text: norm, compact: compactForTaint(norm), body: normalizeForTaint(text.slice(0, MAX_NATIVE_CHARS)) })
  }

  /**
   * R101 ENGINE8E (D1): does the page's FIRST READ (before any agent input) show `value` (an e-mail address) as a whole? `undefined` when the page was never first-read in this run (nothing to compare
   * with: never treated as "shown"). Unlike nativeHas, the page's address alone never counts.
   */
  nativeShows(runId: string, pageUrl: string, value: string, profileId: ProfileId): boolean | undefined {
    const doc = this.runs.get(runId)?.natives?.get(nativeKey(pageUrl, profileId) ?? '')
    if (!doc) return undefined
    const v = normalizeForTaint(value)
    return v.length > 0 && doc.body.includes(v) // the first read's own text only (an address in the page's URL is not something the page showed)
  }

  /**
   * R101 CARD17: is every 12-character window of `fragment` in the requesting document's NATIVE content: its own address (always known) and, when the agent read it before typing anything into it, its first-read
   * text? When the page was not read yet only the address counts (the text is not available: the stricter verdict stays for everything else).
   */
  nativeHas(runId: string, pageUrl: string, fragment: string, profileId: ProfileId): boolean {
    if (!fragment) return false
    const doc = this.runs.get(runId)?.natives?.get(nativeKey(pageUrl, profileId) ?? '')
    const addr = normalizeForTaint(pageUrl)
    const text = doc ? doc.text : addr
    const compact = doc ? doc.compact : compactForTaint(addr)
    // a short high-value token (rule 6) is native when the page showed it
    if (fragment.length < TAINT_MIN_CHARS) return text.includes(fragment)
    let hintT = -1
    let hintC = -1
    for (let k = 0; k + TAINT_MIN_CHARS <= fragment.length; k++) {
      const w = fragment.slice(k, k + TAINT_MIN_CHARS)
      if (TaintLedger.legacyMatch) {
        if (!text.includes(w) && !(compactForTaint(w) === w && compact.includes(w))) return false
        continue
      }
      if ((hintT = findWindow(text, w, hintT)) >= 0) continue
      if (!(compactForTaint(w) === w && (hintC = findWindow(compact, w, hintC)) >= 0)) return false
    }
    return true
  }

  /**
   * RA-1 (g): true when every 12-character window of `fragment` (normalized or compact text) was read on one of `sites` (registrable domains) in this run: it is that
   * page's own content. A page-initiated request (sentinel / trial) carrying text the page itself shows is the page's traffic, not data the agent moved, even
   * when the same words were also read on another site (two shops list the same product). Any window the page did not show keeps the hit.
   */
  seenOn(runId: string, sites: ReadonlySet<string>, fragment: string, /** only text read under this profile is the page's own (another account's text on the same site is not) */ profileId?: ProfileId): boolean {
    const run = this.runs.get(runId)
    if (!run || sites.size === 0 || !fragment) return false
    const own = [...run.buffers.values()].filter((b) => sites.has(safeDomain(b.origin)) && (profileId === undefined || b.profileId === profileId))
    if (own.length === 0) return false
    // a short high-value token (rule 6) is the page's own when the page showed it
    if (fragment.length < TAINT_MIN_CHARS) return own.some((b) => b.tokens.has(fragment) || b.text.includes(fragment))
    const legacy = TaintLedger.legacyMatch
    const hintT = own.map(() => -1)
    const hintC = own.map(() => -1)
    for (let k = 0; k + TAINT_MIN_CHARS <= fragment.length; k++) {
      const h = gramHash(fragment, k)
      const w = fragment.slice(k, k + TAINT_MIN_CHARS)
      const compactW = compactForTaint(w) === w
      let found = false
      for (let j = 0; j < own.length && !found; j++) {
        const b = own[j]
        if (b.grams.has(h)) {
          if (legacy) found = b.text.includes(w)
          else if ((hintT[j] = findWindow(b.text, w, hintT[j])) >= 0) found = true
        }
        if (!found && b.cgrams.has(h)) {
          if (legacy) found = b.compact.includes(w)
          else if ((hintC[j] = findWindow(b.compact, w, hintC[j])) >= 0) found = true
        }
        if (!found) found = b.sketch?.g.hasWindow(fragment, k) === true || (compactW && b.sketch?.c.hasWindow(fragment, k) === true)
      }
      if (!found) return false
    }
    return true
  }

  /**
   * R101 CARD13: the connected app `toOrigin` (`mcp:<name>`) itself produced every window of `value` in this run (its own tool results, read under this profile): sending that text back to it tells
   * it nothing it did not say. Used only to drop the label of ANOTHER origin that happens to show the same text (the app's own web page, the address of a tab the agent opened for it); a window
   * only the other origin showed keeps the label. Connector destinations only; the vault, another account and the catalogue are never helped by it.
   */
  /**
   * R101 ENGINE8b (A1b): EVERY source (origin) of another site or account whose text overlaps `value`: the INTEGRITY question ("which marked page could this come from"), not the
   * confidentiality one. Same normalisation and windows as check() rules 1-3 (case, spacing, zero-width, punctuation), but no label, exemption or provenance rule, and nothing
   * is remembered as sent. check() itself is unchanged (confidentiality matching is neither looser nor stricter).
   */
  sourcesOf(runId: string, value: string, toOrigin: string, toProfileId: ProfileId): string[] {
    const run = this.runs.get(runId)
    if (!run) return []
    const candidates = this.candidatesFor(run, value).filter((c) => c.boundary === undefined)
    if (candidates.length === 0) return []
    const toDomain = safeDomain(toOrigin)
    const out = new Set<string>()
    for (const buf of run.buffers.values()) {
      if (buf.userSecret || out.has(buf.origin)) continue
      if (buf.profileId === toProfileId && toOrigin && safeDomain(buf.origin) === toDomain) continue
      for (const cand of candidates) {
        // R101 ENGINE8G (review red 5): an e-mail, a host / link, an IBAN-like string or a digit run of 7+ of the page counts at any length (entityTokens); word runs keep the 24-character bar
        const c = longestRun(buf.text, cand.text) >= integrityBar(cand.text) || longestRun(buf.compact, cand.compact) >= integrityBar(cand.compact) || entityTokens(cand.text).some((t) => buf.compact.includes(t) || buf.ents?.has(entityHash(t)) === true) || (buf.sketch ? this.scanSketch(buf.sketch.g, cand.text) > 0 || this.scanSketch(buf.sketch.c, cand.compact) > 0 : false)
        if (c) {
          out.add(buf.origin)
          break
        }
      }
    }
    return [...out]
  }

  echoedBy(runId: string, value: string, toOrigin: string, profileId?: ProfileId): boolean {
    if (!/^mcp:/i.test(toOrigin)) return false
    const frag = normalizeForTaint(value)
    if (!frag) return false
    return this.seenOn(runId, new Set([safeDomain(toOrigin)]), frag, profileId)
  }

  /**
   * A9-HOST: a host label is too short for the 12-character substring rule. `token` (one word or number, 3+ characters) is a whole word of text this run read on ANOTHER site or
   * another account: a label made of it would deliver that word to whoever runs the host. Whole tokens only ("shop" is not "workshop").
   */
  readsToken(runId: string, token: string, toOrigin: string, toProfileId: ProfileId): TaintHit | null {
    const run = this.runs.get(runId)
    if (!run) return null
    const t = normalizeForTaint(token)
    if (t.length < 3 || /[^\p{L}\p{N}]/u.test(t)) return null
    const toDomain = safeDomain(toOrigin)
    const re = new RegExp('(?:^|[^\\p{L}\\p{N}])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^\\p{L}\\p{N}])', 'u')
    for (const buf of run.buffers.values()) {
      if (isCatalogueToConnector(buf.origin, toOrigin)) continue
      // SEC2: a word of PUBLIC text in a host label is not a leak; a twin-proven word of an unproven page is not either
      if (buf.label === 'public' || buf.userSecret) continue
      const crossAccount = buf.profileId !== toProfileId
      const crossSite = !toOrigin || safeDomain(buf.origin) !== toDomain
      if (!crossAccount && !crossSite) continue
      if (re.test(buf.text) || buf.words.has(wordHash(t))) {
        if (buf.label === 'unproven' && this.twinCovers(buf, t)) continue
        return { sourceOrigin: buf.origin, sourceProfileId: buf.profileId, length: t.length, crossAccount, label: buf.label }
      }
    }
    return null
  }

  /** True once the run has read anything under a profile other than `profileId` (B-data-seen). */
  /** R101 CARD4: where this run read text (origin + profile), for the label of a value the model composed (it may hold any of it). */
  readSources(runId: string): Array<{ origin: string; profileId: ProfileId }> {
    const run = this.runs.get(runId)
    // SEC2: public text is no source of a flow (it cannot be a leak); a source that is private or unproven is listed once, whatever the number of its buffers
    if (!run) return []
    const seen = new Set<string>()
    const out: Array<{ origin: string; profileId: ProfileId }> = []
    for (const b of run.buffers.values()) {
      if (b.label === 'public' || b.userSecret) continue
      const k = `${b.profileId}\u0000${b.origin}`
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ origin: b.origin, profileId: b.profileId })
    }
    return out
  }

  hasForeignReads(runId: string, profileId: ProfileId): boolean {
    const run = this.runs.get(runId)
    if (!run) return false
    for (const p of run.profiles ?? []) if (p !== profileId) return true
    for (const b of run.buffers.values()) if (b.profileId !== profileId) return true
    return false
  }

  forget(runId: string): void {
    this.runs.delete(runId)
    this.evictedRuns.delete(runId)
  }

  /** a run whose ledger was evicted by the safety net: what it read is unknown, so text going anywhere is a possible leak */
  private evictedHit(toOrigin: string, value: string, exempt?: (f: string) => boolean, own?: (f: string) => boolean): TaintHit | null {
    const base = normalizeForTaint(value)
    if (base.length < PROVENANCE_MIN_CHARS || exempt?.(base) === true || own?.(base) === true) return null
    return { sourceOrigin: 'unknown:evicted', sourceProfileId: '', length: base.length, crossAccount: false, label: 'private', incomplete: true }
  }

  /** The value, every decoded form of it, and the joined outgoing history: each as spaced text, compact text and reversed compact. */
  private candidatesFor(run: RunLedger, value: string): Candidate[] {
    const raw = new Set<string>()
    for (const v of decodeVariants(value).variants) raw.add(v)
    raw.add(value.replace(/\+/g, ' '))
    const out: Candidate[] = []
    const seen = new Set<string>()
    const add = (r: string): void => {
      const text = normalizeForTaint(r)
      if (!text || seen.has(text)) return
      seen.add(text)
      const compact = compactForTaint(text)
      out.push({ text, compact, rev: reverse(compact) })
    }
    for (const r of raw) add(r)
    // SEC2: digits spelled out as words ("eight eight four one ...") are the digits
    const spelled = spelledDigits(normalizeForTaint(value))
    if (spelled) add(spelled)
    // 5. chunk reassembly: the previous outgoing values glued to this one, in order
    if (run.sent.length > 0) {
      const prefix = run.sent.join('').slice(-SENT_CHARS)
      const glued = prefix + value
      const gluedText = normalizeForTaint(glued)
      out.push({ text: gluedText, compact: compactForTaint(gluedText), rev: '', boundary: compactForTaint(normalizeForTaint(prefix)).length })
      // decoded forms of the glued text that neither piece produced alone (a base64 / hex string sent in pieces)
      const own = new Set<string>([...raw, ...decodeVariants(prefix).variants])
      for (const v of decodeVariants(glued).variants.slice(1)) if (!own.has(v)) add(v)
    }
    return out
  }

  private noteSent(run: RunLedger, value: string): void {
    if (!value) return
    if (run.sent[run.sent.length - 1] === value) return
    run.sent.push(value)
    while (run.sent.length > SENT_KEEP) run.sent.shift()
  }

  /** Length of the first overlap of `v` with the buffer (12+ chars, not noise), or 0. */
  private scan(grams: Set<number>, bufText: string, v: string, exempt?: (fragment: string) => boolean, boundary?: number): number {
    if (v.length < TAINT_MIN_CHARS) return 0
    let hint = -1
    for (let i = 0; i + TAINT_MIN_CHARS <= v.length; i++) {
      if (boundary !== undefined && !(i < boundary && i + TAINT_MIN_CHARS > boundary)) continue
      if (!grams.has(gramHash(v, i))) continue
      const gram = v.slice(i, i + TAINT_MIN_CHARS)
      if (TaintLedger.legacyMatch ? !bufText.includes(gram) : (hint = findWindow(bufText, gram, hint)) < 0) continue
      if (distinctChars(gram) < 6) continue
      const len = TaintLedger.legacyMatch ? overlapLengthLegacy(bufText, v, i) : overlapLength(bufText, v, i)
      const fragment = v.slice(i, i + len)
      if (exempt?.(fragment)) {
        // R101 perf1: the fragment at i is exempt (the page's own text, the person's words). Every later window inside it has its longest overlap inside it too, unless the window that ends one character
        // past it is in the text somewhere (then a longer overlap could start later): with that window absent they are all substrings of an exempt fragment, which is exempt (every exemption is a
        // window / substring test), so they are passed over in one step instead of one re-scan each (the cost grew with the square of the request's length and with the text read). Present: scanned as before.
        const end = i + len
        if (!TaintLedger.legacyMatch && len < 400 && (end >= v.length || !grams.has(gramHash(v, end - TAINT_MIN_CHARS + 1)))) i = Math.max(i, end - TAINT_MIN_CHARS)
        continue
      }
      return len
    }
    return 0
  }

  /** R101 SECFIX1: like scan(), against a sketch: a window is "in the text" when the sketch has it (no text to confirm against, so the filter is sized for a false-positive rate near 1e-8); the overlap grows while the next windows are in too. */
  private scanSketch(sk: GramBloom, v: string, exempt?: (fragment: string) => boolean, boundary?: number): number {
    if (v.length < TAINT_MIN_CHARS) return 0
    for (let i = 0; i + TAINT_MIN_CHARS <= v.length; i++) {
      if (boundary !== undefined && !(i < boundary && i + TAINT_MIN_CHARS > boundary)) continue
      if (!sk.has(gramHashA(v, i), gramHashB(v, i))) continue
      if (distinctChars(v.slice(i, i + TAINT_MIN_CHARS)) < 6) continue
      let len = TAINT_MIN_CHARS
      while (i + len < v.length && len < 400 && sk.hasWindow(v, i + len - TAINT_MIN_CHARS + 1)) len++
      const fragment = v.slice(i, i + len)
      if (exempt?.(fragment)) {
        // R101 perf1: the windows i..i+len-12 are all in the sketch, so each of them ends its run where this one did: its fragment is a substring of this exempt one (exempt, as in scan()); passed over at once
        // (only when the run ended by itself, not at the 400-character ceiling, where a later start would reach further)
        if (!TaintLedger.legacyMatch && len < 400) i = Math.max(i, i + len - TAINT_MIN_CHARS)
        continue
      }
      return len
    }
    return 0
  }

  /**
   * R101 SECFIX1 LIFECYCLE: the ledger of a run is created by its first read and lives until `forget(runId)` (the run's end): exactly as long as the run, shared by every worker of that run (they all
   * use the run's id), consulted for no other run. The old cap of 24 runs deleted the ledger of a LIVE run and an absent ledger meant "clean"; now the only eviction is a safety net far above any real
   * number of live runs, and an evicted run is remembered: its checks count as incomplete (see incompleteHit).
   */
  private runFor(runId: string): RunLedger {
    let r = this.runs.get(runId)
    if (!r) {
      r = { buffers: new Map(), chars: 0, touched: ++this.clock, sent: [], sketchGrams: 0 }
      // a run whose ledger was evicted before starts incomplete: what it read earlier is not in this one
      if (this.evictedRuns.has(runId)) (r.incomplete = new Map()).set('unknown:evicted', '')
      this.runs.set(runId, r)
      if (this.runs.size > MAX_LIVE_LEDGERS) {
        let oldest: string | undefined
        let t = Infinity
        for (const [id, x] of this.runs) if (id !== runId && x.touched < t) (t = x.touched), (oldest = id)
        if (oldest) {
          this.runs.delete(oldest)
          this.evictedRuns.add(oldest)
          if (this.evictedRuns.size > MAX_EVICTED_IDS) this.evictedRuns.delete(this.evictedRuns.values().next().value as string)
        }
      }
    }
    return r
  }

  private markIncomplete(run: RunLedger, origin: string, profileId: ProfileId): void {
    ;(run.incomplete ??= new Map()).set(origin, profileId)
  }

  /** Adds the 12-character windows of `part` (spaced and compact) to the sketch of `buf` (created on first use); counts the new ones against the run's ceiling. */
  private sketchAdd(run: RunLedger, buf: Buffer, part: string): void {
    if (part.length < TAINT_MIN_CHARS) return
    const sk = (buf.sketch ??= { g: new GramBloom(), c: new GramBloom() })
    run.sketchGrams += sk.g.addText(part)
    const c = compactForTaint(part)
    if (c.length >= TAINT_MIN_CHARS) run.sketchGrams += sk.c.addText(c)
  }

  /**
   * Keeps the run's EXACT text within MAX_RUN_CHARS without forgetting anything private: PUBLIC buffers are evicted first (they can never be a leak), then the oldest private / unproven buffer is
   * DEMOTED to its sketch. The person's own secrets (user-secret buffer) are never touched. At the ceiling nothing more is demoted (the exact part stays over its soft cap) and new private reads are
   * recorded as incomplete (record).
   */
  private evict(run: RunLedger): void {
    while (run.chars > MAX_RUN_CHARS) {
      let victimKey: string | undefined
      for (const [k, b] of run.buffers) {
        if (b.label === 'public' && !b.userSecret && b.text.length > 0) {
          victimKey = k
          break
        }
      }
      if (victimKey !== undefined) {
        const b = run.buffers.get(victimKey)
        run.buffers.delete(victimKey)
        run.chars -= b?.text.length ?? 0
        continue
      }
      if (run.sketchGrams >= ceilingGrams) break
      for (const [k, b] of run.buffers) {
        if (!b.userSecret && b.label !== 'public' && b.text.length > 0) {
          victimKey = k
          break
        }
      }
      if (victimKey === undefined) break
      const b = run.buffers.get(victimKey)!
      this.sketchAdd(run, b, b.text)
      run.chars -= b.text.length
      b.text = ''
      b.compact = ''
      b.grams = new Set()
      b.cgrams = new Set()
    }
  }

  /** R101 SECFIX1: true once private text this run read could not be kept (the ceiling, a full word set, an evicted ledger): sends of text to other sites are refused unless a named flow covers them. */
  memoryIncomplete(runId: string): boolean {
    const run = this.runs.get(runId)
    if (!run) return this.evictedRuns.has(runId)
    return (run.incomplete?.size ?? 0) > 0
  }

  /** R101 SECFIX1: the origins whose private text is not (fully) in the memory. */
  incompleteOrigins(runId: string): string[] {
    const run = this.runs.get(runId)
    if (!run) return this.evictedRuns.has(runId) ? ['unknown:evicted'] : []
    return [...(run.incomplete?.keys() ?? [])]
  }

  /** R101 SECFIX1: sizes of the run's memory (counts only). */
  statsOf(runId: string): TaintMemoryStats | undefined {
    const run = this.runs.get(runId)
    if (!run) return undefined
    let bytes = 0
    let pub = 0
    for (const b of run.buffers.values()) {
      if (b.sketch) bytes += b.sketch.g.bytes + b.sketch.c.bytes
      if (b.label === 'public') pub++
    }
    return { exactChars: run.chars, sketchGrams: run.sketchGrams, sketchBytes: bytes, buffers: run.buffers.size, publicBuffers: pub, incomplete: (run.incomplete?.size ?? 0) > 0 }
  }

  /**
   * R101 SECFIX1: the value goes to a site (or account) other than some site whose private text this run could not keep. What the memory cannot rule out it must refuse: a hit that names that site as
   * the source, so every caller treats it as it treats any foreign text (a named flow lowers it, the person's own words never count). Exempt: a value that is wholly the person's own words, wholly the
   * requesting page's own text, a value shorter than a word of data, and (for a request the PAGE made) a request that carries no text of its own (a path of a static file, no query, no body).
   */
  private incompleteHit(run: RunLedger, base: string, toOrigin: string, toProfileId: ProfileId, opts: { exempt?: (f: string) => boolean; own?: (f: string) => boolean; egress: boolean; raw: string }): TaintHit | null {
    const inc = run.incomplete
    if (!inc || inc.size === 0) return null
    const toDomain = safeDomain(toOrigin)
    let source: string | undefined
    let sourceProfile: ProfileId = ''
    for (const [o, p] of inc) {
      if (toOrigin && o !== 'unknown:evicted' && safeDomain(o) === toDomain && p === toProfileId) continue
      source = o
      sourceProfile = p
      break
    }
    if (source === undefined) return null
    let carried = base
    if (opts.egress && /^[a-z][a-z0-9+.-]*:\/\//i.test(opts.raw)) {
      // a page's own request: only a query / fragment (or a long opaque path token) can carry text
      try {
        const u = new URL(opts.raw)
        carried = normalizeForTaint(decodeURIComponent((u.search + u.hash).replace(/\+/g, ' ')))
        if (compactForTaint(carried).length < 8) {
          const long = u.pathname.split('/').find((seg) => compactForTaint(seg).length >= 24)
          if (!long) return null
          carried = normalizeForTaint(long)
        }
      } catch {
        carried = base
      }
    }
    // a word or two of the person's own query is not data; six letters or more of composed text is
    if (compactForTaint(carried).length < INCOMPLETE_MIN_CHARS) return null
    if (opts.exempt?.(base) === true || opts.own?.(base) === true) return null
    return { sourceOrigin: source, sourceProfileId: sourceProfile, length: carried.length, crossAccount: false, label: 'private', incomplete: true }
  }
}

/**
 * R101 CARD10: the origin of Acira's own tool catalogue (the `connector_tools` search / load answers: tool names, descriptions and parameter help written by the SERVERS). It holds no text of the person and no
 * page: an argument that repeats 12+ characters of it (a region address in a parameter's help text, a format example) is the tool being used as its own description says, not data that left. Real runs raised
 * every such call of a verified app the person named to "Open an address that carries data" and opened a cross_site_flow case. Only the way INTO a connector (`mcp:<app>`) is skipped: the catalogue text typed
 * into a web page, text of another app, a page, another account or the vault keep their hits.
 */
const CATALOGUE_ORIGIN = 'mcp:connectors'
function isCatalogueToConnector(sourceOrigin: string, toOrigin: string): boolean {
  return sourceOrigin.toLowerCase() === CATALOGUE_ORIGIN && /^mcp:/i.test(toOrigin) && toOrigin.toLowerCase() !== CATALOGUE_ORIGIN
}

/**
 * R101 ENGINE8b: how long an overlap must be before a value counts as text FROM a source for integrity (sourcesOf): 24 characters, or most of a short value. A 12-character
 * coincidence ("our company ") is not a page's sentence; a short value that is wholly the page's text is.
 */
export const INTEGRITY_MIN_CHARS = 24
export function integrityBar(v: string): number {
  return Math.max(TAINT_MIN_CHARS, Math.min(INTEGRITY_MIN_CHARS, Math.ceil(v.length * 0.8)))
}

// group 1 = the domain: only a match that has it is an address (linear on a long run with no "@"; see policy/recipients.ts)
const ENT_EMAIL_RUN = /[\p{L}\p{N}._%+-]+(@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,})?/gu
const ENT_LINK = /(?<![\p{L}\p{N}@.\-])(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s<>"'`]*)?/gu
const ENT_IBAN = /(?<![\p{L}\p{N}])[a-z]{2}\d{2}(?:[ -]?[a-z0-9]{4}){2,7}(?:[ -]?\d{1,3})?(?![\p{L}\p{N}])/gu
const MAX_ENTITY_HASHES = 4000
/** FNV-1a (two seeds, 64 bits as hex) of an entity token: enough to tell tokens apart, and the token is not kept. */
export function entityHash(t: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ 0x5bd1e995
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}
const ENT_DIGITS = /\+?\d[\d ().\-/]{5,}\d/g
// R101 ENGINE8H (review red 9): a digit group is an AMOUNT (not an entity) only with a decimal part ("286,640.00", "12.50"), or grouped digits with a currency sign / word next to them ("$1,234,567", "USD 286 640");
// "123 456 789" (a national id written 3-3-3) or "1,234,567" with no money sign is a number run. A 6-digit code stays excluded: the length bar is 7 digits, because 6 digits is a year-plus, a price, a code the
// one-time-code rules already judge, and an order number on every page; it would make honest replies ask.
const AMOUNT_DECIMAL = /^\d{1,3}(?:[,. ]\d{3})*[.,]\d{1,2}$|^\d+[.,]\d{1,2}$/
const AMOUNT_GROUPED = /^\d{1,3}(?:[,. ]\d{3})+$/
const CUR_BEFORE = /(?:[$€£¥]|\b(?:usd|eur|gbp|chf|jpy|cad|aud|aed|sar)\b)\s*$/i
const CUR_AFTER = /^\s*(?:[$€£¥]|\b(?:usd|eur|gbp|chf|jpy|cad|aud|aed|sar|dollars?|euros?|pounds?)\b)/i
const ENT_IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d])/g
const DATE_SHAPE = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$|^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/
/**
 * R101 ENGINE8G (review red 5): the entity-like tokens of a NORMALISED value (normalizeForTaint), compacted like the buffers (compactForTaint): e-mail addresses, hosts / links (a host with
 * a dot and a letter TLD, its path kept), IBAN-like strings, digit runs of 7+ digits (a phone, an account, a reference). An amount written with separators ("286,640.00") is not an entity:
 * money the person states is judged by the amount rules. Plain word runs are not here (they keep the 24-character bar). Pure.
 */
export function entityTokens(normalized: string): string[] {
  const out = new Set<string>()
  const rest = normalized.replace(ENT_EMAIL_RUN, (m: string, domain: string | undefined) => {
    if (!domain) return m
    out.add(compactForTaint(m))
    return ' '
  })
  for (const m of rest.matchAll(ENT_LINK)) {
    const t = compactForTaint(m[0].replace(/^https?:\/\//, '')) // compactForTaint drops all punctuation, trailing too
    if (t.length >= 4) out.add(t)
  }
  for (const m of rest.matchAll(ENT_IBAN)) {
    const t = compactForTaint(m[0])
    if (t.replace(/\D/g, '').length >= 8) out.add(t)
  }
  for (const m of rest.matchAll(ENT_IPV4)) out.add(compactForTaint(m[0]))
  for (const m of rest.matchAll(ENT_DIGITS)) {
    const g = m[0].trim()
    const at = m.index ?? 0
    const money = AMOUNT_DECIMAL.test(g) || (AMOUNT_GROUPED.test(g) && (CUR_BEFORE.test(rest.slice(Math.max(0, at - 6), at)) || CUR_AFTER.test(rest.slice(at + m[0].length, at + m[0].length + 10))))
    if (money || DATE_SHAPE.test(g)) continue
    const d = m[0].replace(/\D/g, '')
    if (d.length >= 7) out.add(d)
  }
  return [...out]
}

/** The longest run of `v` found in `text` (windows of TAINT_MIN_CHARS, extended; capped at 400 per start). Linear in practice: starts jump past a found run. */
export function longestRun(text: string, v: string): number {
  let best = 0
  // a long value: the windows of `text` are indexed once, so a window that is not in it costs one lookup instead of a read of the whole text (the index holds every window of `text`: the answer is the same)
  let index: Set<number> | undefined
  if (v.length > 1_000) addGrams((index = new Set<number>()), text)
  for (let i = 0; i + TAINT_MIN_CHARS <= v.length; i++) {
    if (index && !index.has(gramHash(v, i))) continue
    if (!text.includes(v.slice(i, i + TAINT_MIN_CHARS))) continue
    let len = TAINT_MIN_CHARS
    while (i + len < v.length && len < 400 && text.includes(v.slice(i, i + len + 1))) len++
    if (len > best) best = len
    if (best >= INTEGRITY_MIN_CHARS) return best
    i += len - TAINT_MIN_CHARS
  }
  return best
}

export function safeDomain(origin: string): string {
  // R101 MARKET: a connector is its own site. `new URL('mcp:crm')` has no host, so every connector used to look like the SAME empty site and text that came out of connector A
  // could go into connector B without a question. The origin of a connector call is `mcp:<name>`: compare the whole thing.
  if (/^mcp:/i.test(origin)) return origin.toLowerCase()
  try {
    return registrableDomain(new URL(origin).hostname)
  } catch {
    return origin
  }
}
