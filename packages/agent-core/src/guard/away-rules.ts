// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U9 (CLONE1 row 4): the INTERPRETER of an away table. A table (guard/away-table.ts) is data the server signs into the offline grant; this file turns it into the questions the away client asks
// ("is this kind risky", "is this the plain opening of a task page", "does this sign hold"), and it holds what no table can change, the device's own floors:
//   - the risky set is ALWAYS the device's hard floor (guard/table-floor.ts: the floor classes and the never-learn classes) plus every connected tool (`connector:*`) plus what the table adds: a table cannot
//     drop a class from it;
//   - an opening kind counts as a plain open only when the table names it AND it is one of the three opening kinds AND its tier is within the device's ceiling; the destination check is waived only for a
//     navigation (the classifier says "in scope" itself); a table cannot widen it;
//   - NO TABLE (no valid grant) = the strictest reading: only the kind `read` is not risky, no opening kind counts as a plain open, no sign is known; with `refuse` the away client turns every ask into a
//     refusal (guard/away-decision-client.ts), the device's own sentence for a step it cannot decide.
import type { FactPred } from '../contracts'
import { type AwayTable, OPEN_CEILING } from './away-table'
import { AWAY_TABLE_DEV } from './away-table-data'
import { tableFloor } from './table-floor'

export interface AwayRules {
  /** a valid table is in force (false = no grant: the strictest reading) */
  readonly granted: boolean
  /** no table AND the caller refuses instead of asking (the away client; the synchronous judges refuse only while the server is away) */
  readonly refuse: boolean
  riskyFamily(family: string): boolean
  /** the plain-open rule of a kind: its highest tier and whether the typed destination check is needed; undefined = not a plain open */
  openOf(cls: string): { tier: number; dest: boolean } | undefined
  /** the highest tier of any plain open (1 when none) */
  readonly openTier: number
  typedClass(cls: string): boolean
  readonly signs: readonly FactPred[]
  readonly signRows: ReadonlySet<string>
}

const compiled = new WeakMap<AwayTable, AwayRules>()

/** Compiles a table (or none) into rules. Defensive: a table that did not come through the schema is clamped by the device's ceilings all the same. */
export function compileAway(table: AwayTable | null, o: { refuse?: boolean } = {}): AwayRules {
  const refuse = table === null && o.refuse !== false
  if (table) { const hit = compiled.get(table); if (hit) return hit }
  if (!table) {
    return Object.freeze({
      granted: false, refuse, riskyFamily: (f: string) => f !== 'read', openOf: () => undefined, openTier: 1, typedClass: () => false, signs: [], signRows: new Set<string>(),
    })
  }
  const floor = tableFloor()
  const risky = new Set<string>([...floor.floorClasses, ...floor.neverLearn, ...table.risky])
  const open = new Map<string, { tier: number; dest: boolean }>()
  for (const e of table.open) {
    const ceiling = OPEN_CEILING[e.c]
    if (ceiling === undefined || open.has(e.c)) continue
    open.set(e.c, { tier: Math.max(1, Math.min(e.tier, ceiling)), dest: e.dest || e.c !== 'navigate' })
  }
  const typed = new Set(table.typed)
  const signs: FactPred[] = table.signs.map((s) => ({ f: s.f, op: s.op, v: s.v }) as FactPred)
  const rules: AwayRules = Object.freeze({
    granted: true, refuse: false,
    riskyFamily: (f: string) => risky.has(f) || f.startsWith('connector:'),
    openOf: (c: string) => open.get(c),
    openTier: Math.max(1, ...[...open.values()].map((x) => x.tier)),
    typedClass: (c: string) => typed.has(c),
    signs, signRows: new Set(table.signs.map((s) => s.row)),
  })
  compiled.set(table, rules)
  return rules
}

// ---- the synchronous judges of a cut build -------------------------------------------------------------------------------------------------------------------------------------------------
// A cut build's synchronous step paths (the download judge, the page-opened tab, the private-network close, the effect guard's held set, the plan card's rows, the profile service's evaluate) cannot ask the
// server: they take the away rules at once (guard/cut/step-decide.cut.ts). The composition tells them where the table is (the signed-in account's grant) and whether the server is away.
let source: { table: () => AwayTable | null; away: () => boolean } | null = null
export function setAwayRulesSource(s: { table: () => AwayTable | null; away: () => boolean } | null): void { source = s }
/** The rules the synchronous judges decide with right now: the grant's table, else none (asked; refused while the server is away). Before any composition: the development build's built-in table (a cut build has none). */
export function currentAwayRules(): AwayRules {
  if (!source) return compileAway(AWAY_TABLE_DEV, { refuse: false })
  let t: AwayTable | null = null
  let away = true
  try { t = source.table() } catch { t = null }
  try { away = source.away() } catch { away = true }
  return compileAway(t, { refuse: away })
}
