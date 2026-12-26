// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-2 (round 2): what notes, skills and scheduled tasks may not hold. They are shown to the AI (memory in every task of the profile, a skill's or schedule's text as the person's own words),
// so a secret in them is a secret handed to the model. Two defences besides the known-shape redaction that always existed:
//   1. FINGERPRINTS of secrets that were used (a vault fill, a typed credential, an API key): HMAC-SHA256 with a random key that is sealed by the OS (SecretBox); the value itself is never stored.
//      An exact-match scrub replaces such a value wherever it is written into these texts. Without an OS-sealed box nothing is written to disk (the fingerprints live for the session only).
//   2. A REFUSAL at save time for what looks like a secret (API key / token / card number / a long random string), with a plain sentence that says why.

import { createHmac, randomBytes } from 'node:crypto'
import type { SecretBox, Store } from '../contracts'
import { redactPatterns } from '../policy/redaction'

const ROW = 'secret.prints'
const MAX_PRINTS = 500
const MIN_LEN = 4
const MAX_LEN = 256
const TOKEN = /[^\s,;:()"'<>[\]{}=|]+/g

interface PrintsRow {
  id: string
  /** The HMAC key, sealed by the OS (SecretBox). */
  keyCipher: string
  prints: string[]
}

export class SecretPrints {
  private key: Buffer | undefined
  private order: string[] = []
  private set = new Set<string>()
  private lengths = new Set<number>()
  private loaded = false

  constructor(private readonly store: Store, private readonly box?: SecretBox) {}

  private sealed(): boolean {
    try {
      return this.box?.available() === true
    } catch {
      return false
    }
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      const row = this.sealed() ? this.store.repo<PrintsRow>('settings').get(ROW) : undefined
      if (row?.keyCipher && this.box) {
        this.key = Buffer.from(this.box.decrypt(row.keyCipher), 'base64')
        for (const p of row.prints ?? []) this.remember(p)
      }
    } catch {
      this.key = undefined
      this.order = []
      this.set.clear()
      this.lengths.clear()
    }
    this.key ??= randomBytes(32)
  }

  private mac(value: string): string {
    return createHmac('sha256', this.key!).update(`v1:${value}`).digest('hex').slice(0, 32)
  }

  private remember(print: string): void {
    if (this.set.has(print)) return
    this.set.add(print)
    this.order.push(print)
    while (this.order.length > MAX_PRINTS) this.set.delete(this.order.shift()!)
  }

  private persist(): void {
    if (!this.sealed() || !this.box || !this.key) return
    try {
      this.store.repo<PrintsRow>('settings').put({ id: ROW, keyCipher: this.box.encrypt(this.key.toString('base64')), prints: [...this.order] })
    } catch {
      /* the fingerprints hold for this session */
    }
  }

  /** A secret that was used (typed into a field, filled from the vault, an API key): remembered by fingerprint only. */
  add(value: string): void {
    if (typeof value !== 'string') return
    const v = value.trim()
    if (v.length < MIN_LEN || v.length > MAX_LEN) return
    this.load()
    const before = this.set.size
    this.remember(this.mac(v))
    this.lengths.add(v.length)
    if (this.set.size !== before) this.persist()
  }

  /** Replaces every token that is exactly a remembered secret with [REDACTED:secret]. */
  scrub(text: string): string {
    if (!text) return text
    this.load()
    if (this.set.size === 0) return text
    // lengths are learned from what is added in this session; a restored fingerprint has no length, so every token length 4..256 is tried then
    const tryAny = this.lengths.size === 0
    return text.replace(TOKEN, (token) => {
      for (const t of [token, token.replace(/[.!?]+$/, '')]) {
        if (t.length < MIN_LEN || t.length > MAX_LEN) continue
        if (!tryAny && !this.lengths.has(t.length)) continue
        if (this.set.has(this.mac(t))) return token.replace(t, '[REDACTED:secret]')
      }
      return token
    })
  }
}

const REFUSAL =
  'This looks like a password, key or card number. Notes, skills and scheduled tasks are shown to your AI, so Acira does not keep secrets in them. Keep logins and cards in Passwords: Acira fills them without the AI ever seeing them.'

const entropy = (s: string): number => {
  const counts = new Map<string, number>()
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length)
  return h
}

/** The sentence to show instead of saving, or undefined when the text holds nothing that looks like a secret. */
export function secretRefusal(text: string): string | undefined {
  if (!text) return undefined
  if (redactPatterns(text).hits.some((h) => h === 'key' || h === 'card' || h === 'jwt' || h === 'pem' || h === 'recovery' || h === 'iban' || h === 'link')) return REFUSAL
  for (const raw of text.split(/\s+/)) {
    const t = raw.replace(/^[("'`[]+|[.,;:!?)"'`\]]+$/g, '')
    if (t.length < 20 || /[/@]/.test(t) || /^[a-z][a-z0-9+.-]*:/i.test(t)) continue // a page address, an e-mail, a path
    const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(t)).length
    if (classes >= 3 && entropy(t) >= 3.6) return REFUSAL
  }
  return undefined
}
