// SPDX-License-Identifier: AGPL-3.0-only
// R101 plat r2 (founder, 21 Nov night): a message handed to the agent while it works ("Send now", or a stop phrase) is the person's bubble IN THE THREAD at the moment the agent reads it,
// before anything the agent writes after that, and a quiet delivered state. The core says when (the `notice.queue_delivered` event carries the words and how many parts the agent's live message
// had); until the run ends and the saved transcript (already in delivery order) replaces the live one, the thread is shown split at that place.
import type { UIMessage } from 'ai'

export interface DeliveredMessage {
  id: string
  text: string
  /** The assistant message that was streaming when the agent read it, and how many parts it had then. */
  anchorId: string
  afterParts: number
  /** 14.11 (review): the quiet line under the bubble while the words have not been read. `plan`: typed at the plan card, said there and nowhere else; `notSent`: that card ran without them;
   *  `start`, `step`, `answer`: handed over, read when the task starts, after this step, when the question above is answered. Gone (undefined) once the agent has read it. */
  note?: PendingNote
  /** The person typed these words (and pressed Send now / Send to the agent): it is their send, the thread brings it into view. Not set for what the agent read from the tray on its own. */
  mine?: true
}

export type PendingNote = 'plan' | 'notSent' | 'start' | 'step' | 'answer'

/** A bubble that has no assistant message to sit in yet (the plan card, a task that has not written anything): `anchorId` is empty and it is drawn at the end of the thread (Turn.tailUsers). */
export const TAIL = ''

/** The id of the piece of an assistant message after its k-th delivery (the first piece keeps the message's own id). */
export const pieceId = (anchorId: string, k: number): string => `${anchorId}~${k}`

/** The live messages with each delivered bubble put where it was read: [what the agent had written, the person's bubble, what it wrote after]. Pure; the input is untouched. */
const bubbleOf = (d: DeliveredMessage, tail = false): UIMessage => ({ id: d.id, role: 'user', parts: [{ type: 'text', text: d.text }], ...(d.note ? { metadata: { pendingNote: d.note, ...(tail ? { tail: true } : {}) } } : {}) } as UIMessage)

export function withDeliveries(messages: UIMessage[], delivered: readonly DeliveredMessage[] | undefined): UIMessage[] {
  if (!delivered || delivered.length === 0) return messages
  const out: UIMessage[] = []
  for (const m of messages) {
    const mine = m.role === 'assistant' ? delivered.filter(d => d.anchorId === m.id && d.anchorId !== TAIL) : []
    if (mine.length === 0) { out.push(m); continue }
    const sorted = [...mine].sort((a, b) => a.afterParts - b.afterParts)
    let from = 0
    let piece = 0
    const take = (to: number): void => {
      const parts = m.parts.slice(from, to)
      from = to
      if (parts.length === 0) return
      out.push({ ...m, id: piece === 0 ? m.id : pieceId(m.id, piece), parts })
      piece++
    }
    sorted.forEach((d, i) => {
      take(Math.min(Math.max(d.afterParts, from), m.parts.length))
      out.push(bubbleOf(d))
      piece = Math.max(piece, i + 1)
    })
    take(m.parts.length)
  }
  for (const d of delivered) if (d.anchorId === TAIL) out.push(bubbleOf(d, true))
  return out
}
