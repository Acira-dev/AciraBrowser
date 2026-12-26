// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES A (the card light): the per-message flag of a chat, "show me the plan first" for the message being typed (or, in Act freely, "plan this message first"). It is the person's own click on the
// light (CardLight.tsx); the send path (useAgentChat.submit) takes it with the message, so it never outlives that message; emptying the box clears it too (useClearWhenEmptied). Not persisted: it is about
// words that are in the box right now.
import { useSyncExternalStore } from 'react'

const flags = new Set<string>()
const listeners = new Set<() => void>()
const emit = (): void => { for (const l of [...listeners]) l() }
const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l) } }

/** The person asked for a plan card for the message now being typed in `chatId`. */
export const cardForceOf = (chatId: string): boolean => flags.has(chatId)
export function setCardForce(chatId: string, on: boolean): void {
  if (flags.has(chatId) === on) return
  if (on) flags.add(chatId); else flags.delete(chatId)
  emit()
}
/** Reads the flag and clears it: the message that is being sent takes it. */
export function takeCardForce(chatId: string): boolean {
  const was = flags.has(chatId)
  if (was) setCardForce(chatId, false)
  return was
}
export const useCardForce = (chatId: string): boolean => useSyncExternalStore(subscribe, () => flags.has(chatId))
