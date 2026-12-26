// SPDX-License-Identifier: AGPL-3.0-only
// R101 E6 (spec 2.7, board 09): what the person typed while Acira works waits in a tray tucked under the composer's top edge (Claude's and ChatGPT's own shape,
// in Acira's design), never as bubbles in the thread. A row says what it is (a clock), shows its words in one line and, on hover or focus, offers
// Send now (main reads it before its next step), Edit (the words go back to the composer) and Remove. Nothing has left the panel until Send now or until the
// task finishes, which is why Edit and Remove are real. A row handed over with Send now stays, quiet and marked "Sent", until the task ends.
import { Pencil, Send, X } from '@/ui/icons'
import { useRef } from 'react'
import { usePresence } from '../ui/usePresence'
import './queueTray.css' // review B8: its way out (the tray folds shut and fades)
import { useApp, prefsOf, showToast, type QueuedMessage } from '../state/app'
import { isChatBusy } from './ChatError'
import { editQueued, removeQueued } from './useAgentChat'

import { tr } from '../ui/tr'
/** `scheduled` (review CL-1, 23 Dec 2026): the live run is a schedule's; nothing goes into it, so a row has no Send now (it goes the moment that run ends, or at once after Stop). */
export function QueueTray({ chatId, submit, scheduled }: { chatId: string; submit: (text: string, opts?: { held?: QueuedMessage }) => Promise<void>; scheduled?: boolean }) {
  const items = useApp(s => prefsOf(s, chatId).queued)
  const { mounted, closing } = usePresence(items.length > 0)
  const last = useRef<QueuedMessage[]>(items)
  if (items.length > 0) last.current = items
  if (!mounted) return null
  const rows = items.length > 0 ? items : last.current
  return (
    <div className="ap-queue" data-closing={closing || undefined} role="region" aria-label={tr("pn.chat.QueueTray.waitingMessages")} data-testid="queue-tray">
      <div className="ap-queue__fold">
        <ul className="ap-queue__list">
          {rows.map(q => (
            <li key={q.id} className="ap-queue__row" data-sent={q.sent || undefined} data-closed={(q.closed && !q.sent) || undefined}>
              <Send size={14} className="ap-queue__ico" />
              <span className="ap-queue__text" dir="auto" title={q.text}>{q.text}</span>
              {q.sent ? <span className="ap-queue__note">{tr("pn.chat.QueueTray.sent")}</span> : (
                <span className="ap-queue__acts">
                  {!q.closed && <span className="ap-queue__note ap-queue__waits">{tr('pn.keys.clarity.waitsForEnd')}</span>}
                  {!scheduled && <button type="button" className="ap-queue__send" onClick={() => void submit(q.text, { held: q }).catch((e: unknown) => { if (e instanceof Error && isChatBusy(e.message)) showToast(tr("pn.chat.ChatError.chatBusyTitle")) /* build 36 (d): refused because this chat is still working: the row stays here, and it says why */ })}>{tr("pn.chat.QueueTray.sendNow")}</button>}
                  <button type="button" className="ap-queue__btn" aria-label={tr("pn.chat.QueueTray.edit", { value: q.text.slice(0, 40) })} title={tr("main.edit")} onClick={() => editQueued(chatId, q.id)}><Pencil size={14} /></button>
                  <button type="button" className="ap-queue__btn" aria-label={tr("pn.chat.QueueTray.remove", { value: q.text.slice(0, 40) })} title={tr("acirasidebar.remove")} onClick={() => removeQueued(chatId, q.id)}><X size={14} /></button>
                </span>
              )}
              {/* review CL-1 follow-up (23 Dec 2026): a draft a restart left behind a scheduled run says so in one quiet line under its words; it goes only when the person sends it */}
              {q.closed && !q.sent && <span className="ap-queue__closed" data-testid="queue-closed">{tr('pn.keys.clarity.closedNotSent')}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
