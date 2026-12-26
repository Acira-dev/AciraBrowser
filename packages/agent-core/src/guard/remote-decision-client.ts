// SPDX-License-Identifier: AGPL-3.0-only
// WIRE1 / WIRE2: the remote `DecisionClient`: the same interface the local client implements, answered by Acira's guard server over the task's GuardConnection (signed envelopes, typed facts only).
// WIRE2: it is built from ONE table (guard/method-table.ts), one row per interface method, not hand-written per decision. A record goes through the connection's typed-facts guard, the server
// validates it strictly and decides with the SAME local client; the answer is validated by the caller-side wrapper of calls.ts (the validator and the fail-closed value live there, once).
// FAIL CLOSED, every method: no open task, an unsendable fact, a link that is away, a deadline, a refusal, an answer that is not exactly the closed shape = the call FAILS. A caller-side wrapper
// (calls.ts) turns a failure into its fail-closed value (ask / keep / refuse / locked ask); the two older calls give their own (ask "unknown" / learn nothing). Never an allow on a guess. Two answers
// are not failures:
//   - the server says `not_moved_yet` (that decision is not on the server): the fallback (the local client) decides, as the plan says;
//   - the link is away: the device asks the person (plan section 4.4); nothing is sent while it is known to be away, so nothing waits.
import type { AnswerNote, AskInput, AskOutcome, DecisionClient, LearnOutcome, Permit, PermitRequest, SignedTables } from './decision-client'
import { METHODS, METHOD_NAMES, answerIsValid, type MethodName, type MethodRow } from './method-table'
import type { GuardConnection, GuardFailure, GuardResult } from './net/connection'
import type { GuardCall } from './net/envelope'
import type { GuardLink } from './net/link'
import { codedAnswerOk } from './reason-codes' // FIX4 (item 2)
import { validEditorSaves } from './editor-saves' // FIX4 (CUT3.md 1)
import { noteRefusedRecord } from './refusal-log' // FIX9
import { checkTables } from './net/signed'
import { markVerifiedTables } from './table-bounds' // PERF1
import { reuseAllowed } from './reuse-scope' // PERF1 item 2
import { GONE, waitShared } from './inflight-share' // PERF3
import type { PublicKeyInfo } from './net/signed'
import { deviceAnswerOf } from './minimal-answer' // SRV1
import { noteServerCall, stepApproved, stepId, stepRecheck } from './step-answer' // CREDIT3
import { currentCallScope } from './abandoned-call' // LIMIT1 (f)

/** Why a remote decision did not come: the typed reason a step ended up being asked (never a text, never a value). */
export type RemoteFailure = GuardFailure | 'no_task' | 'unsendable' | 'away' | 'bad_answer' | 'queue_wait' // LIMIT1 (f): queue_wait = the route gave up on a call that waited too long in the send line

/** What a remote call produced: an answer, the server saying "not moved", or a typed failure. */
export type Remote<T> = { kind: 'answer'; out: T } | { kind: 'not_moved' } | { kind: 'failed'; reason: RemoteFailure }

/** Thrown by a remote method that could not get an answer: the caller-side wrapper (calls.ts) turns it into its fail-closed value. Carries only the typed reason. */
export class RemoteFailed extends Error {
  constructor(readonly reason: RemoteFailure) {
    super(`guard.remote_failed:${reason}`)
    this.name = 'RemoteFailed'
  }
}

/** The task's verified permit as the client sees it (the server's own limit names; `permit()` turns them into the device's `PermitLimits`). */
export interface PermitView { permitId: string; issuedAt: number; expiresAt: number; limits: Record<string, unknown>; signature: string }

