// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL2 (history mark): the person edited the task on its plan card. The old proposal was stopped at the card (nothing ran) and the edited words went out as the
// next message of the chat. The thread draws the old turn as one quiet line, but the model still read the old message as a request in the chat history, next to the
// edited one. This marks the old turn in the stored history (metadata.replacedBy on the person's message: the text stays, as data, and is never removed or
// rewritten) and the model's view of the history carries one runtime sentence saying so. The mark is set ONLY when that run really did nothing: it ended stopped,
// no step ran and nothing was spent. Nothing here allows, grants or runs anything; the scope the old words gave is unchanged (they stay in the person's words).

import type { UIMessage } from 'ai'
import type { Store } from '../contracts'
import { listWhere } from '../replay/recorder'

interface RunRowLike { id: string; chatId?: string; state?: string; usage?: { steps?: number; model?: string }; principal?: { kind?: string; via?: string }; external?: boolean }
interface MessageRowLike { id: string; chatId: string; runId?: string; role: string; ord: number; ui: UIMessage }

/** The key on the stored message's metadata. */
export const REPLACED_BY = 'replacedBy'

/** The runtime sentence the model reads after the old message (never the person's or a page's words). */
export const REPLACED_NOTE = '[Acira] The person changed this task before it started and sent their next message instead. Nothing of this message was done: it was stopped at its plan card before any step ran. The next message replaces it.'

/** 14.12 clarity (C1): the mark on the person's message that was ANSWERED before they edited it (the answer is marked too, and the model view leaves it out). */
export const REPLACED_AFTER_ANSWER = 'replacedAfterAnswer'

/** C1: the runtime sentence after a message the person edited once it was answered (never the person's or a page's words). */
export const REPLACED_ANSWER_NOTE = '[Acira] The person edited this message after it was answered and sent the new version as their next message. Answer the next message instead. Nothing was done on any page for it.'

/** C1: the events of a turn that only answered: no step, no card, no question, no proposal, no outside agent. */
const ANSWER_ONLY: ReadonlySet<string> = new Set(['run.state', 'budget', 'receipt', 'notice', 'memory.used', 'usage'])
/** C1 (seen in the real side chat, 23 Dec): the side chat lends the run the person's current tab (its title only, "not read for you"); with no step nothing was read or done on it.
 *  A tab the agent opened (an `owned` claim) is never answer-only. */
const answerOnly = (e: { type: string; mode?: unknown }): boolean => ANSWER_ONLY.has(e.type) || (e.type === 'tab.claimed' && e.mode === 'borrowed') || e.type === 'tab.released'

/** True for a stored message that carries the mark. */
export function isReplacedMessage(m: UIMessage): boolean {
  return (m as { metadata?: Record<string, unknown> }).metadata?.[REPLACED_BY] === true
}

/**
 * `replaces` is the run the person's edit ended (the panel says which). The mark is set when that run belongs to this chat, ended `stopped`, had no step and no spend, and its card was never applied (`cardApplied`, the rules' own record).
 * Returns whether a message was marked. Never throws: a failure leaves the history as it was.
 */
export function markReplacedTurn(store: Store, chatId: string, replaces: string | undefined, cardApplied?: (runId: string) => boolean): boolean {
  try {
    if (!replaces) return false
    const run = store.repo<RunRowLike>('runs').get(replaces)
    if (!run || run.chatId !== chatId) return false
    const events = store.events(replaces)
    if (events.some((e) => e.type === 'step')) return false
    // 14.12 clarity (C1): the person edited their latest message after it was ANSWERED. Believed only from the stored record, after a restart too: the turn finished, Acira's own model loop
    // served it (SEC-R109: a coding agent works in its own shell and files and leaves no Acira step event, so a run served by one, or by an outside agent, is never an answer-only turn), it was
    // the person's own (not a schedule's, not an outside agent's), and its log holds nothing but its states, its receipt and its notices: no step, card, question, proposal or lease.
    const model = run.usage?.model ?? ''
    // CE-2 (security review, 23 Dec): a coding agent the person chose as the chat's AI is stored as principal {kind:'agent', via}: `via` set = not Acira's own loop, never an answer-only turn
    const own = run.principal === undefined || (run.principal.kind === 'agent' && !run.principal.via)
    const answered = run.state === 'done' && /^[a-z0-9-]+\//i.test(model) && !/^(acp|external)\//i.test(model) && run.external !== true
      && own && events.every((e) => answerOnly(e as { type: string; mode?: unknown }))
    if (!answered) {
      // SEC-R109: "nothing of it was done" is believed only when the card was never applied: a coding agent the person's Run started works in its own shell and files and leaves no Acira step event. Unknown = not marked.
      if (!cardApplied || cardApplied(replaces)) return false
      if (run.state !== 'stopped') return false
      if ((run.usage?.steps ?? 0) > 0) return false
    }
    const repo = store.repo<MessageRowLike>('messages')
    const rows = listWhere<MessageRowLike>(store, 'messages', { chatId })
    // the edited message is the chat's LATEST of the person (security review LOW, 23 Dec: never an older answered turn the send names)
    let only: string | undefined
    if (answered) {
      const mine = rows.filter((r) => r.role === 'user').sort((a, b) => a.ord - b.ord)
      const latest = mine[mine.length - 1]
      if (!latest || latest.runId !== replaces) return false
      // CE-1 (security review, 23 Dec): a message typed while the answer streamed joins the same run. Then only the edited one, the latest, is marked: the earlier, unedited question and every
      // answer of the run stay in the model's view (an answer streamed across both questions cannot be split)
      if (mine.filter((r) => r.runId === replaces).length > 1) only = latest.id
    }
    let marked = false
    for (const row of rows) {
      if (row.runId !== replaces || isReplacedMessage(row.ui)) continue
      if (only !== undefined && row.id !== only) continue
      if (row.role !== 'user' && !(answered && row.role === 'assistant')) continue
      const meta = (row.ui as { metadata?: Record<string, unknown> }).metadata ?? {}
      repo.put({ ...row, ui: { ...row.ui, metadata: { ...meta, [REPLACED_BY]: true, ...(answered && row.role === 'user' ? { [REPLACED_AFTER_ANSWER]: true } : {}) } } as UIMessage })
      if (row.role === 'user') marked = true
    }
    return marked
  } catch {
    return false
  }
}
