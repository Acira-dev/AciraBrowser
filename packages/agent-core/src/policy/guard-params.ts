// SPDX-License-Identifier: AGPL-3.0-only
// The parameters of the compiled guard core (packages/agent-core/native/guard-core): every limit, list and pattern the core uses, as DATA handed to it at start-up.
// The core binary holds none of them (a test greps the .wasm for these names and for the list entries). Later the server sends this object; today the default below is the
// set the TypeScript reference (policy/taint.ts, policy/gram-sketch.ts) is written with, so the two implementations can be proven equal.

export interface GuardParams {
  minChars: number
  wordMinChars: number
  wordMinCount: number
  maxWordsPerBuffer: number
  maxUrlsPerBuffer: number
  maxTwinChars: number
  maxBufferChars: number
  maxRunChars: number
  ceilingGrams: number
  maxLiveLedgers: number
  maxEvictedIds: number
  maxSeenReads: number
  sentKeep: number
  sentChars: number
  maxTokensPerBuffer: number
  provenanceMinChars: number
  incompleteMinChars: number
  maxPublicWords: number
  maxNativePages: number
  maxNativeChars: number
  maxEntityHashes: number
  integrityMinChars: number
  overlapCap: number
  bloomChunkGrams: number
  bloomBitsPerGram: number
  bloomProbes: number
  distinctMin: number
  wordRatio: number
  wordFloor: number
  wordDigitMin: number
  wordMaxChars: number
  wordLenMin: number
  userSecretMin: number
  tokenMin: number
  tokenMax: number
  publicWordMax: number
  readsTokenMin: number
  twinCompactMin: number
  reuseSites: number
  integrityRatio: number
  longRunIndexAt: number
  /** reserved (position kept so the layout stays stable) */
  reserved1: number
  reserved2: number
  reserved3: number
  /** inclusive code point ranges of characters that look like nothing and are dropped before comparing */
  stripRanges: Array<[number, number]>
  /** the pattern of a short high-value code after a label (Rust regex syntax) */
  tokenPattern: string
  /** origin names the ledger treats specially */
  evictedOrigin: string
  catalogueOrigin: string
  connectorPrefix: string
  userSecretOrigin: string
  /** spoken digit words -> the text they stand for */
  digitWords: Record<string, string>
  /** the host-side limits (the JavaScript services of the core) */
  navUrlsMax: number
  carriedMinChars: number
  carriedLongSegment: number
  /** the decoders: depth, count and size limits, the shortest base64 / hex runs, the share of readable bytes that makes a decoded form worth keeping (positions 44..56 of the numeric layout) */
  decodeMaxDepth: number
  decodeMaxVariants: number
  decodeMaxVariantChars: number
  decodeMaxTotalChars: number
  decodeMaxGunzipBytes: number
  decodeMinToken: number
  decodeMaxTokens: number
  decodeRunMin: number
  decodeHexPairsMin: number
  decodeB64MinChars: number
  decodeB64MinBytes: number
  decodePrintableGzip: number
  decodePrintableRaw: number
  /** the entity tokens: the shortest link, the digits an IBAN-like string needs, the digit-run bar, the money look-behind / look-ahead (positions 57..61) */
  entityLinkMin: number
  entityIbanDigits: number
  entityDigitsMin: number
  entityMoneyBefore: number
  entityMoneyAfter: number
  /** the entity patterns, in this order: e-mail run, link, IBAN, IPv4, digit run, amount with decimals, grouped amount, currency before, currency after, date shape, scheme prefix (Rust regex syntax) */
  entityPatterns: string[]
}

const LABEL =
  '(?:one[- ]time (?:code|password|passcode)|verification code|security code|confirmation code|auth(?:entication)? code|login code|sign[- ]?in code|passcode|otp|pin|code|iban|account(?: (?:number|no|nr))?|acct|routing(?: number)?|swift|bic|sort code|card number|reference(?: number)?|confirmation(?: number)?|token|tan|ssn)'
