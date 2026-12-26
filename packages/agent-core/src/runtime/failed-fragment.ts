// SPDX-License-Identifier: AGPL-3.0-only
// R101 RA-3 (real run, Gemini): a provider failure cut an answer after 671 characters; "Try again" started a new run in the same chat, the model saw its own cut-off
// answer and carried on from the middle of the sentence, so the person got a 457-character fragment ("platforms (like Meta ...") and the first part was never shown
// (the thread hides the text of a run that ended with an error). The fix is in the history the next run starts from: when the person retries the SAME request, or
// presses Resume ("Continue where you stopped."), after a run that ended with an error in the middle of its answer, the cut-off text is removed from the chat (stored
// and model view alike; the tool calls and what they read stay) and the model is told, once, to write the complete answer from the start. The person then sees ONE
// complete answer. Nothing here allows, grants or runs anything; a run that ended for any other reason, and a different request, are untouched.

import type { UIMessage } from 'ai'
import type { Store } from '../contracts'
import { listWhere } from '../replay/recorder'

/** What Resume sends as the person's words (panel: run/StatusLine.tsx CONTINUE_TEXT). */
export const CONTINUE_TEXT = 'Continue where you stopped.'

interface RunRowLike { id: string; chatId?: string; state?: string; startedAt?: number }
interface MessageRowLike { id: string; chatId: string; runId?: string; role: string; ord: number; ui: UIMessage }

const norm = (t: string): string => t.replace(/\s+/g, ' ').trim().toLowerCase()
const textOf = (m: UIMessage): string => (m.parts ?? []).map((p) => (p.type === 'text' ? (p as { text: string }).text : '')).join('')

/** The model-only note that follows the removal (a runtime sentence: never the person's or a page's words). */
export function failedFragmentNote(chars: number): string {
  return `[Acira] The previous answer of this task was cut off by a failure of the model service after about ${chars} characters, and the person never saw it complete. It has been removed from this conversation (the pages you read and the actions you took are kept). Write the complete answer now, from the start. Do not continue a cut-off sentence.`
}

/** The run ended because the model service failed (not because the model stopped early, the request fell short of what was asked, or pages had to stay on this computer). */
function endedByProviderFailure(store: Store, runId: string): boolean {
  return store.events(runId).some((e) => {
    if (e.type !== 'notice') return false
    const v = (e.values ?? {}) as Record<string, unknown>
    return e.tpl === 'notice.run_failed' && v.unfinished !== true && v.shortfall !== true
  })
}

/**
 * Called when a run starts in a chat. When the chat's last run ended because the model service failed (usually in the middle of an answer) and `newText` is the same
 * request again, or Resume, the answer text that run wrote is removed from the stored messages: every attempt of that run (the automatic resumes) left its own cut-off
 * text. The tool calls and what they read stay. Returns the note for the model, or undefined when nothing was cut off.
 */
export function dropFailedFragment(store: Store, chatId: string, newText: string | undefined): string | undefined {
  try {
    if (!newText) return undefined
    const runs = store.repo<RunRowLike>('runs').list({ chatId }).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
    const last = runs[0]
    if (!last || last.state !== 'error' || !endedByProviderFailure(store, last.id)) return undefined
    const rows = listWhere<MessageRowLike>(store, 'messages', { chatId }).sort((a, b) => a.ord - b.ord)
    const lastUser = [...rows].reverse().find((r) => r.role === 'user')
    const same = !!lastUser && norm(textOf(lastUser.ui)) === norm(newText)
    if (!same && norm(newText) !== norm(CONTINUE_TEXT)) return undefined
    const repo = store.repo<MessageRowLike>('messages')
    let chars = 0
    for (const row of rows.filter((r) => r.role === 'assistant' && r.runId === last.id)) {
      const parts = row.ui.parts ?? []
      let end = parts.length
      while (end > 0 && parts[end - 1]!.type === 'text') end--
      const fragment = parts.slice(end).map((x) => (x as { text?: string }).text ?? '').join('')
      if (fragment.trim().length === 0) continue
      chars += fragment.trim().length
      const kept = parts.slice(0, end)
      if (kept.every((x) => x.type === 'step-start')) repo.delete(row.id)
      else repo.put({ ...row, ui: { ...row.ui, parts: kept } })
    }
    return chars > 0 ? failedFragmentNote(chars) : undefined
  } catch {
    return undefined
  }
}
