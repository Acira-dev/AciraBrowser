// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the STRICT schema of a decision report, its canonical text, and its digest. A report that does not pass `validateReport` is dropped loudly and never written or sent; the canonical text (sorted
// keys, no spaces, integers only) is the one the server can later verify byte for byte. Words and numbers only: no decision logic. PURE (no node module, no Buffer): the guard server imports this file to check a report with the very same code.
import { onTopList } from './top-domains'
import { NEWER_ROW_KEYS } from './vocab'
import {
  ACTION_CLASSES, ACTION_KINDS, AFTERS, CARD_DECISIONS, CARD_KINDS, CARD_WHEN, ANSWERS, BLOCK_BY, BUCKETS, COUNTER_KEYS, CTX_BUCKETS, END_WHYS, MAX_SECONDS, MAX_TOKENS, PROVIDER_KINDS, REFUSAL_CODES, CONTROLS, LABEL_PATHS, TOOL_KINDS, POSITIONS, NEXT_STEPS, PREV_ANSWERS, PLAN_KINDS, OS_KINDS, RUN_BY, VERSION_RE, TIME_BUCKETS, WHY5, DURATIONS, END_STATES, MAX_COUNT, MAX_REPORT_BYTES, MAX_ROWS, MAX_STEP, MAX_STREAK, PRINCIPALS, Q_BY, Q_OUTCOMES, Q_SOURCES, RANKS, REASON_CODES, REPORT_VERSION,
  ROW_CAPS, RULE_CHANGES, RULE_CLASSES, RULE_DIRS, RULE_SCOPES, RULE_SOURCES, SEARCH_CARRIED, SEARCH_NUM_MAX, SITE_CLASSES, STOP_BY, TAKE_STATES, TAKE_WHY, TRIGGERS, VIAS, type DecisionReport, type RowKind,
} from './vocab'

export { MAX_REPORT_BYTES }

