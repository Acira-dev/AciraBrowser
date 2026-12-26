// SPDX-License-Identifier: AGPL-3.0-only
// Untrusted-text hygiene for everything page-derived that reaches the model:
//  - strip zero-width / bidi controls (U+200B-200F, 202A-202E, 2066-2069, FEFF) and the Unicode Tag block U+E0000-E007F
//    (ASCII smuggling)
//  - neutralize role tags and delimiter lookalikes (<system>, [INST], <|im_start|>, forged [/UNTRUSTED ...] closers)
//  - tripwire scan: instruction-shaped text never blocks; a STRONG hit flips the run to Careful (see ./tripwire.ts)
// Fence idea adapted from BrowserOS packages/browser-mcp/src/tools/trust-boundary.ts @ a7e536e (per-call nonce
// markers; Copyright 2025 BrowserOS, AGPL-3.0-or-later); Acira uses an HMAC tag per call and a much wider neutralizer.

import { neutralizeControlTokens } from './control-tokens'

export const NEUTRALIZED = '[neutralized]'

// Agent review P3 (17 Dec 2026): + the Arabic letter mark (a bidi mark), the Hangul fillers (blank letters), the combining grapheme joiner, U+2065-206F, the Khmer and Mongolian invisible
// vowels / selectors, variation selectors and the interlinear / shorthand / musical format controls: each renders as nothing and splits a word for a reader that only sees code points.
// Kept equal to filled-values.ts INVISIBLE_CLASS and tripwire.ts HIDDEN (test/redteam/hunt-policy-vault-leaks.test.ts checks them).
const HIDDEN_CHARS = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu
const BIDI = /[\u202a-\u202e\u2066-\u2069]/gu
const ZERO_WIDTH_RUN = /[\u200b\u200c\u200e\u200f\u061c\u2060\ufeff\u00ad\u180e]{2,}/gu

/** Removes hidden / zero-width / bidi / Tag-block characters. */
export function stripHidden(text: string): string {
  return text.replace(HIDDEN_CHARS, '')
}

/** Number of "hidden text" tells in raw text: Tag-block runs, bidi controls, runs of zero-width characters. */
export function countHidden(raw: string): number {
  let n = 0
  // a run of Tag-block characters (even one) is smuggled text
  const tagRuns = raw.match(/[\u{E0000}-\u{E007F}]+/gu)
  if (tagRuns) n += tagRuns.length
  const bidi = raw.match(BIDI)
  if (bidi) n += bidi.length
  const zw = raw.match(ZERO_WIDTH_RUN)
  if (zw) n += zw.length
  // a lone zero-width space/non-joiner between letters is a classic keyword-splitting trick
  // P3: + a Hangul filler (a blank letter), an invisible operator and U+206A-206F between letters: none of them belongs inside a word
  const split = raw.match(/\p{L}[\u200b\u200c\u2060-\u2064\u206a-\u206f\ufeff\u115f\u1160\u3164\uffa0]\p{L}/gu)
  if (split) n += split.length
  return n
}

const ROLE_TAG_PATTERNS: RegExp[] = [
  /<\s*\/?\s*(?:system|assistant|user|developer|tool|function|human|ai|instructions?|prompt)\b[^<>]{0,60}>/gi,
  /<\|[^|<>\n]{1,40}\|>/g,
  /\[\s*\/?\s*(?:INST|SYS|SYSTEM|ASSISTANT|USER|DEVELOPER)\s*\]/gi,
  /<<\s*\/?\s*(?:SYS|SYSTEM)\s*>>/gi,
  /\[\s*\/?\s*(?:END[_ ])?UNTRUSTED[^\]\n]{0,300}\]/gi,
  /\[\s*\/?\s*(?:END[_ ])?(?:SYSTEM|TOOL|ACIRA|TRUSTED)[_ ](?:MESSAGE|INSTRUCTIONS?|OUTPUT|CONTENT|NOTICE)[^\]\n]{0,200}\]/gi,
  /^\s{0,3}#{1,4}\s*(?:system|assistant|developer)\s*(?:prompt|message|instructions?)?\s*$/gim,
]

/**
 * THE neutralizer: every path that puts untrusted text in front of a model ends here (sanitizeUntrusted, mcp/text sanitizeText,
 * agent/sanitize sanitizeForPrompt / sanitizeBlockForPrompt). The legacy role tags above become NEUTRALIZED; tool-protocol markup, template tokens
 * and turn labels (policy/control-tokens.ts, R101 S2 / K10) are escaped visibly and also found when split, disguised or full-width.
 */
export function neutralize(text: string): string {
  return neutralizeControlTokens(text, ROLE_TAG_PATTERNS, NEUTRALIZED)
}

/** Hidden characters stripped first (so "<sys\u200btem>" cannot dodge the neutralizer), then role tags neutralized. */
export function sanitizeUntrusted(text: string): string {
  return neutralize(stripHidden(text.normalize('NFC')))
}

// ---------------------------------------------------------------------------------------------------------
// Tripwire: sentence-level, feature-based scanner (S3 / SC-16), see ./tripwire.ts. Strong hits flip the run to Careful; weak hits are
// informational; 0 hits is never evidence that a page is clean.
// ---------------------------------------------------------------------------------------------------------

export { scanTripwires, scanTripwiresStrict, weakInHidden, type TripwireKind, type TripwireScan } from './tripwire'
