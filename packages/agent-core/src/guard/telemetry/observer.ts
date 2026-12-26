// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the observer. A handful of one-line calls in the guard's own call path hand it what already happened (a floor changed the server's answer, a decision call fell back to its strict value, the permit covered
// a step on the device, the task's connection closed, an answer carried reason codes); it COUNTS, per task and in memory, and hands every answer back as the very same object. It decides nothing, never throws, never
// delays a call, is bounded in memory, and holds no rule id logic: the only table it keeps is "the code this answer gave to that id", which is the deciding side's own word. A switch (`setObserverEnabled`) turns all
// of it off (decisionReports: 'off').
import { createHash, randomBytes } from 'node:crypto'
import type { PermissionCard } from '../../contracts'
import { currentTask } from '../task-context'
import { codesFor } from '../reasons' // the build's own id -> code table (a cut build: the codes the answers carried; this module learns exactly those)
import { emptyHealth, type Health } from './collect'
import type { GrantKeeper } from './grant-keeper'
import { LABEL_PATHS, MAX_COUNT, REASON_CODES, zeroFacts, type LabelPath, type EndWhy, type CounterKey, type ReasonCode, type RunFacts, type ProviderKindClass } from './vocab'

const MAX_RUNS = 64
const MAX_CODES = 4096
let enabled = true
const runs = new Map<string, Health>()
const codes = new Map<string, ReasonCode>()
/** TELEM2 (U2): what the task's signed permit allowed for its decision report: a level and the token that binds the report to this task (held in memory until the task's report is made, then forgotten) */
const grants = new Map<string, TelemetryGrant>()
export interface TelemetryGrant { level: 'T1' | 'T2' | 'T3'; token: string }

export function setObserverEnabled(on: boolean): void { enabled = on }
/** TELEM9 (H): where the grant of a running task is kept over a restart (null = nowhere): see grant-keeper.ts */
let keeper: Pick<GrantKeeper, 'put' | 'drop'> | null = null
export function setGrantKeeper(k: Pick<GrantKeeper, 'put' | 'drop'> | null): void { keeper = k }
export function resetObserver(): void { enabled = true; keeper = null; runs.clear(); codes.clear(); grants.clear(); recent.length = 0; againByChat.clear() }

const healthOf = (runId: string): Health => {
  let h = runs.get(runId)
  if (!h) {
    h = emptyHealth()
    runs.set(runId, h)
    while (runs.size > MAX_RUNS) runs.delete(runs.keys().next().value as string) // the oldest task that never ended (a crash) goes first
  }
  return h
}
function bump(key: CounterKey, by = 1, runId: string | undefined = currentTask()): void {
  if (!enabled || !runId) return
  const h = healthOf(runId)
  h.counters[key] = Math.min(MAX_COUNT, h.counters[key] + Math.max(0, by))
}
const isCode = (v: unknown): v is ReasonCode => typeof v === 'string' && (REASON_CODES as readonly string[]).includes(v)

/** teach the dictionary: `ids[i]` has the code `given[i]` (only when the lists line up and every word is a closed code) */
function learn(ids: unknown, given: unknown): void {
  if (!Array.isArray(ids) || !Array.isArray(given) || ids.length !== given.length || ids.length > 64) return
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i] as unknown
    const code = given[i] as unknown
    if (typeof id !== 'string' || id.length > 160 || !isCode(code)) continue
    codes.delete(id)
    codes.set(id, code)
    if (codes.size > MAX_CODES) codes.delete(codes.keys().next().value as string)
  }
}

/**
 * The code of a rule id: the one the answer carrying it gave, else this build's own table, else `other`. (Used when a task's rows are written, never to decide anything.)
 */
export function codeOfRuleId(id: string): ReasonCode {
  try {
    const seen = codes.get(id)
    if (seen) return seen
    const own = codesFor([id])[0]
    return isCode(own) ? own : 'other'
  } catch { return 'other' }
}

/**
 * Wrapped around a floor (guard/floors.ts): `floored` is what the floor returned for `raw` (the server's answer). It is returned AS IT IS (the same object; the wrappers' contract), a change is counted, and the
 * codes the answer carried are learned. `kind` names the answer's shape: step / case answers hold `ruleIds` + `reasonCodes`, an egress decision holds `rule` + `reasonCodes`.
 */
export function observedFloor<T>(kind: 'step' | 'case' | 'egress', raw: T, floored: T): T {
  try {
    if (!enabled) return floored
    if (floored !== raw) bump('floorChanged')
    if (floored && typeof floored === 'object') {
      const a = floored as { ruleIds?: unknown; reasonCodes?: unknown }
      if (kind !== 'egress') learn(a.ruleIds, a.reasonCodes) // SRV2: an egress decision has no id and no codes: its coarse `code` is the whole answer
    }
  } catch { /* an observer never breaks a call */ }
  return floored
}

