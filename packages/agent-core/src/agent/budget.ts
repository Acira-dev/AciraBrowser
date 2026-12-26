// SPDX-License-Identifier: AGPL-3.0-only
// Run budget: steps, tokens, wall clock. One tracker can be shared by a lead agent and its
// workers (12-security.md S2.6: "one RunBudget across the whole tree").

import { AGENT_LIMITS } from './limits'

export interface RunBudget {
  maxSteps: number
  /** Total tokens (input + output) summed across steps. */
  maxTokens: number
  maxWallMs: number
  /** Ceiling on real elapsed time INCLUDING waits on a human (default 8 h, never below maxWallMs). maxWallMs counts active time only. */
  maxAbsoluteWallMs?: number
  /**
   * Per-run spend cap in USD (estimated from providers/pricing.ts). The loop forces a wrap-up step at 80% and stops at 100%.
   * Unset = no cap. Not enforceable for models without a known price (costUsd stays undefined). See defaultRunCostCapUsd.
   */
  maxCostUsd?: number
  /** Daily spend cap in USD across ALL runs (the runtime supplies dailySpentUsd from its ledger at run start). */
  dailyCapUsd?: number
  /** USD already spent today BEFORE this run started. */
  dailySpentUsd?: number
}

/** Real-time ceiling for a run, waits on a human included. */
export const DEFAULT_MAX_ABSOLUTE_WALL_MS = 8 * 60 * 60 * 1000

/** Default per-run cost cap when the person pays the provider directly (own API key). Local models are free; Acira Cloud is metered by the plan. */
export const DEFAULT_MAX_COST_USD = 1

export function defaultRunCostCapUsd(kind: string): number | undefined {
  return kind === 'anthropic' || kind === 'openai' || kind === 'google' || kind === 'openrouter' || kind === 'openai-compatible' ? DEFAULT_MAX_COST_USD : undefined
}

export type AgentStopReason = 'completed' | 'max_steps' | 'max_tokens' | 'max_wall_ms' | 'max_cost' | 'max_daily_cost' | 'max_tool_calls' | 'aborted' | 'error' | 'stuck'

/** Shape-compatible with the contracts.ts 'budget' RunEvent payload (plus the max values). */
export interface BudgetSnapshot {
  steps: number
  maxSteps: number
  /** Input tokens summed over steps (cached reads included). */
  tokensIn: number
  tokensOut: number
  /** Part of tokensIn that was served from the provider's prompt cache (Anthropic cache reads, OpenAI cached tokens). */
  cachedInputTokens: number
  /** Part of tokensIn written to the provider's prompt cache (Anthropic). */
  cacheWriteTokens: number
  /** Estimated spend so far in USD. Undefined when the model has no known price (see providers/pricing.ts). */
  costUsd?: number
  /** True when the model has no known price: costUsd is not available and a dollar cap is NOT enforced (a token cap is). */
  costUnknown?: boolean
  /** Per-run cap in USD, when one is set. */
  maxCostUsd?: number
  /** Daily cap in USD and what was already spent today including this run, when a daily cap is set. */
  dailyCapUsd?: number
  dailySpentUsd?: number
  maxTokens: number
  /** ACTIVE time (waits on a human are not counted). */
  elapsedMs: number
  maxWallMs: number
  /** Active time left before the wall-clock limit. */
  remainingMs?: number
  /** Time spent waiting on the person so far (approvals, takeovers, hand-offs): not counted against the run. */
  pausedMs?: number
  /** The run is waiting on the person right now: the clock is stopped. */
  waitingOnHuman?: boolean
}

/** SPEED5 EARLY: the counters of a budget at one moment (BudgetTracker.mark). */
export interface BudgetMark {
  steps: number
  tokensIn: number
  tokensOut: number
  cachedIn: number
  cacheWrite: number
}

export type BudgetLimit = Extract<AgentStopReason, 'max_steps' | 'max_tokens' | 'max_wall_ms' | 'max_tool_calls'>

export interface BudgetWarning {
  budget: 'steps' | 'tokens' | 'time' | 'tool calls'
  used: number
  max: number
}

export class BudgetTracker {
  maxSteps: number
  maxTokens: number
  maxWallMs: number
  /** The budget the run started with: what raiseFor() scales from. */
  protected readonly base: { steps: number; tokens: number; wallMs: number }
  readonly startedAt: number
  private steps = 0
  private tokensIn = 0
  private tokensOut = 0
  private cachedIn = 0
  private cacheWrite = 0
  private cost: number | undefined
  private runCostCap: number | undefined
  private dailyCap: number | undefined
  private dailyBase = 0
  private costUnknown = false
  private tokenCap: number | undefined
  private pausedMs = 0
  private pausedSince: number | undefined
  /** SPEED5 EARLY: what thrown-away model calls spent: shown in the usage figures, not counted against the step and token limits. */
  private aside = { tokensIn: 0, tokensOut: 0, cachedIn: 0, cacheWrite: 0 }
  private readonly wallListeners = new Set<(waiting: boolean) => void>()
  /** Ceiling on REAL time (waits included): 8 h by default. */
  readonly maxAbsoluteWallMs: number

