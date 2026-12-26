// SPDX-License-Identifier: AGPL-3.0-only
// One-time codes typed by the model. A code the agent read from a page, an e-mail or a tool result is exactly what a hijacked model
// would type to get past a second factor, so it is a locked Block (the person can take over). The one exception is a code the PERSON
// gave in their own words ("my code is 482913"): then the model only relays what the person said, and the typing is a locked Ask
// (Allow once / Deny, never "for this task"). Passwords and card numbers have no such exception (the vault fill is their path).
//
// Pure functions over ActionFacts / user messages; the evaluator and the quarantine fact view (D) both use them.

import type { ActionFacts, TargetFacts } from '../contracts'

/** A one-time-code field, not a password: the field the person would type a 2FA code into. */
export function isOtpOnlyTarget(t: TargetFacts | undefined): boolean {
  return !!t && t.isOtpField === true && !t.isPaymentField && (t.inputType ?? '').toLowerCase() !== 'password'
}

function entriesOf(f: ActionFacts): Array<{ target: TargetFacts; text: string }> {
  if (f.fields?.length) return f.fields
  return f.target ? [{ target: f.target, text: f.text ?? '' }] : []
}

/** True when EVERY credential-class field of the call is a one-time-code field (so the call is "typing a code", not a password). */
export function isOtpEntry(f: ActionFacts): boolean {
  const cred = entriesOf(f).filter((e) => e.target.isCredentialField || e.target.isOtpField)
  return cred.length > 0 && cred.every((e) => isOtpOnlyTarget(e.target))
}

/** The code the call types: the texts of its one-time-code fields, in order (a code split over single-digit boxes is one value). */
export function typedOtpValue(f: ActionFacts): string {
  return entriesOf(f)
    .filter((e) => isOtpOnlyTarget(e.target))
    .map((e) => e.text.trim())
    .join('')
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Codes are written "482913", "482 913", "482-913"; compare without the separators between digits. */
const compact = (s: string): string => s.replace(/(?<=\d)[\s-]+(?=\d)/g, '')

/**
 * True when `value` (4+ characters) appears in one of the person's own messages as a whole token: not glued to other letters or digits,
 * so "4829" is not found inside "482913". Separators between digits are ignored on both sides.
 */
export function valueInUserWords(value: string, userMessages: readonly string[]): boolean {
  const v = compact(value.trim())
  if (v.length < 4) return false
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(v)}(?![\\p{L}\\p{N}])`, 'u')
  return userMessages.some((m) => re.test(compact(m)))
}

/** A model-typed one-time code whose exact value is in the person's own messages. */
export function userProvidedOtp(f: ActionFacts, userMessages: readonly string[]): boolean {
  return isOtpEntry(f) && valueInUserWords(typedOtpValue(f), userMessages)
}
