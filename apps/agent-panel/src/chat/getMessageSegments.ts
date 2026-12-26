// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS packages/browseros-agent/apps/app/screens/sidepanel/index/getMessageSegments.ts @ a7e536e
// (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira: nudge segments removed; tool parts only
// feed the fallback work log (the real work log is built from ledger events, which carry the account and the rule).
import type { UIMessage } from 'ai'

export type ToolInvocationState =
  | 'partial-call' | 'call' | 'result' | 'input-streaming' | 'input-available' | 'output-available' | 'output-error'
  | 'approval-requested' | 'approval-responded' | 'output-denied'

export interface ToolInvocationInfo {
  state: ToolInvocationState
  toolCallId: string
  toolName: string
  input: Record<string, unknown>
  output: unknown
  approval?: { id: string; approved?: boolean; reason?: string }
}

export type MessageSegment =
  | { type: 'text'; key: string; text: string; /** DSNB13c (REAL53): the text is complete (the stream's text-end came; a saved message has no state and is complete) */ done: boolean }
  | { type: 'reasoning'; key: string; text: string; isStreaming: boolean }
  | { type: 'tool-batch'; key: string; tools: ToolInvocationInfo[] }

export const getMessageSegments = (message: UIMessage, isLastMessage: boolean, isStreaming: boolean): MessageSegment[] => {
  const segments: MessageSegment[] = []
  let batch: ToolInvocationInfo[] = []
  let textCount = 0
  let reasoningCount = 0

  const flush = () => {
    if (batch.length > 0) {
      segments.push({ type: 'tool-batch', key: `${message.id}-tools-${batch[0]!.toolCallId}`, tools: [...batch] })
      batch = []
    }
  }

  for (let i = 0; i < message.parts.length; i++) {
    const part = message.parts[i]!
    if (part.type === 'text') {
      flush()
      segments.push({ type: 'text', key: `${message.id}-text-${textCount++}`, text: part.text, done: (part as { state?: string }).state !== 'streaming' })
    } else if (part.type === 'reasoning') {
      flush()
      segments.push({
        type: 'reasoning',
        key: `${message.id}-reasoning-${reasoningCount++}`,
        text: part.text,
        isStreaming: isStreaming && i === message.parts.length - 1 && isLastMessage,
      })
    } else if (part.type?.startsWith('tool-') || part.type === 'dynamic-tool') {
      const tp = part as unknown as {
        toolCallId: string; type: string; toolName?: string; state: ToolInvocationState
        input: Record<string, unknown>; output: unknown; approval?: ToolInvocationInfo['approval']
      }
      const toolName = part.type === 'dynamic-tool' ? (tp.toolName ?? 'tool') : tp.type.replace('tool-', '')
      batch.push({ state: tp.state, toolCallId: tp.toolCallId, toolName, input: tp?.input ?? {}, output: tp?.output, approval: tp?.approval })
    }
  }
  flush()
  return segments
}
