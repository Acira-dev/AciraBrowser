// SPDX-License-Identifier: AGPL-3.0-only
// Invisible text must not ride along unseen. A card that shows what a step types or sends never silently takes a character out: a character the person could not
// see (Unicode tag letters, zero-width and direction controls, stray variation selectors, controls) is written as a visible code, "⟨U+E0041⟩".
// The uses ordinary writing needs stay as they are: emoji joined with U+200D and their variation selectors, the three subdivision flags, U+200C / U+200D inside
// Arabic, Persian, Indic and other joining scripts, the zero-width space between Thai / Lao / Khmer / Myanmar letters, a single direction mark in right-to-left text.
// Pure, no imports: the runtime, the panel and the chat channels use this same function.

/** The sentence the card carries when a step holds such characters. */
export const HIDDEN_CHARS_WARNING = 'This step carries characters you cannot see. They are shown as codes like ⟨U+200B⟩, and they are typed or sent with the rest.'

/** A code written for a hidden character. */
export const HIDDEN_CODE = /⟨U\+[0-9A-F]{4,6}⟩/u

const INVISIBLE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ￰-￻\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/u
const INVISIBLE_ALL = new RegExp(INVISIBLE.source, 'gu')

const PICTOGRAPH = /\p{Extended_Pictographic}/u
const SKIN_TONE = /[\u{1f3fb}-\u{1f3ff}]/u
const HAN = /\p{Script=Han}/u
const MATH = /\p{Sm}/u
const CJK_PUNCTUATION = /[、。！，．：；？]/u
const LETTER_OR_MARK = /[\p{L}\p{M}]/u
const MONGOLIAN = /\p{Script=Mongolian}/u
const MYANMAR = /\p{scx=Mymr}/u
const JOINING_SCRIPT =
  /[\p{scx=Arab}\p{scx=Syrc}\p{scx=Nkoo}\p{scx=Adlm}\p{scx=Mand}\p{scx=Rohg}\p{scx=Mong}\p{scx=Thaa}\p{scx=Deva}\p{scx=Beng}\p{scx=Guru}\p{scx=Gujr}\p{scx=Orya}\p{scx=Taml}\p{scx=Telu}\p{scx=Knda}\p{scx=Mlym}\p{scx=Sinh}\p{scx=Mymr}\p{scx=Khmr}\p{scx=Tibt}\p{scx=Bali}\p{scx=Java}]/u
const UNSPACED_SCRIPT = /[\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}]/u
const RIGHT_TO_LEFT = /[\p{scx=Arab}\p{scx=Hebr}\p{scx=Syrc}\p{scx=Thaa}\p{scx=Nkoo}\p{scx=Adlm}]/u
const DIRECTION_MARK = /[؜‎‏]/u

/** The only tag sequences ordinary text carries: the flags of England, Scotland and Wales (black flag + tag letters + cancel tag). */
const FLAG_TAILS: string[][] = ['gbeng', 'gbsct', 'gbwls'].map((code) => [...Array.from(code, (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))), String.fromCodePoint(0xe007f)])

function flagTags(chars: string[]): Set<number> {
  const out = new Set<number>()
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== '\u{1f3f4}') continue
    const tail = FLAG_TAILS.find((t) => t.every((c, j) => chars[i + 1 + j] === c))
    if (tail) for (let j = 0; j < tail.length; j++) out.add(i + 1 + j)
  }
  return out
}

const joiningLetter = (c: string): boolean => LETTER_OR_MARK.test(c) && JOINING_SCRIPT.test(c)
const unspacedLetter = (c: string): boolean => LETTER_OR_MARK.test(c) && UNSPACED_SCRIPT.test(c)

/**
 * A variation selector on a Chinese or Japanese character (or its punctuation) picks one drawn shape of it. There are 240 supplementary ones and a person sees none, so a selector on every character would carry
 * about a byte each. Real ones are rare and stand alone (a name now and then): they pass only when a text holds at most this many, and none right beside another's character. Otherwise each is shown.
 */
