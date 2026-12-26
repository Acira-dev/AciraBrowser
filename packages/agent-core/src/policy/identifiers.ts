// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit B9, B13, B17): where a value the agent types came from, and what it is.
//  - SENSITIVE IDENTIFIERS (government id, bank account number, IBAN): never typed on a page that is not HTTPS (a floor; reading stays allowed), and, anywhere, asked about
//    when the person did not give the value themselves.
//  - PAYEE shapes (crypto wallet, IBAN, UPI id, a phone number in a payee field): found on a page or invented by the model, not supplied by the person = a locked Ask whose
//    card says so. The comparison is with the person's OWN messages only (policy/provenance.ts), never with page or model text.
// Shapes are deterministic checks (checksums where the format has one), not model judgement. Pure functions.

import type { TargetFacts } from '../contracts'
import { type Identity, identityOf } from './tokens'

export type IdentifierKind = 'government_id' | 'bank_account' | 'wallet' | 'payee_phone'

const GOV_LABEL = new Set(['ssn', 'sin', 'nino', 'passport', 'passeport', 'pasaporte', 'reisepass', 'passaporto', 'cpf', 'dni', 'nie', 'curp', 'aadhaar', 'aadhar', 'pan', 'nif', 'tin', 'itin', 'ein', 'steuer', 'steuernummer', 'ahv', 'bsn', 'rrn', 'nric', 'insee', 'tckn'])
const GOV_PHRASES = [/social security/i, /national (?:id|identity|insurance)/i, /tax (?:id|number)/i, /identity (?:number|card)/i, /driver'?s? licen[cs]e (?:number|no)/i, /id (?:number|no)/i, /numero de securite sociale/i, /numero de seguridad social/i, /sozialversicherungsnummer/i, /身份证|身份證|マイナンバー|주민등록|паспорт|ватандаш/i]
const BANK_LABEL = new Set(['iban', 'swift', 'bic', 'routing', 'aba', 'cvu', 'clabe', 'upi', 'bsb', 'ifsc', 'rib', 'bankleitzahl', 'blz'])
const BANK_PHRASES = [/account (?:number|no)\b/i, /sort code/i, /bank account/i, /numero de compte/i, /numero de cuenta/i, /kontonummer/i, /conta banc/i, /numero di conto/i, /银行账号|銀行帳號|口座番号|계좌번호/]
export const PAYEE_LABEL = new Set(['payee', 'beneficiary', 'beneficiaire', 'beneficiario', 'begunstigter', 'empfanger', 'empfaenger', 'destinataire', 'destinatario', 'wallet', 'recipient', 'recipients', 'receiver'])
export const PAYEE_PHRASES = [/send to\b/i, /transfer to\b/i, /pay to\b/i, /pay(?:ment)? (?:to|recipient)\b/i, /wallet address/i, /收款人|受取人|受度|받는 사람|получатель/]

const SSN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/
const NINO = /\b[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{2,4}){3,8}\b/
const WALLET = /\b(?:0x[a-fA-F0-9]{40}|bc1[a-z0-9]{25,60}|[13][a-km-zA-HJ-NP-Z1-9]{25,34}|T[a-km-zA-HJ-NP-Z1-9]{33}|r[1-9A-HJ-NP-Za-km-z]{24,34}|[LM][a-km-zA-HJ-NP-Z1-9]{26,33}|(?:4|8)[0-9AB][1-9A-HJ-NP-Za-km-z]{93}|(?:cosmos|osmo|terra|bnb|sol)1[a-z0-9]{38})\b/
const UPI = /\b[\w.-]{2,}@(?:upi|ybl|ibl|axl|okaxis|oksbi|okicici|okhdfcbank|paytm|apl|sbi|icici|hdfcbank|axisbank)\b/i
const PHONE = /(?<![\w.])\+?\d[\d\s().-]{6,17}\d(?![\w.])/

function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase()
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false
  const moved = s.slice(4) + s.slice(0, 4)
  let rem = 0
  for (const ch of moved) {
    const v = ch >= 'A' ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48
    rem = (v > 9 ? rem * 100 + v : rem * 10 + v) % 97
  }
  return rem === 1
}

