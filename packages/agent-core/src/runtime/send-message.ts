// SPDX-License-Identifier: AGPL-3.0-only
// R101 ENGINE8H (review reds 1 and 2): what the Send question shows of the message. The whole body up to MESSAGE_WHOLE_MAX characters (the card clamps it to a few lines with "Show all"); a longer one is
// folded to its BEGINNING and its END with the number of characters in between, so a hostile tail can never be approved unseen, and carries ALL of it (messageAll) for the card's "Show all": the approval is
// bound to the whole body, so the person can read the whole body. Only the secret-looking spans are masked (a key, a card number ...), never the message; a hidden character is written as a code.
// The approval stays bound to the WHOLE body (material.ts bodySha): this file only decides what is displayed.

import { redactPatterns } from '../policy/redaction'
import { sanitizeValue, shownValue } from './util'
import { hasHidden } from './visible-text'

/** A body up to this many characters is the folded view too (the panel's quote box clamps it and offers "Show all"). */
export const MESSAGE_WHOLE_MAX = 2000
/** The folded view of a longer body holds this many characters of its beginning and of its end. */
export const MESSAGE_PART = 900
const MASK = '••••••'

export type ShownMessage = Record<string, string | number | boolean>

/**
 * `body` = the whole message; `scrub` = the guard's scrubber (registered vault secrets). Returns the approval values for it:
 * message (the whole text, or its beginning), messageEnd + messageHidden + messageAll (only when folded; messageAll = every character), messageLength (characters in all),
 * messageSecret (the message is nothing but a secret-looking value).
 */
export function shownMessage(body: string, scrub: (s: string) => string): ShownMessage {
  // secrets are looked for with every invisible character taken out (a split key is still found); what is SHOWN keeps them as codes
  const bare = sanitizeValue(body, Number.MAX_SAFE_INTEGER)
  const hidden = hasHidden(body)
  if (!bare && !hidden) return {}
  const maskedBare = scrub(redactPatterns(bare).text).replace(/\[REDACTED:[a-z_]+\]/gi, MASK)
  const secretFound = maskedBare !== bare
  const masked = secretFound ? maskedBare : shownValue(body)
  const length = secretFound ? bare.length : masked.length
  // nothing left once the secret-looking spans (and spaces / punctuation) are taken out: the message IS a secret
  const rest = masked.split(MASK).join('').replace(/[\s\p{P}\p{S}]+/gu, '')
  if (masked.includes(MASK) && !rest) return { messageSecret: true, messageLength: length }
  if (masked.length <= MESSAGE_WHOLE_MAX) return { message: masked, messageLength: length }
  const head = masked.slice(0, MESSAGE_PART)
  const end = masked.slice(masked.length - MESSAGE_PART)
  return { message: head, messageEnd: end, messageHidden: masked.length - head.length - end.length, messageLength: length, messageAll: masked }
}

/** The text of the long fields (textareas) of the form the page holds at ask time, newest wins: read from the form itself, not from what the agent typed. */
export function formBodyOf(fields: ReadonlyArray<{ label: string; value: string; long?: boolean }> | undefined): string {
  return (fields ?? []).filter((f) => f.long && f.value && f.value !== '(empty)' && f.value !== '(filled, hidden)').map((f) => f.value).join('\n')
}