export interface RemoteDecisionDeps {
  /** The connection of the task the call belongs to (`undefined` = the caller did not say: the lifecycle picks the task in context / the only open one); null = no open task. */
  connectionFor(taskId: string | undefined): GuardConnection | null
  link: GuardLink
  /** Local decisions for the groups that are not on the server. */
  fallback: DecisionClient
  /** Called for every typed failure (the task id, the reason): the lifecycle ends a task that hit a ceiling or whose computer / sign-in / session the server refuses (WIRE5), the shadow log counts. Never throws into the caller. */
  onFailure?(taskId: string | undefined, reason: RemoteFailure): void
  /** WIRE5: the server ANSWERED a decision call of this task (any answer): the lifecycle's run of "sign-in refused" refusals ends. Never throws into the caller. */
  onAnswered?(taskId: string | undefined): void
  /** One call that belongs to no task (the signed tables): a one-shot connection. Absent = `tables` cannot be fetched. */
  appCall?(call: GuardCall, body: unknown): Promise<GuardResult>
  /** The public keys that ship with the app (the tables' signature is checked against them, never against a key the server hands over). */
  publicKeys?: () => readonly PublicKeyInfo[]
  /** The verified permit of the task (the limit numbers ride in it). */
  permitOf?(taskId: string | undefined): PermitView | null
  /** PERF1 item 2: true when every task answer this client reads was checked against the pinned keys (the lifecycle opens each task connection with them). Absent / false = a reuse mark is ignored. */
  answersSigned?(): boolean
  /** PERF1 item 2: a fingerprint of the task's site set and clearance (the run's plan and scope sites, its clearance): a change drops the task's reusable answers. Absent = '' (permit and tables still drop it). */
  reuseScopeOf?(taskId: string | undefined): string | undefined
}

