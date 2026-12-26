// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/agent/compaction.ts, AGPL-3.0-or-later; modified for Acira.

import { type ModelMessage, pruneMessages } from 'ai'
import { stripBinaryContent } from './compaction-content'
import { pruneStaleToolOutputs } from './stale-output'
import { estimateTokens, estimateTotalTokens, getCurrentTokenCount, type StepWithUsage } from './compaction-tokens'
import { AGENT_LIMITS } from './limits'

export type { StepWithUsage }
export { estimateTokens, estimateTotalTokens, getCurrentTokenCount }

export interface CompactionConfig {
  contextWindow: number
  /** Tokens kept free for the reply (default 20k, never more than half the window). Small local windows pass a quarter of it. */
  reserveTokens?: number
  /** Observability hook (tests, ledger). Called whenever compaction changed the transcript. */
  onCompact?: (info: CompactionInfo) => void
  /** EXEC3 port 3: when whole messages must be dropped, the person's messages go last (assistant text first, oldest first). */
  keepUserMessages?: boolean
}

export type CompactionStage = 'pruned' | 'shrunk-outputs' | 'cleared-tool-calls' | 'dropped-oldest'

export interface CompactionInfo {
  stage: CompactionStage
  currentTokens: number
  resultTokens: number
  threshold: number
  before: number
  after: number
  stillOverBudget: boolean
}

export interface CompactionBudget {
  /** Context window actually used, after rejecting nonsense values. */
  contextWindow: number
  /** Compaction runs once the estimated prompt exceeds this. */
  threshold: number
  /** System prompt and tool schemas, which `prepareStep` cannot see. */
  overhead: number
}

/**
 * Derives the single trigger threshold from the context window. The reserve leaves room for the
 * model's response and is capped at half the window so small (local) models are not left with a
 * negative budget; overhead is capped alongside it so it alone can never pin compaction on.
 */
/** The previous step's reported prompt size minus tokens this step's pruning already removed (see create-agent). */
export function discountLastStep<T extends StepWithUsage>(steps: ReadonlyArray<T>, tokens: number): ReadonlyArray<T> {
  const last = steps.at(-1)
  const input = last?.usage?.inputTokens
  if (!last || input == null || input <= 0) return steps
  return [...steps.slice(0, -1), { ...last, usage: { ...last.usage, inputTokens: Math.max(1, input - tokens) } }]
}

export function computeBudget(contextWindow: number, reserveTokens?: number): CompactionBudget {
  const window =
    Number.isFinite(contextWindow) && contextWindow >= 1 ? Math.floor(contextWindow) : AGENT_LIMITS.DEFAULT_CONTEXT_WINDOW
  const reserve = Math.min(reserveTokens && reserveTokens > 0 ? reserveTokens : AGENT_LIMITS.COMPACTION_RESERVE_TOKENS, Math.floor(window * 0.5))
  const overhead = Math.min(AGENT_LIMITS.COMPACTION_FIXED_OVERHEAD, Math.floor(window * 0.4))
  return { contextWindow: window, threshold: window - reserve, overhead }
}

/**
 * Drops the oldest messages until the transcript fits, keeping the first message and the longest
 * recent suffix that still fits alongside it. Only runs after every tool call has been pruned
 * away, so it cannot separate a tool call from its result.
 */
function dropOldestMessages(messages: ModelMessage[], threshold: number, overhead: number): ModelMessage[] {
  if (messages.length <= 2) return messages

  const costs = messages.map((message) => estimateTokens([message]))
  let budget = threshold - overhead - costs[0]
  let start = messages.length

  for (let i = messages.length - 1; i >= 1; i--) {
    if (costs[i] > budget) break
    budget -= costs[i]
    start = i
  }

  if (start >= messages.length) return [messages[0], messages[messages.length - 1]]
  return [messages[0], ...messages.slice(start)]
}

/**
 * EXEC3 port 3 (Hermes agent/context_compressor.py: protect the head and the person's own turns, drop the middle first): like dropOldestMessages, but the person's messages
 * are the last to go. Pass 1 removes assistant text oldest-first (never the first message, never the last two); pass 2 removes the person's oldest messages only if that is still not enough.
 */
