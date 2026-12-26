// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL3 (REAL53): from the save of an edited task until the new run is known (the old run ends, the chat is named, the message goes out, the core starts it) a chat is "sending an edit". Meanwhile the composer already
// offers Stop (it used to appear about 1.2 s after Enter), the old turn is drawn as its one quiet line (not as "Stopped before it did anything"), and the person sees that Acira is preparing the new task.
import { createStore, useStore } from '../state/store'

/** chat id -> the run the edit replaces ('' when unknown). */
export const editSendingStore = createStore<Record<string, string>>({})

export function beginEditSend(chatId: string, replacedRunId: string | undefined): void {
  editSendingStore.set(s => ({ ...s, [chatId]: replacedRunId ?? '' }))
}
export function endEditSend(chatId: string): void {
  if (editSendingStore.get()[chatId] === undefined) return
  editSendingStore.set(s => { const { [chatId]: _gone, ...rest } = s; return rest })
}
export const isEditSending = (chatId: string): boolean => editSendingStore.get()[chatId] !== undefined
/** The edit of this chat that is on its way. `undefined`: none; a string: the run it replaces. */
export const useEditSending = (chatId: string): string | undefined => useStore(editSendingStore, s => s[chatId])
export const resetEditSendingForTests = (): void => editSendingStore.set({})
