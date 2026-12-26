// SPDX-License-Identifier: AGPL-3.0-only
// FIX1 (REVIEW1 F1 + F2): the tables and the permit numbers a decision client hands out are installed PROCESS-WIDE (guard/sync-tables.ts) and read by synchronous paths. They are
// therefore validated strictly (every field present, no unknown key, closed sets) and BOUNDED against the built-in values: a refreshed value may TIGHTEN freely and may NEVER be
// looser than the built-in one. Anything malformed or out of bounds is refused as a whole (the caller installs the BUILT-IN values). What is returned is a frozen deep copy, so the
// client cannot change it after validation.
//
// The direction of each field (what "stricter" means) is worked out from how the table is read in quarantine/click-effects.ts `decideClickEffectFeatures` and runtime/effect-limits.ts:
//   clickEffect.effectStepKinds  `!effectStepKinds.includes(kind)` = the request is not looked at.              A LARGER set looks at more steps      -> stricter: superset of the built-in list.
//   clickEffect.heldTypes        `!heldTypes.includes(type)` = a passive type, not held.                        A LARGER set holds more resource types -> stricter: superset.
//   clickEffect.shapeReasons     a judge reason NOT in the list raises a question.                              A LARGER set raises fewer questions    -> looser:   subset of the built-in list.
//   clickEffect.foreignReasons   an approved step releases a request unless a reason is in the list.            A LARGER set releases less             -> stricter: superset.
//   clickEffect.largeBodyBytes   a body bigger than this asks.                                                  A SMALLER number asks more             -> stricter: <= built-in.
//   floorClasses / neverLearn    classes that always ask / are never learned.                                   A LARGER set                           -> stricter: superset.
//   limits send / buy / add      "more than N in one task" asks once.                                           A SMALLER number asks sooner           -> stricter: <= built-in.
//   limits duplicateWindowMs     the same submit again inside this window is a double submit.                   A LARGER window flags more repeats     -> stricter: >= built-in (and <= a day).
//   limits autoClear.*PerRun     how many AI-fact auto-clears a run may spend.                                  A SMALLER number                       -> stricter: <= built-in.
// `perHour` of the auto-clear allowance is gone (ENGINE3): accepted (finite, >= 0) but ignored. The permit's expiry and signature are NOT checked here (signatures are the transport's
// job); the BOUNDS are what make an expired or unsigned permit safe: it can only tighten.
import type { ActionKind } from '../contracts'
import type { ClickEffectTable } from '../quarantine/click-effects'
import { aciraRuleIndex } from '../quarantine/acira-rules' // CUT2B: Acira's rows are bounded by their content-free index (id, layer, decision, lock, one-way key)
import { FactRuleSchema, type StoredFactRule } from '../quarantine/fact-rule-lang' // CUT3
import { factRowKey } from '../quarantine/fact-row-key'
import type { Permit, PermitLimits, SignedTables } from './decision-client'
import { localLimits, localTables } from './local-decision-client'
import { GUARD_CUT } from './cut/flag' // PERF1
import { tableFloor } from './table-floor' // PERF1

/** At most this many members in any list of a refreshed table. */
export const MAX_LIST_MEMBERS = 64
/** A code (a class, a reason, a step kind): a short closed-charset string. */
const CODE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/
/** The longest duplicate window a refreshed permit may carry: a day (a sanity bound; a longer window would only be stricter). */
export const DUPLICATE_WINDOW_MAX_MS = 24 * 60 * 60_000

/** Every kind of agent step (contracts.ts ActionKind) and the sentinel's own `submit`: the closed universe of `effectStepKinds` (the built-in members are always inside it). */
export const STEP_KIND_UNIVERSE: ReadonlySet<string> = new Set([
  'tabs', 'navigate', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'click', 'type', 'fill', 'select', 'press', 'scroll', 'hover', 'check', 'uncheck', 'focus', 'drag',
  'upload', 'download', 'tab_open', 'tab_close', 'tab_switch', 'vault_fill', 'connector', 'meta', 'file_write', 'submit',
] satisfies Array<ActionKind | 'submit'>)
/** The browser's network resource types, lower case: the closed universe of `heldTypes`. */
export const RESOURCE_TYPE_UNIVERSE: ReadonlySet<string> = new Set([
  'document', 'stylesheet', 'image', 'media', 'font', 'script', 'texttrack', 'xhr', 'fetch', 'prefetch', 'eventsource', 'websocket', 'manifest', 'signedexchange', 'ping', 'cspviolationreport', 'preflight', 'other',
])

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** Own keys are exactly `required` plus any of `optional`. */
function keysAre(o: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(o)
  return required.every((k) => k in o) && keys.every((k) => required.includes(k) || optional.includes(k))
}
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const isText = (s: unknown, max: number): s is string => typeof s === 'string' && s.length >= 1 && s.length <= max