export function dropOldestKeepingUser(messages: ModelMessage[], threshold: number, overhead: number): ModelMessage[] {
  if (messages.length <= 2) return messages
  const costs = messages.map((message) => estimateTokens([message]))
  const keep = messages.map(() => true)
  let total = overhead + costs.reduce((a, b) => a + b, 0)
  for (const dropUsers of [false, true]) {
    for (let i = 1; i < messages.length - 2 && total > threshold; i++) {
      if (!keep[i] || (messages[i].role === 'user') !== dropUsers) continue
      keep[i] = false
      total -= costs[i]
    }
  }
  return messages.filter((_, i) => keep[i])
}

/**
 * Builds the `prepareStep` callback that keeps a run inside its context window: one trigger
 * threshold, one compaction path (strip binaries, prune reasoning + old tool calls), one
 * deterministic fallback (clear all tool calls, then drop oldest messages).
 *
 * The system prompt is never at risk: it reaches the model as the agent's `instructions`, which
 * this callback never returns.
 */
export function createCompactionPrepareStep(userConfig?: Partial<CompactionConfig>) {
  const { threshold, overhead } = computeBudget(userConfig?.contextWindow ?? AGENT_LIMITS.DEFAULT_CONTEXT_WINDOW, userConfig?.reserveTokens)
  const keepRecent = AGENT_LIMITS.COMPACTION_PRUNE_KEEP_RECENT_MESSAGES
  const notify = userConfig?.onCompact

  return async ({
    messages,
    steps,
  }: {
    messages: ModelMessage[]
    steps: ReadonlyArray<StepWithUsage>
  }): Promise<{ messages: ModelMessage[] }> => {
    const currentTokens = getCurrentTokenCount(steps, messages, overhead)
    if (currentTokens <= threshold) return { messages }

    // Path 1: drop binary payloads, then let the SDK prune reasoning and older tool exchanges.
    // Pruning through the SDK is what keeps tool calls paired with their results.
    const compacted = pruneMessages({
      messages: stripBinaryContent(messages),
      reasoning: 'all',
      toolCalls: `before-last-${keepRecent}-messages`,
      emptyMessages: 'remove',
    })
    const compactedTokens = estimateTotalTokens(compacted, overhead)
    if (compactedTokens <= threshold) {
      notify?.({
        stage: 'pruned',
        currentTokens,
        resultTokens: compactedTokens,
        threshold,
        before: messages.length,
        after: compacted.length,
        stillOverBudget: false,
      })
      return { messages: compacted }
    }

    // Fallback 1: shrink the bulky OLD results to one-line stubs (what happened survives; the call/result pairs stay), keeping the two
    // newest in full. Clearing every exchange is the next resort: a small model that loses its whole history redoes step 1 forever.
    const shrunk = pruneStaleToolOutputs(compacted, { keepRecent: 2, minChars: 600 })
    const shrunkTokens = estimateTotalTokens(shrunk, overhead)
    if (shrunkTokens <= threshold) {
      notify?.({
        stage: 'shrunk-outputs',
        currentTokens,
        resultTokens: shrunkTokens,
        threshold,
        before: messages.length,
        after: shrunk.length,
        stillOverBudget: false,
      })
      return { messages: shrunk }
    }

    // Fallback 2: clear every remaining tool exchange.
    const cleared = pruneMessages({ messages: compacted, reasoning: 'all', toolCalls: 'all', emptyMessages: 'remove' })
    const clearedTokens = estimateTotalTokens(cleared, overhead)
    if (clearedTokens <= threshold) {
      notify?.({
        stage: 'cleared-tool-calls',
        currentTokens,
        resultTokens: clearedTokens,
        threshold,
        before: messages.length,
        after: cleared.length,
        stillOverBudget: false,
      })
      return { messages: cleared }
    }

    // Fallback 3: what is left is plain text, which pruning cannot touch, so drop whole messages.
    const floor = userConfig?.keepUserMessages ? dropOldestKeepingUser(cleared, threshold, overhead) : dropOldestMessages(cleared, threshold, overhead)
    const floorTokens = estimateTotalTokens(floor, overhead)
    notify?.({
      stage: 'dropped-oldest',
      currentTokens,
      resultTokens: floorTokens,
      threshold,
      before: messages.length,
      after: floor.length,
      // A single message larger than the window cannot be shrunk by dropping whole messages.
      stillOverBudget: floorTokens > threshold,
    })
    return { messages: floor }
  }
}
