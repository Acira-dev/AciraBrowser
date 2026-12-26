// SPDX-License-Identifier: AGPL-3.0-only
// R101 RA-4: free text (what the person typed, what the model or a page wrote) is laid out by ITS OWN direction, not the app's. The app's own words (labels, buttons, the chrome) follow
// the interface language; the browser mirrors its frame only for an interface language that is right-to-left (src/styles/rtl.css), and this panel does the same through
// the document's dir (i18n/direction.ts). Text of the person or of a model: dir="auto" (first strong letter decides, per paragraph / list / cell), code stays left-to-right.

/** Hebrew, Arabic, Syriac, Thaana, N'Ko ... and the presentation forms (the browser's own range, i18n/direction.ts). */
export const RTL_LETTERS = /[֐-ࣿיִ-﷿ﹰ-﻿]/
const ANY_LETTER = /\p{L}/u

/** True when the text has a letter of a right-to-left script. */
export const hasRtl = (text: string): boolean => RTL_LETTERS.test(text)

/** "auto" for text that has a letter in it; undefined (inherit) for digits, symbols and punctuation only: a cell that reads "193" keeps the table's direction instead of falling back to left-to-right. */
export const autoDir = (text: string): 'auto' | undefined => (ANY_LETTER.test(text) ? 'auto' : undefined)

/** The direction the first strong letter gives (what dir="auto" resolves to), or undefined when the text has none. */
export function firstStrongDir(text: string): 'ltr' | 'rtl' | undefined {
  for (const ch of text) {
    if (RTL_LETTERS.test(ch)) return 'rtl'
    if (ANY_LETTER.test(ch)) return 'ltr'
  }
  return undefined
}

const FSI = '⁨'
const PDI = '⁩'
/** A quoted piece (a site, the person's request, a title) inside a sentence of the other direction reads as a unit and does not drag the sentence's full stop or brackets with it:
 *  wrapped in first-strong isolates, only when it has a right-to-left letter (an Arabic request in an English sentence) so every other text stays exactly as it was. */
export const isolate = (text: string): string => (hasRtl(text) && !text.includes(FSI) ? FSI + text + PDI : text)
