// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-6 (N3, spec 105 §4.3): how a fork says it is one. ForkMark is the 12px fork glyph in a chats list row's end slot ("Fork of <title>" on hover); ForkedFrom is the quiet
// line at the top of a forked thread that links back to the chat it came from. The parent's name is its current title while it exists, else the title it had when the fork was
// made (a deleted parent leaves a plain, unlinked line: the fork keeps working). Both are read-only views of what `chats.list` already says (forkOf, forkOfTitle).
import { TextButton } from '../../../../src/features/agent-ui/Parts'
import { LineIcon } from '@browser/components/LineIcon'
import type { ChatSummary } from '../ipc/types'
import { openChat, useApp } from '../state/app'
import { stripInvisible } from '../ui/safeText'
import { humanTitle } from './humanTitle'

import { tr, trRich } from '../ui/tr'
/** A parent's name as a person reads it (an address as its host, invisible characters out). */
export const parentName = (title: string | undefined): string => humanTitle(stripInvisible(title ?? '')).trim()

export function ForkMark({ chat }: { chat: ChatSummary }) {
  const live = useApp(s => s.chats.find(c => c.id === chat.forkOf)?.title)
  const name = parentName(live ?? chat.forkOfTitle)
  const label = name ? tr("pn.chats.ForkMark.forkOf", { name: name }) : tr("agent.chats.forkOfGone")
  return <span className="ap-chatrow__fork" role="img" aria-label={label} title={label}><LineIcon name="fork" size={12} /></span>
}

export function ForkedFrom({ chatId }: { chatId: string }) {
  const chat = useApp(s => s.chats.find(c => c.id === chatId))
  const forkOf = chat?.forkOf
  const live = useApp(s => (forkOf ? s.chats.find(c => c.id === forkOf)?.title : undefined))
  if (!chat || !forkOf) return null
  const name = parentName(live ?? chat.forkOfTitle)
  return (
    <p className="ap-forked" data-testid="forked-from">
      <LineIcon name="fork" size={12} className="ap-forked__icon" />
      <span className="ap-forked__text">
        {trRich("pn.chats.ForkMark.forkedFrom", { span: live !== undefined
          ? <TextButton className="ap-forked__link" title={tr("pn.chats.ForkMark.open", { from: name || 'the chat it came from' })} onClick={() => openChat(forkOf)}>{name || 'the original chat'}</TextButton>
          : <span className="ap-forked__name">{name || 'a chat that is gone'}</span> })}</span>
    </p>
  )
}
