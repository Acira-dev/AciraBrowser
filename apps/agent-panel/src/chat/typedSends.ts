// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, the team's limits for the composer's "typed" fact): a message the person TYPED keeps that fact when they retry it, or edit it on the plan card by typing in the field;
// a pasted one stays pasted. This remembers, per chat and only in this panel's memory, which words went out typed (whitespace folded the way the plan card's edit field folds them). A reload forgets:
// then a retry or an edit goes out without the fact and the core reads the words by their length, as before (never looser).
const KEPT_PER_CHAT = 50
const sent = new Map<string, string[]>()
const fold = (text: string): string => text.replace(/\s+/g, ' ').trim()

export function noteTypedSend(chatId: string, text: string): void {
  const t = fold(text)
  if (!t) return
  const list = (sent.get(chatId) ?? []).filter((x) => x !== t)
  list.push(t)
  sent.set(chatId, list.slice(-KEPT_PER_CHAT))
  if (sent.size > 200) sent.delete(sent.keys().next().value as string)
}

/** The same words went out WITHOUT the fact (pasted, a tray message, a skill form): from now on a retry or an edit of them is not typed either (the core forgets them the same way). */
export function forgetTypedSend(chatId: string, text: string): void {
  const t = fold(text)
  const list = sent.get(chatId)
  if (list) sent.set(chatId, list.filter((x) => x !== t))
}

/** Did these words go out typed in this chat (since this panel loaded)? */
export function wasTypedSend(chatId: string, text: string): boolean {
  return (sent.get(chatId) ?? []).includes(fold(text))
}

export function resetTypedSendsForTests(): void {
  sent.clear()
}
