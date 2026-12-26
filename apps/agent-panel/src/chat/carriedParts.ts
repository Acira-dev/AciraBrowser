// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (an earlier pass): when the AI provider fails and the run tries again, the core starts the retry turn as a NEW assistant message (its note to the model
// is a user message). The chat client then pushes a new message that carries every part streamed so far, while the earlier message keeps them too: the
// thread showed the same words twice ("Opening." / "Opening.") until the run ended and the saved transcript replaced the live one. The later message shows
// only what is new in it; nothing else changes (the saved transcript is already right).
import type { UIMessage } from 'ai'

type Part = UIMessage['parts'][number]

const keyOf = (p: Part): string => {
  const o = p as { type: string; text?: unknown; toolCallId?: unknown; url?: unknown }
  return `${o.type}|${typeof o.toolCallId === 'string' ? o.toolCallId : ''}|${typeof o.text === 'string' ? o.text : ''}|${typeof o.url === 'string' ? o.url : ''}`
}

const says = (p: Part): boolean => p.type === 'text' || p.type === 'dynamic-tool' || p.type.startsWith('tool-')

/** True when `m` starts with every part of `prev` (and `prev` has words or a tool call: a message of bare step marks is not "carried"). */
function carries(prev: UIMessage, m: UIMessage): boolean {
  if (prev.role !== 'assistant' || m.role !== 'assistant') return false
  if (prev.parts.length === 0 || m.parts.length < prev.parts.length || !prev.parts.some(says)) return false
  return prev.parts.every((p, k) => keyOf(p) === keyOf(m.parts[k]!))
}

/** An assistant message right after another assistant message whose parts it starts with shows only the rest; one with nothing else is left out. Pure; the input is untouched. */
export function withoutCarriedParts(messages: UIMessage[]): UIMessage[] {
  let changed = false
  const out: UIMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!
    const prev = i > 0 ? messages[i - 1]! : undefined // compared with the message as it came, not as shown
    if (prev && carries(prev, m)) {
      changed = true
      if (m.parts.length > prev.parts.length) out.push({ ...m, parts: m.parts.slice(prev.parts.length) })
      continue
    }
    out.push(m)
  }
  return changed ? out : messages
}
