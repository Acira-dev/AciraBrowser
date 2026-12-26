// SPDX-License-Identifier: AGPL-3.0-only
// SEAM2: the LOCAL synchronous decision tables of the paths that cannot await a call (the per-request page sentinel in runtime/trial-shell.ts holds or passes a request
// at once). They are obtained from the decision client BEFORE they are needed (`refreshSyncTables`, called when the dispatcher is built) and read synchronously.
// Until a client answered, and after a refused answer, the built-in tables are used: they are today's constants.
// FIX1 (F1 + F2): what a client answers is validated strictly and BOUNDED against the built-in values (guard/table-bounds.ts: it may tighten, never loosen). An answer that is malformed or out of
// bounds is refused as a whole and the BUILT-IN values are installed (not the previous refreshed ones); a refresh that merely FAILED (threw / timed out) keeps the last good values, but only
// while they are within bounds.
// FIX5 (item 4, 1e): the tables and the numbers are the state of ONE decision client (one composition: one account / profile), not of the process. `syncStateOf(client)` is that state; every function
// below takes the client as its last argument (the gate, the runtime, the dispatcher, the trial shell and the effect limits all hold the same client: compose.ts, guard/one-client.ts). Without a client
// (a part built without a guard, a test) the process-level state is used, exactly as before. Two compositions in one process (a second account signing in, a second profile) no longer share what the
// first one's server delivered.
import { permitRefresh, tablesRefresh } from './calls'
import type { DecisionClient, PermitLimits, PermitRequest, SignedTables } from './decision-client'
import { localLimits, localTables } from './local-decision-client'
import { isVerifiedTables, validateLimits, validateTables } from './table-bounds'
import { aciraRows } from '../quarantine/acira-rules' // CUT2B: Acira's rows through the one door (a cut build: id references, never matched)
import type { StoredFactRule } from '../quarantine/fact-rules'

/** What one decision client's synchronous readers decide with. */
export class SyncState {
  current: SignedTables | undefined
  /** PERF1: until when the installed table of a verified signed answer is in force (undefined = not a verified one: no lifetime, as before) */
  verifiedUntil: number | undefined
  /** PERF1: is this client's server away right now (absent = never told: as before) */
  away: (() => boolean) | undefined
  builtinTables: SignedTables | undefined
  limits: PermitLimits | undefined
  builtinLimits: PermitLimits | undefined
  /** FIX3 (item 1d): a task's own permit numbers, by run id (bounded) */
  readonly byRun = new Map<string, PermitLimits>()
}
const processState = new SyncState()
const perClient = new WeakMap<object, SyncState>()

/** The state of one decision client (made on first use); no client = the process-level state (tests, parts built without a guard). */
export function syncStateOf(client?: object | null): SyncState {
  if (!client) return processState
  let s = perClient.get(client)
  if (!s) perClient.set(client, (s = new SyncState()))
  return s
}

/**
 * The tables the synchronous paths decide with right now: the last good refreshed tables, else the built-in ones.
 * PERF1 (RULED 10 Dec 2026 by the team): a table installed from a VERIFIED signed answer is in force only while (a) the server is reachable (`setSyncAway`: while it is away the built-in tables, in a
 * cut build the strict ones, decide, whatever is installed) and (b) it has not expired (memory-only, VERIFIED_TABLES_LIFETIME_MS from its install; the next task's refresh installs a fresh one).
 */
export function syncTables(of?: object | null): SignedTables {
  const s = syncStateOf(of)
  if (s.current && s.verifiedUntil !== undefined && (Date.now() > s.verifiedUntil || awayNow(s))) {
    if (Date.now() > s.verifiedUntil) {
      s.current = undefined
      s.verifiedUntil = undefined
    }
    return (s.builtinTables ??= localTables())
  }
  return s.current ?? (s.builtinTables ??= localTables())
}
const awayNow = (s: SyncState): boolean => {
  try {
    return s.away?.() === true
  } catch {
    return true // a failing probe is "away": the built-in (strict) tables
  }
}

/** PERF1: how long a table of a verified signed answer stays installed (memory-only): the lifetime of the task permit it arrives with (guard/local-decision-client.ts PERMIT_LIFETIME_MS). */
// (a literal, not the import: the modules import each other and the value would not be set yet when this line runs; test/guard/perf1-tables.test.ts keeps it equal)
export const VERIFIED_TABLES_LIFETIME_MS = 30 * 60_000

/** PERF1: tell the client's state whether its server is away right now (the wiring passes the link's state). While away, an installed verified table is not read. */
export function setSyncAway(of: object | null | undefined, away: () => boolean): void {
  syncStateOf(of).away = away
}

/**
 * SEAM5 group 7: Acira's own quarantine fact rules the SYNCHRONOUS judges decide with (quarantine/gate.ts prepass / judgeTrial / judgeEgress): the delivered rows when the installed tables carry
 * them (bounded: guard/table-bounds.ts validateFactRules), else the built-in rows (the SAME objects as today, so the asynchronous case record still recognises them as Acira's own).
 */
export function syncFactRules(of?: object | null): readonly StoredFactRule[] {
  return syncTables(of).factRules ?? aciraRows()
}

