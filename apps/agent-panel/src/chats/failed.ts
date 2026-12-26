// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026 (the co-founder: "a status that every row carries is not a status"): a chat whose task failed is marked in the list only until the person has opened it since. The core keeps that on the chat's own row, by the run that failed
// (chats.failureSeen, chats-ipc.ts): a new failure of the same chat is told again, and what was kept is gone with the chat, with all history and with its profile. The panel stores nothing itself. What it adds is the moment: the mark goes
// at once here and in every other open panel, before the list has been read again.
import { useEffect } from 'react'
import { ipc } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { useApp } from '../state/app'
import { isPanelClosed } from '../state/finished'
import { createStore, useStore } from '../state/store'

try { localStorage.removeItem('acira.chatsFailed') } catch { /* the first version kept it here, in the panel's own storage */ }

type Failing = Pick<ChatSummary, 'id' | 'state' | 'runId' | 'updatedAt' | 'failedUnseen'>
/** The failures seen since this panel opened: chat id -> the run that failed. In memory only. */
export const failedStore = createStore<Readonly<Record<string, string>>>({})
const failure = (c: Failing): string => c.runId ?? String(c.updatedAt)
const note = (id: string, run: string): void => { if (failedStore.get()[id] !== run) failedStore.set(s => ({ ...s, [id]: run })) }

/** The other open panels (the side chat, a chat page, another window): told over the page's own channel, nothing is written. */
const others = typeof window !== 'undefined' && 'BroadcastChannel' in window ? new window.BroadcastChannel('acira.failure-seen') : undefined
if (others) others.onmessage = e => { const m = e.data as { id?: unknown; run?: unknown } | null; if (m && typeof m.id === 'string' && typeof m.run === 'string') note(m.id, m.run) }

export const isFreshFailure = (c: Failing, seen: Readonly<Record<string, string>> = failedStore.get()): boolean => c.state === 'error' && c.failedUnseen === true && seen[c.id] !== failure(c)
export function noteFailureSeen(c: Failing): void {
  if (!isFreshFailure(c)) return
  note(c.id, failure(c)); others?.postMessage({ id: c.id, run: failure(c) })
  void ipc().invoke('chats.failureSeen', { chatId: c.id }).catch(() => undefined)
}
export const useFailedSeen = (): Readonly<Record<string, string>> => useStore(failedStore, s => s)

/** The chat on screen: its failure is seen while the person has it before them (not while the panel is closed). */
export function useSeesFailure(chatId: string): void {
  const chat = useApp(s => s.chats.find(c => c.id === chatId))
  useEffect(() => {
    if (chat?.state !== 'error') return
    const look = () => { if (!isPanelClosed()) noteFailureSeen(chat) }
    look(); document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [chat])
}
