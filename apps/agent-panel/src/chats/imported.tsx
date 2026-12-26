// SPDX-License-Identifier: AGPL-3.0-only
// I5-B: chats imported from Claude Code / Codex are archives. They are badged in the chat list, searchable and deletable like any chat, and when one is open
// the composer is replaced by this footer: there is nothing to continue, no run can start in it (main refuses), and its text is never sent to a model.
import { TextButton } from '../../../../src/features/agent-ui/Parts'
import { Archive } from '@/ui/icons'
import type { ChatSummary } from '../ipc/types'
import { newChat, useApp } from '../state/app'
import { tr, trRich } from '../ui/tr'
import './imported.css'

export const IMPORT_SOURCE_LABEL = { 'claude-code': tr("pn.model.CodingAgents.claudeCode"), codex: 'Codex' } as const

/** "Imported from Claude Code", or undefined for a chat that was not imported. */
export function importedLabel(chat: Pick<ChatSummary, 'aiHistoryImport'>): string | undefined {
  const info = chat.aiHistoryImport
  return info ? tr("pn.chats.imported.importedFrom", { app: IMPORT_SOURCE_LABEL[info.source] ?? tr('pn.chats.imported.anotherApp') }) : undefined
}

/** The text the chat search matches for an imported chat besides its title: "imported claude code my-app". */
export function importedSearchText(chat: Pick<ChatSummary, 'aiHistoryImport'>): string {
  const info = chat.aiHistoryImport
  return info ? `imported ${IMPORT_SOURCE_LABEL[info.source] ?? ''} ${info.project ?? ''}` : ''
}

/** The small badge next to an imported chat's title in the list. */
export function ImportedBadge({ chat }: { chat: Pick<ChatSummary, 'aiHistoryImport'> }) {
  const label = importedLabel(chat)
  if (!label) return null
  return <span className="ap-imported-badge" title={tr("pn.chats.imported.aReadOnlyArchiveOf")}>{label}</span>
}

/** The archived (read-only) chat with this id from the chat list, if it is one. */
export function useArchivedChat(chatId: string): ChatSummary | undefined {
  return useApp(s => s.chats.find(c => c.id === chatId && c.readOnly === true))
}

/** Replaces the composer while an archived chat is open. */
export function ArchivedFooter({ chat }: { chat: ChatSummary }) {
  const label = importedLabel(chat) ?? tr("pn.chats.imported.archivedChat")
  const info = chat.aiHistoryImport
  return (
    <div className="ap-archived" role="note" aria-label={tr("pn.chats.imported.readOnlyArchive")}>
      <Archive size={15} aria-hidden="true" className="ap-archived__icon" />
      <div className="ap-archived__text">
        <p className="ap-archived__title">{trRich("pn.chats.imported.readOnly", { label: label, project: info?.project ? ` · ${info.project}` : '' })}</p>
        <p className="ap-muted ap-archived__note">
          {trRich("pn.chats.imported.thisIsACopyFor", { kept: info?.truncated ? tr('pn.chats.imported.keptFirst') : '', included: info?.partialHistory ? tr('pn.chats.imported.partMissing') : '', hidden: info?.redacted ? tr('pn.n.redacted', { count: info.redacted }) : '' })}</p>
      </div>
      <TextButton onClick={() => { newChat() }}>{tr("pn.chats.imported.startANewChat")}</TextButton>
    </div>
  )
}
