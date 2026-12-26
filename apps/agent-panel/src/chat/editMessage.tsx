// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity, PHASE 3 C1: Edit on the person's latest message, the pencil people know from other AI chats. Pressed, the message's words go back into the box with one quiet line,
// "Editing your message ×" (× cancels: the box gets back what it held); Enter sends the new words in the old message's place (useAgentChat: sendEditedTask with `replaces`), and the old
// turn folds to "You changed this message". Offered only on the latest message, while nothing works, and only when its turn took no step on a page (Messages.tsx); the core marks the old
// turn only when its record shows it did nothing but answer (runtime/replaced-turn.ts), else both turns stay.
import { Pencil } from '@/ui/icons'
import { patchPrefs, prefsOf, useApp } from '../state/app'
import { tr } from '../ui/tr'
import { Chip } from './AttachmentChips'

/** The words of the message go into the box; the box remembers what it held, for a cancel. */
export function beginMessageEdit(chatId: string, runId: string, text: string): void {
  patchPrefs(chatId, p => ({ editing: { runId, before: p.editing ? p.editing.before : p.draft }, draft: text }))
  requestAnimationFrame(() => {
    const field = document.querySelector<HTMLTextAreaElement>('.ap-composer__input')
    if (!field) return
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  })
}

/** × on the line: the edit is dropped and the box holds what it held before. */
export function cancelMessageEdit(chatId: string): void {
  patchPrefs(chatId, p => (p.editing ? { editing: undefined, draft: p.editing.before } : {}))
}

/** The pencil beside Copy under the person's latest message. */
export function MessageEditButton({ onEdit }: { onEdit: () => void }) {
  const label = tr('pn.chat.edit.edit')
  return <button type="button" className="at-msg-action at-msg-action--icon" aria-label={label} title={label} data-testid="message-edit" onClick={onEdit}><Pencil size={14} /></button>
}

/** The one quiet line in the box while an edit is open. */
export function EditingRow({ chatId }: { chatId: string }) {
  const editing = useApp(s => prefsOf(s, chatId).editing)
  if (!editing) return null
  return (
    <div className="ap-context" aria-label={tr('pn.chat.edit.editing')}>
      <Chip icon={<Pencil size={16} aria-hidden="true" />} data-testid="editing-row" onRemove={() => cancelMessageEdit(chatId)} removeLabel={tr('pn.chat.edit.cancel')}>{tr('pn.chat.edit.editing')}</Chip>
    </div>
  )
}
