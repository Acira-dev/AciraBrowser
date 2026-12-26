// SPDX-License-Identifier: AGPL-3.0-only
// Auto-clear budget (21 §1.8 item 5): at most 3 T3 auto-clears and 15 other auto-clears that rest on the AI checkers' facts, per run. When it is spent the engine treats the step as a doubt.
// R101 ENGINE3 (reviewer C4, audit D1): the rolling 40-per-hour counter shared by ALL runs is deleted (one run starved the next and parallel runs), and a deterministic or E1 allow never spends it.
// Nothing here is shared between runs.

/** `perHour` is gone (ENGINE3); the optional field stays only so old readers compile. */
export interface BudgetLimits { t3PerRun: number; otherPerRun: number; perHour?: number }
export const DEFAULT_BUDGET: BudgetLimits = { t3PerRun: 3, otherPerRun: 15 }

/** `hour` is always 0 (no cross-run counter since ENGINE3); kept so old readers compile. */
export interface BudgetSnapshot { runT3: number; runOther: number; hour: 0; limits: BudgetLimits }

export class AutoClearBudget {
  private readonly perRun = new Map<string, { t3: number; other: number }>()

  /** SEAM2 group 4: the limits may be a provider (the numbers come from the decision client's permit, guard/sync-tables.ts); the counters stay here. */
  constructor(private readonly limits: BudgetLimits | ((runId: string) => BudgetLimits) = DEFAULT_BUDGET) {} // FIX3 (item 1d): the provider is told WHICH run (a task's allowance is its own permit's)

  snapshot(runId: string, _now: number): BudgetSnapshot {
    const r = this.perRun.get(runId) ?? { t3: 0, other: 0 }
    return { runT3: r.t3, runOther: r.other, hour: 0, limits: typeof this.limits === 'function' ? this.limits(runId) : this.limits }
  }

  /** Counts one auto-clear that rested on the AI checkers' facts. Call only when such an allow decision is actually issued. */
  record(runId: string, isT3: boolean, _now: number): void {
    const r = this.perRun.get(runId) ?? { t3: 0, other: 0 }
    if (isT3) r.t3++
    else r.other++
    this.perRun.set(runId, r)
    if (this.perRun.size > 2000) this.perRun.delete(this.perRun.keys().next().value as string)
  }

  /**
   * FIX1 (V1): check the allowance and count the clear in ONE synchronous step. The decision itself may be a network call (the client), so a snapshot taken before it can be stale by the time
   * it answers: with parallel steps every one of them saw the same count. The clear is counted here, against the LIVE counter, right before it is issued; false = the allowance is spent
   * (the caller asks instead of allowing). Same result as `record` for steps that run one after the other.
   */
  tryRecord(runId: string, isT3: boolean, now: number): boolean {
    const lim = typeof this.limits === 'function' ? this.limits(runId) : this.limits
    const r = this.perRun.get(runId) ?? { t3: 0, other: 0 }
    if (isT3 ? r.t3 >= lim.t3PerRun : r.other >= lim.otherPerRun) return false
    this.record(runId, isT3, now)
    return true
  }

  forgetRun(runId: string): void {
    this.perRun.delete(runId)
  }
}

export function budgetExceeded(b: BudgetSnapshot, isT3: boolean): boolean {
  return isT3 ? b.runT3 >= b.limits.t3PerRun : b.runOther >= b.limits.otherPerRun
}