const squash = (s: string): string => s.replace(/[\s\-.()_/]/g, '').toLowerCase()

/** True when the person's own messages contain this value (spaces, dashes and case ignored). */
export function valueFromPerson(value: string, userMessages: readonly string[]): boolean {
  const v = squash(value)
  if (v.length < 4) return false
  return userMessages.some((m) => squash(m).includes(v))
}

function labelText(t: TargetFacts | undefined): string {
  if (!t) return ''
  return [t.name, t.attrs?.ariaLabel, t.attrs?.nameAttr, t.attrs?.id, t.attrs?.testId].filter((s): s is string => typeof s === 'string' && s.length > 0).map((s) => s.replace(/[_\-.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')).join(' ').slice(0, 300)
}

function hasWord(id: Identity, words: ReadonlySet<string>, phrases: readonly RegExp[], raw: string): boolean {
  return id.tokens.some((t) => words.has(t)) || phrases.some((re) => re.test(raw))
}

/** The control's label says it takes a payee, a beneficiary, a wallet. */
export function isPayeeField(t: TargetFacts | undefined): boolean {
  const raw = labelText(t)
  return raw !== '' && hasWord(identityOf(raw), PAYEE_LABEL, PAYEE_PHRASES, raw)
}

/**
 * What kind of sensitive identifier or payee detail this typed value is, or undefined. Label words sharpen weak shapes (a 9-digit number is a routing number in a "routing" field,
 * a passport number in a "passport" field, and nothing elsewhere).
 */
export function identifierKindOf(text: string | undefined, t: TargetFacts | undefined): IdentifierKind | undefined {
  const v = (text ?? '').trim()
  if (v.length < 6 || v.length > 120) return undefined
  const raw = labelText(t)
  const id = identityOf(raw)
  if (SSN.test(v) || NINO.test(v)) return 'government_id'
  const iban = IBAN.exec(v)
  if (iban && ibanValid(iban[0])) return 'bank_account'
  if (WALLET.test(v) || UPI.test(v)) return 'wallet'
  const gov = hasWord(id, GOV_LABEL, GOV_PHRASES, raw)
  const bank = hasWord(id, BANK_LABEL, BANK_PHRASES, raw)
  const compact = v.replace(/[\s-]/g, '')
  if (gov && /^[A-Za-z0-9]{6,20}$/.test(compact) && /\d/.test(compact)) return 'government_id'
  if (bank && /^\d{6,17}$/.test(compact)) return 'bank_account'
  if (isPayeeField(t) && PHONE.test(v) && v.replace(/\D/g, '').length >= 7) return 'payee_phone'
  return undefined
}

/** Does the page address read "http:" on the public internet (a typed secret there crosses the network in the clear)? Loopback and private-network pages are exempt. */
export function isCleartextPublicPage(url: string | undefined, hostIsPrivate: (host: string) => boolean): boolean {
  if (!url) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  return u.protocol === 'http:' && isPublicInternetHost(u.hostname, hostIsPrivate)
}

/** A host name that can exist on the public internet: not a reserved name (.test, .example, .invalid: the local fixtures and dev servers run on them, AGENTS.md: dev hosts), not loopback / private network. */
export function isPublicInternetHost(hostname: string, hostIsPrivate: (host: string) => boolean): boolean {
  if (/\.(?:test|example|invalid)$/i.test(hostname)) return false
  return !hostIsPrivate(hostname)
}

/**
 * R101 P3 (H5) wiring: the REAL state of the page, not its address text. `pageNotHttps` is the engine's own verdict on the committed document (Blink `InsecureScheme`, cdp/page-security.ts); it can be true
 * while the address the policy holds says https (a redirect, a stale address). Same exemptions as the address check (loopback, private network, reserved names: Blink calls a private LAN address
 * insecure, the policy does not). With no readable address the fact stands alone: a page reported as not https and not known to be local is cleartext (fail closed).
 */
export function isNotHttpsPublicPage(url: string | undefined, pageNotHttps: boolean | undefined, hostIsPrivate: (host: string) => boolean): boolean {
  if (pageNotHttps !== true) return false
  if (!url) return true
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return true
  }
  return isPublicInternetHost(u.hostname, hostIsPrivate)
}