/** A list of distinct codes (of `universe` when given), at most MAX_LIST_MEMBERS. */
function codeList(v: unknown, universe?: ReadonlySet<string>): string[] | undefined {
  if (!Array.isArray(v) || v.length > MAX_LIST_MEMBERS) return undefined
  if (!v.every((x) => typeof x === 'string' && CODE.test(x) && (!universe || universe.has(x)))) return undefined
  const out = v as string[]
  return new Set(out).size === out.length ? [...out] : undefined
}
const supersetOf = (got: readonly string[], built: readonly string[]): boolean => built.every((x) => got.includes(x))
const subsetOf = (got: readonly string[], built: readonly string[]): boolean => got.every((x) => built.includes(x))

// ---- PERF1 (RULED 10 Dec 2026 by the team): which bound a table is checked against --------------------------------------------------------------------------------------------------------
// A table that arrives in a VERIFIED signed answer of the server (guard/remote-decision-client.ts `fetchTables`: the signature checked against the keys that ship with the app) is marked here. In a CUT
// build such a table is bounded by the HARD FLOOR (guard/table-floor.ts: what the uncut build refuses to loosen), never by the strict stand-in; every other table (the strict built-ins themselves, an
// unsigned answer, a development build) keeps the built-in bound. The mark rides on the object (a WeakSet: it cannot be forged by a field of the answer) and on the frozen copy validation returns.
const verified = new WeakSet<object>()
/** Mark a table that came in a verified signed answer (the remote client, after `checkTables`). Returns the same object. */
export function markVerifiedTables<T extends object>(t: T): T {
  verified.add(t)
  return t
}
/** True when the table came in a verified signed answer (or is the validated copy of one). */
export const isVerifiedTables = (t: unknown): boolean => typeof t === 'object' && t !== null && verified.has(t)
/** The bound of a table: in a cut build a verified table is bounded by the hard floor (the uncut build's bound); everything else by the built-in tables (unchanged). */
function boundOf(v: unknown): { floorClasses: readonly string[]; neverLearn: readonly string[]; clickEffect: ClickEffectTable } {
  return GUARD_CUT && isVerifiedTables(v) ? tableFloor() : localTables()
}

/** PERF1: a refused table is LOUD: a tally (the tests and the support bundle read it) and one log line per refusal naming the failing FIELD CLASS only (never a value of the table). */
const refusedTally = { total: 0, byField: new Map<string, number>() }
export function tablesRefusedTally(): { total: number; byField: Record<string, number> } {
  return { total: refusedTally.total, byField: Object.fromEntries(refusedTally.byField) }
}
export function resetTablesRefusedTally(): void {
  refusedTally.total = 0
  refusedTally.byField.clear()
}
let refusedLog: (line: string) => void = (l) => console.warn(l)
/** Tests: where the refusal line goes. */
export function setTablesRefusedLog(f: (line: string) => void): void {
  refusedLog = f
}
function refused(field: string, v: unknown): undefined {
  refusedTally.total++
  refusedTally.byField.set(field, (refusedTally.byField.get(field) ?? 0) + 1)
  try {
    refusedLog(`[acira] guard: the server's tables were refused (failing field: ${field}; ${isVerifiedTables(v) ? 'signed' : 'unsigned'}; ${GUARD_CUT ? 'release' : 'development'} build). The built-in tables stay in force.`)
  } catch {
    /* a log sink never breaks a decision */
  }
  return undefined
}