// ---- canonical text ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
/** Sorted keys, no whitespace, integers only (a float, NaN or undefined throws): the same report is always the same bytes. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean': return value ? 'true' : 'false'
    case 'string': return JSON.stringify(value)
    case 'number':
      if (!Number.isSafeInteger(value)) throw new Error('canonical: integers only')
      return String(value)
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((x) => canonicalJson(x)).join(',')}]`
      const o = value as Record<string, unknown>
      return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`
    }
    default: throw new Error('canonical: unsupported value')
  }
}
export const encodeReport = (r: DecisionReport): string => canonicalJson(r)

// ---- field specs ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
type Spec =
  | { t: 'enum'; of: readonly string[] }
  | { t: 'enums'; of: readonly string[]; min: number; max: number }
  | { t: 'int'; max: number }
  | { t: 'bool' }
  | { t: 'site' }
  | { t: 'dom' }
  | { t: 'ver' }
  | { t: 'intmap'; keys: readonly string[]; max: number }
const en = (of: readonly string[]): Spec => ({ t: 'enum', of })
const ens = (of: readonly string[], min: number, max: number): Spec => ({ t: 'enums', of, min, max })
const int = (max: number): Spec => ({ t: 'int', max })
const bool: Spec = { t: 'bool' }
const site: Spec = { t: 'site' }
const dom: Spec = { t: 'dom' }
const ver: Spec = { t: 'ver' }
const intmap = (keys: readonly string[], max: number): Spec => ({ t: 'intmap', keys, max })

/** EVERY key of a row of each kind, with the only values it may hold. A key not listed here cannot be present; a value not in its list cannot be written. */
export const ROW_SPECS: Readonly<Record<RowKind, Readonly<Record<string, Spec>>>> = {
  ask: { n: int(MAX_STEP), codes: ens(REASON_CODES, 1, 4), cls: en(ACTION_CLASSES), ans: en(ANSWERS), via: en(VIAS), open: en(BUCKETS), after: en(AFTERS), rule: bool, streak: int(MAX_STREAK), site, pri: en(PRINCIPALS), nir: bool, why5: en(WHY5), dom, ctl: en(CONTROLS), tk: en(TOOL_KINDS), pos: en(POSITIONS), rep: bool, prev: en(PREV_ANSWERS), next: en(NEXT_STEPS), okAfter: bool },
  block: { n: int(MAX_STEP), codes: ens(REASON_CODES, 1, 4), cls: en(ACTION_CLASSES), by: en(BLOCK_BY), retry: bool, take: bool, site, dom, next: en(NEXT_STEPS), lab: en(LABEL_PATHS) },
  q: { n: int(MAX_STEP), trig: ens(TRIGGERS, 0, 6), out: en(Q_OUTCOMES), by: en(Q_BY), ms: en(BUCKETS), src: en(Q_SOURCES), asked: bool },
  take: { n: int(MAX_STEP), st: en(TAKE_STATES), why: en(TAKE_WHY) },
  stop: { n: int(MAX_STEP), by: en(STOP_BY), pend: bool },
  rule: { n: int(MAX_STEP), ch: en(RULE_CHANGES), dir: en(RULE_DIRS), scope: en(RULE_SCOPES), cls: en(RULE_CLASSES), src: en(RULE_SOURCES) },
  card: { ck: en(CARD_KINDS), when: en(CARD_WHEN), n: int(MAX_STEP), ra: int(MAX_COUNT), rk: int(MAX_COUNT), rb: int(MAX_COUNT), bysrc: intmap(RULE_SOURCES, MAX_COUNT), dec: en(CARD_DECISIONS), ed: int(MAX_COUNT), tight: int(MAX_COUNT), loose: int(MAX_COUNT), ms: en(BUCKETS) },
  search: { n: int(MAX_STEP), tok: int(SEARCH_NUM_MAX), own: int(SEARCH_NUM_MAX), seen: int(SEARCH_NUM_MAX), oth: int(SEARCH_NUM_MAX), car: en(SEARCH_CARRIED), ok: bool },
  task: {
    end: en(END_STATES), steps: int(MAX_STEP), asks: int(MAX_COUNT), blocks: int(MAX_COUNT), auto: int(MAX_COUNT), appr: int(MAX_COUNT), swo: int(MAX_COUNT), sec: int(MAX_COUNT), unk: int(MAX_COUNT), dur: en(DURATIONS),
    away: int(MAX_COUNT), awayLen: en(BUCKETS), awaySteps: int(MAX_COUNT), awayAsks: int(MAX_COUNT), awayPaused: int(MAX_COUNT), efHeld: int(MAX_COUNT), pgHeld: int(MAX_COUNT),
    // TELEM3 (A): the cost of the task
    mc: int(MAX_COUNT), tin: int(MAX_TOKENS), tout: int(MAX_TOKENS), tca: int(MAX_TOKENS), ctx: en(CTX_BUCKETS), cmp: int(MAX_COUNT), hlp: int(MAX_COUNT), tabs: int(MAX_COUNT), sites: int(MAX_COUNT), tools: intmap(ACTION_KINDS, MAX_COUNT),
    srch: int(MAX_COUNT), srchRef: int(MAX_COUNT), wMod: en(TIME_BUCKETS), wChk: en(TIME_BUCKETS), wPag: en(TIME_BUCKETS), wPer: en(TIME_BUCKETS), pk: en(PROVIDER_KINDS), qn: int(MAX_COUNT),
    // TELEM3 (B): the rules card, judged
    cardOn: bool, cardIdle: int(MAX_COUNT), cardMiss: int(MAX_COUNT), askedNa: int(MAX_COUNT), askedAsk: int(MAX_COUNT), blkCard: int(MAX_COUNT), rulesNeeded: int(MAX_COUNT), cardUnneeded: bool, askNoCard: bool,
    // TELEM3 (D): how the task ended
    refEnd: bool, refCode: en(REFUSAL_CODES), tkn: int(MAX_COUNT), again: bool, signIn: bool,
    // TELEM3 (G)
    plan: en(PLAN_KINDS), ver, os: en(OS_KINDS), runBy: en(RUN_BY), domN: int(MAX_COUNT), wMax: en(TIME_BUCKETS),
    // TELEM6: why it ended, whether the person got an answer, real seconds
    why: en(END_WHYS), answered: bool, tTot: int(MAX_SECONDS), tMod: int(MAX_SECONDS), tChk: int(MAX_SECONDS), tWeb: int(MAX_SECONDS), tPer: int(MAX_SECONDS), tFirst: int(MAX_SECONDS), siteRef: int(MAX_COUNT),
    // TELEM9 (G): the quarantine cases by outcome (before the row cap), the rules card judged by what it decided
    qAllow: int(MAX_COUNT), qBlock: int(MAX_COUNT), qAsk: int(MAX_COUNT), qHeld: int(MAX_COUNT), cardHit: int(MAX_COUNT), cardNever: bool,
  },
}
const KINDS = Object.keys(ROW_SPECS) as RowKind[]

/** TELEM8: keys a row MAY leave out (reports sent before they existed stay valid: they count as 0); when present they are checked like any other */
const OPTIONAL_KEYS: Readonly<Partial<Record<RowKind, readonly string[]>>> = { task: ['siteRef', ...(NEWER_ROW_KEYS.task ?? [])], q: [...(NEWER_ROW_KEYS.q ?? [])] }