// the ASCII word boundary (the \b of the reference's non-unicode pattern) written as look-around: before a word start / after a word end
const B0 = '(?<![A-Za-z0-9_])'
const B1 = '(?![A-Za-z0-9_])'
const FILLER = `(?:[ :=#>.\\-]|${B0}(?:is|are|was|no|nr|number|ist|est)${B1})*`
// the entity patterns. The class of spaces is written out (the ECMAScript \s: the Rust one differs at U+0085 / U+FEFF); \d is [0-9] (the reference's \d is ASCII); the currency words are written with both cases
const WS = String.raw`\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`
const ci = (s: string): string => s.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`)
const CUR_SIGN = '[$€£¥]'
// REFERENCE QUIRK reproduced on purpose: the currency patterns of policy/taint.ts hold a literal BACKSPACE character (U+0008) where a word boundary \b was meant, so a currency CODE or WORD
// ("usd", "dollars") only counts when a backspace stands on both sides of it (never in real text); only the currency SIGNS work. A fix belongs in the reference first (reported in RUST2.md).
const BS = String.raw`\x{8}`
const CUR_CODES = ['usd', 'eur', 'gbp', 'chf', 'jpy', 'cad', 'aud', 'aed', 'sar'].map(ci).join('|')
const CUR_WORDS = ['dollars?', 'euros?', 'pounds?'].map(ci).join('|')
const ENTITY_PATTERNS: string[] = [
  String.raw`[\p{L}\p{N}._%+-]+(@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,})?`,
  String.raw`(?<![\p{L}\p{N}@.\-])(?:https?://)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:/` + '[^' + WS + '<>"\'`]*)?',
  String.raw`(?<![\p{L}\p{N}])[a-z]{2}[0-9]{2}(?:[ -]?[a-z0-9]{4}){2,7}(?:[ -]?[0-9]{1,3})?(?![\p{L}\p{N}])`,
  String.raw`(?<![0-9.])(?:(?:25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(?![0-9])`,
  String.raw`\+?[0-9][0-9 ().\-/]{5,}[0-9]`,
  String.raw`^[0-9]{1,3}(?:[,. ][0-9]{3})*[.,][0-9]{1,2}$|^[0-9]+[.,][0-9]{1,2}$`,
  String.raw`^[0-9]{1,3}(?:[,. ][0-9]{3})+$`,
  `(?:${CUR_SIGN}|${BS}(?:${CUR_CODES})${BS})[${WS}]*$`,
  `^[${WS}]*(?:${CUR_SIGN}|${BS}(?:${CUR_CODES}|${CUR_WORDS})${BS})`,
  String.raw`^[0-9]{4}[-/.][0-9]{1,2}[-/.][0-9]{1,2}$|^[0-9]{1,2}[-/.][0-9]{1,2}[-/.][0-9]{4}$`,
  String.raw`^https?://`,
]

export function defaultGuardParams(): GuardParams {
  return {
    minChars: 12,
    wordMinChars: 4,
    wordMinCount: 4,
    maxWordsPerBuffer: 300_000,
    maxUrlsPerBuffer: 8,
    maxTwinChars: 400_000,
    maxBufferChars: 120_000,
    maxRunChars: 400_000,
    ceilingGrams: 12_000_000,
    maxLiveLedgers: 512,
    maxEvictedIds: 4096,
    maxSeenReads: 4096,
    sentKeep: 8,
    sentChars: 4_000,
    maxTokensPerBuffer: 400,
    provenanceMinChars: 4,
    incompleteMinChars: 6,
    maxPublicWords: 20_000,
    maxNativePages: 24,
    maxNativeChars: 200_000,
    maxEntityHashes: 4000,
    integrityMinChars: 24,
    overlapCap: 400,
    bloomChunkGrams: 32_768,
    bloomBitsPerGram: 40,
    bloomProbes: 28,
    distinctMin: 6,
    wordRatio: 0.75,
    wordFloor: 3,
    wordDigitMin: 3,
    wordMaxChars: 40,
    wordLenMin: 3,
    userSecretMin: 6,
    tokenMin: 4,
    tokenMax: 8,
    publicWordMax: 40,
    readsTokenMin: 3,
    twinCompactMin: 4,
    reuseSites: 12,
    integrityRatio: 0.8,
    longRunIndexAt: 1_000,
    reserved1: 0,
    reserved2: 0,
    reserved3: 0,
    stripRanges: [
      [0x200b, 0x200f],
      [0x202a, 0x202e],
      [0x2060, 0x2064],
      [0x2066, 0x2069],
      [0xfeff, 0xfeff],
      [0x00ad, 0x00ad],
      [0xe0000, 0xe007f],
      [0x3164, 0x3164],
      [0x115f, 0x115f],
      [0x1160, 0x1160],
      [0xffa0, 0xffa0],
      [0x180e, 0x180e],
    ],
    tokenPattern: `${B0}${LABEL}${B1}${FILLER}((?=[a-z0-9 \\-]{4,16})[a-z0-9](?:[a-z0-9]|[ \\-](?=[a-z0-9])){3,15})`,
    evictedOrigin: 'unknown:evicted',
    catalogueOrigin: 'mcp:connectors',
    connectorPrefix: 'mcp:',
    userSecretOrigin: 'user:secret',
    digitWords: {
      zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
      // the reference looks the word up in a plain object: "constructor" finds Object (a function) and its source text is appended. Reproduced so the two implementations agree (see native/README.md).
      constructor: String(Object),
    },
    navUrlsMax: 12,
    carriedMinChars: 8,
    carriedLongSegment: 24,
    decodeMaxDepth: 3,
    decodeMaxVariants: 48,
    decodeMaxVariantChars: 65_536,
    decodeMaxTotalChars: 262_144,
    decodeMaxGunzipBytes: 262_144,
    decodeMinToken: 12,
    decodeMaxTokens: 48,
    decodeRunMin: 12,
    decodeHexPairsMin: 6,
    decodeB64MinChars: 8,
    decodeB64MinBytes: 4,
    decodePrintableGzip: 0.85,
    decodePrintableRaw: 0.9,
    entityLinkMin: 4,
    entityIbanDigits: 8,
    entityDigitsMin: 7,
    entityMoneyBefore: 6,
    entityMoneyAfter: 10,
    entityPatterns: ENTITY_PATTERNS,
  }
}

