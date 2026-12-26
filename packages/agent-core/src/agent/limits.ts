// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/shared/src/constants/limits.ts, AGPL-3.0-or-later; modified for Acira.

export const AGENT_LIMITS = {
  /** Default step budget when the caller does not supply one. */
  DEFAULT_MAX_STEPS: 100,
  /** Default total tokens (input + output, summed across steps). */
  DEFAULT_MAX_TOKENS: 2_000_000,
  /** Default wall clock for one run. */
  DEFAULT_MAX_WALL_MS: 15 * 60 * 1000,
  /** Fallback context window when the model's is unknown. */
  DEFAULT_CONTEXT_WINDOW: 200_000,
  /** Tokens reserved for the model's response when computing the compaction threshold. */
  COMPACTION_RESERVE_TOKENS: 20_000,
  /** System prompt + tool schemas, which prepareStep cannot see. */
  COMPACTION_FIXED_OVERHEAD: 12_000,
  /** Flat cost charged per image in token estimates. */
  COMPACTION_IMAGE_TOKEN_ESTIMATE: 1_000,
  /** Recent messages whose tool calls survive the first prune pass. */
  COMPACTION_PRUNE_KEEP_RECENT_MESSAGES: 6,
  /** Hard cap on one tool result string handed to the model (chars). */
  MAX_TOOL_OUTPUT_CHARS: 120_000,
  /** Fraction of a budget at which the loop forces a final text-only wrap-up step. */
  WRAP_UP_FRACTION: 0.9,
  /** BU8 (browser-use service.py 1543-1566): one calm notice to the model when a budget is this far used, so it finishes the open parts or delivers a partial result before the last step. */
  EARLY_WARNING_FRACTION: 0.75,
} as const
