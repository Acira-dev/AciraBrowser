// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 3b: circuit breakers decided by the engine, not by the model. Six limits on how much the agent may do without the person looking up: actions a minute, actions a task,
// distinct websites a task, questions answered "allow" one after the other, spend-related approvals a day, and run time. The person sets their own (Settings), an organisation can set
// them too (managed policy); the STRICTER of the two applies. When one trips, the next action is held by the same rule lattice that holds everything else (policy/managed-floor.ts): a limit
// the person set turns the next action into a locked Ask ("Allow" = Resume, Stop is always there), a limit an organisation set is a locked Block nobody can resume past (the per-minute
// limit clears itself when the minute is over).
//
// Counting is driven by the events the run already emits (a step happened, a question was answered), never by a timer: nothing here runs while nothing happens. The run time limit is
// checked when the next action is judged. Counters of a run are dropped when it ends.

import type { ActionClass } from '../contracts'
import { hostOfSite, LIMIT_NAMES, type LimitName, type ManagedLimits } from './managed-policy'

/** Generous on purpose: an ordinary task never meets them. */
export const DEFAULT_LIMITS: Readonly<Required<ManagedLimits>> = { actionsPerMinute: 120, actionsPerTask: 800, sitesPerTask: 40, allowsInARow: 30, spendApprovalsPerDay: 10, runMinutes: 180 }

export const SPEND_CLASSES: ReadonlySet<ActionClass> = new Set<ActionClass>(['purchase', 'subscribe', 'transfer', 'payment_entry', 'card_fill'])
/** Steps that only look (never counted as an action). */
const LOOKING_KINDS: ReadonlySet<string> = new Set(['tabs', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'scroll', 'hover', 'focus', 'tab_switch', 'tab_close', 'meta'])

export interface LimitTrip {
  name: LimitName
  source: 'managed' | 'user'
  limit: number
  /** What the next action gets: a managed limit blocks, the person's own asks. */
  decision: 'ask' | 'block'
  ruleId: string
  reasonTpl: string
}

export interface BreakerLimits { managed: ManagedLimits; user: ManagedLimits }

export interface DayCount { day: string; n: number }
export interface BreakerDeps {
  limits: () => BreakerLimits
  now: () => number
  /** When the run started (the run time limit counts from there). */
  runStartedAt?: (runId: string) => number | undefined
  /** The day's spend-related approvals, kept across restarts. */
  day?: { load(): DayCount | undefined; save(c: DayCount): void }
}

interface Counters {
  startedAt?: number
  /** Actions taken, and the count at the last Resume (a Resume allows another batch). */
  actions: number
  actionsBase: number
  window: number[]
  sites: Set<string>
  sitesBase: number
  streak: number
  timeBase?: number
  pending: Map<string, { cc: ActionClass; limitRules: string[] }>
}

/** O10 (ruled 17 Dec 2026 by the team): the day of the spend count is this computer's LOCAL day (it started again at UTC midnight: evening in the Americas, morning in Asia) */
const dayOf = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

export function effectiveLimit(name: LimitName, l: BreakerLimits): { limit: number; source: 'managed' | 'user' } {
  // REVIEW: the person's own number counts only when it is one the settings page could have saved (a whole number from 1 to 1 000 000, index.ts `enterprise.set`); anything else (a text, NaN, a negative number, written by
  // the generic settings route) is the default. It used to win over the organisation's cap: `3 <= "x"` is false.
  const own = l.user[name] as unknown
  const user = typeof own === 'number' && Number.isInteger(own) && own >= 1 && own <= 1_000_000 ? own : DEFAULT_LIMITS[name]
  const managed = l.managed[name]
  return managed !== undefined && managed <= user ? { limit: managed, source: 'managed' } : { limit: user, source: 'user' }
}

export class Breakers {
  private readonly runs = new Map<string, Counters>()
  private spend: DayCount | undefined
  private spendBase = 0

  constructor(private readonly deps: BreakerDeps) {}

  private run(runId: string): Counters {
    let c = this.runs.get(runId)
    if (!c) {
      c = { actions: 0, actionsBase: 0, window: [], sites: new Set(), sitesBase: 0, streak: 0, pending: new Map() }
      this.runs.set(runId, c)
      if (this.runs.size > 200) { const first = this.runs.keys().next().value; if (first !== undefined && first !== runId) this.runs.delete(first) }
    }
    return c
  }

  private day(): DayCount {
    const today = dayOf(this.deps.now())
    if (!this.spend) this.spend = this.deps.day?.load()
    if (!this.spend || this.spend.day !== today) { this.spend = { day: today, n: 0 }; this.spendBase = 0 }
    return this.spend
  }

