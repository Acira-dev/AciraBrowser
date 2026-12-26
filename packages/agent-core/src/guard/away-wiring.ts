// SPDX-License-Identifier: AGPL-3.0-only
// AWAY1: the away route of the composition (guard/wiring.ts), plan 4.4. It holds:
//   - the strict away client (guard/away-decision-client.ts), active while the link is away; a task is stopped on signs of an attack (typed reason `guard_away_attack`);
//   - the per-task question count: after AWAY_QUESTIONS questions asked in away mode in one task, the next would-be question (a step the away client asks about) is replaced by ONE offer:
//     pause this task until the connection is back (the step waits; Stop works at once; when the link is back the SAME step is decided by the normal checks) or keep going (the count restarts);
//   - the two chat status lines per task (`guard.away` when the task first decides in away mode, `guard.back` when the normal checks decide again): the lifecycle's own lines go through the same
//     filter, so a task never sees a line twice in a row nor the same line more than once a minute;
//   - the run's record of what was decided in away mode (typed counts only), for the receipt and the audit.
import { takeFailReasons } from './fail-reasons' // AWAY2
import { AWAY_ATTACK, type AwayDecisionNote, AwayDecisionClient, type AwayRoute, isNoServer } from './away-decision-client'
import type { AwayTable } from './away-table'
import { personWait } from './call'
import type { DecisionClient } from './decision-client'
import { currentTask } from './task-context'
import type { GuardLink } from './net/link'
import { AWAY_SHOW_MS } from './net/link'

/** questions asked in away mode in one task before the pause offer (plan 4.4 item 7) */
export const AWAY_QUESTIONS = 5
/**
 * LIMIT1 (c) (proposed 15 Dec 2026; the team named the idea, the number is mine): the pause offer also comes when the server has really been away this long (monotonic ms), even before the fifth question: a
 * longer outage is worth the person's choice, a short one is not. It never comes while the link is up (a call that only ran out of time is no outage).
 */
export const AWAY_OFFER_AFTER_MS = 30_000
const LINE_GAP_MS = 60_000
/** AWAY4: after a patient wait found no link, a gap that starts within this time of it is the same trouble flapping: it is only probed (`AWAY_PROBE_MS`), never given the whole wait again */
const AWAY_FLAP_MS = 60_000
const AWAY_PROBE_MS = 1500
const AWAY_BLIP_MS = 250
/**
 * FIX7 (REVIEW4 R4-04), RULED 10 Dec 2026 by the team: a task decides at most this many decisions in away mode (the server's decision ceiling: `max_server_decisions`, services/acira-guard/src/session/session.ts
 * DEFAULT_SETTINGS, 150 by the FIX5 ruling; the device bundle cannot import the server, so the number is named here and a test (services/acira-guard/test/wire/fix7-permit-expiry.test.ts) pins the two equal). The decision after
 * it stops the run like an expired permit (the existing expired sentence, `guard_expired`).
 */
export const AWAY_DECISION_CEILING = 150