/** The click-effect table: strict shape + bounds against the built-in table (or the bound given). Returns a frozen copy, or undefined. `why` receives the failing field class. */
export function validateClickEffectTable(v: unknown, built: ClickEffectTable = localTables().clickEffect, why: (field: string) => void = () => undefined): ClickEffectTable | undefined {
  const no = (field: string): undefined => (why(`clickEffect.${field}`), undefined)
  if (!isObject(v) || !keysAre(v, ['effectStepKinds', 'heldTypes', 'shapeReasons', 'foreignReasons', 'largeBodyBytes'])) return no('shape')
  const effectStepKinds = codeList(v.effectStepKinds, new Set([...STEP_KIND_UNIVERSE, ...built.effectStepKinds]))
  const heldTypes = codeList(v.heldTypes, new Set([...RESOURCE_TYPE_UNIVERSE, ...built.heldTypes]))
  const shapeReasons = codeList(v.shapeReasons)
  const foreignReasons = codeList(v.foreignReasons)
  const bytes = v.largeBodyBytes
  if (!effectStepKinds) return no('effectStepKinds')
  if (!heldTypes) return no('heldTypes')
  if (!shapeReasons) return no('shapeReasons')
  if (!foreignReasons) return no('foreignReasons')
  if (!isCount(bytes)) return no('largeBodyBytes')
  if (!supersetOf(effectStepKinds, built.effectStepKinds)) return no('effectStepKinds')
  if (!supersetOf(heldTypes, built.heldTypes)) return no('heldTypes')
  if (!subsetOf(shapeReasons, built.shapeReasons)) return no('shapeReasons')
  if (!supersetOf(foreignReasons, built.foreignReasons)) return no('foreignReasons')
  if (bytes > built.largeBodyBytes) return no('largeBodyBytes')
  return Object.freeze({
    effectStepKinds: Object.freeze(effectStepKinds), heldTypes: Object.freeze(heldTypes), shapeReasons: Object.freeze(shapeReasons), foreignReasons: Object.freeze(foreignReasons), largeBodyBytes: bytes,
  })
}

