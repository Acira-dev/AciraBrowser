// SPDX-License-Identifier: AGPL-3.0-only
// One shared budget per run tree (lead agent + workers): steps, tool calls, tokens, wall clock, tabs.
// Extends B's BudgetTracker so the same instance can be handed to createAciraAgent({ budget }) for the lead
// and every worker (steps/tokens/wall are counted by the model loop; tool calls and tabs by the dispatcher).
// 12-security.md 2.6 / plan 17: the wall-clock ceiling is immutable once set.

import { BudgetTracker, type BudgetLimit, type BudgetWarning } from '../agent/budget'
import { AGENT_LIMITS } from '../agent/limits'

/**
 * LIM1 C (RULED 14 Dec 2026, founder: a real task "paused after step 44 at its token limit" with his own ChatGPT and 194 of 400 credits used): the run budget is a BRAKE AGAINST A RUNAWAY, not a quota. A normal long task (200 model steps, each
 * re-reading the page and the chat: about 50k tokens a step, about 6 s a step) passes with room to spare; reaching one of these is a named pause with Continue, and Continue starts again with a fresh budget of the same size (each run owns its own tree).
 * Every number stays finite. Tokens are summed over steps and every step re-sends the conversation, so the old 1.5M ended a 30-step task (1.40M in, 29 steps, 2 of 7 parts done). The person's own spend caps (dollars) and an organisation's limits are separate and untouched.
 */
/** SECFIX2: the most tokens ONE chat may use in an hour on the person's own provider key, across all its runs and Continues (the same figure as one run's limit; nothing lowers the per-run limit). */
export const CHAT_HOUR_TOKENS = 30_000_000

export const RUNTIME_LIMITS = {
  maxSteps: 300,
  maxToolCalls: 750,
  maxTokens: 30_000_000,
  /** the time one external agent's lease may use (mcp/gateway.ts); a run of the person's own agent uses `maxRunWallMs` */
  maxWallMs: 25 * 60 * 1000,
  /** ACTIVE time of one run (waits on the person are not counted); the 8 h real-time ceiling is unchanged */
  maxRunWallMs: 60 * 60 * 1000,
  maxTabs: 8,
  /** Global caps (plan F17). */
  maxRunningRuns: 20, // RULED 16 Dec 2026 (founder: no limit on chats at once): was 3; a runaway guard, the credits are the real bound
  maxWorkersPerRun: 3,
  /** MULTI1: tasks started BY an outside agent (acira_run_task) at once, waiting ones included; the person's own chats have maxRunningRuns */
  maxOutsideAgentTasks: 3,
} as const

export interface RunLimits {
  maxSteps: number
  maxToolCalls: number
  maxTokens: number
  maxWallMs: number
  maxTabs: number
}

export type RuntimeStopReason = 'max_steps' | 'max_tokens' | 'max_wall_ms' | 'max_tool_calls' | 'max_tabs' | 'max_cost' | 'max_daily_cost'

export class RunBudgetTree extends BudgetTracker {
  maxToolCalls: number
  private readonly baseCalls: number
  readonly maxTabs: number
  private calls = 0

  constructor(limits: Partial<RunLimits> = {}, now: () => number = Date.now) {
    super(
      {
        maxSteps: limits.maxSteps ?? RUNTIME_LIMITS.maxSteps,
        maxTokens: limits.maxTokens ?? RUNTIME_LIMITS.maxTokens,
        maxWallMs: limits.maxWallMs ?? RUNTIME_LIMITS.maxRunWallMs,
      },
      now,
    )
    this.maxToolCalls = limits.maxToolCalls && limits.maxToolCalls > 0 ? limits.maxToolCalls : RUNTIME_LIMITS.maxToolCalls
    this.baseCalls = this.maxToolCalls
    this.maxTabs = limits.maxTabs && limits.maxTabs > 0 ? limits.maxTabs : RUNTIME_LIMITS.maxTabs
  }

  /** LONGRUN: as BudgetTracker.raiseFor, plus the tool-call allowance (it would bind before the steps otherwise). */
  override raiseFor(parts: number): boolean {
    const up = super.raiseFor(parts)
    const factor = Math.max(1, Math.min(2, 1 + (Math.max(0, Math.floor(parts)) - 8) / 16))
    const calls = Math.floor(this.baseCalls * factor)
    if (calls > this.maxToolCalls) {
      this.maxToolCalls = calls
      return true
    }
    return up
  }

