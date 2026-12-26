// SPDX-License-Identifier: AGPL-3.0-only
// What a run answered, and what the person asked: read from the stored chat messages (the same read the scheduler uses for "previous result").
import type { Store } from '../../contracts'

interface MessageRow {
  id: string
  runId: string
  chatId?: string
  role: string
  ord: number
  ui?: { parts?: Array<{ type?: string; text?: string }> }
}

const textOf = (m: MessageRow | undefined): string =>
  (m?.ui?.parts ?? []).map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('\n').trim()

/** The assistant's last message of the run, or undefined. */
export function lastAnswer(store: Store, runId: string): string | undefined {
  try {
    const rows = store.repo<MessageRow>('messages').list({ runId })
    const last = rows.filter((m) => m.role === 'assistant').sort((a, b) => b.ord - a.ord)[0]
    return textOf(last) || undefined
  } catch {
    return undefined
  }
}

/** The person's own words that started the run (the first user message of it), or undefined. */
export function taskText(store: Store, runId: string): string | undefined {
  try {
    const rows = store.repo<MessageRow>('messages').list({ runId })
    const first = rows.filter((m) => m.role === 'user').sort((a, b) => a.ord - b.ord)[0]
    return textOf(first) || undefined
  } catch {
    return undefined
  }
}