  constructor(
    budget: Partial<RunBudget> = {},
    private readonly now: () => number = Date.now,
  ) {
    this.maxSteps = positive(budget.maxSteps, AGENT_LIMITS.DEFAULT_MAX_STEPS)
    this.maxTokens = positive(budget.maxTokens, AGENT_LIMITS.DEFAULT_MAX_TOKENS)
    this.maxWallMs = positive(budget.maxWallMs, AGENT_LIMITS.DEFAULT_MAX_WALL_MS)
    this.base = { steps: this.maxSteps, tokens: this.maxTokens, wallMs: this.maxWallMs }
    this.maxAbsoluteWallMs = Math.max(this.maxWallMs, positive(budget.maxAbsoluteWallMs, DEFAULT_MAX_ABSOLUTE_WALL_MS))
    this.startedAt = now()
    this.setCostCaps({ maxCostUsd: budget.maxCostUsd, dailyCapUsd: budget.dailyCapUsd, dailySpentUsd: budget.dailySpentUsd })
  }

  /**
   * LONGRUN: a task that declared N parts (the engine's task list) needs more than the standard run: 8 parts or fewer keep the standard budget, 24 parts or more get TWICE the steps,
   * tokens and active time (in between, in proportion). Only ever raises, never beyond 2x; the spend caps (cost, daily cost), the absolute time ceiling and a plan's own limits are not touched.
   * Returns true when something went up.
   */
  raiseFor(parts: number): boolean {
    const factor = Math.max(1, Math.min(2, 1 + (Math.max(0, Math.floor(parts)) - 8) / 16))
    const steps = Math.floor(this.base.steps * factor)
    const tokens = Math.floor(this.base.tokens * factor)
    const wall = Math.floor(this.base.wallMs * factor)
    let changed = false
    if (steps > this.maxSteps) ((this.maxSteps = steps), (changed = true))
    if (tokens > this.maxTokens) ((this.maxTokens = tokens), (changed = true))
    if (wall > this.maxWallMs) ((this.maxWallMs = wall), (changed = true))
    return changed
  }

  /** Configure (or change) the spend caps after construction (the runtime's shared tree sets them at run start). */
  setCostCaps(caps: { maxCostUsd?: number; dailyCapUsd?: number; dailySpentUsd?: number }): void {
    if (caps.maxCostUsd !== undefined) this.runCostCap = positiveOrUndefined(caps.maxCostUsd)
    if (caps.dailyCapUsd !== undefined) this.dailyCap = positiveOrUndefined(caps.dailyCapUsd)
    if (caps.dailySpentUsd !== undefined) this.dailyBase = Math.max(0, caps.dailySpentUsd)
  }

  get costUsd(): number | undefined {
    return this.cost
  }

  /**
   * AC-11: a model without a known price has no dollar figure, so a dollar cap cannot fire. The runtime marks the run "cost unknown" and
   * caps TOKENS instead (the cap only ever goes down). costUsd stays undefined and the snapshot says so: nothing claims a $ cap is enforced.
   */
  markCostUnknown(tokenCap?: number): void {
    this.costUnknown = true
    if (typeof tokenCap === 'number' && Number.isFinite(tokenCap) && tokenCap > 0) this.tokenCap = Math.min(this.tokenCap ?? Number.POSITIVE_INFINITY, Math.floor(tokenCap))
  }

  /**
   * SECFIX2: lower the token limit of this run to `cap` (never raises it; 0 = already used up, so the run stops before its first model call). Unlike markCostUnknown it says nothing about the price.
   * The runtime uses it for what a chat has already used this hour (the per-run limit itself is unchanged).
   */
  limitTokens(cap: number): void {
    if (typeof cap !== 'number' || !Number.isFinite(cap)) return
    this.tokenCap = Math.min(this.tokenCap ?? Number.POSITIVE_INFINITY, Math.max(0, Math.floor(cap)))
  }

  get isCostUnknown(): boolean {
    return this.costUnknown
  }

  /** The token limit in force: the configured maximum, lowered by a cost-unknown cap. */
  get effectiveMaxTokens(): number {
    return Math.min(this.maxTokens, this.tokenCap ?? Number.POSITIVE_INFINITY)
  }