/** PERF1 item 2: the reusable verified answers of ONE task (one connection), valid for one context (permit id + tables epoch + site set / clearance) and one rules version. */
interface ReuseCache { ctx: string; rules: string | undefined; answers: Map<string, unknown>; pending: Map<string, Promise<GuardResult>> }
/** At most this many reusable answers per task (the oldest goes first). */
export const REUSE_MAX_PER_TASK = 500
const stable = (v: unknown): string => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'undefined'
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`
}
/** The identity of a record: the call and the whole body as sent (method + record), key order ignored. */
const reuseKey = (call: string, body: unknown): string => `${call}|${stable(body)}`
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/**
 * EFF-U5 (D5): the page-link provenance fact (`addrSecretPageLink` + `pageSite` of an egress record, `o.addrSecretPageLink` of a doubt / held-doubt record) is sent ONLY to a Worker that said so in its signed permit
 * answer (`plk_on`, read by the lifecycle onto the connection). Without that note every record is exactly the one an older device sends (same keys, same order), so an older Worker decides it as it always has: the stricter
 * verdict. Decided from the announced capability alone; a refusal never leads to a second try without the fact.
 */
function withoutPageLinkKey(name: string, record: Record<string, unknown>): Record<string, unknown> {
  if (name === 'egress') {
    if (!('addrSecretPageLink' in record) && !('pageSite' in record)) return record
    const { addrSecretPageLink: _a, pageSite: _p, ...rest } = record
    return rest
  }
  if ((name === 'doubt' || name === 'heldDoubt') && isObj(record.o) && 'addrSecretPageLink' in record.o) {
    const { addrSecretPageLink: _a, ...o } = record.o
    return { ...record, o }
  }
  return record
}
/** The answer without a reuse mark (outside the reuse scope the mark is read by nobody; the closed answer validators never see it). */
const withoutMark = (body: unknown): unknown => {
  if (!isObj(body) || !('reuse' in body)) return body
  const { reuse: _mark, ...plain } = body
  return plain
}
/** PERF1 item 2: a tally the tests and the measurements read (calls answered from a reusable answer; marks ignored because they were not verified / not this task's permit). */
const reuseTally = { reused: 0, kept: 0, ignored: 0 }
export function reuseCounts(): { reused: number; kept: number; ignored: number } {
  return { ...reuseTally }
}
export function resetReuseCounts(): void {
  reuseTally.reused = 0
  reuseTally.kept = 0
  reuseTally.ignored = 0
}

const isNotMoved = (body: unknown): boolean => typeof body === 'object' && body !== null && (body as { not_moved_yet?: unknown }).not_moved_yet === true
const taskIdOf = (input: unknown): string | undefined => {
  const t = (input as { taskId?: unknown } | null | undefined)?.taskId
  return typeof t === 'string' && t.length > 0 ? t : undefined
}

/** The server's limit names -> the device's `PermitLimits`. A number that is missing stays undefined: the wrapper's validator (`permitVia`) refuses it and the numbers held stay. */
function limitsOf(l: Record<string, unknown>): Permit['limits'] {
  const n = (v: unknown): number => v as number
  return {
    send: n(l.send), buy: n(l.buy), add: n(l.add), duplicateWindowMs: n(l.double_submit_window_ms),
    autoClear: { t3PerRun: n(l.auto_clear_t3_per_run), otherPerRun: n(l.auto_clear_other_per_run), ...(typeof l.auto_clear_per_hour === 'number' ? { perHour: l.auto_clear_per_hour } : {}) },
  }
}

// Every method of the interface exists on the instance (built from the table in the constructor); the interface merge only tells the compiler so.
export interface RemoteDecisionClient extends DecisionClient {}

export class RemoteDecisionClient {
  /** PERF1 item 2: per task connection, the reusable verified answers */
  private readonly reuse = new WeakMap<object, ReuseCache>()
  /** PERF1 item 2: moves on every verified tables answer: every task's reusable answers are dropped */
  private tablesEpoch = 0

  constructor(private readonly deps: RemoteDecisionDeps) {
    for (const name of METHOD_NAMES) (this as unknown as Record<string, unknown>)[name] = (input?: unknown) => this.call(name, input)
  }

  /** The task's verified permit exists and has not expired (the device's clock; the server's own expiry is checked on every call it receives). */
  private permitLive(taskId: string | undefined): boolean {
    try {
      const p = this.deps.permitOf?.(taskId)
      return !!p && typeof p.expiresAt === 'number' && Date.now() < p.expiresAt
    } catch {
      return false
    }
  }

  /** The task's reuse cache for the context in force now (a changed permit, tables epoch or site set / clearance = a new, empty cache). */
  private reuseOf(conn: object, taskId: string | undefined): ReuseCache {
    let scope = ''
    try { scope = this.deps.reuseScopeOf?.(taskId) ?? '' } catch { scope = `\u0001${Math.random()}` } // a failing fingerprint never matches: nothing is reused
    let permit = ''
    try { permit = this.deps.permitOf?.(taskId)?.permitId ?? '' } catch { permit = '' }
    const ctx = `${permit}\u0000${this.tablesEpoch}\u0000${scope}`
    let c = this.reuse.get(conn)
    if (!c || c.ctx !== ctx) this.reuse.set(conn, (c = { ctx, rules: undefined, answers: new Map(), pending: new Map() }))
    return c
  }

  /** An identical record is in flight: wait for it; its answer is reused when it was kept (marked, verified, same context), else undefined (the caller makes its own call). */
  private waitPending(cache: ReuseCache, key: string, conn: object, taskId: string | undefined): Promise<unknown> {
    try { currentCallScope()?.onQueued?.(cache.pending.size) } catch { /* a note never breaks a decision */ } // LIMIT1 (f): this call is waiting behind another, in the line: the route's wire clock has not started
    return waitShared(cache.pending.get(key), () => (this.reuseOf(conn, taskId) === cache ? cache.answers.get(key) : undefined)) // PERF3: GONE = the waiter's own deadline has passed (guard/inflight-share.ts)
  }

  /** The answer without its reuse mark; kept for identical records of the task when the mark is valid (a verified answer, this task's current permit, the same context). */
  private keepIfMarked(cache: ReuseCache, key: string, body: unknown, conn: object, taskId: string | undefined): unknown {
    if (!isObj(body) || !('reuse' in body)) return body
    const { reuse: mark, ...plain } = body
    let permit = ''
    try { permit = this.deps.permitOf?.(taskId)?.permitId ?? '' } catch { permit = '' }
    let signed = false
    try { signed = this.deps.answersSigned?.() === true } catch { signed = false }
    const ok = signed && isObj(mark) && typeof mark.permit === 'string' && mark.permit.length > 0 && mark.permit === permit && typeof mark.rules === 'string' && this.reuseOf(conn, taskId) === cache
    if (!ok) {
      reuseTally.ignored++
      return plain
    }
    if (cache.rules !== undefined && cache.rules !== mark.rules) cache.answers.clear() // the server's rules moved: nothing older is reused
    cache.rules = mark.rules as string
    cache.answers.set(key, structuredClone(plain))
    if (cache.answers.size > REUSE_MAX_PER_TASK) cache.answers.delete(cache.answers.keys().next().value as string)
    reuseTally.kept++
    return plain
  }

  /** `sent` = the decision method and the typed record that was sent: a refusal as malformed (`refused`, or the device's own `not_typed`) is recorded DISTINCTLY (guard/refusal-log.ts), not as an ordinary strict answer. */
  private fail(taskId: string | undefined, reason: RemoteFailure, method?: string, record?: unknown): { kind: 'failed'; reason: RemoteFailure } {
    if (method !== undefined && (reason === 'refused' || reason === 'not_typed')) noteRefusedRecord(method, record, reason)
    try { this.deps.onFailure?.(taskId, reason) } catch { /* a listener never breaks a decision */ }
    return { kind: 'failed', reason }
  }

  private serverAnswered(taskId: string | undefined): void {
    try { this.deps.onAnswered?.(taskId) } catch { /* a listener never breaks a decision */ }
  }

  /** One method, with the outcome spelled out (the shadow mode compares only real answers). */
  async raw(name: MethodName, input?: unknown): Promise<Remote<unknown>> {
    const row = METHODS[name] as MethodRow
    const taskId = taskIdOf(input)
    switch (row.kind) {
      case 'local': return { kind: 'not_moved' }
      case 'permit': {
        const p = this.deps.permitOf?.(taskId)
        if (!p) return this.fail(taskId, 'no_task')
        const base: Permit = { permitId: p.permitId, issuedAt: p.issuedAt, expiresAt: p.expiresAt, limits: limitsOf(p.limits), signature: p.signature }
        const req = (input ?? {}) as PermitRequest
        if (!req.task) return { kind: 'answer', out: base } // a limits-only permit: the numbers of the signed permit
        // WIRE3 (V1): the person's words as typed facts are DECIDED on the server (one `decide` call on THIS task's connection, counted for it). The signed permit gives the identity, the validity and the limit
        // numbers; the server's answer gives ONLY what the words decide (sites, flows, grid, task). A `failed` marker never comes from the server (it is the device wrapper's own), and nothing else it sends is read.
        const conn = this.deps.connectionFor(taskId)
        if (!conn) return this.fail(taskId, 'no_task')
        if (this.deps.link.state() === 'away') return this.fail(taskId, 'away')
        const permitRecord = { intentKind: req.intentKind, posture: req.posture, ...(req.principal ? { principal: req.principal } : {}), task: req.task }
        const r = await conn.call('decide', { m: 'permit', i: permitRecord })
        if (!r.ok) return r.error === 'not_moved_yet' ? { kind: 'not_moved' } : this.fail(taskId, r.error, 'permit', permitRecord)
        this.serverAnswered(taskId)
        if (isNotMoved(r.body)) return { kind: 'not_moved' }
        const d = (r.body ?? {}) as Partial<Permit>
        if (!d.task || !Array.isArray(d.sites) || !Array.isArray(d.flows) || !d.grid) return this.fail(taskId, 'bad_answer')
        // FIX4 (CUT3.md 1): the sites an editor's own save may go to ride with the permit's answer, through the bounded installer (a wrong shape = none: the strict answer stays)
        const editorSaves = validEditorSaves((r.body as { editorSaves?: unknown } | null)?.editorSaves)
        return { kind: 'answer', out: { ...base, sites: d.sites, flows: d.flows, grid: d.grid, task: d.task, ...(editorSaves ? { editorSaves } : {}) } }
      }
      case 'tables': return this.fetchTables()
      case 'app': {
        // WIRE3: a record that belongs to NO task (the effective rules of a site, asked by the panel): one app-level call; it is not routed by a task and nothing is counted against one
        if (!this.deps.appCall) return this.fail(undefined, 'unsendable')
        if (this.deps.link.state() === 'away') return this.fail(undefined, 'away')
        const { taskId: _unused, ...record } = (input ?? {}) as Record<string, unknown>
        const r = await this.deps.appCall(row.call, { m: name, i: record })
        if (!r.ok) return r.error === 'not_moved_yet' ? { kind: 'not_moved' } : this.fail(undefined, r.error, name, record)
        if (isNotMoved(r.body)) return { kind: 'not_moved' }
        return (await answerIsValid(row, input, r.body)) ? { kind: 'answer', out: r.body } : this.fail(undefined, 'bad_answer')
      }
      case 'wire':
      case 'decide': {
        let call: GuardCall = 'decide'
        let body: unknown
        if (row.kind === 'wire') {
          call = row.call
          body = row.toWire(input as never)
        } else {
          const { taskId: _routing, ...record } = (input ?? {}) as Record<string, unknown> // the task id routes the call; it is never part of the record
          body = { m: name, i: record }
        }
        // CREDIT3: this step's identity, to a Worker that reads it (the connection knows), never part of the reuse key. LIVE-FIX2 (live REAL5: three parallel helpers, three `refused` answers, three "safety check hit an error" questions):
        // EVERY decision made inside a step's scope names that step, not only the step decision itself. A decision that names none falls to the ONE step in force on the server, which three helpers share: their gates' decisions
        // piled up on one step and went past its 12. The scope is one worker's step (guard/step-answer.ts), so each helper's decisions now count for its own step. The device's own re-check of an EARLIER step stays as it was.
        const sid = row.kind === 'decide' && (name === 'step' || !stepRecheck()) ? stepId() : undefined
        if (body === null || body === undefined) return this.fail(taskId, 'unsendable')
        const conn = this.deps.connectionFor(taskId)
        if (!conn) return this.fail(taskId, 'no_task')
        if (this.deps.link.state() === 'away') return this.fail(taskId, 'away')
        if (row.kind === 'decide' && !conn.pageLinkKey?.()) body = { ...(body as { m: string; i: Record<string, unknown> }), i: withoutPageLinkKey(name, (body as { i: Record<string, unknown> }).i) } // EFF-U5: no note from the Worker = the record of an older device
        // PERF1 item 2: an identical record of this task whose verified answer the server marked reusable is answered from that answer (no call, no new decision); an identical one in flight is waited for
        // only inside the sentinel's reuse scope (guard/reuse-scope.ts) and while the task's permit is live: an expired permit always asks the server (it fails closed there)
        const cache = reuseAllowed() && this.permitLive(taskId) ? this.reuseOf(conn, taskId) : undefined
        const key = reuseKey(call, body)
        if (sid !== undefined && this.deps.connectionFor(taskId)?.stepIds?.()) body = { ...(body as object), sid }
        if (row.kind === 'decide' && name === 'step' && this.deps.connectionFor(taskId)?.apMarker?.()) { body = { ...(body as object), ap: stepApproved() }; if (stepRecheck() && this.deps.connectionFor(taskId)?.repMarker?.()) body = { ...(body as object), rc: true } } // CREDIT12 HB6: the device's own re-check of the step, priced as that step again. CREDIT10: pricing only: true after the person allowed a question of this step
        let r: GuardResult | undefined
        const kept = !cache ? undefined : cache.answers.get(key) ?? (cache.pending.has(key) ? await this.waitPending(cache, key, conn, taskId) : undefined)
        if (kept === GONE) return { kind: 'failed', reason: 'deadline' } // PERF3: a waiter whose own deadline passed starts no call of its own (its caller already has the strict answer; nothing to tell the lifecycle)
        if (kept !== undefined) {
          reuseTally.reused++
          noteServerCall(`${call}~reuse`, 0) // SPEED5 PHASES
          r = { ok: true, call, seq: 0, body: structuredClone(kept), serverTime: 0 } // the same verified answer, validated below exactly as the first one was
        }
        else {
          const sentAt = Date.now()
          const p = conn.call(call, body)
          cache?.pending.set(key, p)
          try {
            r = await p
            noteServerCall(call, Date.now() - sentAt) // SPEED5 PHASES
          } finally {
            if (cache && cache.pending.get(key) === p) cache.pending.delete(key)
          }
          if (r.ok) {
            this.serverAnswered(taskId)
            r = { ...r, body: cache ? this.keepIfMarked(cache, key, r.body, conn, taskId) : withoutMark(r.body) }
          }
        }
        if (!r.ok) return r.error === 'not_moved_yet' ? { kind: 'not_moved' } : row.kind === 'decide' ? this.fail(taskId, r.error, name, (body as { i?: unknown }).i) : this.fail(taskId, r.error)
        if (isNotMoved(r.body)) return { kind: 'not_moved' }
        if (row.kind === 'wire') {
          const out = row.fromWire(r.body)
          return out !== null && out !== undefined ? { kind: 'answer', out } : this.fail(taskId, 'bad_answer')
        }
        // FIX4 (item 2): the answers of step / decideCase / egress must carry their `reasonCodes` (closed vocabulary, at most 16, one per rule id): an answer without them is not an answer
        const answer = deviceAnswerOf(name, r.body) // SRV1: the minimal answer's unread lists, empty (guard/minimal-answer.ts)
        return (await answerIsValid(row, input, answer)) && codedAnswerOk(name, answer) ? { kind: 'answer', out: answer } : this.fail(taskId, 'bad_answer')
      }
    }
  }

  private async fetchTables(): Promise<Remote<SignedTables>> {
    if (!this.deps.appCall || !this.deps.publicKeys) return this.fail(undefined, 'unsendable')
    if (this.deps.link.state() === 'away') return this.fail(undefined, 'away')
    const r = await this.deps.appCall('tables', {})
    if (!r.ok) return r.error === 'not_moved_yet' ? { kind: 'not_moved' } : this.fail(undefined, r.error)
    const c = checkTables(r.body, { keys: this.deps.publicKeys() })
    if (!c.ok) return this.fail(undefined, 'bad_answer')
    this.tablesEpoch++ // PERF1 item 2: the tables (may have) changed: no earlier answer of any task is reused
    const t = c.tables
    return {
      kind: 'answer',
      // PERF1 (RULED 10 Dec 2026 by the team): the signature checked against the shipped keys: marked VERIFIED (guard/table-bounds.ts: a cut build bounds it by the hard floor, not the strict stand-in)
      out: markVerifiedTables({
        version: t.version, signature: String((r.body as { sig?: unknown }).sig ?? ''), floorClasses: t.floors_ask, neverLearn: t.never_learn,
        clickEffect: { effectStepKinds: t.click_effect.step_kinds, heldTypes: t.click_effect.held_types, shapeReasons: t.click_effect.shape_reasons, foreignReasons: t.click_effect.foreign_reasons, largeBodyBytes: t.click_effect.large_body_bytes },
      }),
    }
  }

  /** The method as the interface sees it: the answer, the local fallback for "not moved", or a failure the caller-side wrapper turns into its fail-closed value. */
  private async call(name: MethodName, input?: unknown): Promise<unknown> {
    const r = await this.raw(name, input)
    if (r.kind === 'answer') return r.out
    if (r.kind === 'not_moved') return (this.deps.fallback as unknown as Record<string, (i?: unknown) => Promise<unknown>>)[name]!(input)
    const row = METHODS[name] as MethodRow
    if (row.kind === 'wire') return row.failClosed() // the question model asks the person; a yes is never learned while the server cannot be asked
    throw new RemoteFailed(r.reason)
  }

  // kept for the shadow mode and the older tests: the two original calls with their outcome spelled out
  askRemote(i: AskInput): Promise<Remote<AskOutcome>> { return this.raw('ask', i) as Promise<Remote<AskOutcome>> }
  answeredRemote(i: AnswerNote): Promise<Remote<LearnOutcome>> { return this.raw('answered', i) as Promise<Remote<LearnOutcome>> }
}