/** At most this many rows in a delivered fact-rule table (the built-in table has a few dozen). */
export const MAX_FACT_RULES = 256
/** The id shape of a row a delivered table ADDS: its own namespace, so no id test of the gate (C1, B7, A7, F9 ...) and no rule-id pattern can ever read it as a known rule (guard/reasons.ts: unknown = cannot_check). */
export const ADDED_FACT_RULE_ID = /^srv\.[A-Za-z0-9_.-]{1,60}$/
const STRICTNESS: Readonly<Record<string, number>> = { allow: 0, ask_user: 1, block: 2 }
const stableJson = (v: unknown): string => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'undefined'
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`
}
const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x)
    Object.freeze(v)
  }
  return v
}

/**
 * SEAM5 group 7: Acira's own quarantine fact rules for the SYNCHRONOUS judges (quarantine/gate.ts prepass / judgeTrial / judgeEgress). Bounds, worked out from quarantine/engine.ts `decide`
 * (a matched block wins over every ask and allow; a matched ask wins over every allow; rows sort by layer, floor first, stable):
 *   - every built-in row is present, FIRST and in the built-in order, with the same id, layer, conditions, needs, scope, template: only its `decision` may become stricter (allow < ask_user < block)
 *     and `locked` may be set (never cleared);
 *   - a row the table ADDS has its own id namespace (`srv.*`), layer `default` (so it sorts after every floor: the first ask of a floor, F4 "a person must do this", keeps its reason), decision
 *     `ask_user` or `block` (never allow), no floor weakening, no expiry / bookkeeping;
 *   - every row passes the strict rule schema (quarantine/fact-rules.ts); at most MAX_FACT_RULES rows; ids distinct.
 * Anything else is refused whole (the caller installs the built-in rows). Returns a frozen deep copy.
 */
export function validateFactRules(v: unknown): readonly StoredFactRule[] | undefined {
  if (!Array.isArray(v) || v.length > MAX_FACT_RULES) return undefined
  const built = aciraRuleIndex()
  if (v.length < built.length) return undefined
  const ids = new Set<string>()
  const out: StoredFactRule[] = []
  for (let i = 0; i < v.length; i++) {
    const p = FactRuleSchema.safeParse(v[i])
    if (!p.success) return undefined
    const r = p.data as StoredFactRule
    if (ids.has(r.id)) return undefined
    ids.add(r.id)
    const b = built[i]
    if (b) {
      // CUT2B: the same id and the same row apart from decision and lock = the same one-way key of the row without them (fact-row-key.ts: the stable JSON compared before, hashed)
      if (r.id !== b.id || factRowKey(r) !== b.key) return undefined
      if ((STRICTNESS[r.decision] ?? -1) < (STRICTNESS[b.decision] ?? 3)) return undefined
      if (b.locked === true && r.locked !== true) return undefined
    } else {
      if (!ADDED_FACT_RULE_ID.test(r.id) || r.layer !== 'default' || r.decision === 'allow') return undefined
      if (r.weakens_floor !== undefined || r.expires_at !== undefined || r.used_count !== undefined || r.last_used_at !== undefined) return undefined
    }
    out.push(r)
  }
  return deepFreeze(structuredClone(out))
}

/**
 * The signed tables: strict shape + bounds. Returns a frozen copy, or undefined (the caller installs the built-in tables). A refusal is loud (`refused`: a tally and one log line with the failing field class).
 * PERF1 (RULED 10 Dec 2026 by the team): the bound is `boundOf(v)`: in a cut build a table of a verified signed answer is checked against the hard floor (guard/table-floor.ts), not the strict stand-in.
 */
export function validateTables(v: unknown): SignedTables | undefined {
  if (!isObject(v) || !keysAre(v, ['version', 'signature', 'floorClasses', 'neverLearn', 'clickEffect'], ['factRules'])) return refused('shape', v)
  const built = boundOf(v)
  const floorClasses = codeList(v.floorClasses)
  const neverLearn = codeList(v.neverLearn)
  if (!isText(v.version, 64)) return refused('version', v)
  if (!isText(v.signature, 4096)) return refused('signature', v)
  if (!floorClasses || !supersetOf(floorClasses, built.floorClasses)) return refused('floorClasses', v)
  if (!neverLearn || !supersetOf(neverLearn, built.neverLearn)) return refused('neverLearn', v)
  let field = 'clickEffect'
  const clickEffect = validateClickEffectTable(v.clickEffect, built.clickEffect, (f) => (field = f))
  if (!clickEffect) return refused(field, v)
  // SEAM5: absent = the built-in fact rules; present = bounded as a whole (a refused rule table refuses the tables)
  const factRules = v.factRules === undefined ? undefined : validateFactRules(v.factRules)
  if (v.factRules !== undefined && !factRules) return refused('factRules', v)
  const out = Object.freeze({ version: v.version, signature: v.signature, floorClasses: Object.freeze(floorClasses) as string[], neverLearn: Object.freeze(neverLearn) as string[], clickEffect, ...(factRules ? { factRules } : {}) })
  return isVerifiedTables(v) ? markVerifiedTables(out) : out
}

/** The limit numbers: strict shape + bounds against today's numbers. Returns a frozen copy, or undefined. */
export function validateLimits(v: unknown): PermitLimits | undefined {
  if (!isObject(v) || !keysAre(v, ['send', 'buy', 'add', 'duplicateWindowMs', 'autoClear'])) return undefined
  const a = v.autoClear
  if (!isObject(a) || !keysAre(a, ['t3PerRun', 'otherPerRun'], ['perHour'])) return undefined
  if (a.perHour !== undefined && !(typeof a.perHour === 'number' && Number.isFinite(a.perHour) && a.perHour >= 0)) return undefined
  const { send, buy, add, duplicateWindowMs } = v
  const { t3PerRun, otherPerRun } = a
  if (!isCount(send) || !isCount(buy) || !isCount(add) || !isCount(duplicateWindowMs) || !isCount(t3PerRun) || !isCount(otherPerRun)) return undefined
  const built = localLimits()
  if (send > built.send || buy > built.buy || add > built.add) return undefined
  if (duplicateWindowMs < built.duplicateWindowMs || duplicateWindowMs > DUPLICATE_WINDOW_MAX_MS) return undefined
  if (t3PerRun > built.autoClear.t3PerRun || otherPerRun > built.autoClear.otherPerRun) return undefined
  return Object.freeze({ send, buy, add, duplicateWindowMs, autoClear: Object.freeze({ t3PerRun, otherPerRun }) })
}

/** The permit: strict shape (its limit numbers bounded). Returns a frozen copy that holds only what the device reads, or undefined. `sites` / `grid` (group 5/6, unfilled) are shape-checked and dropped. */
export function validatePermit(v: unknown): Permit | undefined {
  if (!isObject(v) || !keysAre(v, ['permitId', 'issuedAt', 'expiresAt', 'limits', 'signature'], ['sites', 'grid'])) return undefined
  if (v.sites !== undefined && !Array.isArray(v.sites)) return undefined
  if (v.grid !== undefined && !isObject(v.grid)) return undefined
  const limits = validateLimits(v.limits)
  if (!isText(v.permitId, 128) || !isText(v.signature, 4096) || typeof v.issuedAt !== 'number' || !Number.isFinite(v.issuedAt) || typeof v.expiresAt !== 'number' || !Number.isFinite(v.expiresAt) || !limits) return undefined
  return Object.freeze({ permitId: v.permitId, issuedAt: v.issuedAt, expiresAt: v.expiresAt, limits, signature: v.signature })
}
