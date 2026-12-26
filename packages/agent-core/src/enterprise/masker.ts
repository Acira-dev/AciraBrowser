// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 4: sensitive values are replaced by stable placeholders BEFORE a cloud model sees them, and put back by the trusted layer on the way out.
//
//   page / person text  --mask-->  "[card 1]", "[iban 2]" ...  --> cloud model --> "type [iban 2] into the IBAN field" --unmask--> the real value reaches the tool
//
// One mapping per process (value -> placeholder, kept 12 hours, at most 2000 values): the same value is always the same placeholder, so a follow-up turn and a helper agree. The mapping holds the REAL
// values and lives only in memory of the main process: it is never sent to a model, written to a log, stored, or put in an audit record. Every value remembers the sites it was read from. Where the value
// may go is decided by the rule lattice (policy/managed-floor.ts `maskFlowFor`): the same site is fine, the person's own words are fine, any other site is a locked Ask, so a placeholder pasted into a
// different site's field asks the person first. In the chat the person sees their own data: output text is shown with the real values (the model's NEXT prompt is masked again).

import { hostOfSite, type ManagedPattern, type MaskCategoryId } from './managed-policy'
import { detect, type DetectConfig } from './detectors'

export interface MaskConfig { categories: Readonly<Record<MaskCategoryId, boolean>>; patterns: readonly ManagedPattern[] }

export interface MaskEntry {
  placeholder: string
  category: string
  /** The real value, as first seen. */
  value: string
  /** The value with separators removed and upper-cased (what a model may type back in another shape). */
  canon: string
  hosts: Set<string>
  /** The person wrote it themselves (their own message or a field they filled): it may go where they say. */
  user: boolean
  at: number
}

const WORD: Record<string, string> = { cards: 'card', ibans: 'iban', national: 'id', keys: 'key', emails: 'email', phones: 'phone' }
const PLACEHOLDER = /\[([a-z0-9][a-z0-9 _-]{0,22}) (\d{1,6})\]/g // REVIEW: every label `labelOf` makes (a custom name may start with a digit: "2fa code") and every number the counter reaches; one it could not read back was typed as it is
const OWN_LABELS: ReadonlySet<string> = new Set(['card', 'iban', 'id', 'key', 'email', 'phone'])
const MAX_ENTRIES = 2000
const TTL_MS = 12 * 3600_000
const canonOf = (category: string, v: string): string => (category === 'cards' || category === 'ibans' || category === 'national' || category === 'phones' ? v.replace(/[\s -]/g, '').toUpperCase() : v)
const labelOf = (category: string, name?: string): string => (category === 'custom' ? (name ?? 'value').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 20) || 'value' : (WORD[category] ?? 'value'))
const ENVELOPE = /\[UNTRUSTED origin=([^\s\]]+) tag=[0-9a-f]+\]\n([\s\S]*?)\n\[\/UNTRUSTED tag=[0-9a-f]+\]/g

export interface Masker {
  /** Masks one string. `origin`: the site the text was read from (a page); none: the person's own words or Acira's. */
  mask(text: string, ctx?: { origin?: string; user?: boolean }): { text: string; masked: number }
  /** Masks a string that may hold untrusted envelopes ([UNTRUSTED origin=...]): each block is attributed to its site. */
  maskWithEnvelopes(text: string, user?: boolean): { text: string; masked: number }
  /** Placeholders back to the real values (for a tool call, and for the chat the person reads). */
  unmask(text: string): { text: string; replaced: number }
  /** The real values of the mapping that appear in these texts (any shape of a card or IBAN, or its placeholder), for the flow check. */
  find(texts: readonly string[]): MaskEntry[]
  /**
   * ENT3: the text as the guard's scrub step sees it (page text, a log line, an audit row): cards, IBANs and keys become the run's stable placeholders (`[iban 1]`) in place of the plain
   * `[REDACTED:..]`, so the model can say which value it means and the trusted layer can put it back at the moment of typing. No site is known yet: `attribute` adds it. Never marks a value as the person's own.
   */
  maskRedacted(text: string): string
  /** ENT3: the placeholders in this page text were read from `origin` (the site a value may go back to). REVIEW: `raw` = the page text before masking: a placeholder the page wrote itself is never attributed. */
  attribute(text: string, origin: string, raw?: string): void
  /** ENT3: placeholders that look like ours (a known kind and a number) but name nothing in the mapping. */
  unknownIn(text: string): string[]
  /** ENT3: the text with every placeholder put back; `values` are the real values put in (to register them as secrets so nothing mirrors them back). */
  reveal(text: string): { text: string; values: string[] }
  active(): boolean
  counts(): Readonly<Record<string, number>>
  size(): number
  clear(): void
}