/**
 * SEAM2 group 4: the NUMBERS of the effect limits and of the quarantine auto-clear allowance (the client's permit). The counters and the compare stay synchronous
 * on the device (runtime/effect-limits.ts, quarantine/budget.ts) and read these numbers at the moment they compare.
 */
export function syncLimits(of?: object | null): PermitLimits {
  const s = syncStateOf(of)
  return s.limits ?? (s.builtinLimits ??= localLimits())
}

/** Back to the built-in values (the state of a process before any refresh, or of a client's state when given). Tests, and the owner of a new principal's state. */
export function resetSyncState(of?: object | null): void {
  const s = syncStateOf(of)
  s.current = undefined
  s.verifiedUntil = undefined
  s.limits = undefined
  s.byRun.clear()
}

/** Ask the client for a permit and install its limit numbers when they are valid and within bounds; built-in when it answered something else; the last good ones when it failed. */
export async function refreshSyncLimits(c: DecisionClient, req: PermitRequest = { intentKind: 'act', posture: 'ask_first' }, timeoutMs?: number, of?: object | null): Promise<PermitLimits> {
  const r = await permitRefresh(c, req, timeoutMs)
  const s = syncStateOf(of)
  if (r.kind === 'ok') s.limits = r.value.limits
  else if (r.kind === 'refused' || (s.limits && !validateLimits(s.limits))) s.limits = undefined
  return syncLimits(of)
}

/**
 * SEAM5 part 3: a TASK's permit (guard/task-permit.ts) carries the limit numbers too: they are installed through the same bounded rule as a refresh (FIX1): valid and within bounds = installed
 * (a frozen copy); out of bounds = the built-in numbers; a FAILED permit (the device's strictest one, typed `failed`) changes nothing (the last good numbers stay while they validate).
 */
export function adoptPermitLimits(p: { limits: unknown; failed?: true } | undefined, of?: object | null): PermitLimits {
  if (!p) return syncLimits(of)
  const s = syncStateOf(of)
  if (p.failed === true) {
    if (s.limits && !validateLimits(s.limits)) s.limits = undefined
    return syncLimits(of)
  }
  s.limits = validateLimits(p.limits)
  return syncLimits(of)
}

// ---- FIX3 (item 1d): the numbers of a TASK -----------------------------------------------------------------------------------------------------------------------------------------------------
// `adoptPermitLimits` above installs one set for the WHOLE client (the newest task's permit set the numbers of every task). A run reads its OWN permit's numbers here (the same bounded validator), keyed by its
// run id; a run without a valid one (none yet, a failed permit, an out-of-bounds one) reads the client-level numbers (`syncLimits()`: built-in unless a bounded refresh tightened them). When a run has its own, the
// STRICTER of its numbers and the client-level ones counts (a tighter app-level number is never loosened by a task permit).
const MAX_RUN_LIMITS = 2000

const tighter = (own: PermitLimits, base: PermitLimits): PermitLimits =>
  Object.freeze({
    send: Math.min(own.send, base.send),
    buy: Math.min(own.buy, base.buy),
    add: Math.min(own.add, base.add),
    duplicateWindowMs: Math.max(own.duplicateWindowMs, base.duplicateWindowMs),
    autoClear: Object.freeze({ t3PerRun: Math.min(own.autoClear.t3PerRun, base.autoClear.t3PerRun), otherPerRun: Math.min(own.autoClear.otherPerRun, base.autoClear.otherPerRun) }),
  })

/** A task's permit numbers, installed for THAT task only (bounded; a failed or invalid permit leaves the task on the client-level numbers). */
export function adoptRunLimits(runId: string | undefined, p: { limits: unknown; failed?: true } | undefined, of?: object | null): PermitLimits {
  if (runId === undefined) return syncLimits(of)
  const byRun = syncStateOf(of).byRun
  byRun.delete(runId)
  const own = p && p.failed !== true ? validateLimits(p.limits) : undefined
  if (own) {
    byRun.set(runId, own)
    if (byRun.size > MAX_RUN_LIMITS) byRun.delete(byRun.keys().next().value as string)
  }
  return limitsOfRun(runId, of)
}

/** The numbers the compare of a run's counters reads: its own permit's (stricter of its own and the client-level ones), else the client-level ones. */
export function limitsOfRun(runId: string | undefined, of?: object | null): PermitLimits {
  const own = runId === undefined ? undefined : syncStateOf(of).byRun.get(runId)
  return own ? tighter(own, syncLimits(of)) : syncLimits(of)
}

/** The run is over: nothing remembers its numbers. */
export function forgetRunLimits(runId: string, of?: object | null): void {
  syncStateOf(of).byRun.delete(runId)
}

/** Ask the client for its tables and install them when they are valid and within bounds; built-in when it answered something else; the last good ones when it failed. */
export async function refreshSyncTables(c: DecisionClient, timeoutMs?: number, of?: object | null): Promise<SignedTables> {
  const r = await tablesRefresh(c, timeoutMs)
  const s = syncStateOf(of)
  if (r.kind === 'ok') {
    s.current = r.value
    s.verifiedUntil = isVerifiedTables(r.value) ? Date.now() + VERIFIED_TABLES_LIFETIME_MS : undefined // PERF1
  } else if (r.kind === 'refused' || (s.current && !validateTables(s.current))) {
    s.current = undefined
    s.verifiedUntil = undefined
  }
  return syncTables(of)
}