/** LIMIT1 (b): `back` resolves when the link is back (or was never away): an offer that is still open then closes by itself and the task goes on */
export type AwayOffer = (runId: string, count: number, back?: Promise<void>) => Promise<{ choice: 'pause' | 'continue' | 'stopped'; signal?: AbortSignal }>
export interface AwayEnv {
  stopRun(runId: string, reason: string): void
  emit(runId: string, event: { type: 'notice'; level: 'info' | 'warn'; tpl: string }): void
  /** the one pause offer of a run (runtime/run-manager.ts `guardAwayOffer`); absent = no offer, the questions go on */
  offer?: AwayOffer
  /** the one live run, when exactly one is live: the LAST resort for a decision that names no task and runs in no task's context (FIX3: the runtime enters each run's context, guard/task-context.ts, so the count, the offer and the attack stop belong to the right task with parallel runs) */
  soleTask?(): string | undefined
  /** AWAY2: the link is back: questions that are open only because the server was away are withdrawn (runtime/run-manager.ts `withdrawAwayQuestions`); the steps are decided again when the model repeats them */
  onBack?(): void
  /** AWAY2: the Stop signal of a run (an aborted one for a run that is not there or has ended); ends a step's wait for the reconnect at once */
  stopSignalOf?(runId: string): AbortSignal | undefined
  /** AWAY3: drop the task's socket so its next call opens a fresh one (guard/net/connection.ts `reopen`) */
  reopenFor?(runId: string): void
  /** every live run (FIX3, R3-07): a sign of an attack that cannot be placed in ONE task stops all of them (strict), never nothing */
  liveTasks?(): readonly string[]
  now?: () => number
  /** FIX6 (R4-08): the clock of the status-line throttle (monotonic; default `performance.now()`): a gap between two lines is never a difference of wall-clock readings */
  monotonic?: () => number
  log?: (what: string, error?: unknown) => void
  /** FIX7 (R4-04): the number of away decisions one task may take (default `AWAY_DECISION_CEILING`) */
  decisionCeiling?: number
  /** CONN1: how long the server must have been away before the line says so (ms, default `AWAY_SHOW_MS`; 0 = at once) */
  awayShowMs?: number
  /** LIMIT1 (c): how long the server must have been away before the pause offer may come without five questions (ms, default `AWAY_OFFER_AFTER_MS`) */
  awayOfferAfterMs?: number
  /** FIX7 (R4-04): a task took its last away decision: the lifecycle stops it (once) */
  ceilingReached?(runId: string): void
  /** GUARD U9: the away table of the signed-in account's grant (null = no valid grant: every changing step is refused). Absent = the development build's built-in table (a cut build has none). */
  table?: () => AwayTable | null
}
/** What the composition (compose.ts) may add to the guard wiring's environment. */
export interface AwayWiringEnv { awayOffer?: AwayOffer; onBack?(): void; stopSignalOf?(runId: string): AbortSignal | undefined; reopenFor?(runId: string): void; soleTask?(): string | undefined; liveTasks?(): readonly string[]; decisionCeiling?: number }
/** What a task did in away mode (typed counts only): steps decided, questions asked, pauses taken. */
export interface AwaySummary { steps: number; questions: number; paused: number; /** AWAY2: content-free codes of what made a decision fail closed or be decided away (`fc:<reason>` for a failure with the connection up, `away:<why>` for the away rules), with counts: the next real run names the cause */ why?: Record<string, number> }

const taskIn = (i: unknown): string | undefined => {
  const t = (i as { taskId?: unknown } | null | undefined)?.taskId
  return typeof t === 'string' && t.length > 0 ? t : currentTask()
}

