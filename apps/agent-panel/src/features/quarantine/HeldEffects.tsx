// SPDX-License-Identifier: AGPL-3.0-only
// WP-D: the "held effects" list of an approval raised by a quarantine TRIAL. The click was already tried with every request it caused held,
// so the card can say exactly what is waiting: "2 held requests -> api.example.com, POST, sends a message (sendMessage), 1.2 KB, rule B7".
// Source of truth is the typed `approval.trial.heldEffects` (agent-core, closed vocabularies: method, effect class, dictionary-only label, size;
// the host is sanitised to a hostname alphabet); `values.held_*` (agent-core's heldEffectsValues) is the fallback for a sender that only fills
// the values bag. Nothing here is page text or a request body, and React renders every value as a text node.
import type { ApprovalRequest, TrialHeldEffect } from '@contracts'
import { stripInvisible } from '../../ui/safeText'
import { currentLocale, useTr, listFacts } from '../../ui/tr'
import { qn } from './model'
import './quarantine.css'

const MAX_LINES = 6
const MAX_LINE = 220

// i18n-ignore (the Technical list below is the core's own closed vocabulary, for the person who wants the method, the effect class and the rule id)
const EFFECT_WORD: Record<string, string> = { none: 'no effect', read: 'read', write: 'write', send: 'sends a message', payment: 'moves money', auth: 'sign-in / session', delete: 'deletes', account: 'changes account settings', unknown: 'purpose unknown' } // i18n-ignore
const sizeWord = (bytes: number): string => (bytes <= 0 ? 'no body' : bytes < 1024 ? `${Math.round(bytes)} B` : `${(bytes / 1024).toFixed(1)} KB`) // i18n-ignore
/** QUA-3: what a held request is, in words ("a message"), never a method or an effect class. */
const WHAT_KEYS: ReadonlySet<string> = new Set(['read', 'payment', 'auth', 'delete', 'account'])
const whatOf = (effectClass: string | undefined, bytes: number): string => {
  const c = effectClass ?? 'unknown'
  if (c === 'send' || c === 'write') return qn(`h.what.${c}${bytes < 1024 ? 'Small' : 'Large'}`)
  return qn(`h.what.${WHAT_KEYS.has(c) ? c : 'none'}`)
}
const sizeText = (bytes: number): string => (bytes < 1024 ? qn('h.size.bytes', { n: Math.round(bytes) }) : qn('h.size.kb', { n: (bytes / 1024).toFixed(1) }))
/** One line of the words list. A sentence that starts with the kind of request starts with a capital; one that starts with the host does not. */
function effectLine(n: number, what: string, size: string, host: string): string {
  const id = n > 1 ? (size ? 'h.effNSize' : 'h.effN') : size ? 'h.effSize' : 'h.eff'
  const text = qn(id, { n, what, size, host })
  return qn(id, { n, what: '\u0001', size: 'x', host: 'h' }).startsWith('\u0001') ? text.charAt(0).toLocaleUpperCase(currentLocale()) + text.slice(1) : text
}
const safeWord = (s: string | undefined, max: number): string => (s ?? '').replace(/[^A-Za-z0-9._:\-[\]]/g, '').slice(0, max)

/** "2 held requests -> host, POST, sends a message (label), 1.2 KB, rule B7": identical effects grouped, typed values only. */
export function renderEffects(effects: readonly TrialHeldEffect[], ruleIds: readonly string[]): string[] {
  const rule = ruleIds.find(r => /^[A-Z]\d/.test(r)) ?? ruleIds[0] ?? ''
  const groups = new Map<string, { n: number; bytes: number; e: TrialHeldEffect }>()
  for (const e of effects) {
    const key = `${e.host}|${e.method}|${e.effectClass ?? ''}|${e.label ?? ''}|${e.resourceType}`
    const g = groups.get(key)
    if (g) { g.n++; g.bytes += e.bytes } else groups.set(key, { n: 1, bytes: e.bytes, e })
  }
  return [...groups.values()].slice(0, MAX_LINES).map(({ n, bytes, e }) => {
    const word = EFFECT_WORD[e.effectClass ?? 'unknown'] ?? EFFECT_WORD.unknown
    const label = safeWord(e.label, 40)
    const what = label && e.effectClass !== 'read' ? `${word} (${label})` : word
    return `${n} held request${n === 1 ? '' : 's'} → ${safeWord(e.host.toLowerCase(), 60) || 'unknown host'}, ${safeWord(e.method.toUpperCase(), 10) || 'GET'}, ${what}, ${sizeWord(bytes)}${rule ? `, rule ${safeWord(rule, 6)}` : ''}` // i18n-ignore
  })
}

