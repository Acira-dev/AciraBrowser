// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U9 (CLONE1 row 4): the AWAY TABLE, as the device reads it. The device holds the INTERPRETER of this table (guard/away-decision-client.ts, guard/away-rules.ts) and its hard floors; it holds NO table.
// The table travels inside the offline grant the server signs (guard/net/offline-grant.ts: it is part of the signed document), so a device that has no valid grant has no table, and a device with no table
// refuses every changing step while the server is away. What a table may say is bounded here (this file is the strict schema) and again where it is used (guard/away-rules.ts: it can only choose among the
// device's own ceilings): a correctly signed table can never make the away rules looser than the floors.
//   risky   the kinds of step asked LOCKED (never remembered, never "allow for this task"), on top of the device's own floor and never-learn classes (guard/table-floor.ts), which no table can drop
//   open    the kinds that count as the plain opening of a page of the task when nothing else is said: only the three opening kinds, each at most at the device's tier ceiling, the destination check
//           (`dest`) can be asked for, never waived (the device asks for it for every kind but a navigation)
//   typed   the kinds whose question says "can't see what this will send" (a sentence, nothing else)
//   signs   one necessary condition per blocking row of the server's rules: with one of them true in the typed view a case blocks, else it is asked (locked)
import type { FactPred } from '../contracts'

export const AWAY_TABLE_VERSION = 1 as const
/** the whole table, as JSON: at most this many bytes (a sanity bound; the honest table is under 2 KB) */
export const AWAY_TABLE_MAX_BYTES = 4096
const MAX_LIST = 64
const MAX_SIGNS = 32
/** The opening kinds a table may name, and the highest tier each may be treated as a plain open at: the device's own ceiling (a table can pick among these, never beyond). */
export const OPEN_CEILING: Readonly<Record<string, number>> = Object.freeze({ tab_open: 1, navigate: 1, nav_new_origin: 2 })

export interface AwayOpen { c: string; tier: 1 | 2; dest: boolean }
export interface AwaySign { row: string; f: string; op: FactPred['op']; v: string | number | boolean }
export interface AwayTable { v: typeof AWAY_TABLE_VERSION; risky: string[]; open: AwayOpen[]; typed: string[]; signs: AwaySign[] }

const CODE = /^[a-z][a-z0-9_.:]{0,47}$/
const ROW = /^[A-Za-z][A-Za-z0-9]{0,7}$/
const PATH = /^[a-z][a-z0-9_.]{0,63}$/
const OPS: ReadonlySet<string> = new Set(['eq', 'ne', 'in', 'nin', 'lte', 'gte', 'has', 'lacks'])
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const keysAre = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k))

function codes(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_LIST || !v.every((x) => typeof x === 'string' && CODE.test(x))) return null
  return new Set(v).size === v.length ? [...(v as string[])] : null
}

/**
 * The strict check of a table that arrives inside a grant (or any other way): every key present, no unknown key, closed sets, bounded lists, bounded size. A clean frozen copy, or null (= no table = no grant
 * for the device: guard/net/offline-grant.ts). Never throws.
 */
export function parseAwayTable(raw: unknown): AwayTable | null {
  try {
    if (!isObject(raw) || !keysAre(raw, ['v', 'risky', 'open', 'typed', 'signs']) || raw.v !== AWAY_TABLE_VERSION) return null
    const risky = codes(raw.risky)
    const typed = codes(raw.typed)
    if (!risky || !typed) return null
    if (!Array.isArray(raw.open) || raw.open.length > Object.keys(OPEN_CEILING).length) return null
    const open: AwayOpen[] = []
    for (const e of raw.open) {
      if (!isObject(e) || !keysAre(e, ['c', 'tier', 'dest']) || typeof e.c !== 'string' || !Object.prototype.hasOwnProperty.call(OPEN_CEILING, e.c) || open.some((o) => o.c === e.c)) return null
      if ((e.tier !== 1 && e.tier !== 2) || e.tier > OPEN_CEILING[e.c]! || typeof e.dest !== 'boolean') return null
      open.push({ c: e.c, tier: e.tier, dest: e.dest })
    }
    if (!Array.isArray(raw.signs) || raw.signs.length > MAX_SIGNS) return null
    const signs: AwaySign[] = []
    for (const s of raw.signs) {
      if (!isObject(s) || !keysAre(s, ['row', 'f', 'op', 'v']) || typeof s.row !== 'string' || !ROW.test(s.row) || typeof s.f !== 'string' || !PATH.test(s.f) || typeof s.op !== 'string' || !OPS.has(s.op)) return null
      const v = s.v
      if (!(typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length >= 1 && v.length <= 48))) return null
      signs.push({ row: s.row, f: s.f, op: s.op as FactPred['op'], v })
    }
    const table: AwayTable = { v: AWAY_TABLE_VERSION, risky, open, typed, signs }
    if (Buffer.byteLength(JSON.stringify(table), 'utf8') > AWAY_TABLE_MAX_BYTES) return null
    return Object.freeze({ ...table, risky: Object.freeze(risky) as string[], open: Object.freeze(open.map((o) => Object.freeze(o))) as AwayOpen[], typed: Object.freeze(typed) as string[], signs: Object.freeze(signs.map((s) => Object.freeze(s))) as AwaySign[] })
  } catch { return null }
}