export function createAwayRoute(link: Pick<GuardLink, 'state' | 'on'> & Partial<Pick<GuardLink, 'unsay'>>, env: AwayEnv) {
  const mono = env.monotonic ?? (() => performance.now())
  const taskOf = (i: unknown): string | undefined => taskIn(i) ?? (() => { try { return env.soleTask?.() } catch { return undefined } })()
  const summary = new Map<string, AwaySummary & { count: number; decisions: number; held: number }>()
  const of = (id: string): AwaySummary & { count: number; decisions: number; held: number } => { let s = summary.get(id); if (!s) summary.set(id, (s = { steps: 0, questions: 0, paused: 0, count: 0, decisions: 0, held: 0 })); return s }
  const last = new Map<string, { tpl?: string; at: Record<string, number> }>()
  /** FIX3 (R3-06): the pause offer in progress, per task */
  const offers = new Map<string, Promise<Awaited<ReturnType<AwayOffer>>>>()

  /** the status lines of one run: never the same line twice in a row, never the same line twice within a minute */
  const show = (runId: string, ev: { type: 'notice'; level: 'info' | 'warn'; tpl: string }, opts?: { first?: true; now?: true }): void => {
    if (ev.tpl === 'guard.away' || ev.tpl === 'guard.back') {
      const l = last.get(runId) ?? { at: {} }
      last.set(runId, l)
      // FIX8 (OURS-4 of E2E1): a back line normally follows the away line of the same run. The one exception: the task that is STARTING when the server is found again (no task was open to be told): it has said nothing yet,
      // and the line is told once (`first`, only into a chat that has no status line of this kind yet)
      if (ev.tpl === 'guard.back' && l.tpl !== 'guard.away' && !(opts?.first === true && l.tpl === undefined)) return
      if (ev.tpl === 'guard.back' && opts?.first === true && l.tpl !== 'guard.away' && !toldThisGap) return // CONN1: the starting task is told "back" only for a gap whose away line was shown to someone
      if (ev.tpl === 'guard.away' && l.tpl === 'guard.away') return
      // FIX6 (REVIEW4 R4-08): the gap is measured on the MONOTONIC clock: a PC clock set back made `t - prev` negative and the line was silent until the clock caught up
      const t = mono()
      const prev = l.at[ev.tpl]
      if (prev !== undefined && t - prev < LINE_GAP_MS) return
      l.tpl = ev.tpl
      l.at[ev.tpl] = t
    }
    if (ev.tpl === 'guard.away') toldThisGap = true
    try { env.emit(runId, ev) } catch (e) { env.log?.('guard.awayNotice', e) }
  }
  // CONN1: the away line waits for the gap to outlast AWAY_SHOW_MS (measured from when the link went away); a link that is back by then shows nothing, and no "back" line follows a line that was never shown (the filter above).
  const showAfterMs = env.awayShowMs ?? AWAY_SHOW_MS
  let awayAt: number | undefined // on the route's own monotonic clock: when the link last went away (never a wall-clock difference)
  let toldThisGap = false // an away line was shown to someone during the current gap
  const deferred = new Map<string, ReturnType<typeof setTimeout>>()
  link.on((e) => {
    if (e.type === 'away') { awayAt = mono(); toldThisGap = false }
    else if (e.type === 'back' || e.type === 'online') {
      try { env.onBack?.() } catch (err) { env.log?.('guard.awayBack', err) } // AWAY2: questions raised only because the server was away are withdrawn
      awayAt = undefined; for (const t of deferred.values()) clearTimeout(t); deferred.clear()
      if (e.type === 'back' && !toldThisGap) { try { link.unsay?.() } catch { /* never breaks the link */ } } // a gap nobody was told about leaves no trace in the link's throttles
    }
  })
  const undefer = (runId: string): void => { const t = deferred.get(runId); if (t) { clearTimeout(t); deferred.delete(runId) } } // a run that has ended is told nothing later
  const emit = (runId: string, ev: { type: 'notice'; level: 'info' | 'warn'; tpl: string }, opts?: { first?: true; now?: true }): void => {
    if (ev.tpl === 'guard.away' && opts?.now !== true && showAfterMs > 0) {
      // a link that is away but whose `away` this route did not see (it was built after) counts from now; a decision made by the away rules while the link is NOT away (a call that timed out) is not a blip: shown at once
      if (awayAt === undefined && link.state() === 'away') awayAt = mono()
      const age = awayAt === undefined ? Number.POSITIVE_INFINITY : Math.max(0, mono() - awayAt)
      if (age < showAfterMs) {
        if (!deferred.has(runId)) {
          const t = setTimeout(() => { deferred.delete(runId); if (link.state() === 'away') show(runId, ev, opts) }, showAfterMs - age)
          ;(t as { unref?: () => void }).unref?.()
          deferred.set(runId, t)
        }
        return
      }
    }
    show(runId, ev, opts)
  }

  const onAttack = (id: string | undefined): void => {
      const taskId = id ?? taskOf(undefined)
      // FIX3 (R3-07): a sign of an attack that belongs to no identifiable task stops EVERY away task (the live runs, else the ones that decided in away mode): the step itself is blocked by the client either way
      const targets = taskId ? [taskId] : [...new Set([...(() => { try { return env.liveTasks?.() ?? [] } catch { return [] } })(), ...summary.keys()])]
      if (!taskId) env.log?.('guard.awayAttackUnplaced', targets.length)
      for (const t of targets) {
        try { env.stopRun(t, `guard_${AWAY_ATTACK}`) } catch (e) { env.log?.('guard.awayStop', e) }
      }
  }
  /**
   * LIMIT1 (f): the same strict rules WITHOUT the line to the person (no "can't be reached" line, no question toward the pause offer): the answer of a call that only waited too long in the send line (it is not
   * "no server"). A sign of an attack still stops the task: that is the rules' own answer, not a count.
   */
  // LIMIT2 (SEC-R28): ...but its decision IS counted (the task's decisions, steps, held requests and the stop at the ceiling), like any decision made without the server; only the notice to the person is left out
  let quietClient: AwayDecisionClient
  // LIMIT1 (h): one line per decision made without the server (why, where the call's time went, how long the line was): codes and numbers only, at most one a second per code (the rest is counted in `more`)
  const noted = new Map<string, { at: number; n: number }>()
  const decided = (i: AwayDecisionNote): void => {
    const t = mono()
    { const t0 = taskOf(undefined); if (t0) { const s0 = of(t0); const k = `away:${i.why}`; s0.why = { ...(s0.why ?? {}), [k]: ((s0.why ?? {})[k] ?? 0) + 1 } } }
    const l = noted.get(i.why) ?? { at: Number.NEGATIVE_INFINITY, n: 0 }
    l.n += 1
    if (t - l.at < 1000) { noted.set(i.why, l); return }
    noted.set(i.why, { at: t, n: 0 })
    env.log?.(`guard.away decision why=${i.why} call=${i.call} queue_ms=${i.queueMs} wire_ms=${i.wireMs} queue_len=${i.queueLen} more=${l.n - 1}`)
  }
  /**
   * LIMIT2 (SEC-R28): what every decision made without the server adds to the task's away counts (its decisions, steps and the page's held requests, apart) and the stop at the decision ceiling. The away client's
   * decisions and the quiet ones (a call that only waited too long in the send line) both go through here; the notice to the person is the away client's alone. Returns the task, or undefined when none is known.
   */
  const count = (id: string | undefined, method: string, held: boolean | undefined): string | undefined => {
    const taskId = id ?? taskOf(undefined)
    if (!taskId) return undefined
    if (awayAt === undefined && link.state() === 'away') awayAt = mono() // LIMIT1 (c): the time away is counted from the first decision made while it is away, when the route did not see the link go
    const s = of(taskId) // FIX3 (R3-07): the task is known as an away task from its first away decision (an attack that cannot be placed stops every one of them)
    if (method === 'step') s.steps++
    if (held === true) s.held++ // LIVE-FIX1 (14 Dec 2026, live: a page that asked 561 requests in 19 s ended its task with guard.expired): a decision the PAGE triggered is counted apart, as the server counts it (its own cap 600, PERF2/PERF3), and never against the task's own 150; away it is answered strictly (drop / ask), so there is nothing to stop
    else s.decisions++
    if (held !== true && s.decisions === (env.decisionCeiling ?? AWAY_DECISION_CEILING) + 1) { try { env.ceilingReached?.(taskId) } catch (e) { env.log?.('guard.awayCeiling', e) } } // FIX7 (R4-04): once, at the first decision over the ceiling
    return taskId
  }
  quietClient = new AwayDecisionClient({ ...(env.table ? { table: env.table } : {}), onAttack, onDecision: (id, method, held) => { count(id, method, held) } })
  const client = new AwayDecisionClient({
    ...(env.table ? { table: env.table } : {}),
    onAttack,
    onDecision: (id, method, held) => {
      const taskId = count(id, method, held)
      if (!taskId) return
      if (method === 'permit' && link.state() === 'away') startedAway.add(taskId)
      // LIMIT1 (a): a decision the PAGE triggered, taken while the link is up (a call that only ran out of time), says nothing to the person: nobody is asked about it and the server was not found away
      if (held === true && link.state() !== 'away') return
      // AWAY4 (fix10 "the grant is USED UP", broken by CONN1's 5 s wait): a task that STARTS while the link is away runs without the server from its first step: the person is told once at once, not only if the run lasts past 5 s
      emit(taskId, { type: 'notice', level: 'warn', tpl: 'guard.away' }, method === 'permit' && link.state() === 'away' ? { now: true } : undefined)
    },
  })

  /** resolves when the link is back, or when the run is stopped (false) */
  const untilBack = (signal: AbortSignal | undefined): Promise<boolean> => new Promise<boolean>((resolve) => {
    if (link.state() !== 'away') return resolve(true)
    if (signal?.aborted) return resolve(false)
    let off = (): void => undefined
    const onAbort = (): void => { off(); resolve(false) }
    off = link.on((e) => { if (e.type === 'back' || e.type === 'online') { off(); signal?.removeEventListener('abort', onAbort); resolve(true) } })
    signal?.addEventListener('abort', onAbort, { once: true })
  })

  /** AWAY2: true when the link is back now or comes back within `ms`; false when it is still away after that, or the run is stopped */
  // ONE wait per gap, counted from the first step that met it: a step that arrives later in the same gap waits only what is left (none after the bound), so a long outage never costs every step the whole wait
  const realNow = (): number => performance.now() // AWAY4: the wait is real time (its timer is): never the injected monotonic clock, which a host may hold still
  let lastAwayAt = Number.NEGATIVE_INFINITY
  /** a link that comes back within this long of going away is not yet "back": it is confirmed once it has stayed up for this long (a socket that reconnects for a few milliseconds and drops again is no server) */
  const isBlip = (): boolean => realNow() - lastAwayAt < AWAY_BLIP_MS
  let gapWaitFrom: number | undefined
  let gapBudget = 0 // AWAY4: the wait of THIS gap, fixed when the gap's first step meets it (the patient wait, or only a probe when the last patient wait found nothing a moment ago)
  let spentAt: number | undefined // AWAY4: when a patient wait last ended with the link still away
  /** AWAY4: tasks that STARTED while the link was away (their permit was the away rules'): the person began them knowing the server was not there, so no step of theirs waits for it (an offline task runs by the grant) */
  const startedAway = new Set<string>()
  const backWithin = (ms: number, stop?: AbortSignal, input?: unknown): Promise<'back' | 'away' | 'stopped'> => new Promise((resolve) => {
    if (stop?.aborted) return resolve('stopped') // Stop / take-over / the task's end first: nothing is waited for, nothing is decided
    if (link.state() !== 'away') return resolve('back')
    { const t = taskOf(input); if (t && startedAway.has(t)) return resolve('away') }
    if (gapWaitFrom === undefined) { gapWaitFrom = realNow(); gapBudget = spentAt !== undefined && gapWaitFrom - spentAt < AWAY_FLAP_MS ? Math.min(ms, AWAY_PROBE_MS) : ms }
    const left = gapBudget - (realNow() - gapWaitFrom)
    if (left <= 0) return resolve('away')
    let off = (): void => undefined
    const done = (r: 'back' | 'away' | 'stopped'): void => { off(); clearTimeout(timer); stop?.removeEventListener('abort', onStop); resolve(r) }
    const onStop = (): void => done('stopped')
    const timer = setTimeout(() => { if (gapBudget >= ms) spentAt = realNow(); done('away') }, left)
    ;(timer as { unref?: () => void }).unref?.()
    let settle: ReturnType<typeof setTimeout> | undefined
    const offLink = link.on((e) => {
      if (e.type === 'away') { if (settle) { clearTimeout(settle); settle = undefined }; return }
      if (e.type !== 'back' && e.type !== 'online') return
      if (!isBlip()) return done('back')
      if (settle) clearTimeout(settle)
      settle = setTimeout(() => { settle = undefined; if (link.state() !== 'away') done('back') }, AWAY_BLIP_MS)
      ;(settle as { unref?: () => void }).unref?.()
    })
    off = () => { offLink(); if (settle) clearTimeout(settle) }
    stop?.addEventListener('abort', onStop, { once: true })
  })
  let gapReset: ReturnType<typeof setTimeout> | undefined
  link.on((e) => {
    if (e.type === 'away') { lastAwayAt = realNow(); if (gapReset) { clearTimeout(gapReset); gapReset = undefined }; return }
    if (e.type !== 'back' && e.type !== 'online') return
    if (!isBlip()) { gapWaitFrom = undefined; return }
    // a blip does not end the gap (its wait goes on); a link that stays up does
    if (gapReset) clearTimeout(gapReset)
    gapReset = setTimeout(() => { gapReset = undefined; if (link.state() !== 'away') gapWaitFrom = undefined }, AWAY_BLIP_MS)
    ;(gapReset as { unref?: () => void }).unref?.()
  })

  const checkingAt = new Map<string, number>()
  const awayOpen = new Set<string>() // tasks that have an away question open (or had one): a normal answer from the server withdraws them
  const route: AwayRoute = {
    client,
    untilBack: backWithin,
    checking: (i: unknown) => { const t = taskOf(i); if (!t) return; const n = mono(); const p = checkingAt.get(t); if (p !== undefined && n - p < LINE_GAP_MS) return; checkingAt.set(t, n); try { env.emit(t, { type: 'notice', level: 'info', tpl: 'guard.checking' }) } catch (e) { env.log?.('guard.awayNotice', e) } },
    reopen: (i: unknown) => { const t = taskOf(i); if (t) env.reopenFor?.(t) },
    stopSignal: (i: unknown) => { const t = taskOf(i); return t ? env.stopSignalOf?.(t) : undefined },
    quiet: quietClient,
    decided,
    active: () => link.state() === 'away',
    onAway: (cb: () => void) => link.on((e) => { if (e.type === 'away') cb() }), // FIX11 (E2E2 3c): a call in flight when the server goes is decided by the away rules at once
    onBack: (cb: () => void) => link.on((e) => { if (e.type === 'back' || e.type === 'online') cb() }), // FIX11: the server came back inside the grace
    async after(name: keyof DecisionClient, input: unknown, out: unknown, normal: () => Promise<unknown>): Promise<unknown> {
      const taskId = taskOf(input)
      if (!taskId) return out
      const s = of(taskId)
      // LIMIT1 (a): a held PAGE request (the sentinel's or a held one's question) is never a question to the person: it neither forces the line nor counts toward the pause offer (REAL25: 161 of them raised "pause this task")
      const page = name === 'ask' && ((input as { facts?: { point?: unknown } } | null)?.facts?.point === 'sentinel' || (input as { facts?: { point?: unknown } } | null)?.facts?.point === 'held')
      if (!page && (name === 'ask' || name === 'step') && (out as { decision?: string }).decision === 'ask') awayOpen.add(taskId)
      if (!page && (name === 'ask' || name === 'step') && (out as { decision?: string }).decision === 'ask') emit(taskId, { type: 'notice', level: 'warn', tpl: 'guard.away' }, { now: true }) // CONN1: the person is asked because the server is away: the line says why, at once
      if (!page && name === 'ask' && (out as { decision?: string }).decision === 'ask') { s.questions++; s.count++ }
      if (name !== 'step' || (out as { decision?: string }).decision !== 'ask' || !env.offer) return out
      // LIMIT1 (b): "pause until it's back" is asked only while the server really is away (a call that merely ran out of time on a busy line is no outage: the question stands as an ordinary one)
      if (link.state() !== 'away') return out
      // LIMIT1 (c): and only after real questions to the person, or when the server has been away for a while
      if (awayAt === undefined) awayAt = mono() // the route was built after the link went away: counted from the first decision it saw
      if (s.count < AWAY_QUESTIONS && mono() - awayAt < (env.awayOfferAfterMs ?? AWAY_OFFER_AFTER_MS)) return out
      // the next would-be question: ONE offer instead. FIX3 (R3-06): the person's answer and the wait for the link are NOT under the decision timeout (personWait: the caller's clock stops while the person decides;
      // Stop still ends it at once), and parallel would-be questions of the same task share ONE offer (one card, one answer)
      let offer = offers.get(taskId)
      const mine = offer === undefined
      if (!offer) {
        // LIMIT1 (b): the offer closes by itself, and the task goes on, when the link is back before the person answered
        let stop = (): void => undefined
        const back = new Promise<void>((resolve) => { stop = link.on((e) => { if (e.type === 'back' || e.type === 'online') { resolve() } }) })
        const o = (async () => { try { const x = await env.offer!(taskId, s.count, back); s.count = 0; return x } finally { stop() } })()
        offer = o
        offers.set(taskId, o)
        void o.then(() => undefined, () => undefined).then(() => { if (offers.get(taskId) === o) offers.delete(taskId) })
      }
      let r: Awaited<ReturnType<AwayOffer>>
      try { r = await personWait(() => offer!) } catch (e) { env.log?.('guard.awayOffer', e); return out }
      if (r.choice === 'continue' && link.state() !== 'away') return awayCallNormal(normal, out) // LIMIT1 (b): the card closed because the link is back (or the person said "keep going" just as it came back): the step is decided again by the normal checks, never released by the card
      if (r.choice !== 'pause') return out // keep going (the count restarted) or the run was stopped: the step stays the away client's own verdict (an ordinary question, or nothing if stopped), never released by the offer's answer
      if (mine) s.paused++
      if (!(await personWait(() => untilBack(r.signal)))) return out
      // the link is back: the step is decided AGAIN, from scratch, by the normal checks (a failure again = the away answer, never an allow on a guess)
      return awayCallNormal(normal, out)
    },
    normalOk(input: unknown): void {
      const taskId = taskOf(input)
      // AWAY3: the server answered a live call while an away question of this task is still open (the link was never away, or is back): the question is withdrawn and the step, repeated, is decided by the real checks
      if (taskId && awayOpen.delete(taskId)) { try { env.onBack?.() } catch (e) { env.log?.('guard.awayBack', e) } }
      if (taskId && last.get(taskId)?.tpl === 'guard.away') emit(taskId, { type: 'notice', level: 'info', tpl: 'guard.back' })
    },
  }
  return {
    route,
    /** the lifecycle's status lines go through the same per-run filter */
    emit,
    /** typed counts of what a run decided in away mode (undefined = nothing) */
    awayOf(runId: string): AwaySummary | undefined {
      const s = summary.get(runId)
      summary.delete(runId) // read once, at the end of the run (like the server's receipt)
      startedAway.delete(runId)
      last.delete(runId); undefer(runId)
      const fc = takeFailReasons(runId) // AWAY2
      const why = { ...(s?.why ?? {}), ...Object.fromEntries(Object.entries(fc ?? {}).map(([k, n]) => [`fc:${k}`, n])) }
      const hasWhy = Object.keys(why).length > 0
      return (s && (s.steps > 0 || s.questions > 0)) || hasWhy ? { steps: s?.steps ?? 0, questions: s?.questions ?? 0, paused: s?.paused ?? 0, ...(hasWhy ? { why } : {}) } : undefined
    },
    forget(runId: string): void { startedAway.delete(runId); summary.delete(runId); last.delete(runId); undefer(runId) },
  }
}

async function awayCallNormal(normal: () => Promise<unknown>, fallback: unknown): Promise<unknown> {
  try { return await normal() } catch (e) { if (isNoServer(e)) return fallback; throw e }
}
