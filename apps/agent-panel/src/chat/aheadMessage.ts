// SPDX-License-Identifier: AGPL-3.0-only
// Build 36 (b): the person's message is in the thread the moment they send it, also when the last answer has only just ended. The stream of that answer stays open a moment longer (transport.ts,
// 400 ms for late parts), and a new message can only go out once it has closed: the words used to be nowhere for that wait (the box already empty, no bubble yet: 74 to 113 ms measured, up to 400).
// The bubble shown ahead is the very message that is sent after the wait (the same id, the same parts), so the thread swaps nothing when the real one arrives: one bubble, never two, never none.
import type { FileUIPart, UIMessage } from 'ai'

export interface Ahead { chatId: string; message: UIMessage }

let n = 0
/** A message id of the panel's own (the AI SDK makes one when none is given; main keeps its own ids, so any unique string does). */
export const aheadId = (): string => `u-${Date.now().toString(36)}-${(n++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** The message as it will be sent: the files first, then the words (what sendMessage builds from `text` and `files`). */
export function aheadMessage(id: string, files: readonly FileUIPart[], text: string, metadata?: unknown): UIMessage {
  return { id, role: 'user', parts: [...files, { type: 'text', text }], ...(metadata !== undefined ? { metadata } : {}) } as UIMessage
}

/** The thread with the message shown ahead at its end, until the live list holds it (then the live one is the bubble). Another chat's is never shown. */
export function withAhead(shown: UIMessage[], live: readonly UIMessage[], ahead: Ahead | null, chatId: string): UIMessage[] {
  if (!ahead || ahead.chatId !== chatId || live.some(m => m.id === ahead.message.id)) return shown
  return [...shown, ahead.message]
}
