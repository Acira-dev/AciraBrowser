// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 4: what counts as sensitive, found by pattern AND checksum wherever the format has one. Pure functions over text; no state, no I/O.
//
//   cards      13 to 19 digits that pass Luhn (spaces, dashes and line breaks between groups allowed: pages split numbers across elements)
//   ibans      2 letters, 2 check digits, up to 30 characters, ISO 7064 mod 97 = 1, and the country's length when it is in the table
//   national   identifiers with a checksum or a rigid format: US SSN, French INSEE number, Spanish DNI / NIE, Italian codice fiscale, UK National Insurance number. The table is extensible (registerNationalId)
//   keys       known prefixes (sk-, ghp_, AKIA, xox*-, AIza, JWT, private key blocks, Bearer ...) and long high-entropy tokens
//   emails, phones   optional categories
//   custom     the administrator's own patterns (customer numbers) from the managed policy
//
// Hostile pages: zero-width characters inside a number and full-width digits are looked through (the scan runs on a normalised view and maps back to the original text); digits split by spaces, dashes or
// line breaks are found. NOT caught: digits separated by other words or hidden elements' text, digits spelled out in words, an image of the number (screenshots), a number the page assembles with script only
// after the text was read. Those reach a cloud model; the documentation says so.

import type { ManagedPattern, MaskCategoryId } from './managed-policy'

export interface Span { start: number; end: number; category: MaskCategoryId | 'custom'; /** For custom patterns: the pattern's name. */ name?: string }

export function luhn(digits: string): boolean {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48
    if (d < 0 || d > 9) return false
    if (alt) { d *= 2; if (d > 9) d -= 9 }
    sum += d
    alt = !alt
  }
  return digits.length > 0 && sum % 10 === 0
}

const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22,
  GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31,
  MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
}

export function ibanValid(compact: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false
  const want = IBAN_LENGTHS[compact.slice(0, 2)]
  if (want !== undefined && compact.length !== want) return false
  if (want === undefined && compact.length < 15) return false
  const rearranged = compact.slice(4) + compact.slice(0, 4)
  let rem = 0
  for (let i = 0; i < rearranged.length; i++) {
    const c = rearranged.charCodeAt(i)
    const v = c >= 65 ? c - 55 : c - 48
    rem = (v > 9 ? rem * 100 + v : rem * 10 + v) % 97
  }
  return rem === 1
}

export interface NationalIdKind {
  id: string
  /** A global regular expression that finds candidates. */
  re: RegExp
  /** Checksum or structure test on the candidate (the matched text). */
  check: (candidate: string) => boolean
}

const SSN = (s: string): boolean => {
  const m = /^(\d{3})-(\d{2})-(\d{4})$/.exec(s)
  if (!m) return false
  const area = Number(m[1])
  return area !== 0 && area !== 666 && area < 900 && m[2] !== '00' && m[3] !== '0000'
}
const NIR = (s: string): boolean => {
  const c = s.replace(/\s/g, '').toUpperCase()
  if (!/^[12]\d{2}(?:0[1-9]|1[0-2]|[2-9]\d)(?:\d{2}|2[AB])\d{6}\d{2}$/.test(c)) return false
  const body = c.slice(0, 13).replace('2A', '19').replace('2B', '18')
  const key = 97 - Number(BigInt(body) % 97n)
  return key === Number(c.slice(13))
}
const DNI_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE'
const DNI = (s: string): boolean => {
  const c = s.toUpperCase()
  const m = /^([XYZ]|\d)(\d{7})([A-Z])$/.exec(c)
  if (!m) return false
  const lead = m[1] === 'X' ? '0' : m[1] === 'Y' ? '1' : m[1] === 'Z' ? '2' : m[1]!
  return DNI_LETTERS[Number(lead + m[2]) % 23] === m[3]
}
const CF_ODD = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23]
const CF = (s: string): boolean => {
  const c = s.toUpperCase()
  if (!/^[A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z]$/.test(c)) return false
  let sum = 0
  for (let i = 0; i < 15; i++) {
    const ch = c[i]!
    const v = ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : ch.charCodeAt(0) - 65
    sum += i % 2 === 0 ? CF_ODD[v]! : v
  }
  return String.fromCharCode(65 + (sum % 26)) === c[15]
}
const NINO = (s: string): boolean => {
  const c = s.replace(/\s/g, '').toUpperCase()
  return /^(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/.test(c)
}

export const NATIONAL_IDS: NationalIdKind[] = [
  { id: 'us_ssn', re: /\b\d{3}-\d{2}-\d{4}\b/g, check: SSN },
  { id: 'fr_insee', re: /\b[12](?:[ ]?\d){2}(?:[ ]?(?:0[1-9]|1[0-2]|[2-9]\d))(?:[ ]?(?:\d{2}|2[AB]))(?:[ ]?\d{3}){2}[ ]?\d{2}\b/g, check: NIR },
  { id: 'es_dni', re: /\b(?:[XYZ]\d{7}|\d{8})[A-Za-z]\b/g, check: DNI },
  { id: 'it_cf', re: /\b[A-Za-z]{6}\d{2}[A-Za-z]\d{2}[A-Za-z]\d{3}[A-Za-z]\b/g, check: CF },
  { id: 'gb_nino', re: /\b[A-Za-z]{2}[ ]?\d{2}[ ]?\d{2}[ ]?\d{2}[ ]?[A-Da-d]\b/g, check: NINO },
]
/** Adds a national identifier (a country's checksum) to the table. */
export function registerNationalId(kind: NationalIdKind): void {
  const at = NATIONAL_IDS.findIndex((k) => k.id === kind.id)
  if (at >= 0) NATIONAL_IDS[at] = kind
  else NATIONAL_IDS.push(kind)
}

const KEY_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-(?:ant-|proj-|live-|or-v1-)?[A-Za-z0-9_-]{20,}/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA|AIDA|AROA)[A-Z0-9]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bey[A-Za-z0-9_-]{8,}\.ey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b(?:Bearer|Token)\s+[A-Za-z0-9._~+/-]{24,}=*/g,
  /\b(?:api[_-]?key|secret|token|passwd|password)\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{16,}/gi,
]
const TOKENISH = /[A-Za-z0-9_+/=-]{32,}/g