  /** The spend cap that is used up, if any. Kept separate from exceeded() so existing limit consumers keep their type. */
  costExceeded(): 'max_cost' | 'max_daily_cost' | undefined {
    const c = this.cost
    if (c === undefined) return undefined
    if (this.runCostCap !== undefined && c >= this.runCostCap) return 'max_cost'
    if (this.dailyCap !== undefined && this.dailyBase + c >= this.dailyCap) return 'max_daily_cost'
    return undefined
  }

  /** Cost cap nearly used up (default 80%): the loop forces a text-only wrap-up step. */
  costWrapUpReason(fraction = 0.8): 'max_cost' | 'max_daily_cost' | undefined {
    const c = this.cost
    if (c === undefined) return undefined
    if (this.runCostCap !== undefined && c >= this.runCostCap * fraction) return 'max_cost'
    if (this.dailyCap !== undefined && this.dailyBase + c >= this.dailyCap * fraction) return 'max_daily_cost'
    return undefined
  }

  addStep(
    usage?: { inputTokens?: number | undefined; outputTokens?: number | undefined; cachedInputTokens?: number | undefined; cacheWriteTokens?: number | undefined },
    costUsd?: number,
  ): void {
    this.steps += 1
    this.tokensIn += usage?.inputTokens ?? 0
    this.tokensOut += usage?.outputTokens ?? 0
    this.cachedIn += usage?.cachedInputTokens ?? 0
    this.cacheWrite += usage?.cacheWriteTokens ?? 0
    if (costUsd !== undefined) this.cost = (this.cost ?? 0) + costUsd
  }

  /**
   * EXEC1: tokens and dollars of a model request the ENGINE made on behalf of a tool (the page extraction of `extract` / `collect_pages`). Counted like any other
   * request in the run's usage, but it is not a step of the agent loop, so it never uses up the step allowance.
   */
  addModelUsage(usage?: { inputTokens?: number | undefined; outputTokens?: number | undefined }, costUsd?: number): void {
    this.tokensIn += usage?.inputTokens ?? 0
    this.tokensOut += usage?.outputTokens ?? 0
    if (costUsd !== undefined) this.cost = (this.cost ?? 0) + costUsd
  }

  /** SPEED5 EARLY: a point to come back to (see setAsideSince). */
  mark(): BudgetMark {
    return { steps: this.steps, tokensIn: this.tokensIn, tokensOut: this.tokensOut, cachedIn: this.cachedIn, cacheWrite: this.cacheWrite }
  }

  /**
   * SPEED5 EARLY: the model call made since `mark` was thrown away (the person changed what it was made for before it could be used). Its tokens stay in the usage figures (snapshot) because they were spent, its money stays in the cost
   * (a real spend cap counts real spend), but it is not a step of the run and does not bring the run nearer to its step or token limit.
   */
  setAsideSince(mark: BudgetMark): void {
    const d = {
      steps: Math.max(0, this.steps - mark.steps),
      tokensIn: Math.max(0, this.tokensIn - mark.tokensIn),
      tokensOut: Math.max(0, this.tokensOut - mark.tokensOut),
      cachedIn: Math.max(0, this.cachedIn - mark.cachedIn),
      cacheWrite: Math.max(0, this.cacheWrite - mark.cacheWrite),
    }
    this.steps -= d.steps
    this.tokensIn -= d.tokensIn
    this.tokensOut -= d.tokensOut
    this.cachedIn -= d.cachedIn
    this.cacheWrite -= d.cacheWrite
    this.aside.tokensIn += d.tokensIn
    this.aside.tokensOut += d.tokensOut
    this.aside.cachedIn += d.cachedIn
    this.aside.cacheWrite += d.cacheWrite
  }

  get stepsUsed(): number {
    return this.steps
  }
  get tokensUsed(): number {
    return this.tokensIn + this.tokensOut
  }
  /**
   * ACTIVE time: wall clock minus the time the run spent waiting on a human (approval card, takeover, 2FA / CAPTCHA hand-off,
   * quarantine ask, task card). That is what `maxWallMs` limits (AC-02): leaving a card for half an hour must not kill the run.
   */
  get elapsedMs(): number {
    return Math.max(0, this.rawElapsedMs - this.pausedTotalMs)
  }
  /** Real elapsed time since the run started, waits included. Bounded by the absolute ceiling. */
  get rawElapsedMs(): number {
    return this.now() - this.startedAt
  }
  /** Total time spent waiting on a human so far (including a wait in progress). */
  get pausedTotalMs(): number {
    return this.pausedMs + (this.pausedSince !== undefined ? this.now() - this.pausedSince : 0)
  }
  /** True while the run waits on a human: the wall clock is not ticking. */
  get waitingOnHuman(): boolean {
    return this.pausedSince !== undefined
  }
  remainingWallMs(): number {
    return Math.max(0, this.maxWallMs - this.elapsedMs)
  }
  /** Time left before the absolute ceiling (waits included): even a forgotten card does not hold the run forever. */
  remainingAbsoluteMs(): number {
    return Math.max(0, this.maxAbsoluteWallMs - this.rawElapsedMs)
  }