/** The lines agent-core prepared: typed effects first, else the `values` bag (`held_count`, `held_0` ... `held_5`); empty for an approval that came from no trial. */
export function heldLines(approval: Pick<ApprovalRequest, 'values' | 'trial' | 'ruleIds'> | ApprovalRequest['values'] | undefined): { count: number; lines: string[] } {
  if (!approval) return { count: 0, lines: [] }
  const full = approval as Partial<ApprovalRequest>
  const effects = full.trial?.heldEffects
  if (effects && effects.length > 0) return { count: effects.length, lines: renderEffects(effects, full.ruleIds ?? []) }
  const values = (('values' in full && full.values ? full.values : approval) as ApprovalRequest['values'])
  const lines: string[] = []
  for (let i = 0; i < MAX_LINES; i++) {
    const v = values[`held_${i}`]
    if (typeof v === 'string' && v.trim()) lines.push(stripInvisible(v).replace(/\s+/g, ' ').trim().slice(0, MAX_LINE))
  }
  const n = Number(values.held_count)
  return { count: Number.isFinite(n) && n > 0 ? Math.floor(n) : lines.length, lines }
}

/** "A small message (11 bytes) to api-fx.test": identical effects grouped, typed values only, no method / rule id (those are under Technical). */
export function describeEffects(effects: readonly TrialHeldEffect[]): string[] {
  const groups = new Map<string, { n: number; bytes: number; e: TrialHeldEffect }>()
  for (const e of effects) {
    const key = `${e.host}|${e.effectClass ?? ''}`
    const g = groups.get(key)
    if (g) { g.n++; g.bytes += e.bytes } else groups.set(key, { n: 1, bytes: e.bytes, e })
  }
  return [...groups.values()].slice(0, MAX_LINES).map(({ n, bytes, e }) => {
    return effectLine(n, whatOf(e.effectClass, bytes), bytes > 0 ? sizeText(bytes) : '', safeWord(e.host.toLowerCase().replace(/:\d+$/, ''), 60) || qn('h.unknownHost'))
  })
}

export function HeldEffects({ approval, pageHost }: { approval: ApprovalRequest; pageHost?: string }) {
  useTr()
  const { count, lines } = heldLines(approval)
  if (lines.length === 0) return null
  const effects = approval.trial?.heldEffects ?? []
  const hosts = [...new Set(effects.map(e => safeWord(e.host.toLowerCase().replace(/:\d+$/, ''), 60)).filter(Boolean))].slice(0, 2)
  // QUA-2: the page is where the button is; the held request leaving for ANOTHER site is the one fact that matters
  const pageValue = typeof approval.values.site === 'string' ? approval.values.site : typeof approval.values.page === 'string' ? approval.values.page : ''
  const page = pageHost?.toLowerCase() || pageValue.replace(/^https?:\/\//i, '').replace(/[:/].*$/, '').toLowerCase()
  const another = hosts.length > 0 && !!page && hosts.some(h => h !== page)
  const words = effects.length > 0 ? describeEffects(effects) : []
  return (
    <section className="ac-well ap-q__held" aria-label={qn('h.aria')} data-testid="q-held-effects">
      {/* QUA-2/3: one prominent row in words; host, method, size and rule ids are behind Details > Technical */}
      <p className="ap-q__held-title">
        <strong>{qn('h.held')}</strong> {hosts.length ? qn(another ? 'h.hostsAnother' : 'h.hosts', { count, hosts: listFacts(hosts) }) : qn('h.plain', { count })}
      </p>
      <details className="ap-q__held-more">
        <summary>{qn('details')}</summary>
        {words.length > 0 && <ul className="ap-q__held-words">{words.map((l, i) => <li key={i}>{l}</li>)}</ul>}
        <details className="ap-q__held-tech">
          <summary>{qn('c.tech')}</summary>
          <ul className="ap-q__held-list">
            {lines.map((l, i) => <li key={i}>{l}</li>)}
          </ul>
        </details>
      </details>
    </section>
  )
}
