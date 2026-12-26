// SPDX-License-Identifier: AGPL-3.0-only
// Mail codes: pull the one-time code out of a mail, deterministically. Only the digits (or a short upper-case code) are taken: the sentences around them are never kept,
// never returned, never obeyed. A mail is untrusted content; this file is the only thing that reads its body, and it returns candidate codes and nothing else.

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi
const EMAIL_RE = /[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g
const ZERO_WIDTH = /[​-‏⁠﻿­]/g
// digits in one group, or groups of 2-4 digits joined by one space / hyphen ("482 913", "4829-1357"): 4 to 8 digits in all
const DIGITS = '(\\d(?:[ \\u00a0-]?\\d){3,7})'
const CUE = '(?:verification|verify|confirmation|confirm|security|authentication|authorization|login|log-in|sign-in|signin|access|activation|registration|one-time|one time|single-use|temporary|2fa|two-factor|6-digit|four-digit|six-digit|pass)?\\s*(?:code|passcode|otp|pin|token)'

const CUED_AFTER = new RegExp(`${CUE}\\b[^\\d\\n]{0,48}?(?<![\\d])${DIGITS}(?![\\d])`, 'gi')
const CUED_BEFORE = new RegExp(`(?<![\\d])${DIGITS}(?![\\d])\\s*(?:is|=)?\\s*(?:your|the|le|ton|votre|dein|tu)?\\b[^\\n]{0,40}?\\b(?:code|passcode|otp|pin)\\b`, 'gi')
const ENTER = new RegExp(`\\b(?:enter|type|use|input|submit)\\b[^\\d\\n]{0,40}?(?<![\\d])${DIGITS}(?![\\d])`, 'gi')
const ALNUM_CUED = /\b(?:code|passcode|otp)\b(?:\s+is\b)?[^A-Za-z0-9\n]{0,16}([A-Z0-9]{6,8})\b/g
const STANDALONE_LINE = /^\s*(\d{4,8}|\d{3}[ -]\d{3}|\d{4}[ -]\d{4})\s*$/

const YEARISH = /^(?:19|20)\d{2}$/

function normalise(raw: string): string {
  return raw.replace(/[  -]/g, '')
}

function strip(text: string): string {
  return text.replace(ZERO_WIDTH, '').replace(URL_RE, ' ').replace(EMAIL_RE, ' ')
}

/**
 * Distinct candidate codes of a mail, in order of first appearance. More than one distinct candidate means "ambiguous": the caller hands over, it never guesses.
 * A plain 4-digit year or time of day is not a code unless a cue word is right next to it.
 */
export function extractCodes(subject: string, body: string): string[] {
  const clean = strip(`${subject}\n${body}`)
  const found: string[] = []
  const add = (raw: string, cued: boolean): void => {
    const value = normalise(raw)
    if (!/^\d{4,8}$/.test(value) && !/^[A-Z0-9]{6,8}$/.test(value)) return
    if (!cued && YEARISH.test(value)) return
    if (/^[A-Z0-9]{6,8}$/.test(value) && !/^\d+$/.test(value) && !(/\d/.test(value) && /[A-Z]/.test(value))) return
    if (!found.includes(value)) found.push(value)
  }
  for (const re of [CUED_AFTER, CUED_BEFORE, ENTER]) {
    re.lastIndex = 0
    for (let m = re.exec(clean); m; m = re.exec(clean)) add(m[1]!, true)
  }
  ALNUM_CUED.lastIndex = 0
  for (let m = ALNUM_CUED.exec(clean); m; m = ALNUM_CUED.exec(clean)) add(m[1]!, true)
  // a code alone on its line (the big number of an HTML mail): only when the mail talks about a code at all
  if (/\b(?:code|passcode|otp|pin|verification|verify|confirm)\b/i.test(clean)) {
    for (const line of clean.split(/\r?\n/)) {
      const m = STANDALONE_LINE.exec(line)
      if (m) add(m[1]!, false)
    }
  }
  return found
}
