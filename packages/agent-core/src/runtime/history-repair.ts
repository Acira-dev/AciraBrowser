// SPDX-License-Identifier: AGPL-3.0-only
// S2 (NG-6 "Ask again" / "Run again"): a run stopped while a tool call was still waiting (an unanswered rules card or approval, Stop during a
// slow step) leaves that call in the chat history with no result. Every later turn of the chat then failed at once with the provider error
// "Tool result is missing for tool call ...". Before a turn is sent, such a call is closed as an error result that says it was stopped (it
// never ran to completion); a call whose input never finished streaming is dropped. The stored history is not rewritten here.

import type { UIMessage } from 'ai'

export const STOPPED_TOOL_TEXT = 'Stopped before this step finished: it did not run. Ask the person before trying it again.'

type ToolPart = { type: string; toolCallId?: string; state?: string; input?: unknown; errorText?: string }

const isToolPart = (p: { type?: unknown }): boolean => typeof p.type === 'string' && (p.type.startsWith('tool-') || p.type === 'dynamic-tool')

/** The same messages, with every tool call that has no result closed (or dropped when its input is incomplete). Unchanged messages keep their identity. */
export function closeDanglingToolCalls(messages: readonly UIMessage[]): UIMessage[] {
  let changed = false
  const out = messages.map((m) => {
    if (m.role !== 'assistant' || !Array.isArray(m.parts)) return m
    let touched = false
    const parts: UIMessage['parts'] = []
    for (const part of m.parts) {
      const p = part as unknown as ToolPart
      if (!isToolPart(p)) {
        parts.push(part)
        continue
      }
      if (p.state === 'input-streaming') {
        touched = true
        continue
      }
      if (p.state === 'input-available' || p.state === 'approval-requested' || p.state === 'approval-responded') {
        touched = true
        parts.push({ ...(part as object), state: 'output-error', errorText: STOPPED_TOOL_TEXT } as unknown as UIMessage['parts'][number])
        continue
      }
      parts.push(part)
    }
    if (!touched) return m
    changed = true
    return { ...m, parts }
  })
  return changed ? out : (messages as UIMessage[])
}

/** SEC-REAL-1: what replaces a past tool call whose stored input the tool's own schema no longer accepts. */
export const UNREPLAYABLE_TOOL_TEXT = (tool: string): string => `(An earlier ${tool} step is left out here: its details cannot be shown again. Do not repeat it; read the page to see where things stand.)`

type InputSchema = { safeParse(v: unknown): { success: boolean } }

/**
 * SEC-REAL-1: the SDK re-validates every past tool call's input against the tool's schema before a turn is sent. One stored call that no
 * longer passes (a scrubbed secret under a ref key, an older schema, a malformed call of a weak model kept in the history) used to fail
 * EVERY later turn of the chat ("Type validation failed for messages[...]"): the run ended "Acira hit a problem" and so did Resume and every
 * follow-up. Such a call is replaced, for the model only, by a short note (the stored history is not rewritten). Unchanged messages keep
 * their identity.
 */
export function dropUnreplayableToolCalls(messages: readonly UIMessage[], schemas: ReadonlyMap<string, InputSchema>): UIMessage[] {
  let changed = false
  const out = messages.map((m) => {
    if (m.role !== 'assistant' || !Array.isArray(m.parts)) return m
    let touched = false
    const parts = m.parts.map((part) => {
      const p = part as unknown as ToolPart & { toolName?: string }
      if (!isToolPart(p) || p.input === undefined) return part
      const name = p.type === 'dynamic-tool' ? p.toolName : p.type.slice('tool-'.length)
      const schema = name ? schemas.get(name) : undefined
      if (!schema) return part
      let ok = false
      try {
        ok = schema.safeParse(p.input).success
      } catch {
        ok = false
      }
      if (ok) return part
      touched = true
      return { type: 'text', text: UNREPLAYABLE_TOOL_TEXT(name ?? 'tool') } as UIMessage['parts'][number]
    })
    if (!touched) return m
    changed = true
    return { ...m, parts }
  })
  return changed ? out : (messages as UIMessage[])
}