/** TELEM3 (A): the run's own measurements, kept per task in memory like the counters (a number the source does not give stays zero: nothing here is an estimate) */
const factsOf = (runId: string): RunFacts => { const h = healthOf(runId); return (h.facts ??= zeroFacts()) }
/** One request of the agent loop finished: the input tokens the provider reported for it, the model's context window (when known), and how long the step took in all (model and tools). */
export function noteModelStep(info: { inputTokens?: number; window?: number; wallMs?: number }, runId: string | undefined = currentTask()): void {
  try {
    if (!enabled || !runId) return
    const f = factsOf(runId)
    f.modelSteps = Math.min(MAX_COUNT, f.modelSteps + 1)
    if (typeof info.wallMs === 'number' && Number.isFinite(info.wallMs) && info.wallMs > 0) f.stepMs = Math.min(86_400_000, f.stepMs + Math.floor(info.wallMs))
    if (typeof info.inputTokens === 'number' && typeof info.window === 'number' && info.window > 0 && info.inputTokens > 0) f.peakPct = Math.max(f.peakPct, Math.min(1000, Math.round((100 * info.inputTokens) / info.window)))
  } catch { /* an observer never breaks the loop */ }
}
/** TELEM3 (H): a page was read and labelled (policy/labels.ts): when it was not plainly public, its label path word is kept (closed list; a word not on it is `unknown`) with the time, so a block can say which kind of page the run was holding on */
export function noteLabelPath(runId: string | undefined, label: string, why: string, now: number = Date.now()): void {
  try {
    if (!enabled || !runId || label === 'public') return
    const f = factsOf(runId)
    f.labelPaths.push({ at: now, why: (LABEL_PATHS as readonly string[]).includes(why) ? (why as LabelPath) : 'unknown' })
    if (f.labelPaths.length > 64) f.labelPaths.splice(0, f.labelPaths.length - 64)
  } catch { /* an observer never breaks a read */ }
}
/**
 * TELEM3 (D): "the same request started again within 10 minutes". The text is normalised and hashed with a salt made when this process started; the hashes of the last requests are kept in memory only, compared here, and
 * forgotten with the process. Only the answer (a bool for the chat's next report) is ever used: no hash, no text, no time leaves this file.
 */
const REPEAT_MS = 10 * 60_000
// LIVE3 (13 Dec 2026): made at first use, not when the file loads: the hosted decision server (a Cloudflare Worker) refuses random values in global scope (deploy error 10021). Same salt for the life of the process.
let saltOnce: Buffer | undefined
const saltOf = (): Buffer => (saltOnce ??= randomBytes(16))
const recent: Array<{ h: string; at: number }> = []
const againByChat = new Map<string, boolean>()
export function noteRequestText(chatId: string | undefined, text: string, now: number = Date.now()): void {
  try {
    if (!enabled || !chatId || typeof text !== 'string') return
    const norm = text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
    if (!norm) return
    const h = createHash('sha256').update(saltOf()).update(norm).digest('hex')
    const again = recent.some((r) => r.h === h && now - r.at >= 0 && now - r.at <= REPEAT_MS)
    recent.push({ h, at: now })
    while (recent.length > 64) recent.shift()
    againByChat.set(chatId, (againByChat.get(chatId) ?? false) || again)
    while (againByChat.size > MAX_RUNS) againByChat.delete(againByChat.keys().next().value as string)
  } catch { /* an observer never breaks a send */ }
}
/** Was the request that started this chat's task a repeat? Read once (and forgotten). */
export function takeRequestAgain(chatId: string | undefined): boolean {
  if (!chatId) return false
  const v = againByChat.get(chatId) ?? false
  againByChat.delete(chatId)
  return v
}

/** TELEM8: what kind of AI serves this run (a closed word the runtime derives from how the person connected it); the last one noted wins (a switch of model during the run). */
export function noteProvider(runId: string | undefined, kind: ProviderKindClass): void {
  try {
    if (!enabled || !runId) return
    factsOf(runId).providerKind = kind
  } catch { /* an observer never breaks a run */ }
}

/** TELEM6: the run ended: WHY (one closed word, set by the runtime where the run ends) and whether the person got a final answer text. Read once by the collector with the other facts. */
export function noteRunEnd(runId: string | undefined, info: { why: EndWhy; answered: boolean }): void {
  try {
    if (!enabled || !runId) return
    const f = factsOf(runId)
    // TELEM9: a place that knew the real cause (the agent host) said it first; a run that only says 'internal' / 'other' does not overwrite it
    f.endWhy = (info.why === 'internal' || info.why === 'other') && f.endWhy !== undefined && f.endWhy !== 'internal' && f.endWhy !== 'other' ? f.endWhy : info.why
    f.answered = info.answered === true
  } catch { /* an observer never breaks the end of a run */ }
}

/**
 * TELEM9 (A): the person answered a rules card (Run pressed, with or without edits, or Cancel). The run's events hold a card only as it was SHOWN (state draft); the answer happens inside the policy engine and was never
 * an event, so every report said `timed_out`. The engine hands the answered card here; the collector reads it as the card's last revision. Memory only, bounded, forgotten with the task's counters.
 */