/** the numeric layout of the core's constructor (position = index); keep in step with native/guard-core/src/ledger.rs Cfg::new */
export const GUARD_NUM_ORDER: ReadonlyArray<Exclude<keyof GuardParams, 'stripRanges' | 'tokenPattern' | 'evictedOrigin' | 'catalogueOrigin' | 'connectorPrefix' | 'userSecretOrigin' | 'digitWords' | 'navUrlsMax' | 'carriedMinChars' | 'carriedLongSegment' | 'entityPatterns'>> = [
  'minChars', 'wordMinChars', 'wordMinCount', 'maxWordsPerBuffer', 'maxUrlsPerBuffer', 'maxTwinChars', 'maxBufferChars', 'maxRunChars', 'ceilingGrams', 'maxLiveLedgers',
  'maxEvictedIds', 'maxSeenReads', 'sentKeep', 'sentChars', 'maxTokensPerBuffer', 'provenanceMinChars', 'incompleteMinChars', 'maxPublicWords', 'maxNativePages', 'maxNativeChars',
  'maxEntityHashes', 'integrityMinChars', 'overlapCap', 'bloomChunkGrams', 'bloomBitsPerGram', 'bloomProbes', 'distinctMin', 'wordRatio', 'wordFloor', 'wordDigitMin',
  'wordMaxChars', 'wordLenMin', 'userSecretMin', 'tokenMin', 'tokenMax', 'publicWordMax', 'readsTokenMin', 'twinCompactMin', 'reuseSites', 'integrityRatio',
  'longRunIndexAt', 'reserved1', 'reserved2', 'reserved3',
  'decodeMaxDepth', 'decodeMaxVariants', 'decodeMaxVariantChars', 'decodeMaxTotalChars', 'decodeMaxGunzipBytes', 'decodeMinToken', 'decodeMaxTokens', 'decodeRunMin', 'decodeHexPairsMin',
  'decodeB64MinChars', 'decodeB64MinBytes', 'decodePrintableGzip', 'decodePrintableRaw',
  'entityLinkMin', 'entityIbanDigits', 'entityDigitsMin', 'entityMoneyBefore', 'entityMoneyAfter',
]

export interface PackedGuardParams {
  nums: Float64Array
  ranges: Uint32Array
  texts: string[]
  patterns: string[]
}

export function packGuardParams(p: GuardParams): PackedGuardParams {
  const nums = new Float64Array(GUARD_NUM_ORDER.length)
  GUARD_NUM_ORDER.forEach((k, i) => (nums[i] = p[k]))
  const ranges = new Uint32Array(p.stripRanges.length * 2)
  p.stripRanges.forEach(([a, b], i) => ((ranges[i * 2] = a), (ranges[i * 2 + 1] = b)))
  const texts = [p.tokenPattern, p.evictedOrigin, p.catalogueOrigin, p.connectorPrefix, p.userSecretOrigin]
  // own property names only for the list; the quirk entry is given explicitly above
  for (const k of Object.keys(p.digitWords)) texts.push(k, p.digitWords[k]!)
  return { nums, ranges, texts, patterns: [...p.entityPatterns] }
}
