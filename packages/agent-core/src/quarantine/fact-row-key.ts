// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: the content-free INDEX of Acira's quarantine fact rows. A row is named by its id, its layer, its decision, its lock and a one-way key of everything a delivered table may not change
// (the conditions, needs, scope, template: the row without `decision` and `locked`). The device of a cut build holds this index instead of the rows: it names Acira's rows in a case record (the
// server holds them) and bounds a delivered table (guard/table-bounds.ts: a delivered built-in row must have the same key). No condition can be read back from it.
import { createHash } from 'node:crypto'
import type { StoredFactRule } from './fact-rules'

export const stableJson = (v: unknown): string => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`
}

export interface AciraRuleIndexEntry {
  id: string
  layer: StoredFactRule['layer']
  decision: StoredFactRule['decision']
  locked: boolean
  /** sha-256 of the row without `decision` and `locked` (stable key order) */
  key: string
}

/** The one-way key of a row (what a delivered copy of a built-in row must keep). */
export function factRowKey(r: StoredFactRule): string {
  const { decision: _d, locked: _l, ...rest } = r
  return createHash('sha256').update(stableJson(rest)).digest('hex')
}

/** The index of a row list, in order. */
export function indexOfRows(rows: readonly StoredFactRule[]): AciraRuleIndexEntry[] {
  return rows.map((r) => ({ id: r.id, layer: r.layer, decision: r.decision, locked: r.locked === true, key: factRowKey(r) }))
}

/** Never-matching stand-ins of Acira's rows for a device that holds only the index: an id (so a case record names the row), a layer and a decision (so a trial can leave the shipped allows out). */
export function referenceRows(index: readonly AciraRuleIndexEntry[]): readonly StoredFactRule[] {
  return Object.freeze(index.map((e) => Object.freeze({ id: e.id, layer: e.layer, decision: e.decision, ...(e.locked ? { locked: true } : {}), when: [{ f: 'x.acira_row_on_server', op: 'eq', v: true }], tpl: '', source: 'acira_default' }) as unknown as StoredFactRule))
}
