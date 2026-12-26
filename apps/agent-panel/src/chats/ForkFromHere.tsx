// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-6 (N3, spec 105 §4.3): the "Fork from here" row of an answer's More menu (the browser's menu row: 16px glyph column, 30px, the title). It forks the chat up to and
// including the message the answer ends with (chats.fork {chatId, uptoMessageId}) and opens the fork as its own tab (chats/fork.ts).
import { LineIcon } from '@browser/components/LineIcon'
import { forkChat } from './fork'

import { tr } from '../ui/tr'
export function ForkFromHere({ chatId, messageId, onDone }: { chatId: string; messageId: string; onDone: () => void }) {
  return (
    <button type="button" className="acira-menu-row" aria-label={tr("pn.chats.ForkFromHere.forkFromHere")} title={tr("pn.chats.ForkFromHere.aNewChatWithThe")} onClick={() => { onDone(); void forkChat(chatId, messageId) }}>
      <LineIcon name="fork" size={16} className="acira-menu-icon ap-icon" /><span className="acira-menu-title">{tr("pn.chats.ForkFromHere.forkFromHere")}</span><span />
    </button>
  )
}
