// SPDX-License-Identifier: AGPL-3.0-only
// How much page text one tool result may carry, as a function of the run's model window (ToolContext.contextWindow, filled per
// run by the runtime). A fixed 8000-token snapshot is a drop in a 200k window and half of a 16k one: small local models drowned in
// it. With no window known the previous fixed values apply.

import type { ToolContext } from '../contracts'
import { MAX_SNAPSHOT_TOKENS } from '../cdp/snapshot/view'

export interface ToolBudgets {
  /** snapshot tool, first chunk and every `more` continuation (estimated tokens). */
  snapshot: number
  /** The outline navigate appends. */
  navigate: number
  /** The outline tabs(open) appends. */
  openTab: number
  /** Inline page-change text of act / diff. */
  diff: number
  /** read: characters per call. */
  readChars: number
  /** Largest `maxTokens` a model may ask the snapshot tool for. */
  snapshotCeiling: number
}

export const DEFAULT_BUDGETS: Readonly<ToolBudgets> = {
  snapshot: 8_000,
  navigate: 5_000,
  openTab: 3_000,
  diff: 10_000,
  readChars: 20_000,
  snapshotCeiling: MAX_SNAPSHOT_TOKENS,
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.round(n)))

/** Share of the window each kind of result may take, with floors (still useful on a tiny window) and caps (no need to grow forever). */
export function budgetsForWindow(contextWindow: number | undefined): ToolBudgets {
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow < 1) return { ...DEFAULT_BUDGETS }
  const w = contextWindow
  return {
    snapshot: clamp(w * 0.25, 1_000, 12_000),
    navigate: clamp(w * 0.15, 1_000, 7_500),
    openTab: clamp(w * 0.1, 1_000, 5_000),
    diff: clamp(w * 0.15, 1_000, 10_000),
    // read is measured in characters (about 3 per token): 20% of the window.
    readChars: clamp(w * 0.2 * 3, 3_000, 20_000),
    snapshotCeiling: clamp(w * 0.4, 1_000, MAX_SNAPSHOT_TOKENS),
  }
}

export function budgetsFor(ctx: Pick<ToolContext, 'contextWindow'>): ToolBudgets {
  return budgetsForWindow(ctx.contextWindow)
}
