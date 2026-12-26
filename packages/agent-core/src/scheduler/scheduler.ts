// SPDX-License-Identifier: AGPL-3.0-only
// Scheduler: recurring tasks that run while Acira is open (F25). Store tables `schedules`, `schedule_runs`.
// 30 s tick (unref'd). A fire starts a run through R (`runtime.startRun`, principal {kind:'schedule'}), posture
// capped at `ask_first`, saved rules apply (the policy engine merges them). RULED 25 Dec 2026: a run the clock started
// stops ("needs you") at the first step that needs the person; Run now starts the person's own run, which asks. Missed runs (app closed at the due time) are flagged on launch with "Run now".
// Proposals from the agent (`propose_schedule`) become a card; nothing is ever saved automatically.

import { randomUUID } from 'node:crypto'
import type { Posture, Rule, RunEvent, RunState, Schedule, ScheduleRun, Skill, Store } from '../contracts'
import { systemClock, type Clock, type Logger, type RuntimePort, type SeedRule } from '../mcp/ports'
import { sanitizeText } from '../mcp/text'
import { endingOf } from '../runtime/end-why'
import { UNATTENDED_RULE } from '../runtime/unattended'
import { sayEnglish, say, sayId } from '../say'
import { carryableRules, toSeedRules, toSkillRules } from '../skills/service'
import { describeSpec, formatRrule, nextRunAfter, parseRrule, type ScheduleSpec, validateSpec } from './rrule'
import { systemTz, type TimeZoneLike } from './time'
import { readsAsWritten, taskTextOf } from './written'

export const TICK_MS = 30_000
/** Overdue by less than this at launch: fire now instead of calling it missed. */
export const LAUNCH_GRACE_MS = 5 * 60_000
export const RUN_HISTORY_KEPT = 50
/**
 * Q-REL (board finding 2): a due run that finds every run slot taken (`too_many_runs`) is not dropped. It stays `pending` (note 'busy'),
 * is retried on every tick, oldest first, and only after this long is it marked missed, with a notification and "Run now".
 */
export const SLOT_WAIT_MS = 2 * 60 * 60_000
/** REVIEW O1: the most a run that came due while the computer slept may be late and still start on waking (and never more than one period of its schedule). */
export const LATE_WAKE_MAX_MS = 2 * 60 * 60_000

function isRunCapError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'too_many_runs'
}

/** review U12: the safety server's refusal of a start (guard/task-lifecycle.ts GuardTaskRefused, code `guard_<reason>`); `passes`: it goes away by itself (the server is away or not ready yet). */
function guardRefusalOf(e: unknown): { passes: boolean; why: string } | undefined {
  const code = !!e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined
  if (typeof code !== 'string' || !code.startsWith('guard_')) return undefined
  return { passes: code === 'guard_away_limit' || code === 'guard_unavailable', why: sanitizeText(String((e as Error).message ?? ''), { max: 200 }) }
}

/**
 * RULED 25 Dec 2026 (review round, finding 5): why a run the person started could not start now. It is never queued and leaves no record: they are told where they pressed (the panel words it from `why` and `reason`).
 * `reason`: the safety server's own typed refusal of a start (`none_left`, `signin_required`, ...), when `why` is 'refused'.
 */
export interface NotNow {
  why: 'busy' | 'away' | 'refused' | 'paused' | 'no_window' | 'error'
  reason?: string
}
const NOT_NOW_LINE: Record<NotNow['why'], string> = {
  busy: 'This could not start now: other tasks are still running. Try again when one of them has finished.',
  away: "This could not start now: Acira's safety check could not be reached. Nothing was done. Try again in a moment.",
  refused: 'This could not start now.',
  paused: 'This could not start now: the agent is paused.',
  no_window: 'This could not start now: Acira has no window open to work in.',
  error: 'This could not start now. Try again in a moment.',
}
function notNowOf(e: unknown): NotNow & { said?: string } {
  const code = !!e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined
  if (code === 'paused') return { why: 'paused' }
  if (isRunCapError(e) || code === 'guard_too_many_running') return { why: 'busy' }
  const refused = guardRefusalOf(e)
  if (refused?.passes) return { why: 'away' }
  if (refused) return { why: 'refused', reason: String(code).slice('guard_'.length), ...(refused.why ? { said: refused.why } : {}) }
  return { why: 'error' }
}

/** RULED 25 Dec 2026 (F7): the most a schedule's name and task text may hold. What the person saves over it is refused in words, never cut without a word. */
export const TITLE_MAX = 120
export const PROMPT_MAX = 8000
function checkLengths(title: string | undefined, prompt: string | undefined): void {
  if (title !== undefined && title.trim().length > TITLE_MAX) throw new ScheduleError('invalid_schedule', `The name is too long: at most ${TITLE_MAX} characters.`)
  if (prompt !== undefined && prompt.trim().length > PROMPT_MAX) throw new ScheduleError('invalid_schedule', `The task text is too long: at most ${PROMPT_MAX.toLocaleString('en-US')} characters.`)
}

export function capPosture(p: Posture | undefined): Posture {
  if (p === 'read_only') return 'read_only'
  // Unattended runs never skip confirmations.
  return 'ask_first'
}

export interface ScheduleInput {
  id?: string
  title: string
  prompt: string
  /** Either a parsed spec or an rrule string in the supported subset. */
  spec?: ScheduleSpec
  rrule?: string
  profileId: string
  posture?: Posture
  skillId?: string
  chatId?: string
  enabled?: boolean
  /** Who wrote the task text (S3 / SC-12). Default 'user' (typed in Settings). */
  provenance?: Schedule['provenance']
  promptConfirmedAt?: number
}

export interface ScheduleView extends Schedule {
  /** Template-rendered, e.g. "Every weekday at 08:00". */
  description: string
  /** RULED 25 Dec 2026 (R3): a last run that needs the person says which step (see RunNeeds). */
  lastRun?: ScheduleRun & { needs?: RunNeeds }
  /** RULED 25 Dec 2026 (F5): a one-time task whose time has passed: there is nothing to resume (it can be edited to a new date, or deleted). */
  over?: true
  /** Template-rendered provenance line for the list: who wrote the task and whether the person confirmed it. */
  provenanceLine: string
}

/** The words Settings > Schedules shows next to a task (never page text). */
export function provenanceLine(s: Pick<Schedule, 'provenance' | 'promptConfirmedAt' | 'skillId'>): string {
  const p = s.provenance ?? 'user'
  if (p === 'user' || s.skillId) return 'Written by you.'
  if (!s.promptConfirmedAt) return 'Written by the agent. Not confirmed yet: it will not run until you confirm the exact text.'
  return p === 'untrusted'
    ? 'Proposed by the agent after it read web pages. You confirmed the text; it runs read-only. Edit the text to make it your own.'
    : 'Proposed by the agent. You confirmed the exact text.'
}

/**
 * RULED 25 Dec 2026 (R3): the step a run stopped at because it needs the person, from the run's own stored step row (rule id 'unattended.no_person'): the kind of action, or what the page asked
 * for, and the site. Closed words and a host name only: never the page's text, a control's name or anything the model wrote. The panel words it in the person's language.
 */
