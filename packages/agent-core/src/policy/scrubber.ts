// SPDX-License-Identifier: AGPL-3.0-only
// Registered-secret scrubber: exact-match removal of API keys and any value filled from the vault, on every string headed
// to the model, the UI, a log or an error, plus pattern redaction (cards, keys, JWTs, PEM, OTP-like).
// Adapted from vendor/legacy/acira_cdp_proxy/redaction.py SecretRedactionRegistry (Acira). Secrets expire after an hour
// and the registry is capped; the secret itself is never returned, logged or thrown.

import { FilledValues, type FilledKind } from './filled-values'
import { redactPatterns } from './redaction'

const TTL_MS = 60 * 60_000
const MAX_SECRETS = 256
const MIN_LEN = 4

interface Entry {
  variants: string[]
  expires: number
  runId: string
}

function variantsOf(value: string): string[] {
  const set = new Set<string>()
  const add = (s: string) => {
    if (s.length >= MIN_LEN) set.add(s)
  }
  const v = value
  add(v)
  add(v.trim())
  add(encodeURIComponent(v))
  add(JSON.stringify(v).slice(1, -1))
  add(v.replace(/\s+/g, ' ').trim())
  const digits = v.replace(/[\s-]/g, '')
  if (/^\d{12,19}$/.test(digits)) {
    add(digits)
    add(digits.replace(/(\d{4})(?=\d)/g, '$1 '))
    add(digits.replace(/(\d{4})(?=\d)/g, '$1-'))
  }
  return [...set].sort((a, b) => b.length - a.length)
}

export class SecretScrubber {
  private readonly entries = new Map<string, Entry>()
  private seq = 0
  /** VAULT2: what the vault typed into a tab, kept for as long as the tab lives (not for one run, not for an hour). */
  private readonly filled = new FilledValues()

  /** `mid` (ENT3): runs after the registered secrets are gone and before the pattern redaction: a card, an IBAN or a key becomes the run's placeholder (`[iban 1]`) in place of `[REDACTED:..]`. */
  constructor(private readonly now: () => number = () => Date.now(), private readonly mid?: (text: string) => string) {}

  register(runId: string, value: string, opts?: { tabId?: string; kind?: FilledKind }): void {
    if (opts?.tabId) this.filled.register(opts.tabId, value, opts.kind ?? 'secret')
    if (typeof value !== 'string' || value.length < MIN_LEN) return
    this.prune()
    const variants = variantsOf(value)
    if (variants.length === 0) return
    // same secret again: refresh instead of growing
    for (const [id, e] of this.entries) if (e.variants[0] === variants[0]) this.entries.delete(id)
    this.entries.set(`s${++this.seq}`, { variants, expires: this.now() + TTL_MS, runId })
    while (this.entries.size > MAX_SECRETS) {
      const first = this.entries.keys().next().value
      if (first === undefined) break
      this.entries.delete(first)
    }
  }

  /** How many DISTINCT registered secrets still appear in `text` (exact variants). After scrub() this is 0 unless a path forgot to scrub. */
  count(text: string): number {
    if (!text) return 0
    this.prune()
    let n = this.filled.count(text)
    for (const e of this.entries.values()) if (e.variants.some((v) => text.includes(v))) n += 1
    return n
  }

  /** True when text contains a registered secret (exact match). */
  contains(text: string): boolean {
    this.prune()
    if (this.filled.contains(text)) return true
    for (const e of this.entries.values()) for (const v of e.variants) if (text.includes(v)) return true
    return false
  }

  scrub(text: string): string {
    if (!text) return text
    this.prune()
    let out = text
    const all = [...this.entries.values()].flatMap((e) => e.variants).sort((a, b) => b.length - a.length)
    for (const v of all) if (out.includes(v)) out = out.split(v).join('[REDACTED:secret]')
    out = this.filled.scrub(out)
    if (this.mid) { try { out = this.mid(out) } catch { /* a failing hook falls back to the plain redaction */ } }
    return redactPatterns(out).text
  }

  /** Only the values the vault typed (no key / card / code pattern redaction): for event text, where ids and counts must stay as they are. */
  scrubFilled(text: string): string {
    return this.filled.scrub(text)
  }

  /** True while the vault has typed something into a tab that is still remembered. */
  hasFilled(): boolean {
    return this.filled.size > 0
  }

  /** The tab was closed: the values the vault typed into it are no longer remembered. */
  forgetTab(tabId: string): void {
    this.filled.forgetTab(tabId)
  }

  forgetRun(runId: string): void {
    for (const [id, e] of this.entries) if (e.runId === runId) this.entries.delete(id)
  }

  private prune(): void {
    const t = this.now()
    for (const [id, e] of this.entries) if (e.expires < t) this.entries.delete(id)
  }
}