function entropy(s: string): number {
  const f = new Map<string, number>()
  for (const ch of s) f.set(ch, (f.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of f.values()) { const p = n / s.length; h -= p * Math.log2(p) }
  return h
}
function looksLikeSecretToken(t: string): boolean {
  if (/^[0-9a-f]+$/i.test(t)) return false // hashes and commit ids are not secrets
  if (!/[a-z]/.test(t) || !/[A-Z]/.test(t) || !/\d/.test(t)) return false
  if (/^(?:[A-Za-z]+[-_/]){2,}/.test(t)) return false // a slug or a path
  return entropy(t) >= 4.3
}

/**
 * A view of the text the detectors can read: zero-width characters removed, full-width digits made ASCII. `map[i]` is the index in the original of normalised character i.
 * REVIEW: every character the guard strips from page text (policy/sanitize.ts HIDDEN_CHARS: direction marks and isolates, invisible operators, the Mongolian vowel separator, tag characters) is skipped here too: the
 * guard masks FIRST and strips after, so a mark inside an identifier hid it from the masker and the stripped text gave the whole value to the model.
 */
const HIDDEN_HERE = /[\u200e\u200f\u202a-\u202e\u2061-\u2064\u2066-\u2069\u180e\udb40]/
const hiddenAt = (text: string, i: number): number => {
  const c = text.charCodeAt(i)
  if ((c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x2064) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff || c === 0xad || c === 0x180e) return 1
  if (c === 0xdb40) { const d = text.charCodeAt(i + 1); if (d >= 0xdc00 && d <= 0xdc7f) return 2 } // U+E0000 to U+E007F
  return 0
}
export function normalise(text: string): { norm: string; map: Int32Array | null } {
  if (!/[​-‍⁠﻿­０-９  ]/.test(text) && !HIDDEN_HERE.test(text)) return { norm: text, map: null }
  const out: string[] = []
  const map = new Int32Array(text.length + 1)
  let k = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    const skip = hiddenAt(text, i)
    if (skip > 0) { i += skip - 1; continue }
    out.push(c >= 0xff10 && c <= 0xff19 ? String.fromCharCode(c - 0xff10 + 48) : c === 0x2007 || c === 0x202f ? ' ' : text[i]!)
    map[k++] = i
  }
  map[k] = text.length
  return { norm: out.join(''), map }
}

const CARD = /(?<![\d-])\d(?:[  \n\r\t-]?\d){12,18}(?![\d])/g
const IBAN_CAND = /\b[A-Za-z]{2}\d{2}(?:[  \n]?[A-Za-z0-9]){11,30}\b/g
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,5}/g
const PHONE = /(?<![\w.])(?:\+|00)\d[\d ().-]{7,17}\d(?![\w])|(?<![\w.+])\(?0\d{1,4}\)?[ .-]?\d{2,4}(?:[ .-]?\d{2,4}){1,3}(?![\w])/g