export const MAX_IDEOGRAPHIC_SELECTORS = 3
const isSelector = (c: string): boolean => {
  const cp = c.codePointAt(0) ?? 0
  return (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)
}
const onIdeograph = (chars: string[], i: number): boolean => {
  const prev = chars[i - 1] ?? ''
  return isSelector(chars[i] ?? '') && (HAN.test(prev) || CJK_PUNCTUATION.test(prev))
}
/** True when `input` holds more such selectors than ordinary writing does: then none of them is ordinary, in `input` or in any part of it shown by itself (see `revealHidden`'s `allSelectors`). */
export function manySelectors(input: string): boolean {
  const chars = Array.from(input)
  let n = 0
  for (let i = 1; i < chars.length; i++) if (onIdeograph(chars, i) && ++n > MAX_IDEOGRAPHIC_SELECTORS) return true
  return false
}

/** True when the invisible character at `i` is a use ordinary writing needs. A run of them never is: each one is judged by the visible character it follows. `crowded`: see `manySelectors`. */
function ordinary(chars: string[], i: number, rightToLeft: boolean, crowded: boolean): boolean {
  const cp = chars[i]!.codePointAt(0)!
  const prev = chars[i - 1] ?? ''
  const next = chars[i + 1] ?? ''
  // two characters in a row that each carry one are not the rare, lone use: both are shown
  if (onIdeograph(chars, i) && (crowded || onIdeograph(chars, i - 2) || (i + 2 < chars.length && onIdeograph(chars, i + 2)))) return false
  if (cp === 0xfe0e || cp === 0xfe0f) {
    if (PICTOGRAPH.test(prev)) return true
    if (/^[#*0-9]$/.test(prev)) return next === '⃣' // a keycap
    return HAN.test(prev) || MATH.test(prev) || CJK_PUNCTUATION.test(prev)
  }
  if (cp >= 0xfe00 && cp <= 0xfe02) return HAN.test(prev) || MATH.test(prev) || CJK_PUNCTUATION.test(prev) || (LETTER_OR_MARK.test(prev) && MYANMAR.test(prev))
  if (cp >= 0xe0100 && cp <= 0xe01ef) return HAN.test(prev)
  if (cp >= 0x180b && cp <= 0x180f) return /\p{L}/u.test(prev) && MONGOLIAN.test(prev)
  if (cp === 0x200d) {
    const base = prev === '️' || SKIN_TONE.test(prev) ? (chars[i - 2] ?? '') : prev
    if (PICTOGRAPH.test(base) && PICTOGRAPH.test(next)) return true
    return joiningLetter(prev)
  }
  if (cp === 0x200c) return joiningLetter(prev)
  if (cp === 0x200b) return unspacedLetter(prev) && unspacedLetter(next)
  if (cp === 0x061c || cp === 0x200e || cp === 0x200f) return rightToLeft && !DIRECTION_MARK.test(prev) && !DIRECTION_MARK.test(next)
  return false
}

const codeOf = (c: string): string => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`

/** `text` = the input with every character a person could not see written as a code; `hidden` = how many there were. Tabs and line breaks are kept. `allSelectors`: this is a part of a larger text that holds too many ideographic variation selectors (`manySelectors`): they are all shown here too. */
export function revealHidden(input: string, opts: { allSelectors?: boolean } = {}): { text: string; hidden: number } {
  if (!INVISIBLE.test(input)) return { text: input, hidden: 0 }
  const chars = Array.from(input)
  const flags = flagTags(chars)
  const crowded = opts.allSelectors === true || manySelectors(input)
  const rightToLeft = chars.some((c) => !DIRECTION_MARK.test(c) && RIGHT_TO_LEFT.test(c))
  let text = ''
  let hidden = 0
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!
    if (!INVISIBLE.test(c) || flags.has(i) || ordinary(chars, i, rightToLeft, crowded)) text += c
    else {
      text += codeOf(c)
      hidden++
    }
  }
  return { text, hidden }
}

export const hasHidden = (input: string): boolean => revealHidden(input).hidden > 0

/** Every invisible character out, ordinary or not: only for MATCHING (so a secret split by zero-width characters is still found), never for what is shown as sent. */
export const removeInvisible = (input: string): string => input.replace(INVISIBLE_ALL, '')

/**
 * `mask` = the secret scrubber. When it finds a secret in the text with every invisible character taken out, the masked text is what may be shown; otherwise the raw text is
 * returned untouched, so the caller can write its hidden characters as codes.
 */
export function maskForCard(raw: string, mask: (text: string) => string): string {
  const bare = removeInvisible(raw)
  const masked = mask(bare)
  return masked !== bare ? masked : raw
}