export function createMasker(opts: { config: () => MaskConfig | undefined; now?: () => number }): Masker {
  const now = opts.now ?? Date.now
  const byKey = new Map<string, MaskEntry>()
  const byPlaceholder = new Map<string, MaskEntry>()
  const next = new Map<string, number>()
  const counts: Record<string, number> = {}
  const cfgOf = (): DetectConfig | undefined => {
    const c = opts.config()
    if (!c) return undefined
    return c.patterns.length > 0 || Object.values(c.categories).some(Boolean) ? { categories: c.categories, patterns: c.patterns } : undefined
  }
  const evict = (): void => {
    const t = now()
    if (byKey.size < MAX_ENTRIES) { const first = byKey.values().next().value as MaskEntry | undefined; if (!first || t - first.at < TTL_MS) return }
    for (const [k, e] of byKey) {
      if (byKey.size < MAX_ENTRIES * 0.9 && t - e.at < TTL_MS) break
      byKey.delete(k)
      byPlaceholder.delete(e.placeholder)
    }
  }
  function entryFor(category: string, name: string | undefined, value: string, host: string, user: boolean): MaskEntry {
    const canon = canonOf(category, value)
    const key = `${category === 'custom' ? name : category}\0${canon}`
    let e = byKey.get(key)
    if (!e) {
      evict()
      const label = labelOf(category, name)
      const n = (next.get(label) ?? 0) + 1
      next.set(label, n)
      e = { placeholder: `[${label} ${n}]`, category, value, canon, hosts: new Set(), user: false, at: now() }
      byKey.set(key, e)
      byPlaceholder.set(e.placeholder, e)
    }
    if (host) e.hosts.add(host)
    if (user) e.user = true
    e.at = now()
    counts[category] = (counts[category] ?? 0) + 1
    return e
  }
  const self: Masker = {
    mask(text, ctx = {}) {
      const cfg = cfgOf()
      if (!cfg || text.length < 8) return { text, masked: 0 }
      const spans = detect(text, cfg)
      if (spans.length === 0) return { text, masked: 0 }
      const host = hostOfSite(ctx.origin)
      let out = ''
      let at = 0
      for (const s of spans) {
        out += text.slice(at, s.start) + entryFor(s.category, s.name, text.slice(s.start, s.end), host, ctx.user ?? !ctx.origin).placeholder
        at = s.end
      }
      return { text: out + text.slice(at), masked: spans.length }
    },
    maskWithEnvelopes(text, user) {
      if (!text.includes('[UNTRUSTED origin=')) return self.mask(text, { user: user ?? true })
      let masked = 0
      let out = ''
      let at = 0
      ENVELOPE.lastIndex = 0
      for (let m = ENVELOPE.exec(text); m; m = ENVELOPE.exec(text)) {
        const before = self.mask(text.slice(at, m.index), { user: user ?? true })
        const inner = self.mask(m[2]!, { origin: m[1]!, user: false })
        masked += before.masked + inner.masked
        out += before.text + text.slice(m.index, m.index + m[0].indexOf(m[2]!)) + inner.text + text.slice(m.index + m[0].indexOf(m[2]!) + m[2]!.length, m.index + m[0].length)
        at = m.index + m[0].length
      }
      const rest = self.mask(text.slice(at), { user: user ?? true })
      return { text: out + rest.text, masked: masked + rest.masked }
    },
    maskRedacted(text) {
      const c = opts.config()
      if (!c || text.length < 8) return text
      const categories = { cards: c.categories.cards, ibans: c.categories.ibans, keys: c.categories.keys } as unknown as Record<MaskCategoryId, boolean>
      for (const k of Object.keys(c.categories)) if (!(k in categories)) categories[k as MaskCategoryId] = false
      if (!categories.cards && !categories.ibans && !categories.keys) return text
      const spans = detect(text, { categories, patterns: [] })
      if (spans.length === 0) return text
      let out = ''
      let at = 0
      for (const s of spans) {
        out += text.slice(at, s.start) + entryFor(s.category, s.name, text.slice(s.start, s.end), '', false).placeholder
        at = s.end
      }
      return out + text.slice(at)
    },
    attribute(text, origin, raw) {
      const host = hostOfSite(origin)
      if (!host || !text.includes('[')) return
      // REVIEW: a page that prints `[card 1]` itself would make the person's card "read on" that page, and the question before it goes there (`mask.flow`) would not be asked. Only the values this page really showed are its own.
      const written = new Set<string>()
      if (raw && raw.includes('[')) { PLACEHOLDER.lastIndex = 0; for (let m = PLACEHOLDER.exec(raw); m; m = PLACEHOLDER.exec(raw)) written.add(m[0]) }
      PLACEHOLDER.lastIndex = 0
      for (let m = PLACEHOLDER.exec(text); m; m = PLACEHOLDER.exec(text)) if (!written.has(m[0])) byPlaceholder.get(m[0])?.hosts.add(host)
    },
    unknownIn(text) {
      if (!text.includes('[')) return []
      const out: string[] = []
      PLACEHOLDER.lastIndex = 0
      for (let m = PLACEHOLDER.exec(text); m; m = PLACEHOLDER.exec(text)) if (!byPlaceholder.has(m[0]) && (OWN_LABELS.has(m[1]!) || next.has(m[1]!))) out.push(m[0])
      return out
    },
    reveal(text) {
      const values: string[] = []
      if (!text.includes('[')) return { text, values }
      PLACEHOLDER.lastIndex = 0
      const out = text.replace(PLACEHOLDER, (all) => { const e = byPlaceholder.get(all); if (!e) return all; if (!values.includes(e.value)) values.push(e.value); return e.value })
      return { text: out, values }
    },
    unmask(text) {
      if (!text.includes('[')) return { text, replaced: 0 }
      let replaced = 0
      PLACEHOLDER.lastIndex = 0
      const out = text.replace(PLACEHOLDER, (all) => { const e = byPlaceholder.get(all); if (!e) return all; replaced++; return e.value })
      return { text: out, replaced }
    },
    find(texts) {
      if (byKey.size === 0) return []
      const hit: MaskEntry[] = []
      const compact = texts.map((t) => t.replace(/[\s -]/g, '').toUpperCase())
      // a placeholder in the text stands for its value (the model names a value it never saw)
      for (const t of texts) {
        if (!t.includes('[')) continue
        PLACEHOLDER.lastIndex = 0
        for (let m = PLACEHOLDER.exec(t); m; m = PLACEHOLDER.exec(t)) { const e = byPlaceholder.get(m[0]); if (e && !hit.includes(e)) hit.push(e) }
      }
      for (const e of byKey.values()) {
        if (hit.includes(e)) continue
        const loose = e.category === 'cards' || e.category === 'ibans' || e.category === 'national' || e.category === 'phones'
        if (texts.some((t, i) => t.includes(e.value) || (loose && e.canon.length >= 8 && compact[i]!.includes(e.canon)))) hit.push(e)
      }
      return hit
    },
    active: () => !!cfgOf(),
    counts: () => ({ ...counts }),
    size: () => byKey.size,
    clear() { byKey.clear(); byPlaceholder.clear(); next.clear(); for (const k of Object.keys(counts)) delete counts[k] },
  }
  return self
}

// The process-wide masker the model wrapper and the guard ask. Set by the composition (compose.ts) and cleared when the core is disposed.
let current: Masker | undefined
export const setActiveMasker = (m: Masker | undefined): void => { current = m }
export const activeMasker = (): Masker | undefined => current

/** For the question of a held flow (rule `mask.flow`): the kind of value (the masking category), the site it was read from and the site it is going to. Words only, never the value. undefined: the source is not known. */
export function flowDetail(texts: readonly string[], to: string | undefined): { category: string; from: string; to: string } | undefined {
  const m = current
  if (!m || texts.length === 0) return undefined
  const host = (o: string): string => { try { return new URL(o).hostname.replace(/^www\./, '') } catch { return o.replace(/^www\./, '') } }
  const dest = to ? host(to) : ''
  const hits = m.find(texts)
  const e = hits.find((x) => x.hosts.size > 0 && ![...x.hosts].some((h) => h === dest || dest.endsWith(`.${h}`) || h.endsWith(`.${dest}`))) ?? hits.find((x) => x.hosts.size > 0)
  const from = e ? [...e.hosts][0] : undefined
  if (!e || !from || !dest) return undefined
  return { category: e.category, from, to: dest }
}
