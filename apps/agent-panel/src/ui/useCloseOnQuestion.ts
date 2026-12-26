// SPDX-License-Identifier: AGPL-3.0-only
// ASK7: a menu that lies over the chat (the chats picker, the AI menu, the posture menu, the + menu) never covers a question. When a NEW question for the open chat arrives (an approval, a permission or
// plan card, an account request, "waiting for your rules") while such a menu is open, the menu closes. Focus returns to the control that opened it (useMenuKeys), never onto a button of the question.
// What the person typed in the menu's own field lives in the menu owner's state, so it is still there when the menu is opened again.
import { useEffect, useRef } from 'react'
import { useApp } from '../state/app'
import { pendingApprovalIds, runsOfChat, runsStore } from '../state/runs'
import { useStore } from '../state/store'
import { isTerminal } from '../state/runs'

/** How many questions wait for the person in the open chat (0 when nothing waits). */
export function useQuestionCount(): number {
  const chatId = useApp(s => s.chatId)
  return useStore(runsStore, s =>
    runsOfChat(s, chatId).reduce((n, r) => (isTerminal(r.state) || r.state === 'stopping' ? n : n + pendingApprovalIds(r).length + r.pendingCards.length + (r.pendingGrant ? 1 : 0) + (r.state === 'awaiting_rules' ? 1 : 0)), 0))
}

/** Closes the menu when the number of waiting questions goes UP while it is open (a question that was already open when the menu opened does not close it). */
export function useCloseOnQuestion(open: boolean, close: () => void, enabled = true): void {
  const count = useQuestionCount()
  const seen = useRef(count)
  useEffect(() => {
    const rose = count > seen.current
    seen.current = count
    if (enabled && open && rose) close()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count])
}