  /**
   * LONGRUN2: the tool-call allowance is a budget like the steps, the tokens and the time: when it is nearly used up (90 %, at least 1 call kept) the NEXT step is the last one, with no tools and the
   * engine's account, so the run ends with an answer instead of 12 refused calls and no words (long-crawl-50 used 150 calls in 55 of 60 steps and never got to answer).
   */
  override wrapUpReason(fraction?: number): BudgetLimit | undefined {
    const base = super.wrapUpReason(fraction)
    if (base) return base
    const keep = Math.max(1, Math.ceil(this.maxToolCalls * (1 - (fraction ?? AGENT_LIMITS.WRAP_UP_FRACTION))))
    if (this.maxToolCalls >= 4 && this.calls >= this.maxToolCalls - keep) return 'max_tool_calls'
    return undefined
  }

  /** BU8: as BudgetTracker.earlyWarnings, plus the tool-call allowance (75 %, at least 4 calls allowed). */
  override earlyWarnings(fraction: number = AGENT_LIMITS.EARLY_WARNING_FRACTION): BudgetWarning[] {
    const out = super.earlyWarnings(fraction)
    if (this.maxToolCalls >= 4 && this.calls >= this.maxToolCalls * fraction) out.push({ budget: 'tool calls', used: this.calls, max: this.maxToolCalls })
    return out
  }

  get toolCalls(): number {
    return this.calls
  }

  /** Counts one dispatched call; returns the limit that is used up (the call must then be refused). */
  tickToolCall(): RuntimeStopReason | undefined {
    // a spent budget (steps, tokens, time) or a spent cost cap refuses further calls
    const base = this.exceeded() ?? this.costExceeded()
    if (base) return base
    if (this.calls >= this.maxToolCalls) return 'max_tool_calls'
    this.calls += 1
    return undefined
  }

  /** True when one more tab would exceed the cap. */
  tabLimitReached(ownedTabs: number): boolean {
    return ownedTabs >= this.maxTabs
  }
}

/** A helper never gets fewer steps than this (below it the helper cannot do a useful thing), and never more than the run has left. */
export const MIN_WORKER_STEPS = 3

/**
 * AC-10c: a helper's own step cap INSIDE the run's aggregate budget. Every step, token and dollar the helper spends is charged to the run's tree
 * (so aggregate limits never multiply: three helpers do not get three budgets), but the helper itself stops at its own step cap, so one runaway
 * helper cannot use up the steps the others (and the lead) need. Time, tokens, cost and the human-wait clock are the tree's own.
 */
export class WorkerBudget extends BudgetTracker {
  private own = 0
  private readonly tree: BudgetTracker | undefined
  /** The tree's active time when this helper started (waits on the person are not counted). */
  private readonly activeAtStart: number

  constructor(
    tree: BudgetTracker,
    readonly stepCap: number,
    now: () => number = Date.now,
  ) {
    super({ maxSteps: stepCap, maxTokens: tree.maxTokens, maxWallMs: tree.maxWallMs, maxAbsoluteWallMs: tree.maxAbsoluteWallMs }, now)
    this.tree = tree
    this.activeAtStart = tree.elapsedMs
  }

  /** ACTIVE time this helper has worked (time the run spent waiting on the person is not counted). U3: the per-helper timeout is measured on it. */
  get workedMs(): number {
    return Math.max(0, (this.tree?.elapsedMs ?? 0) - this.activeAtStart)
  }