export interface RunNeeds {
  cls?: string
  help?: 'login' | '2fa' | 'captcha' | 'card_code' | 'account' | 'plan' | 'other'
  site?: string
}
const HELP_LINE: Record<NonNullable<RunNeeds['help']>, string> = {
  login: 'it stopped at a page that asks you to sign in',
  '2fa': 'it stopped at a page that asks for a code',
  captcha: 'it stopped at a check only a person can do',
  card_code: 'it stopped at a payment that asks for the code on your card',
  account: 'it stopped because it needs one of your other accounts',
  plan: 'it stopped because its plan needs your OK',
  other: 'it stopped at a step only you can do',
}
/** The words of each limit; which runs ended at one is decided in runtime/end-why.ts endingOf alone (RULED 25 Dec 2026, review round, finding 8: this file kept a list of its own, which missed a run cut short after failed steps). */
const LIMIT_LINE: Record<NonNullable<ScheduleRun['limit']>, string> = {
  plan: "Paused at a limit: your plan's credits are used up.",
  cost: 'Paused at a limit: it reached the spending limit you set.',
  long: 'Paused at a limit: it ran long, so Acira stopped it for you to check.',
  stuck: 'It stopped early because its steps kept failing. Open it to check what was done.',
}
/** RULED 25 Dec 2026 (review round, finding 11): a step could not be checked and nobody was there to ask: the person is not needed for that step, and the run is not done. */
const AWAY_LINE = "Acira's safety check could not be reached, so it stopped before a step it could not check. Nothing after that was done."

/** One past run of a schedule, as Settings > Schedules lists it. `line` is words made from numbers and states (never page text). */
export interface RunHistoryRow {
  id: string
  runId?: string
  chatId?: string
  dueAt: number
  startedAt?: number
  status: ScheduleRun['status']
  /** RULED 25 Dec 2026 (R1): the person pressed Run now. */
  attended?: true
  /** RULED 25 Dec 2026 (R3): what a 'needs_you' run stopped at, and which limit a 'limit' run reached. */
  needs?: RunNeeds
  limit?: ScheduleRun['limit']
  /** RULED 25 Dec 2026: status 'error': Acira was closed while it was working (F12); a step could not be checked because the safety server was away (review round, finding 11). Status 'missed': skipped because the run
   *  before it was waiting for the person (small a). */
  note?: 'closed' | 'away' | 'overlap_waiting'
  line: string
}

