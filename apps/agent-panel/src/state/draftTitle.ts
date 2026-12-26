// SPDX-License-Identifier: AGPL-3.0-only
// SMOOTH 10: the header names the chat from the first message the moment it is sent (the core's own title arrives about 1.5 s later and replaces it).
import { createStore } from './store'

const drafts = createStore<Record<string, string>>({})
export const draftTitles = drafts

/** The first words of a message sent to a chat that has no title yet. */
export function noteFirstMessage(chatId: string, text: string): void {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!t || drafts.get()[chatId]) return
  drafts.set(s => ({ ...s, [chatId]: t }))
}