export interface DetectConfig { categories: Readonly<Record<MaskCategoryId, boolean>>; patterns: readonly ManagedPattern[] }

/** Finds sensitive spans in the ORIGINAL text, longest first, no overlaps. Cheap when the text has nothing: each finder is one linear pass. */
export function detect(text: string, cfg: DetectConfig): Span[] {
  if (text.length < 8) return []
  const { norm, map } = normalise(text)
  const found: Span[] = []
  const at = (i: number): number => (map ? map[i]! : i)
  const push = (s: number, e: number, category: Span['category'], name?: string): void => { found.push({ start: at(s), end: map ? (map[e - 1]! + 1) : e, category, ...(name ? { name } : {}) }) }

  for (const p of cfg.patterns) {
    try {
      const re = new RegExp(p.regex, `g${p.flags ?? ''}`)
      for (let m = re.exec(norm); m; m = re.exec(norm)) { if (m[0].length === 0) { re.lastIndex++; continue } push(m.index, m.index + m[0].length, 'custom', p.name) }
    } catch { /* a pattern that fails at run time is skipped, never fatal */ }
  }
  if (cfg.categories.keys) {
    for (const re of KEY_PATTERNS) { re.lastIndex = 0; for (let m = re.exec(norm); m; m = re.exec(norm)) push(m.index, m.index + m[0].length, 'keys') }
    TOKENISH.lastIndex = 0
    for (let m = TOKENISH.exec(norm); m; m = TOKENISH.exec(norm)) if (looksLikeSecretToken(m[0])) push(m.index, m.index + m[0].length, 'keys')
  }
  if (cfg.categories.cards && /\d[  \n\r\t-]?\d/.test(norm)) {
    CARD.lastIndex = 0
    for (let m = CARD.exec(norm); m; m = CARD.exec(norm)) {
      const digits = m[0].replace(/\D/g, '')
      if (digits.length >= 13 && digits.length <= 19 && luhn(digits) && !/^(\d)\1+$/.test(digits)) push(m.index, m.index + m[0].length, 'cards')
    }
  }
  if (cfg.categories.ibans) {
    IBAN_CAND.lastIndex = 0
    for (let m = IBAN_CAND.exec(norm); m; m = IBAN_CAND.exec(norm)) {
      const compact = m[0].replace(/[  \n]/g, '').toUpperCase()
      if (ibanValid(compact)) push(m.index, m.index + m[0].length, 'ibans')
      else {
        // a candidate that ran on into the next word: try the longest prefix that is an IBAN of its country's length
        const want = IBAN_LENGTHS[compact.slice(0, 2)]
        if (want && compact.length > want && ibanValid(compact.slice(0, want))) {
          let seen = 0, end = m.index
          for (let i = m.index; i < m.index + m[0].length && seen < want; i++) { if (!/[  \n]/.test(norm[i]!)) seen++; end = i + 1 }
          push(m.index, end, 'ibans')
        }
      }
    }
  }
  if (cfg.categories.national) {
    for (const k of NATIONAL_IDS) { k.re.lastIndex = 0; for (let m = k.re.exec(norm); m; m = k.re.exec(norm)) if (k.check(m[0])) push(m.index, m.index + m[0].length, 'national') }
  }
  if (cfg.categories.emails && norm.includes('@')) { EMAIL.lastIndex = 0; for (let m = EMAIL.exec(norm); m; m = EMAIL.exec(norm)) push(m.index, m.index + m[0].length, 'emails') }
  if (cfg.categories.phones) {
    PHONE.lastIndex = 0
    for (let m = PHONE.exec(norm); m; m = PHONE.exec(norm)) { const d = m[0].replace(/\D/g, ''); if (d.length >= 9 && d.length <= 15) push(m.index, m.index + m[0].length, 'phones') }
  }
  if (found.length < 2) return found
  // longest first; at an equal length the sensitive-by-checksum categories win; no overlaps
  const rank: Record<string, number> = { custom: 0, keys: 1, cards: 2, ibans: 3, national: 4, emails: 5, phones: 6 }
  found.sort((a, b) => b.end - b.start - (a.end - a.start) || rank[a.category]! - rank[b.category]! || a.start - b.start)
  const kept: Span[] = []
  for (const s of found) if (!kept.some((k) => s.start < k.end && k.start < s.end)) kept.push(s)
  return kept.sort((a, b) => a.start - b.start)
}