  /**
   * The run starts / stops waiting on a human. Idempotent (the runtime calls it on every state change, from any worker of the tree).
   * Pausing stops the active-time clock; Stop is unaffected (it is a signal, not a clock).
   */
  setHumanWait(waiting: boolean): void {
    if (waiting === (this.pausedSince !== undefined)) return
    if (waiting) {
      this.pausedSince = this.now()
    } else {
      this.pausedMs += this.now() - (this.pausedSince as number)
      this.pausedSince = undefined
    }
    for (const listener of [...this.wallListeners]) {
      try {
        listener(waiting)
      } catch {
        // a listener must never break the budget
      }
    }
  }

  /** Be told when the clock pauses / resumes (the agent loop re-arms its wall-clock timer). Returns the unsubscribe function. */
  onWallClockChange(listener: (waiting: boolean) => void): () => void {
    this.wallListeners.add(listener)
    return () => void this.wallListeners.delete(listener)
  }

  /** The first limit that is used up, if any. */
  exceeded(): BudgetLimit | undefined {
    if (this.steps >= this.maxSteps) return 'max_steps'
    if (this.tokensUsed >= this.effectiveMaxTokens) return 'max_tokens'
    if (this.elapsedMs >= this.maxWallMs || this.rawElapsedMs >= this.maxAbsoluteWallMs) return 'max_wall_ms'
    return undefined
  }

  /**
   * The limit that makes the NEXT step the final one: the last step the budget allows, or a limit
   * that is nearly used up. The loop then forces a text-only wrap-up step.
   */
  wrapUpReason(fraction: number = AGENT_LIMITS.WRAP_UP_FRACTION): BudgetLimit | undefined {
    if (this.maxSteps >= 2 && this.steps >= this.maxSteps - 1) return 'max_steps'
    if (this.tokensUsed >= this.effectiveMaxTokens * fraction) return 'max_tokens'
    if (this.elapsedMs >= this.maxWallMs * fraction) return 'max_wall_ms'
    return undefined
  }

  /**
   * BU8 (browser-use agent/service.py 1543-1566, 'BUDGET WARNING ... >= 75%'): the budgets that are this far used (tokens, steps, active time; the runtime adds tool calls).
   * Never the last-step case: that is wrapUpReason()'s. The caller says each only once.
   */
  earlyWarnings(fraction: number = AGENT_LIMITS.EARLY_WARNING_FRACTION): BudgetWarning[] {
    const out: BudgetWarning[] = []
    if (this.maxSteps >= 4 && this.steps >= this.maxSteps * fraction) out.push({ budget: 'steps', used: this.steps, max: this.maxSteps })
    if (this.tokensUsed >= this.effectiveMaxTokens * fraction) out.push({ budget: 'tokens', used: this.tokensUsed, max: this.effectiveMaxTokens })
    if (this.elapsedMs >= this.maxWallMs * fraction) out.push({ budget: 'time', used: this.elapsedMs, max: this.maxWallMs })
    return out
  }

  snapshot(): BudgetSnapshot {
    return {
      steps: this.steps,
      maxSteps: this.maxSteps,
      tokensIn: this.tokensIn + this.aside.tokensIn,
      tokensOut: this.tokensOut + this.aside.tokensOut,
      cachedInputTokens: this.cachedIn + this.aside.cachedIn,
      cacheWriteTokens: this.cacheWrite + this.aside.cacheWrite,
      ...(this.cost !== undefined ? { costUsd: Math.round(this.cost * 1e6) / 1e6 } : {}),
      ...(this.runCostCap !== undefined ? { maxCostUsd: this.runCostCap } : {}),
      ...(this.dailyCap !== undefined ? { dailyCapUsd: this.dailyCap, dailySpentUsd: Math.round((this.dailyBase + (this.cost ?? 0)) * 1e6) / 1e6 } : {}),
      maxTokens: this.effectiveMaxTokens,
      elapsedMs: this.elapsedMs,
      maxWallMs: this.maxWallMs,
      // honest time display: active time left, and how long the run has been waiting on the person (not counted against it)
      ...(this.costUnknown ? { costUnknown: true } : {}),
      remainingMs: this.remainingWallMs(),
      pausedMs: this.pausedTotalMs,
      waitingOnHuman: this.waitingOnHuman,
    }
  }
}

function positiveOrUndefined(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function positive(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

export type BudgetInput = Partial<RunBudget> | BudgetTracker

export function toTracker(input: BudgetInput | undefined): BudgetTracker {
  return input instanceof BudgetTracker ? input : new BudgetTracker(input)
}