  override addStep(usage?: Parameters<BudgetTracker['addStep']>[0], costUsd?: number): void {
    this.own += 1
    this.tree?.addStep(usage, costUsd)
  }
  override addModelUsage(usage?: Parameters<BudgetTracker['addModelUsage']>[0], costUsd?: number): void {
    this.tree?.addModelUsage(usage, costUsd)
  }
  override get stepsUsed(): number {
    return this.own
  }
  override get tokensUsed(): number {
    return this.tree?.tokensUsed ?? 0
  }
  override get costUsd(): number | undefined {
    return this.tree?.costUsd
  }
  override get isCostUnknown(): boolean {
    return this.tree?.isCostUnknown ?? false
  }
  override get effectiveMaxTokens(): number {
    return this.tree?.effectiveMaxTokens ?? this.maxTokens
  }
  override get elapsedMs(): number {
    return this.tree?.elapsedMs ?? 0
  }
  override get rawElapsedMs(): number {
    return this.tree?.rawElapsedMs ?? 0
  }
  override get pausedTotalMs(): number {
    return this.tree?.pausedTotalMs ?? 0
  }
  override get waitingOnHuman(): boolean {
    return this.tree?.waitingOnHuman ?? false
  }
  override remainingWallMs(): number {
    return this.tree?.remainingWallMs() ?? 0
  }
  override remainingAbsoluteMs(): number {
    return this.tree?.remainingAbsoluteMs() ?? 0
  }
  override setHumanWait(waiting: boolean): void {
    this.tree?.setHumanWait(waiting)
  }
  override onWallClockChange(listener: (waiting: boolean) => void): () => void {
    return this.tree?.onWallClockChange(listener) ?? (() => undefined)
  }
  override markCostUnknown(tokenCap?: number): void {
    this.tree?.markCostUnknown(tokenCap)
  }
  override limitTokens(cap: number): void {
    this.tree?.limitTokens(cap)
  }
  override setCostCaps(): void {
    // the tree owns the spend caps
  }
  override costExceeded(): 'max_cost' | 'max_daily_cost' | undefined {
    return this.tree?.costExceeded()
  }
  override costWrapUpReason(fraction?: number): 'max_cost' | 'max_daily_cost' | undefined {
    return this.tree?.costWrapUpReason(fraction)
  }
  /** The helper's own step cap first, then everything the whole run is limited by. */
  override exceeded(): ReturnType<BudgetTracker['exceeded']> {
    if (this.own >= this.stepCap) return 'max_steps'
    return this.tree?.exceeded()
  }
  override wrapUpReason(fraction?: number): ReturnType<BudgetTracker['wrapUpReason']> {
    if (this.stepCap >= 2 && this.own >= this.stepCap - 1) return 'max_steps'
    return this.tree?.wrapUpReason(fraction)
  }
  /** True when this helper stopped on its OWN cap while the run as a whole still has budget. */
  get hitOwnCap(): boolean {
    return this.own >= this.stepCap && !this.tree?.exceeded()
  }
  override snapshot(): ReturnType<BudgetTracker['snapshot']> {
    return { ...(this.tree?.snapshot() ?? super.snapshot()), steps: this.own, maxSteps: this.stepCap }
  }
}

/**
 * The step cap for each of `count` helpers about to start: the steps the run has left, minus a reserve for the lead (it still has to read and combine the
 * results), shared out evenly. The sum of the caps never exceeds what the run has left, and `maxPerWorker` (a setting) lowers it further.
 */
export function workerStepCap(tree: BudgetTracker, count: number, maxPerWorker?: number): number {
  const remaining = Math.max(0, tree.maxSteps - tree.stepsUsed)
  const reserve = Math.max(4, Math.ceil(tree.maxSteps * 0.15))
  const each = Math.floor(Math.max(0, remaining - reserve) / Math.max(1, count))
  const cap = Math.max(MIN_WORKER_STEPS, each)
  return Math.max(1, Math.min(cap, remaining || cap, maxPerWorker && maxPerWorker > 0 ? Math.floor(maxPerWorker) : Number.POSITIVE_INFINITY))
}

export function describeLimit(reason: RuntimeStopReason): string {
  switch (reason) {
    case 'max_steps':
      return 'step'
    case 'max_tokens':
      return 'token'
    case 'max_wall_ms':
      return 'time'
    case 'max_tool_calls':
      return 'tool call'
    case 'max_tabs':
      return 'tab'
    case 'max_cost':
      return 'cost'
    case 'max_daily_cost':
      return 'daily cost'
  }
}

/** LONGRUN2: the person hears about a used-up limit ONCE per run (a model that keeps calling tools after the cap used to fire 12 notices). True the first time for this run and limit. */
const limitNoticed = new WeakMap<object, Set<string>>()
export function noticeLimitOnce(run: object, limit: string): boolean {
  const seen = limitNoticed.get(run) ?? new Set<string>()
  limitNoticed.set(run, seen)
  if (seen.has(limit)) return false
  seen.add(limit)
  return true
}