export function noteCardEnd(runId: string | undefined, card: PermissionCard, now: number = Date.now()): void {
  try {
    if (!enabled || !runId || !card) return
    const f = factsOf(runId)
    ;(f.cardEnds ??= []).push({ card, at: now })
    if (f.cardEnds.length > 16) f.cardEnds.splice(0, f.cardEnds.length - 16)
  } catch { /* an observer never breaks the card */ }
}

/** TELEM9 (B): a place that knows why a run is failing (the coding-agent host: sign-in, program missing, the agent's own refusal) says it before the run's end; the end keeps it when it has nothing better. */
export function noteEndCause(runId: string | undefined, why: EndWhy): void {
  try { if (enabled && runId) factsOf(runId).endWhy = why } catch { /* an observer never breaks a run */ }
}

/** The history was compacted once (the loop's own compaction). */
export function noteCompaction(runId: string | undefined = currentTask()): void {
  try { if (enabled && runId) { const f = factsOf(runId); f.compactions = Math.min(MAX_COUNT, f.compactions + 1) } } catch { /* an observer never breaks the loop */ }
}

/** A decision call gave its fail-closed value (`why`); `error` is what it threw: a typed remote failure names its reason (only a signature that did not verify is counted from it). */
export function noteFailClosed(why: 'error' | 'timeout' | 'invalid', error?: unknown): void {
  try {
    if (!enabled) return
    bump(why === 'timeout' ? 'failClosedTimeout' : why === 'invalid' ? 'failClosedInvalid' : 'failClosedError')
    if ((error as { reason?: unknown } | undefined)?.reason === 'bad_signature') bump('badSignature')
  } catch { /* a getter that throws on a hostile error object */ }
}

/** TELEM9 (D): a record was refused (by the server, or by the device's own typed check) while this task's work was running: counted for THAT task (it used to be a process-wide difference, credited to whichever report came next). */
export function noteRecordRefused(): void { bump('refusedRecords') }

/** The task permit covered a step on the device (the call to the server was skipped). */
export function notePermitCovered(): void { bump('permitCovered') }

const STAT_KEYS: ReadonlyArray<readonly [string, CounterKey]> = [
  ['frames', 'frames'], ['slow_down_retried', 'slowDownRetried'], ['slow_down_gave_up', 'slowDownGaveUp'], ['queue_full', 'queueFull'], ['deadline_in_queue', 'deadlineInQueue'], ['deadline_on_wire', 'deadlineOnWire'], ['held_cap', 'heldCap'],
]
/** The task's connection is about to close: read its own loud counters (PERF2) and whether the decision ceiling ended the task. */
export function noteTaskEnd(runId: string, conn: { stats?(): Readonly<Record<string, number>> } | null | undefined, ceiling?: boolean): void {
  try {
    if (!enabled) return
    const stats = conn?.stats?.() ?? {}
    for (const [from, to] of STAT_KEYS) {
      const n = (stats as Record<string, unknown>)[from]
      if (typeof n === 'number' && Number.isFinite(n) && n > 0) bump(to, Math.min(n, MAX_COUNT), runId)
    }
    if (ceiling === true) bump('ceilingHit', 1, runId)
    const f = factsOf(runId) // TELEM3: how long Acira's checks took in all (the connection's own measure) and whether the server refused the sign-in
    const waited = (stats as Record<string, unknown>).wait_ms
    if (typeof waited === 'number' && Number.isFinite(waited) && waited > 0) f.checkMs = Math.min(86_400_000, Math.floor(waited))
    const signIn = (stats as Record<string, unknown>).sign_in
    if (typeof signIn === 'number' && Number.isFinite(signIn) && signIn > 0) f.signIn = Math.min(MAX_COUNT, Math.floor(signIn))
  } catch { /* the connection already closed */ }
}

/** TELEM2 (U2): the verified permit of a task carried a telemetry grant. Anything that is not a sendable level with a well-formed token (T0, an unknown level, no token) is no grant: the report stays local. */
export function noteTelemetryGrant(runId: string, g: { level?: unknown; token?: unknown } | null | undefined): void {
  try {
    if (!g || (g.level !== 'T1' && g.level !== 'T2' && g.level !== 'T3') || typeof g.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(g.token)) { grants.delete(runId); try { keeper?.drop(runId) } catch { /* optional */ } return }
    grants.set(runId, { level: g.level, token: g.token })
    if (enabled) { try { keeper?.put(runId, { level: g.level, token: g.token }) } catch { /* optional */ } } // TELEM9 (H): kept over a restart, only while statistics are on
    while (grants.size > MAX_RUNS) grants.delete(grants.keys().next().value as string)
  } catch { /* a grant is optional */ }
}
/** The grant of an ended task, read once (and forgotten). */
export function takeTelemetryGrant(runId: string): TelemetryGrant | null {
  const g = grants.get(runId)
  grants.delete(runId)
  return g ?? null
}

/** The counters of an ended task, read once (and forgotten). */
export function takeRunHealth(runId: string): Health {
  const h = runs.get(runId)
  runs.delete(runId)
  return h ?? emptyHealth()
}
