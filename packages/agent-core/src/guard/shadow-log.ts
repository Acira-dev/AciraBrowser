// SPDX-License-Identifier: AGPL-3.0-only
// WIRE1: the shadow log. In shadow mode the local answer rules and the server's answer is only compared; every difference is counted and written to `guard-shadow.jsonl` in the profile's agent
// folder as TYPED FIELDS ONLY: the call, the point, both verdicts and both reason classes. No site, no label, no key, no text: a line cannot say where the person was or what they did.
// A server that could not answer (typed reason) or that said "not moved yet" is counted and written the same way (so a week of shadow shows how often the server was reachable).
import { appendFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AskPoint } from '../policy/ask-model'
import type { AskOutcome, LearnOutcome } from './decision-client'

export const SHADOW_FILE = 'guard-shadow.jsonl'
const MAX_BYTES = 5 * 1024 * 1024

export interface ShadowStats { compared: number; same: number; differs: number; unavailable: number; notMoved: number; byReason: Record<string, number> }

export type ShadowEntry =
  | { call: 'ask'; point: AskPoint; local: AskOutcome; remote: AskOutcome }
  | { call: 'answered'; local: LearnOutcome; remote: LearnOutcome }
  /** WIRE2: every other moved method (the table in method-table.ts): both outputs, summarised to typed primitives by `flatSummary` */
  | { call: string; generic: true; local: unknown; remote: unknown }
  | { call: string; unavailable: string }
  | { call: string; notMoved: true }

/** The primitives of an output, flattened (`a.b`), arrays of short tokens joined: a typed summary for the log (no site, no key, no text can be in it: tokens are checked against a closed pattern). */
export function flatSummary(out: unknown, prefix = '', depth = 0, into: Record<string, string | number | boolean> = {}): Record<string, string | number | boolean> {
  if (out === null || typeof out !== 'object' || depth > 2) return into
  for (const [k, v] of Object.entries(out as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) into[key] = v
    else if (typeof v === 'string') { if (/^[A-Za-z0-9_.:-]{0,48}$/.test(v)) into[key] = v }
    else if (Array.isArray(v)) { if (v.every((x) => typeof x === 'string' && /^[A-Za-z0-9_.:-]{1,48}$/.test(x))) into[key] = v.join('|') }
    else if (v && typeof v === 'object') flatSummary(v, key, depth + 1, into)
  }
  return into
}
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x))

export interface ShadowLog {
  /** Records one comparison (or one non-comparison). Never throws. */
  record(e: ShadowEntry): void
  stats(): ShadowStats
}

export function createShadowLog(deps: { file?: string | null; now?: () => number; maxBytes?: number }): ShadowLog {
  const now = deps.now ?? Date.now
  const max = deps.maxBytes ?? MAX_BYTES
  const stats: ShadowStats = { compared: 0, same: 0, differs: 0, unavailable: 0, notMoved: 0, byReason: {} }
  let ready = false
  let written = 0
  const write = (line: Record<string, unknown>): void => {
    if (!deps.file) return
    try {
      if (!ready) {
        mkdirSync(dirname(deps.file), { recursive: true })
        try { written = statSync(deps.file).size } catch { written = 0 }
        ready = true
      }
      if (written >= max) return // the counters go on, the file does not grow without bound
      const text = JSON.stringify({ v: 1, at: now(), ...line }) + '\n'
      appendFileSync(deps.file, text)
      written += text.length
    } catch { /* the log never breaks a decision */ }
  }
  return {
    record(e) {
      try {
        if ('unavailable' in e) { stats.unavailable++; stats.byReason[e.unavailable] = (stats.byReason[e.unavailable] ?? 0) + 1; write({ call: e.call, kind: 'unavailable', reason: e.unavailable }); return }
        if ('notMoved' in e) { stats.notMoved++; write({ call: e.call, kind: 'not_moved' }); return }
        stats.compared++
        if ('generic' in e) {
          if (canon(e.local) === canon(e.remote)) { stats.same++; return }
          stats.differs++
          write({ call: e.call, kind: 'differs', local: flatSummary(e.local), remote: flatSummary(e.remote) })
          return
        }
        if (e.call === 'ask') {
          const same = e.local.decision === e.remote.decision && e.local.rule === e.remote.rule && (e.local.key ?? '') === (e.remote.key ?? '')
          if (same) { stats.same++; return }
          stats.differs++
          write({ call: 'ask', kind: 'differs', point: e.point, local: { decision: e.local.decision, rule: e.local.rule }, remote: { decision: e.remote.decision, rule: e.remote.rule }, key_differs: (e.local.key ?? '') !== (e.remote.key ?? '') })
          return
        }
        const same = e.local.learnable === e.remote.learnable && (e.local.remember ?? '') === (e.remote.remember ?? '')
        if (same) { stats.same++; return }
        stats.differs++
        write({ call: 'answered', kind: 'differs', local: { learnable: e.local.learnable, remembers: !!e.local.remember }, remote: { learnable: e.remote.learnable, remembers: !!e.remote.remember } })
      } catch { /* never throws */ }
    },
    stats: () => ({ ...stats, byReason: { ...stats.byReason } }),
  }
}