/** RULED 25 Dec 2026 (F12): newest first by when a run really started (one that never started: when it was due). */
const byStart = (a: ScheduleRun, b: ScheduleRun): number => (b.startedAt ?? b.dueAt) - (a.startedAt ?? a.dueAt)
/** A web origin's host name, or nothing (a stored value that is not a web address names no site). */
function hostOf(origin: string | undefined): string | undefined {
  try {
    const u = new URL(origin ?? '')
    return /^https?:$/.test(u.protocol) ? u.hostname.slice(0, 120) || undefined : undefined
  } catch {
    return undefined
  }
}
/** RULED 25 Dec 2026 (R3): the English line of a run that needs the person (the panel words it itself from `needs`). */
function needsLine(n: RunNeeds | undefined): string {
  const cls = n?.cls ? sayId('say.class.', n.cls) : undefined
  const about = [...(cls ? [sayEnglish(say(cls))] : []), ...(n?.site ? [n.site] : [])].join(', ')
  return `Needs you: ${n?.help ? HELP_LINE[n.help] : 'it stopped before a step that needs your OK'}${about ? ` (${about})` : ''}. Nothing after that step was done.`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
function seconds(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}

export interface SkillLookup {
  get(id: string): Skill | undefined
  /** A taught skill with required values cannot run unattended until it is copied with them filled in. */
  needsValues?(id: string): boolean
  /** Agent review 2 (U2): the skill's text is Acira's own (a built-in skill added to My skills, filled with the person's values), never a file somebody else made. */
  builtIn?(id: string): boolean
}

export interface LoginItemPort {
  setLoginItem(enabled: boolean): void | Promise<void>
}

/** Plan cap on schedules turned on at once (R/compose, from the account's entitlements). Absent => unlimited. */
export interface SchedulerLimits {
  maxEnabled(): number
}

export interface SchedulerDeps {
  limits?: SchedulerLimits
  store: Store
  runtime: RuntimePort
  clock?: Clock
  tz?: TimeZoneLike
  skills?: SkillLookup
  loginItem?: LoginItemPort
  /** False while the browser has no window a task could open a page in (a Mac app left running with every window closed). Absent = it always can. */
  canOpenPages?: () => boolean
  log?: Logger
  tickMs?: number
  /** C's guard.scrub: registered secrets are masked in the title and prompt before the card is shown and before storage. */
  scrub?: (text: string) => string
}

export class ScheduleError extends Error {
  constructor(
    readonly code: 'invalid_schedule' | 'not_found' | 'unknown_skill' | 'plan_limit' | 'confirmation_required' | /** RULED 25 Dec 2026 (review round, finding 5) */ 'could_not_start',
    message: string,
    /** plan_limit: the cap that was reached. */
    readonly max?: number,
    /** could_not_start: why (NotNow). */
    readonly notNow?: NotNow,
  ) {
    super(message)
  }
}

interface Proposal {
  proposalId: string
  schedule: Schedule
  runId: string
  chatId: string
}

interface SettingsRow {
  id: string
  enabled?: boolean
}

const TERMINAL = new Set(['done', 'error', 'stopped', 'interrupted'])
/** RULED 25 Dec 2026 (review round, small a): a run in one of these waits for the person: its plan card, a question, or a page it handed over. */
const WAITS_FOR_PERSON: ReadonlySet<RunState> = new Set<RunState>(['awaiting_rules', 'awaiting_approval', 'user_control'])

export class Scheduler {
  private readonly clock: Clock
  private readonly tz: TimeZoneLike
  private timer?: ReturnType<typeof setInterval>
  private unsub?: () => void
  private ticking = false
  private readonly proposals = new Map<string, Proposal>()
  /** runId -> scheduleRun id, for status updates when the run reaches a terminal state. */
  private readonly live = new Map<string, string>()
  /** RULED 25 Dec 2026 (R3): why a live run is stopping (the end code its `stopping` event named) and the limit its notice named, read at its end. */
  private readonly stopWhy = new Map<string, string>()
  private readonly limitOf = new Map<string, string>()
  /** RULED 25 Dec 2026 (review round, small a): the state each run that is going was last in (also before it is known here as a schedule's run: its first question can come that early). */
  private readonly stateOf = new Map<string, RunState>()
  /**
   * Beta 15 (25 Dec 2026): schedule id -> a start of that task that is under way (the runtime has not answered yet; it waits for the safety server). Until it answers the run is in no list, so a second
   * press on Run now, or the clock beside a press, started the same task twice. The promise ends when the start has answered, whatever the answer; it never fails.
   */
  private readonly starting = new Map<string, Promise<void>>()

  constructor(private readonly deps: SchedulerDeps) {
    this.clock = deps.clock ?? systemClock
    this.tz = deps.tz ?? systemTz
  }

  private schedules() {
    return this.deps.store.repo<Schedule>('schedules')
  }
  private runs() {
    return this.deps.store.repo<ScheduleRun>('schedule_runs')
  }

  // ---------------------------------------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------------------------------------

  /** Reconciles missed runs, then ticks every 30 s while the app is open. */
  async start(): Promise<void> {
    if (this.timer) return
    this.unsub = this.deps.runtime.onEvent((e) => this.onRunEvent(e))
    // Runs that were "running" when the app last closed did not finish: mark them interrupted.
    for (const r of this.runs().list()) if (r.status === 'running') this.runs().put({ ...r, status: 'error', note: 'closed' }) // RULED 25 Dec 2026 (F12): and it says so
    await this.reconcileOnLaunch()
    this.timer = setInterval(() => void this.tick(), this.deps.tickMs ?? TICK_MS)
    this.timer.unref?.()
    await this.syncLoginItem()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.unsub?.()
    this.unsub = undefined
  }

  /** Missed runs on launch: overdue beyond the grace window -> `schedule.missed` (with Run now), then re-arm. */
  async reconcileOnLaunch(): Promise<void> {
    const now = this.clock.now()
    for (const s of this.schedules().list()) {
      if (!s.enabled || s.nextRunAt > now) continue
      if (now - s.nextRunAt <= LAUNCH_GRACE_MS) continue // the normal tick fires it
      this.recordMissed(s, now)
    }
    this.trimHistory()
  }

  /**
   * The due time passed while nobody could run it (Acira closed, or the computer asleep): a `missed` record with "Run now", the next occurrence armed. Never a silent run hours late: a
   * launch after the due time and a wake-up from sleep behave the same.
   */
  private recordMissed(s: Schedule, now: number, why: 'closed' | 'asleep' = 'closed'): void {
    const run: ScheduleRun = { id: `srun_${randomUUID()}`, scheduleId: s.id, dueAt: s.nextRunAt, status: 'missed', ...(why === 'asleep' ? { note: 'asleep' as const } : {}) }
    this.runs().put(run)
    this.deps.runtime.emit({ type: 'schedule.missed', runId: '', chatId: s.chatId ?? '', scheduleId: s.id, title: s.title, reason: why })
    this.rearm(s, now, run.dueAt)
  }

  /** Fires every enabled schedule that is due. Safe to call concurrently (a tick in flight wins). */
  async tick(): Promise<number> {
    if (this.ticking) return 0
    this.ticking = true
    try {
      const now = this.clock.now()
      let fired = 0
      // Q-REL: runs that waited for a free slot go first (oldest due first), then the ones due now
      fired += await this.retryWaiting(now)
      for (const listed of this.schedules().list()) {
        await this.starting.get(listed.id) // a start of this task the person pressed is under way: it is looked at when that has answered (then its run counts as the run before, or the clock starts it)
        // each start below waits for its run to be created: a schedule the person deleted, switched off or edited meanwhile is read again here, never fired from the copy listed before (its re-arm wrote that
        // old copy back: a deleted schedule came back and ran, a switched-off one was on again, an edit was lost)
        const fresh = this.schedules().get(listed.id)
        // O2 (RULED 17 Dec 2026 by the team): armed while the clock was far ahead, then the clock was corrected: the stored due time is beyond the occurrence after the next one, so it is armed from now again
        const s = fresh && fresh.enabled && fresh.nextRunAt > now ? this.rearmIfAhead(fresh, now) : fresh
        if (s && s.enabled && s.nextRunAt <= now) {
          // SEC-REAL-2: the computer slept through the due time (this tick runs every 30 s, so a tick this late can only be a wake-up): missed + Run now, like a launch after the due time
          let late = false
          if (now - s.nextRunAt > LAUNCH_GRACE_MS) {
            // REVIEW O1 (RULED 19 Dec 2026 by the team, the founder's automation goal): a short sleep runs on waking, said as late in its history; a longer one stays missed with Run now
            if (now - s.nextRunAt > this.lateBoundMs(s)) {
              this.recordMissed(s, now, 'asleep')
              continue
            }
            late = true
          }
          const out = await this.fire(s, s.nextRunAt, undefined, late ? { note: 'late' } : {})
          // Q-REL: a run that has to wait for a slot is not counted as fired (it is retried by retryWaiting)
          if (out.status !== 'pending' && out.note !== 'no_window') fired++
        }
      }
      return fired
    } finally {
      this.ticking = false
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Fire
  // ---------------------------------------------------------------------------------------------------------

  /** A check that cannot answer counts as no: a run is never used up on a guess. */
  private hasWindow(): boolean {
    try {
      return this.deps.canOpenPages?.() !== false
    } catch {
      return false
    }
  }

  /** REVIEW O1: how late a run that came due while the computer slept may still start on waking: one period of the schedule, and never more than LATE_WAKE_MAX_MS (a one-off: that maximum). */
  private lateBoundMs(s: Schedule): number {
    const spec = parseRrule(s.rrule)
    const after = spec ? nextRunAfter(spec, s.nextRunAt, this.tz) : undefined
    const period = after !== undefined && after > s.nextRunAt ? after - s.nextRunAt : LATE_WAKE_MAX_MS
    return Math.min(period, LATE_WAKE_MAX_MS)
  }

  /**
   * 14.12 clarity (founder 23 Dec: "how schedules actually work"): the chat a run of this schedule posts into, as ChatGPT's and Gemini's scheduled tasks do. Only the schedule's own chat, and
   * only while it still exists, names the schedule's profile as its own, is not a read-only archive and has no run going (two runs never interleave in one chat). Otherwise undefined: the run takes
   * a chat of its own, as before.
   */
  private homeChatOf(s: Schedule): string | undefined {
    if (!s.chatId) return undefined
    try {
      const row = this.deps.store.repo<{ id: string; homeProfileId?: string; readOnly?: boolean }>('chats').get(s.chatId)
      if (!row || row.readOnly === true) return undefined
      if (row.homeProfileId !== s.profileId) return undefined // review CL-2: fail closed, a chat that names no profile is never the schedule's
      if (this.deps.runtime.chatBusy?.(s.chatId) === true) return undefined
      return s.chatId
    } catch {
      return undefined
    }
  }

  /** 14.12 clarity: a schedule with no chat yet (made with the form) or whose chat is gone makes the chat of this run its own. A run that went elsewhere because its chat was busy moves nothing. */
  private keepChat(scheduleId: string, home: string | undefined, started: string): void {
    if (home || !started) return
    const cur = this.schedules().get(scheduleId)
    if (!cur || cur.chatId === started) return
    if (cur.chatId) {
      let gone = false
      try {
        const row = this.deps.store.repo<{ id: string; readOnly?: boolean }>('chats').get(cur.chatId)
        gone = !row || row.readOnly === true
      } catch {
        gone = false
      }
      if (!gone) return
    }
    this.schedules().put({ ...cur, chatId: started })
  }

  /** O2: a due time more than one period ahead of now (later than the occurrence after the next one) came from a clock that was wrong when it was armed: the next occurrence after now replaces it. */
  private rearmIfAhead(s: Schedule, now: number): Schedule {
    const spec = parseRrule(s.rrule)
    const next = spec ? nextRunAfter(spec, now, this.tz) : undefined
    const after = spec && next !== undefined ? nextRunAfter(spec, next, this.tz) : undefined
    if (next === undefined || after === undefined || s.nextRunAt <= after) return s
    this.deps.log?.('warn', 'schedule re-armed: its next time was set while the clock was ahead', { scheduleId: s.id })
    const updated: Schedule = { ...s, nextRunAt: next }
    this.schedules().put(updated)
    return updated
  }

  /** Sets the next due time (or disables a finished one-off) BEFORE starting the run, so a slow start cannot double-fire. */
  private rearm(s: Schedule, now: number, firedDueAt: number): Schedule {
    const spec = parseRrule(s.rrule)
    const next = spec ? nextRunAfter(spec, Math.max(now, firedDueAt), this.tz) : undefined
    const updated: Schedule = next === undefined ? { ...s, enabled: false } : { ...s, nextRunAt: next }
    this.schedules().put(updated)
    return updated
  }

  private async fire(s: Schedule, dueAt: number, existing?: ScheduleRun, opts: { rearm?: boolean; /** REVIEW O1: it starts late, after a sleep */ note?: 'late'; /** RULED 25 Dec 2026 (R1): the person pressed Run now: their own run, with them present */ attended?: boolean } = {}): Promise<ScheduleRun> {
    const now = this.clock.now()
    // a retry of a run that waited for a slot was re-armed when it first came due (rearming again could skip an occurrence)
    const armed = opts.rearm !== false ? this.rearm(s, now, dueAt) : undefined
    const { note: _note, attended: _attended, ...prior } = existing ?? ({} as Partial<ScheduleRun>)
    const attended = opts.attended ? { attended: true as const } : {}
    const run: ScheduleRun = existing
      ? { ...(prior as ScheduleRun), startedAt: now, status: 'running', ...attended }
      : { id: `srun_${randomUUID()}`, scheduleId: s.id, dueAt, startedAt: now, status: 'running', ...(opts.note ? { note: opts.note } : {}), ...attended }

    // Overlap: the previous run of the same schedule is still going -> skip, record it as missed.
    const busy = this.runs()
      .list({ scheduleId: s.id })
      .find((r) => r.id !== run.id && r.status === 'running' && r.runId && this.live.has(r.runId))
    // a start of this same task that has not answered yet counts as its run (the callers wait for it first; this holds for a caller that did not)
    if (busy || this.starting.has(s.id)) {
      const waits = busy ? WAITS_FOR_PERSON.has(this.stateOf.get(busy.runId!) ?? 'running') : false
      // Agent review 2 (U3): not "missed while Acira was closed": the run before it is still doing this task. Recorded with its own reason, never offered as a missed run to start again.
      const skipped: ScheduleRun = { ...run, startedAt: undefined, status: 'missed', note: waits ? 'overlap_waiting' : 'overlap' }
      this.runs().put(skipped)
      return skipped
    }

    // SC-12: text the AGENT wrote is run as the person's words only after they confirmed it. An unconfirmed one does not run.
    if ((s.provenance === 'model' || s.provenance === 'untrusted') && !s.promptConfirmedAt && !s.skillId) {
      this.deps.log?.('warn', 'schedule not run: its task text was never confirmed', { scheduleId: s.id })
      const skipped: ScheduleRun = { ...run, startedAt: undefined, status: 'missed', note: 'unconfirmed' }
      this.runs().put(skipped)
      return skipped
    }
    let seedRules: SeedRule[] = []
    let prompt = s.prompt
    let startUrl: string | undefined
    let fromSkill = false // SKILL2
    let posture = capPosture(s.posture)
    // A task proposed after the agent read web pages never acts: read-only until the person makes the text their own by editing it.
    if (s.provenance === 'untrusted' && !s.skillId) posture = 'read_only'
    // REVIEW O2: the plan the person approved on the proposing chat's card (a plain schedule; a skill brings its own rules below)
    if (!s.skillId && s.taskRules?.length && posture !== 'read_only') seedRules = toSeedRules(s.taskRules)
    if (s.skillId) {
      const skill = this.deps.skills?.get(s.skillId)
      if (skill) {
        seedRules = toSeedRules(skill.taskRules)
        prompt = skill.prompt
        startUrl = skill.startUrl
        fromSkill = true
        if (skill.posture === 'read_only') posture = 'read_only'
      }
    }
    // Agent review 2 (U1, U2): the task text the person wrote (typed in Settings, or the agent's text they confirmed word for word) or Acira's own built-in skill text is read like the same
    // words written as one paragraph in the chat, never as pasted material by its line breaks alone (scheduler/written.ts). An agent text proposed after it read pages, an imported or a
    // taught skill and a skill saved from a chat keep the length rule (their words may be someone else's).
    const ownText = fromSkill ? this.deps.skills?.builtIn?.(s.skillId!) === true : (s.provenance ?? 'user') === 'user' || (s.provenance === 'model' && !!s.promptConfirmedAt)
    const typed = ownText && readsAsWritten(taskTextOf(prompt, startUrl))
    // No window to work in: a run started now could open no page. It is kept as missed, with the reason, a notice and "Run now".
    if (!this.hasWindow()) {
      if (opts.attended) throw this.couldNotStart(s, run, existing, armed, { why: 'no_window' })
      this.deps.log?.('warn', 'schedule missed: no browser window to work in', { scheduleId: s.id })
      const missed: ScheduleRun = { ...run, startedAt: undefined, status: 'missed', note: 'no_window' }
      this.runs().put(missed)
      this.deps.runtime.emit({ type: 'schedule.missed', runId: '', chatId: s.chatId ?? '', scheduleId: s.id, title: s.title, reason: 'no_window' })
      return missed
    }
    this.runs().put(run)
    const home = this.homeChatOf(s)
    let answered = (): void => undefined
    this.starting.set(s.id, new Promise<void>((resolve) => { answered = resolve }))
    try {
      const started = await this.deps.runtime.startRun({
        // RULED 25 Dec 2026 (R1): only a run the clock started by itself is unattended. Run now is the person's own run (principal 'agent': it asks exactly like a chat task), clean and in the same chat
        ...(opts.attended ? { principal: { kind: 'agent' as const, chatId: home ?? `chat_${randomUUID()}` }, attendedSchedule: s.id } : { principal: { kind: 'schedule' as const, scheduleId: s.id } }),
        prompt,
        profileId: s.profileId,
        posture,
        seedRules,
        skillId: s.skillId,
        ...(fromSkill ? { typedWords: [] } : {}), // SKILL2: a schedule that runs a skill: the skill's text is not the person's words
        ...(typed ? { typed: true } : {}), // agent review 2 (U1, U2): read as written, see above
        startUrl,
        title: s.title,
        ...(home ? { chatId: home } : {}), // 14.12 clarity: into the schedule's own chat (it reads nothing of it)
      })
      this.keepChat(s.id, home, started.chatId)
      const withRun: ScheduleRun = { ...run, runId: started.runId }
      this.runs().put(withRun)
      this.live.set(started.runId, run.id)
      this.deps.runtime.emit({ type: 'schedule.fired', runId: started.runId, chatId: started.chatId, scheduleId: s.id, ...attended })
      return withRun
    } catch (e) {
      if (opts.attended) throw this.couldNotStart(s, run, existing, armed, notNowOf(e))
      // ENTERPRISE control 3a: the agent is paused (kill switch): the fire is recorded as missed, never retried by itself
      if ((e as { code?: string } | undefined)?.code === 'paused') {
        const paused: ScheduleRun = { ...run, startedAt: undefined, status: 'missed', note: 'paused' }
        this.runs().put(paused)
        return paused
      }
      // review U12: the safety server refused the start. Away / not ready: wait and retry every tick like a slot wait (never a silent error); any other refusal: missed at once, with its sentence and Run now
      const refused = guardRefusalOf(e)
      if (refused) {
        if (!this.runs().get(run.id)) return { ...run, startedAt: undefined, status: 'missed' }
        if (refused.passes) {
          const waiting: ScheduleRun = { ...run, startedAt: undefined, status: 'pending', note: 'away', ...(refused.why ? { why: refused.why } : {}) }
          this.runs().put(waiting)
          if (existing?.note !== 'away') this.deps.log?.('warn', 'schedule waiting for the safety server', { scheduleId: s.id })
          return waiting
        }
        const missed: ScheduleRun = { ...run, startedAt: undefined, status: 'missed', note: 'refused', ...(refused.why ? { why: refused.why } : {}) }
        this.runs().put(missed)
        this.deps.log?.('warn', 'schedule start refused by the safety server', { scheduleId: s.id })
        this.deps.runtime.emit({ type: 'schedule.missed', runId: '', chatId: s.chatId ?? '', scheduleId: s.id, title: s.title, reason: 'refused' })
        return missed
      }
      // Q-REL: every run slot is taken (the cap of tasks is working): wait for one instead of dropping this run
      if (isRunCapError(e)) {
        // switched off while this start was being tried: nothing is left waiting
        if (!this.runs().get(run.id)) return { ...run, startedAt: undefined, status: 'missed' }
        const waiting: ScheduleRun = { ...run, startedAt: undefined, status: 'pending', note: 'busy' } // (only a run of the clock gets here: one the person started is never queued, see couldNotStart)
        this.runs().put(waiting)
        if (existing?.note !== 'busy') this.deps.log?.('warn', 'schedule waiting for a free run slot', { scheduleId: s.id })
        return waiting
      }
      this.deps.log?.('error', 'schedule start failed', { scheduleId: s.id, error: e instanceof Error ? e.name : 'unknown' })
      const failed: ScheduleRun = { ...run, status: 'error' }
      this.runs().put(failed)
      return failed
    } finally {
      this.starting.delete(s.id)
      answered()
    }
  }

  /**
   * RULED 25 Dec 2026 (review round, finding 5): a run the person started could not start: nothing waits, nothing is recorded and nothing starts later on its behalf. A missed run they pressed stays offered as it was,
   * and the schedule's own next time is what it was before the press (an occurrence just due is still the clock's to start). The caller throws what this returns: the person reads it where they pressed.
   */
  private couldNotStart(s: Schedule, run: ScheduleRun, existing: ScheduleRun | undefined, armed: Schedule | undefined, notNow: NotNow & { said?: string }): ScheduleError {
    const { said, ...why } = notNow
    if (existing) this.runs().put(existing)
    else this.runs().delete(run.id)
    const cur = this.schedules().get(s.id)
    if (cur && armed && cur.nextRunAt === armed.nextRunAt && cur.enabled === armed.enabled) this.schedules().put({ ...cur, nextRunAt: s.nextRunAt, enabled: s.enabled })
    this.deps.log?.('warn', 'schedule not started: the person was told', { scheduleId: s.id, why: why.why })
    return new ScheduleError('could_not_start', said ? `This could not start now: ${said}` : NOT_NOW_LINE[why.why], undefined, why)
  }

  /**
   * Q-REL: retries the runs that are waiting for a free run slot (oldest due first). One that waited longer than SLOT_WAIT_MS becomes
   * `missed` (note 'busy'): `schedule.missed` reaches the panel (Run now) and an OS / phone notification says why. Returns how many started.
   */
  private async retryWaiting(now: number): Promise<number> {
    const waiting = this.runs()
      .list({ status: 'pending' })
      .filter((r) => r.note === 'busy' || r.note === 'away') // review U12: a start the safety server's absence refused waits the same way
      .sort((a, b) => a.dueAt - b.dueAt)
    let started = 0
    for (const r of waiting) {
      await this.starting.get(r.scheduleId) // (as in tick: a start of this task the person pressed is under way)
      if (!this.runs().get(r.id)) continue // dropped while an earlier one was being started (its schedule was switched off)
      const s = this.schedules().get(r.scheduleId)
      if (!s) {
        this.runs().delete(r.id) // the schedule was deleted meanwhile
        continue
      }
      if (now - r.dueAt > SLOT_WAIT_MS) {
        const why = r.note === 'away' ? 'away' : 'busy'
        this.runs().put({ ...r, status: 'missed', note: why })
        this.deps.log?.('warn', why === 'away' ? 'schedule missed: the safety server could not be reached in time' : 'schedule missed: no free run slot in time', { scheduleId: s.id })
        this.deps.runtime.emit({ type: 'schedule.missed', runId: '', chatId: s.chatId ?? '', scheduleId: s.id, title: s.title, reason: why })
        continue
      }
      const out = await this.fire(s, r.dueAt, r, { rearm: false })
      if (out.status === 'running') started++
      else if (out.status === 'pending') break // still no slot: the later ones would fail the same way
    }
    return started
  }

  private onRunEvent(e: RunEvent): void {
    if (e.type === 'run.state') { if (TERMINAL.has(e.state)) this.stateOf.delete(e.runId); else this.stateOf.set(e.runId, e.state) }
    if (!this.live.has(e.runId)) return
    // RULED 25 Dec 2026 (R3): how it ended stands on its last state event; a runtime that does not say it there (an adapter) named the limit in this notice and the reason on its `stopping` event
    if (e.type === 'notice' && e.tpl === 'notice.budget') {
      if (typeof e.values?.limit === 'string' && e.values.limit !== 'max_tabs') this.limitOf.set(e.runId, e.values.limit)
      return
    }
    if (e.type !== 'run.state') return
    if ((e.state === 'stopping' || e.state === 'stopped') && e.reason) this.stopWhy.set(e.runId, e.reason)
    if (!TERMINAL.has(e.state)) return
    const id = this.live.get(e.runId)!
    const why = this.stopWhy.get(e.runId)
    const ending = e.ended ?? endingOf({ state: e.state, ...(why ? { stopReason: why } : {}), ...(this.limitOf.has(e.runId) ? { budgetStop: this.limitOf.get(e.runId)! } : {}) })
    this.live.delete(e.runId)
    this.stopWhy.delete(e.runId)
    this.limitOf.delete(e.runId)
    const r = this.runs().get(id)
    if (!r) return
    // RULED 25 Dec 2026 (R2, R3): "needs you" and "limit" are ends of their own: never 'done', never 'error'
    if (ending?.as === 'limit') this.runs().put({ ...r, status: 'limit', limit: ending.limit ?? 'long' })
    else if (ending?.as === 'needs_you') this.runs().put({ ...r, status: 'needs_you' })
    else if (ending?.as === 'away') this.runs().put({ ...r, status: 'error', note: 'away' }) // review round, finding 11: its own reason, never "needs you", never done
    else if (e.state === 'stopped' && why === 'shutdown') this.runs().put({ ...r, status: 'error', note: 'closed' })
    else this.runs().put({ ...r, status: e.state === 'done' ? 'done' : 'error' })
  }

  /**
   * What the previous finished run of the SAME schedule answered (read from the stored chat messages), for the
   * `previous_result` tool. Untrusted: it came from pages. Undefined when this run is not scheduled or has no earlier result.
   */
  previousResultFor(runId: string): { text: string; at: number } | { none: 'not_scheduled' | 'first_run' } {
    const all = this.runs().list()
    const mine = all.find((r) => r.runId === runId)
    if (!mine) return { none: 'not_scheduled' }
    const prev = all
      .filter((r) => r.scheduleId === mine.scheduleId && r.runId && r.runId !== runId && r.status === 'done' && r.dueAt < mine.dueAt)
      .sort((a, b) => b.dueAt - a.dueAt)[0]
    if (!prev?.runId) return { none: 'first_run' }
    const text = this.lastAnswer(prev.runId)
    return text ? { text, at: prev.startedAt ?? prev.dueAt } : { none: 'first_run' }
  }

  private lastAnswer(runId: string): string | undefined {
    try {
      const rows = this.deps.store.repo<{ id: string; runId: string; role: string; ord: number; ui?: { parts?: Array<{ type?: string; text?: string }> } }>('messages').list({ runId })
      const last = rows.filter((m) => m.role === 'assistant').sort((a, b) => b.ord - a.ord)[0]
      const text = (last?.ui?.parts ?? []).map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('\n').trim()
      return text || undefined
    } catch {
      return undefined
    }
  }

  /** "Run now" on a schedule, or on a missed run. Throws ScheduleError 'could_not_start' when it cannot start at once (never queued). */
  async runNow(ref: { scheduleId?: string; scheduleRunId?: string }): Promise<ScheduleRun | undefined> {
    // Beta 15 (25 Dec 2026): a start of this same task is under way (a press a moment ago, or the clock itself): it is waited for and then everything is read again, so two presses are one run
    const idNow = (): string | undefined => ref.scheduleId ?? (ref.scheduleRunId ? this.runs().get(ref.scheduleRunId)?.scheduleId : undefined)
    let waited = false
    for (let under = this.starting.get(idNow() ?? ''); under; under = this.starting.get(idNow() ?? '')) {
      waited = true
      await under
    }
    let existing: ScheduleRun | undefined
    let scheduleId = ref.scheduleId
    if (ref.scheduleRunId) {
      existing = this.runs().get(ref.scheduleRunId)
      // the missed run that was pressed twice: the first press made it the run that is going now
      if (waited && existing?.status === 'running' && existing.runId && this.live.has(existing.runId)) return existing
      if (!existing || existing.status !== 'missed') return undefined
      scheduleId = existing.scheduleId
    }
    const s = scheduleId ? this.schedules().get(scheduleId) : undefined
    if (!s) return undefined
    // Agent review 2 (U3): Run now while this task's previous run is still going: that run is the answer (the panel opens its chat). Nothing is recorded as missed and a missed run stays offered.
    const going = this.runs()
      .list({ scheduleId: s.id })
      .find((r) => r.status === 'running' && r.runId && this.live.has(r.runId))
    if (going) return going
    return this.fire({ ...s, enabled: s.enabled }, existing?.dueAt ?? this.clock.now(), existing, { attended: true }) // RULED 25 Dec 2026 (R1): the person is here: it asks
  }

  /** The chat a started run belongs to (for "open the chat" right after Run now). */
  chatOf(runId: string | undefined): string | undefined {
    return runId ? this.deps.runtime.chatIdOf(runId) : undefined
  }

  /** The user dismissed a missed run. */
  dismissMissed(scheduleRunId: string): void {
    const r = this.runs().get(scheduleRunId)
    if (r && r.status === 'missed') this.runs().delete(scheduleRunId)
  }

  // ---------------------------------------------------------------------------------------------------------
  // CRUD (IPC `schedules.*`)
  // ---------------------------------------------------------------------------------------------------------

  private safeText(text: string, o: { max: number; block?: boolean }): string {
    let t = sanitizeText(text, o)
    if (this.deps.scrub) {
      try {
        t = sanitizeText(this.deps.scrub(t), o)
      } catch {
        t = ''
      }
    }
    return t
  }

  private build(input: ScheduleInput, prev?: Schedule): Schedule {
    const spec = input.spec ?? (input.rrule ? parseRrule(input.rrule) : prev ? parseRrule(prev.rrule) : undefined)
    if (!spec) throw new ScheduleError('invalid_schedule', 'That schedule is not one Acira can run. Pick once, hourly, daily, weekdays or weekly.')
    const bad = validateSpec(spec)
    if (bad) throw new ScheduleError('invalid_schedule', bad)
    // The prompt of a fired run reaches the model as the user's own words: hidden characters and forged role tags are removed
    // (and secrets masked) BEFORE the card is built and before storage, so what the person approves is what runs.
    const title = this.safeText(input.title, { max: TITLE_MAX })
    const prompt = this.safeText(input.prompt, { max: PROMPT_MAX, block: true })
    if (!title || (!prompt && !input.skillId)) throw new ScheduleError('invalid_schedule', 'A schedule needs a title and a task.')
    if (input.skillId && !this.deps.skills?.get(input.skillId)) throw new ScheduleError('unknown_skill', 'That skill no longer exists.')
    if (input.skillId && this.deps.skills?.needsValues?.(input.skillId)) throw new ScheduleError('invalid_schedule', 'This skill needs values first. Schedule it from My skills: it asks for them.')
    const rrule = formatRrule(spec)
    const now = this.clock.now()
    const next = nextRunAfter(spec, now, this.tz)
    // RULED 25 Dec 2026 (F5): a one-time task that is over was switched off by its own run, not by the person: a new date makes it wait again
    const was = prev && !prev.enabled ? parseRrule(prev.rrule) : undefined
    const over = was?.kind === 'once' && nextRunAfter(was, now, this.tz) === undefined
    const enabled = input.enabled ?? (over ? true : prev?.enabled ?? true)
    if (next === undefined && spec.kind === 'once') throw new ScheduleError('invalid_schedule', 'That time has already passed.')
    return {
      id: input.id ?? prev?.id ?? `sched_${randomUUID()}`,
      chatId: input.chatId ?? prev?.chatId,
      title,
      prompt,
      rrule,
      profileId: input.profileId,
      posture: capPosture(input.posture ?? prev?.posture),
      skillId: input.skillId,
      nextRunAt: next ?? prev?.nextRunAt ?? now,
      enabled,
      startAtLogin: prev?.startAtLogin,
      ...this.provenanceOf(input, prev, prompt, now),
      // REVIEW O2: an edit keeps the approved plan only while the task text, its profile and its skill are unchanged (the plan was approved for THAT task)
      ...(prev?.taskRules?.length && prev.prompt === prompt && prev.profileId === input.profileId && !input.skillId && !prev.skillId ? { taskRules: prev.taskRules } : {}),
    }
  }

  /**
   * Provenance of the task text of a built schedule (SC-12). A task typed in Settings is the person's own ('user'). Editing the text of an
   * agent-written one makes it theirs. Anything else keeps the agent's label and needs the person's confirmation of the exact text.
   */
  private provenanceOf(input: ScheduleInput, prev: Schedule | undefined, prompt: string, now: number): Pick<Schedule, 'provenance' | 'promptConfirmedAt'> {
    if (input.provenance === 'model' || input.provenance === 'untrusted') {
      return { provenance: input.provenance, ...(input.promptConfirmedAt ? { promptConfirmedAt: input.promptConfirmedAt } : {}) }
    }
    if (input.provenance === 'user') return { provenance: 'user', promptConfirmedAt: input.promptConfirmedAt ?? now }
    // no explicit provenance: an update of an existing schedule keeps its label unless the person changed the text
    if (prev && (prev.provenance === 'model' || prev.provenance === 'untrusted') && prev.prompt === prompt) {
      return { provenance: prev.provenance, ...(prev.promptConfirmedAt ? { promptConfirmedAt: prev.promptConfirmedAt } : {}) }
    }
    return { provenance: 'user', promptConfirmedAt: now }
  }

  /** The person confirms the exact text of an agent-written schedule that was not confirmed (older / imported rows). */
  confirmPrompt(id: string, text: string): Schedule {
    const s = this.schedules().get(id)
    if (!s) throw new ScheduleError('not_found', 'No such schedule.')
    if (this.safeText(text, { max: 8000, block: true }) !== s.prompt) throw new ScheduleError('confirmation_required', 'The task text changed since it was shown. Read it again before confirming.')
    const updated: Schedule = { ...s, promptConfirmedAt: this.clock.now() }
    this.schedules().put(updated)
    return updated
  }

  /** Free plan: only so many schedules may be turned on at once. Never silent: the message names the limit and the way out. */
  private checkCap(id: string | undefined): void {
    let max = Number.POSITIVE_INFINITY
    try {
      max = this.deps.limits?.maxEnabled() ?? Number.POSITIVE_INFINITY
    } catch {
      max = Number.POSITIVE_INFINITY
    }
    if (!Number.isFinite(max)) return
    const on = this.schedules().list().filter((s) => s.enabled && s.id !== id).length
    if (on >= max) {
      throw new ScheduleError(
        'plan_limit',
        max === 0
          ? 'Scheduled tasks are not part of this plan. Upgrade to turn them on.'
          : `Your plan keeps up to ${max} scheduled task${max === 1 ? '' : 's'} turned on at once. Turn one off, or upgrade to Pro for unlimited schedules.`,
        max,
      )
    }
  }

  upsert(input: ScheduleInput): Schedule {
    const prev = input.id ? this.schedules().get(input.id) : undefined
    checkLengths(input.title, input.prompt) // RULED 25 Dec 2026 (F7)
    const s = this.build(input, prev)
    if (s.enabled) this.checkCap(s.id)
    this.schedules().put(s)
    if (input.enabled === false) this.dropWaiting(s.id)
    void this.syncLoginItem()
    return s
  }

  setEnabled(id: string, enabled: boolean): Schedule {
    const s = this.schedules().get(id)
    if (!s) throw new ScheduleError('not_found', 'No such schedule.')
    const spec = parseRrule(s.rrule)
    const next = spec ? nextRunAfter(spec, this.clock.now(), this.tz) : undefined
    if (enabled && next !== undefined && !s.enabled) this.checkCap(id)
    const updated: Schedule = { ...s, enabled: enabled && next !== undefined, nextRunAt: next ?? s.nextRunAt }
    this.schedules().put(updated)
    if (!enabled) this.dropWaiting(id)
    void this.syncLoginItem()
    return updated
  }

  /**
   * The person switched the schedule off: a run of it still waiting for a free slot never starts. (Only the person's own switching off does this: a one-off switches ITSELF off when it
   * comes due, and its run goes on waiting for its slot.)
   */
  private dropWaiting(scheduleId: string): void {
    for (const r of this.runs().list({ scheduleId })) if (r.status === 'pending' || (r.status === 'running' && !r.runId)) this.runs().delete(r.id)
  }

  delete(id: string): void {
    this.schedules().delete(id)
    for (const r of this.runs().list({ scheduleId: id })) this.runs().delete(r.id)
    void this.syncLoginItem()
  }

  /** A browser profile was removed: its schedules never start again, and a schedule it was asked about is gone. */
  forgetProfile(profileId: string): void {
    for (const s of this.schedules().list()) if (s.profileId === profileId) this.delete(s.id)
    for (const [id, p] of this.proposals) if (p.schedule.profileId === profileId) this.proposals.delete(id)
  }

  list(): ScheduleView[] {
    return this.schedules()
      .list()
      .sort((a, b) => a.nextRunAt - b.nextRunAt)
      .map((s) => {
        const spec = parseRrule(s.rrule)
        const last = this.runs().list({ scheduleId: s.id }).sort(byStart)[0] // RULED 25 Dec 2026 (F12): the run that really started last, not the one due last
        const needs = last?.status === 'needs_you' && last.runId ? this.needsOf(last.runId) : undefined
        // RULED 25 Dec 2026 (F5): a one-time task with no next time is over, not paused
        const over = spec?.kind === 'once' && !s.enabled && nextRunAfter(spec, this.clock.now(), this.tz) === undefined
        return { ...s, description: spec ? describeSpec(spec) : 'Custom schedule', lastRun: last ? { ...last, ...(needs ? { needs } : {}) } : undefined, provenanceLine: provenanceLine(s), ...(over ? { over: true as const } : {}) }
      })
  }

  get(id: string): Schedule | undefined {
    return this.schedules().get(id)
  }

  history(scheduleId: string, limit = 10): ScheduleRun[] {
    return this.runs()
      .list({ scheduleId })
      .sort(byStart)
      .slice(0, limit)
  }

  /** The last runs of one schedule with a receipt line (numbers from R's receipt, states from the run), newest first. */
  historyView(scheduleId: string, limit = 8): RunHistoryRow[] {
    const runRows = this.deps.store.repo<{ id: string; chatId?: string; state?: string; receipt?: { durationMs?: number; steps?: number; approvals?: number; blocked?: number; unknownOutcomes?: number } }>('runs')
    return this.history(scheduleId, Math.max(1, Math.min(limit, 30))).map((r) => {
      const row = r.runId ? runRows.get(r.runId) : undefined
      const chatId = row?.chatId ?? (r.runId ? this.deps.runtime.chatIdOf(r.runId) : undefined)
      let line: string
      const needs = r.status === 'needs_you' && r.runId ? this.needsOf(r.runId) : undefined
      if (r.status === 'missed' && r.note === 'refused') line = `Not started: ${r.why || "Acira's safety server did not start it."}` // review U12
      else if (r.status === 'missed' && r.note === 'away') line = "Missed: Acira's safety server could not be reached for 2 hours."
      else if (r.status === 'pending' && r.note === 'away') line = "Waiting: Acira's safety server can't be reached. It starts as soon as the connection is back."
      else if (r.status === 'missed') line = r.note === 'overlap' ? 'Skipped: the run before it was still working on this task.' : r.note === 'overlap_waiting' ? 'Skipped: the run before it was waiting for you.' : r.note === 'unconfirmed' ? 'Not run: you have not confirmed the exact task text yet.' : r.note === 'busy' ? 'Missed: other tasks were running the whole time.' : r.note === 'asleep' ? 'Missed: the computer was asleep at that time.' : r.note === 'no_window' ? 'Missed: Acira had no window open to work in at that time.' : 'Missed: Acira was not open at that time.'
      else if (r.status === 'pending') line = r.note === 'busy' ? 'Waiting: too many tasks are already running. It starts as soon as one finishes.' : 'Waiting for its time.'
      else if (r.status === 'running') line = 'Running now.'
      else if (r.status === 'needs_you') line = needsLine(needs) // RULED 25 Dec 2026 (R3)
      else if (r.status === 'limit') line = LIMIT_LINE[r.limit ?? 'long'] // RULED 25 Dec 2026 (R3)
      else if (r.status === 'done') {
        const x = row?.receipt
        line = x && typeof x.durationMs === 'number'
          ? `Finished in ${seconds(x.durationMs)}: ${plural(x.steps ?? 0, 'step')}, ${plural(x.approvals ?? 0, 'approval')}, ${x.blocked ?? 0} blocked${x.unknownOutcomes ? `, ${x.unknownOutcomes} unclear` : ''}.`
          : 'Finished.'
        // Agent review 2 (U5): a question nobody answered in time means that step was NOT done: the run "finished" without it, and the list says so (never a silent gap)
        const unanswered = r.runId ? this.unansweredOf(r.runId) : 0
        if (unanswered > 0) line += ` ${unanswered === 1 ? 'A question was' : `${unanswered} questions were`} not answered in time, so ${unanswered === 1 ? 'that step was' : 'those steps were'} not done.`
        // U10: a step that needed the person's OK is never asked in a scheduled run (nobody is there): the list says how many were left out
        const skipped = r.runId ? this.skippedOf(r.runId) : 0
        if (skipped > 0) line += ` ${skipped === 1 ? 'A step needed' : `${skipped} steps needed`} your OK, so ${skipped === 1 ? 'it was' : 'they were'} not done: run the task from a chat to approve ${skipped === 1 ? 'it' : 'them'}.`
      } else line = r.note === 'closed' ? 'Not finished: Acira was closed while it was working.' /* RULED 25 Dec 2026 (F12) */ : r.note === 'away' ? AWAY_LINE : row?.state === 'stopped' || row?.state === 'stopping' ? 'Stopped before it finished.' : row?.state === 'interrupted' ? 'Interrupted when Acira closed.' : 'Ended with an error.'
      if (r.note === 'late' && r.status !== 'missed' && r.status !== 'pending') line += ' It ran late: the computer was asleep at its time.' // REVIEW O1
      return { id: r.id, ...(r.runId ? { runId: r.runId } : {}), ...(chatId ? { chatId } : {}), dueAt: r.dueAt, ...(r.startedAt ? { startedAt: r.startedAt } : {}), status: r.status, ...(r.attended ? { attended: true as const } : {}), ...(needs ? { needs } : {}), ...(r.status === 'limit' ? { limit: r.limit ?? 'long' } : {}), ...(r.status === 'error' && (r.note === 'closed' || r.note === 'away') || r.note === 'overlap_waiting' ? { note: r.note } : {}), line }
    })
  }

  missed(): ScheduleRun[] {
    // U3: a run skipped because the one before it was still working is not a missed run (the task was being done)
    return this.runs().list().filter((r) => r.status === 'missed' && !r.runId && r.note !== 'overlap' && r.note !== 'overlap_waiting')
  }

  /** U10: the steps of a scheduled run that were not done because they needed the person's OK (the run's stored step rows, rule id 'unattended.no_person'; never page text). */
  private skippedOf(runId: string): number {
    try {
      return this.deps.store.events(runId).filter((e) => e.type === 'step' && (e.step.ruleIds ?? []).includes(UNATTENDED_RULE)).length
    } catch {
      return 0
    }
  }

  /** RULED 25 Dec 2026 (R3): the step a run stopped at, read from its stored step row: the action's class or the hand-over's kind, and the page's host. Never a sentence, a control's name or page text. */
  private needsOf(runId: string): RunNeeds | undefined {
    try {
      const rows = this.deps.store.events(runId)
      for (let i = rows.length - 1; i >= 0; i--) {
        const e = rows[i]!
        if (e.type !== 'step' || !(e.step.ruleIds ?? []).includes(UNATTENDED_RULE)) continue
        const help = (e.step.ruleIds ?? []).find((id) => id.startsWith('help.'))?.slice(5)
        const site = hostOf(e.step.origin)
        const cls = e.step.actionClass
        return {
          ...(help && Object.hasOwn(HELP_LINE, help) ? { help: help as NonNullable<RunNeeds['help']> } : cls && cls !== 'unknown' && sayId('say.class.', cls) ? { cls } : {}),
          ...(site ? { site } : {}),
        }
      }
    } catch {
      /* the line then names no step */
    }
    return undefined
  }

  /** U5: the questions of a run that expired with nobody answering (the stored approvals; never page text). */
  private unansweredOf(runId: string): number {
    try {
      return this.deps.store.repo<{ id: string; runId: string; status: string }>('approvals').list({ runId }).filter((a) => a.status === 'expired').length
    } catch {
      return 0
    }
  }

  private trimHistory(): void {
    const all = this.runs().list().sort((a, b) => b.dueAt - a.dueAt)
    for (const r of all.slice(RUN_HISTORY_KEPT * 4)) this.runs().delete(r.id)
  }

  // ---------------------------------------------------------------------------------------------------------
  // Proposals (meta tool `propose_schedule`) - never saved without the user's Save
  // ---------------------------------------------------------------------------------------------------------

  /** Raises the schedule card. Returns the proposal id; nothing is stored. */
  propose(input: ScheduleInput, source: { runId: string; chatId: string; untrusted?: boolean }): { proposalId: string; schedule: Schedule } {
    // The agent wrote this text. 'untrusted' when the run had web / tool content in context or the text carries tainted page text (the tool decides).
    const built = this.build({ ...input, enabled: true, provenance: source.untrusted ? 'untrusted' : 'model', promptConfirmedAt: undefined })
    // REVIEW O2 (RULED 19 Dec 2026): the plan the person approved on THIS run's card goes with the schedule (shown on its card), filtered like Save as skill; nothing from a run that read pages
    let plan: Rule[] = []
    if (!source.untrusted) {
      try {
        plan = toSkillRules(carryableRules(this.deps.runtime.appliedCard?.(source.runId)?.rules ?? []).kept, this.clock.now())
      } catch {
        plan = []
      }
    }
    const schedule: Schedule = plan.length > 0 ? { ...built, taskRules: plan } : built
    const proposalId = `sprop_${randomUUID()}`
    this.proposals.set(proposalId, { proposalId, schedule: { ...schedule, id: proposalId }, runId: source.runId, chatId: source.chatId })
    this.deps.runtime.emit({ type: 'schedule.proposed', runId: source.runId, chatId: source.chatId, schedule: { ...schedule, id: proposalId } })
    return { proposalId, schedule: { ...schedule, id: proposalId } }
  }

  pendingProposals(): Schedule[] {
    return [...this.proposals.values()].map((p) => p.schedule)
  }

  /** Save (optionally with the user's edits) or Cancel. */
  answerProposal(a: { proposalId: string; save: boolean; /** The exact task text the card showed: the person's confirmation of what will run. */ confirmPrompt?: string; edits?: Partial<Pick<ScheduleInput, 'title' | 'prompt' | 'spec' | 'rrule' | 'posture' | 'profileId'>> }): Schedule | undefined {
    const p = this.proposals.get(a.proposalId)
    if (!p) throw new ScheduleError('not_found', 'That proposal is no longer open.')
    if (!a.save) {
      this.proposals.delete(a.proposalId)
      this.noteAnswer(p, false)
      return undefined
    }
    checkLengths(a.edits?.title, a.edits?.prompt) // RULED 25 Dec 2026 (F7): before the card is used up
    const base = p.schedule
    // SC-12: a task the AGENT wrote becomes the person's own words only when they typed it (an edit) or confirmed the exact text they were shown.
    const editedPrompt = a.edits?.prompt !== undefined && this.safeText(a.edits.prompt, { max: 8000, block: true }) !== base.prompt
    const agentWritten = base.provenance === 'model' || base.provenance === 'untrusted'
    if (agentWritten && !editedPrompt && (a.confirmPrompt === undefined || this.safeText(a.confirmPrompt, { max: 8000, block: true }) !== base.prompt)) {
      throw new ScheduleError('confirmation_required', 'Confirm the exact task text before saving: it will run as your own words.')
    }
    const saved = this.build(
      {
        title: a.edits?.title ?? base.title,
        prompt: a.edits?.prompt ?? base.prompt,
        spec: a.edits?.spec,
        rrule: a.edits?.spec ? undefined : (a.edits?.rrule ?? base.rrule),
        profileId: a.edits?.profileId ?? base.profileId,
        posture: a.edits?.posture ?? base.posture,
        skillId: base.skillId,
        chatId: base.chatId ?? p.chatId,
        enabled: true,
        provenance: editedPrompt || !agentWritten ? 'user' : base.provenance,
        promptConfirmedAt: this.clock.now(),
      },
      undefined,
    )
    // REVIEW O2: the approved plan the card showed is saved with it
    if (base.taskRules?.length && !base.skillId) saved.taskRules = base.taskRules
    this.checkCap(undefined)
    this.schedules().put(saved)
    this.proposals.delete(a.proposalId) // RULED 25 Dec 2026 (review round, N6): used up only by a real save: at the plan's limit (or with a time that is over) the card stays, to be saved later or cancelled
    void this.syncLoginItem()
    this.noteAnswer(p, true, saved.id)
    return saved
  }

  /** 14.12 clarity (FIX 4): the answer goes into the proposing run's own log (a finished run's too), so the card is answered after a restart as it was before: "Scheduled" or not saved. */
  private noteAnswer(p: Proposal, saved: boolean, scheduleId?: string): void {
    try {
      this.deps.runtime.emit({ type: 'schedule.answered', runId: p.runId, chatId: p.chatId ?? '', proposalId: p.proposalId, saved, ...(scheduleId ? { scheduleId } : {}) } as never)
    } catch {
      /* the answer stands; only its record is missing (the panel then reads the schedules themselves) */
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Start at login (REQUEST F: host.setLoginItem)
  // ---------------------------------------------------------------------------------------------------------

  get startAtLogin(): boolean {
    return this.deps.store.repo<SettingsRow>('settings').get('schedules.startAtLogin')?.enabled === true
  }

  async setStartAtLogin(enabled: boolean): Promise<void> {
    this.deps.store.repo<SettingsRow>('settings').put({ id: 'schedules.startAtLogin', enabled })
    for (const s of this.schedules().list()) this.schedules().put({ ...s, startAtLogin: enabled })
    await this.syncLoginItem()
  }

  /** The login item is on only while the toggle is on AND at least one schedule is enabled. */
  private async syncLoginItem(): Promise<void> {
    const want = this.startAtLogin && this.schedules().list().some((s) => s.enabled)
    try {
      await this.deps.loginItem?.setLoginItem(want)
    } catch (e) {
      this.deps.log?.('warn', 'setLoginItem failed', { error: e instanceof Error ? e.name : 'unknown' })
    }
  }
}
