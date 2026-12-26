// SPDX-License-Identifier: AGPL-3.0-only
// Replaces OLD bulky page-observation tool results with a one-line stub before each model call.
//
// A browsing loop re-sends the whole transcript every step. After the agent has moved on, an old
// snapshot (refs are already stale) or an old page read is dead weight: it costs input tokens and
// latency on every later step and it distracts the model. The step that just ran is NEVER touched (the model has not read it yet) and
// the newest `keepRecent` steps (token-budgeted) stay intact; older ones become "[Earlier snapshot result omitted ...]". Errors and small results
// (act diffs, tabs lists, clicks) are never touched, and tool calls are never removed, so call/result
// pairing stays valid for every provider.
//
// This is cheaper and more predictable than waiting for token-pressure compaction, which only fires
// near the context limit.

import type { ModelMessage, ToolResultPart } from 'ai'
import { estimateToolResultOutput } from './compaction-content'

export interface StaleOutputOptions {
  /**
   * Newest STEPS (an assistant turn and all its parallel results) whose bulky results are kept in full. Includes the step that just
   * ran, which is always kept whatever its size. Default 2.
   */
  keepRecent?: number
  /** Token budget for everything that is kept in full (the current step is exempt: it is never pruned). Default unlimited. */
  maxKeptTokens?: number
  /** A result is "bulky" at or above this many characters. Default 2500. */
  minChars?: number
  /** Tools whose results may be pruned. Default: the page-observation tools. */
  tools?: ReadonlyArray<string>
  /**
   * Prune only once this many MORE bulky results than keepRecent have piled up, then prune back down to keepRecent.
   * Batches the rewrites so a provider prompt cache keeps hitting on the steps in between. Default 0 (prune every step).
   */
  slack?: number
}

// `tabs` opens a page and returns its outline (bulky); small results (a tab list) fall under minChars and are never touched.
export const DEFAULT_PRUNABLE_TOOLS: ReadonlyArray<string> = ['snapshot', 'navigate', 'read', 'grep', 'find_elements', 'diff', 'act', 'screenshot', 'tabs']

type Output = ToolResultPart['output']

/** First line of a text result ("Opened tab t3: ... K2 - Wikipedia", "Navigated (url) to ..."): what happened survives the stub. */
function headOf(output: Output): string {
  let text = ''
  if (output.type === 'text') text = output.value
  else if (output.type === 'content') text = output.value.find((p): p is { type: 'text'; text: string } => p.type === 'text')?.text ?? ''
  const first = text.split('\n', 1)[0]?.trim() ?? ''
  return first.length > 160 ? `${first.slice(0, 160)}...` : first
}

function stub(toolName: string, chars: number, head = ''): Output {
  return {
    type: 'text',
    value: `[Earlier ${toolName} result omitted to save context (${chars} characters${head ? `; it began: ${head}` : ''}). Run ${toolName === 'read' ? 'read' : 'a fresh snapshot or read'} again if you still need that page content; any facts you needed should already be in your task list or notes.]`,
  }
}

export function pruneStaleToolOutputs(messages: ModelMessage[], options: StaleOutputOptions = {}): ModelMessage[] {
  const keepRecent = Math.max(1, options.keepRecent ?? 2)
  const slack = options.slack ?? 0
  const minChars = options.minChars ?? 2500
  const maxKeptTokens = options.maxKeptTokens ?? Number.POSITIVE_INFINITY
  const prunable = new Set(options.tools ?? DEFAULT_PRUNABLE_TOOLS)

  // A "step" is one assistant turn plus the tool results that answer it (parallel calls arrive together). The results after the LAST
  // assistant message are the step that just ran: the model has not read them yet, so they are never touched (AC-01: with five
  // parallel `tabs open` the model used to see STUB, STUB, STUB, full, full).
  let lastAssistant = -1
  messages.forEach((m, mi) => {
    if (m.role === 'assistant') lastAssistant = mi
  })

  type Bulky = { msg: number; part: number; chars: number; tool: string; head: string }
  const steps = new Map<number, Bulky[]>() // assistant message index -> bulky results of that step, in order
  let owner = -1
  messages.forEach((m, mi) => {
    if (m.role === 'assistant') owner = mi
    if (m.role !== 'tool') return
    m.content.forEach((p, pi) => {
      if (p.type !== 'tool-result' || !prunable.has(p.toolName)) return
      if (p.output.type === 'error-text' || p.output.type === 'error-json' || p.output.type === 'execution-denied') return
      const { chars, images } = estimateToolResultOutput(p.output)
      const total = chars + images * 1000
      if (total < minChars) return
      const list = steps.get(owner) ?? []
      list.push({ msg: mi, part: pi, chars: total, tool: p.toolName, head: headOf(p.output) })
      steps.set(owner, list)
    })
  })

  const tokensOf = (list: Bulky[]) => list.reduce((s, b) => s + Math.ceil(b.chars / 3), 0)
  const current = steps.get(lastAssistant)
  const older = [...steps.entries()].filter(([o]) => o !== lastAssistant).sort((a, b) => b[0] - a[0]) // newest older step first

  // Nothing to do while the older bulky steps still fit (batching with `slack` keeps a prompt cache hitting between rewrites).
  // keepRecent counts STEPS and includes the current one; the token budget covers everything that is kept.
  const olderSlots = Math.max(0, keepRecent - (current ? 1 : 0))
  const currentTokens = current ? tokensOf(current) : 0
  const olderTokens = older.reduce((s, [, list]) => s + tokensOf(list), 0)
  if (older.length <= olderSlots + slack && currentTokens + olderTokens <= maxKeptTokens) return messages

  const drop = new Map<number, Map<number, { chars: number; tool: string; head: string }>>()
  let keptSteps = 0
  let keptTokens = currentTokens
  for (const [, list] of older) {
    const cost = tokensOf(list)
    if (keptSteps < olderSlots && keptTokens + cost <= maxKeptTokens) {
      keptSteps++
      keptTokens += cost
      continue
    }
    for (const b of list) {
      if (!drop.has(b.msg)) drop.set(b.msg, new Map())
      drop.get(b.msg)!.set(b.part, { chars: b.chars, tool: b.tool, head: b.head })
    }
  }
  if (drop.size === 0) return messages

  return messages.map((m, mi) => {
    const hit = drop.get(mi)
    if (!hit || m.role !== 'tool') return m
    return {
      ...m,
      content: m.content.map((p, pi) => {
        const h = hit.get(pi)
        return h && p.type === 'tool-result' ? { ...p, output: stub(h.tool, h.chars, h.head) } : p
      }),
    }
  })
}