/** TELEM2 (U2): the keys the guard connection's content check lets through for the `report_telemetry` call (and only that call): the call's own four, the report's four, every key of every row kind and every counter. A key not here is refused before anything is signed or sent. */
export const REPORT_FACT_KEYS: ReadonlySet<string> = new Set([
  'task_id', 'level', 'token', 'report', 'v', 'ref', 'rows', 'counters', 'k', 'c', 'r',
  ...KINDS.flatMap((k) => Object.entries(ROW_SPECS[k]).flatMap(([key, sp]) => (sp.t === 'intmap' ? [key, ...sp.keys] : [key]))), // an intmap's own keys are part of the row's closed key list
  ...COUNTER_KEYS,
])

const isPlain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x) && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)
const sameKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const have = Object.keys(o)
  return have.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k))
}
const isInt = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max

function fieldOk(spec: Spec, v: unknown): boolean {
  switch (spec.t) {
    case 'enum': return typeof v === 'string' && spec.of.includes(v)
    case 'enums': return Array.isArray(v) && v.length >= spec.min && v.length <= spec.max && v.every((x) => typeof x === 'string' && spec.of.includes(x))
    case 'int': return isInt(v, spec.max)
    case 'bool': return typeof v === 'boolean'
    case 'ver': return typeof v === 'string' && VERSION_RE.test(v)
    case 'dom': return v === 'other' || onTopList(v) // TELEM3 (F): the closed word, or a registrable domain of the bundled public top-sites list (the same list on the device and on the server)
    case 'intmap': return isPlain(v) && sameKeys(v, spec.keys) && spec.keys.every((k) => isInt(v[k], spec.max))
    case 'site': return isPlain(v) && sameKeys(v, ['c', 'r']) && typeof v.c === 'string' && SITE_CLASSES.includes(v.c as never) && typeof v.r === 'string' && RANKS.includes(v.r as never)
  }
}

export type Validation = { ok: true; report: DecisionReport } | { ok: false; why: string }

/**
 * The strict check. Exact key sets at every level, closed lists for every word, integers inside bounds, at most ROW_CAPS rows of each kind and MAX_ROWS in all, exactly one task row (the last), a random 32-hex
 * reference, and at most MAX_REPORT_BYTES of canonical text. `why` names the first failure (never a value).
 */
export function validateReport(x: unknown): Validation {
  const no = (why: string): Validation => ({ ok: false, why })
  if (!isPlain(x)) return no('not an object')
  if (!sameKeys(x, ['v', 'ref', 'rows', 'counters'])) return no('keys')
  if (x.v !== REPORT_VERSION) return no('version')
  if (typeof x.ref !== 'string' || !/^[0-9a-f]{32}$/.test(x.ref)) return no('ref')
  if (!Array.isArray(x.rows) || x.rows.length < 1 || x.rows.length > MAX_ROWS) return no('rows')
  const per: Record<string, number> = {}
  for (let i = 0; i < x.rows.length; i++) {
    const row = x.rows[i]
    if (!isPlain(row) || typeof row.k !== 'string' || !KINDS.includes(row.k as RowKind)) return no(`row ${i}: kind`)
    const kind = row.k as RowKind
    const spec = ROW_SPECS[kind]
    const optional = OPTIONAL_KEYS[kind] ?? []
    if (!sameKeys(row, ['k', ...Object.keys(spec).filter((k) => !optional.includes(k) || Object.prototype.hasOwnProperty.call(row, k))])) return no(`row ${i} (${kind}): keys`)
    for (const [key, s] of Object.entries(spec)) if (!(optional.includes(key) && !Object.prototype.hasOwnProperty.call(row, key)) && !fieldOk(s, row[key])) return no(`row ${i} (${kind}): ${key}`)
    per[kind] = (per[kind] ?? 0) + 1
    if (per[kind]! > ROW_CAPS[kind]) return no(`rows: too many ${kind}`)
  }
  if (per.task !== 1 || (x.rows[x.rows.length - 1] as { k?: unknown }).k !== 'task') return no('task row')
  if (!isPlain(x.counters) || !sameKeys(x.counters, COUNTER_KEYS)) return no('counters: keys')
  for (const k of COUNTER_KEYS) if (!isInt(x.counters[k], MAX_COUNT)) return no(`counters: ${k}`)
  let text: string
  try { text = canonicalJson(x) } catch { return no('not canonical') }
  if (new TextEncoder().encode(text).length > MAX_REPORT_BYTES) return no('too big')
  return { ok: true, report: x as unknown as DecisionReport }
}