  /** A step of the run finished (the run's own `step` event). Only real actions count. */
  onStep(runId: string, s: { kind: string; at: number; verdict?: string; origin?: string; dest?: string }): void {
    if (LOOKING_KINDS.has(s.kind) || s.verdict === 'block') return
    const c = this.run(runId)
    c.actions++
    c.window.push(s.at)
    for (const u of [s.dest, s.origin]) { const h = hostOfSite(u); if (h) c.sites.add(h) }
    const cut = s.at - 60_000
    while (c.window.length && c.window[0]! < cut) c.window.shift()
  }

  /** A question was asked (so the class is known when the answer comes). */
  onAsked(runId: string, id: string, cc: ActionClass, ruleIds: readonly string[] = []): void {
    this.run(runId).pending.set(id, { cc, limitRules: ruleIds.filter((r) => r.startsWith('limit.')) })
  }

  /** The person answered. Allow counts towards the streak (and towards a spend limit for a spend class); anything else breaks the streak. Allowing a limit's own question is the Resume. */
  onAnswered(runId: string, id: string, choice: string, at: number): void {
    const c = this.run(runId)
    const asked = c.pending.get(id)
    c.pending.delete(id)
    if (choice !== 'allow_once' && choice !== 'allow' && choice !== 'allow_task') { c.streak = 0; return }
    if (asked?.limitRules.length) for (const r of asked.limitRules) this.resume(runId, r.slice('limit.'.length) as LimitName, at)
    else c.streak++ // a Resume is a pause the person chose to lift, not one more rubber stamp
    if (asked && SPEND_CLASSES.has(asked.cc)) {
      const d = this.day()
      d.n++
      this.deps.day?.save(d)
    }
  }

  /** The person wrote to the agent: they are looking. */
  onUserMessage(runId: string): void { this.run(runId).streak = 0 }

  /** The person lifts a pause: another batch of whatever tripped (their own limit only; a managed one cannot be resumed past, so asking for it does nothing). */
  resume(runId: string, name: LimitName, at: number = this.deps.now()): void {
    if (!LIMIT_NAMES.includes(name)) return
    const c = this.run(runId)
    if (effectiveLimit(name, this.deps.limits()).source === 'managed') return
    if (name === 'actionsPerMinute') c.window = []
    else if (name === 'actionsPerTask') c.actionsBase = c.actions
    else if (name === 'sitesPerTask') c.sitesBase = c.sites.size
    else if (name === 'allowsInARow') c.streak = 0
    else if (name === 'runMinutes') c.timeBase = at
    else if (name === 'spendApprovalsPerDay') this.spendBase = this.day().n
  }

  endRun(runId: string): void { this.runs.delete(runId) }

  /** Numbers for Settings and tests. */
  counts(runId: string): { actions: number; sites: number; streak: number; lastMinute: number; spendToday: number } {
    const c = this.run(runId)
    const t = this.deps.now()
    return { actions: c.actions - c.actionsBase, sites: c.sites.size - c.sitesBase, streak: c.streak, lastMinute: c.window.filter((x) => x >= t - 60_000).length, spendToday: this.day().n - this.spendBase }
  }

  /** The first limit that has tripped for the next action of this run, or undefined. */
  trip(runId: string, cc: ActionClass): LimitTrip | undefined {
    const lim = this.deps.limits()
    const t = this.deps.now()
    const c = this.run(runId)
    const hit = (name: LimitName, over: boolean): LimitTrip | undefined => {
      if (!over) return undefined
      const e = effectiveLimit(name, lim)
      return { name, source: e.source, limit: e.limit, decision: e.source === 'managed' ? 'block' : 'ask', ruleId: e.source === 'managed' ? `managed.limit.${name}` : `limit.${name}`, reasonTpl: `why.limit_${e.source}_${name}` }
    }
    const l = (name: LimitName): number => effectiveLimit(name, lim).limit
    const started = c.startedAt ?? this.deps.runStartedAt?.(runId)
    const since = c.timeBase ?? started
    return (
      hit('actionsPerMinute', c.window.filter((x) => x >= t - 60_000).length >= l('actionsPerMinute')) ??
      hit('actionsPerTask', c.actions - c.actionsBase >= l('actionsPerTask')) ??
      hit('sitesPerTask', c.sites.size - c.sitesBase > l('sitesPerTask')) ??
      hit('allowsInARow', c.streak >= l('allowsInARow')) ??
      hit('runMinutes', since !== undefined && t - since >= l('runMinutes') * 60_000) ??
      (SPEND_CLASSES.has(cc) ? hit('spendApprovalsPerDay', this.day().n - this.spendBase >= l('spendApprovalsPerDay')) : undefined)
    )
  }
}
