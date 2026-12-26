// SPDX-License-Identifier: AGPL-3.0-only
// FIX4 (item 1, "the empty New chat"): which chat an OPEN panel shows when the browser opens it on a tab that has no chat of its own yet (the toolbar button on a tab the panel was
// never bound to, a tab the agent opened itself and the person brought to the front, the tab the person closed the panel on) and says "new chat" (shell `new-chat`, not forced).
// Before: a fresh empty "New chat", with the running task, or the answer of the task that ended while the panel was closed, behind a toast or a row to click.
// Now: the chat on screen stays when it is itself running or ended unseen; otherwise, in this order, the chat that waits on the person (R101 RA-3, with its card; only on a panel
// that holds nothing yet), the chat whose task is running, the chat whose task ended while the panel was closed and has not been in front since. Only when none of them exists
// is it an empty chat. The person's own "New chat" (the + button, the browser's New chat doors: `force`) never comes through here: it is always an empty chat. This never
// opens a closed panel; it only decides what an open one shows.
import type { ChatSummary } from '../ipc/types'
import { isTerminal, type RunsState } from './runs'

export interface LandingFacts {
  /** The chat on screen. */
  current: string
  /** It holds nothing yet: no run, in no list (nothing was sent). */
  currentIsEmpty: boolean
  chats: readonly ChatSummary[]
  runs: RunsState
  /** Chats whose task ended while the panel was closed and that were not in front since, oldest first (finished.ts). */
  unread: readonly string[]
}

export interface Landing { chatId: string; atCard: boolean; why: 'needs-you' | 'running' | 'unread' }

/** `'stay'`: the chat on screen is the one to see (it is running, or it ended unseen). `undefined`: nothing to land on, an empty chat is right. */
export function arrivalOf(f: LandingFacts): Landing | 'stay' | undefined {
  const runs = f.runs.order.map(id => f.runs.runs[id]!).filter(Boolean)
  if (runs.some(r => r.chatId === f.current && !isTerminal(r.state)) || f.unread.includes(f.current)) return 'stay'
  if (f.currentIsEmpty) {
    const needy = f.chats.find(c => c.needsYou && c.id !== f.current)
    if (needy) return { chatId: needy.id, atCard: true, why: 'needs-you' }
  }
  const live = runs.filter(r => r.chatId !== f.current && !isTerminal(r.state)).sort((a, b) => b.startedAt - a.startedAt)[0]
  if (live) return { chatId: live.chatId, atCard: false, why: 'running' }
  // the chat list may know a running chat the panel has not seen an event of yet (the run began before this panel loaded)
  const known = new Set(runs.map(r => r.chatId))
  const listed = f.chats.filter(c => c.id !== f.current && !known.has(c.id) && c.state !== 'idle' && !isTerminal(c.state)).sort((a, b) => b.updatedAt - a.updatedAt)[0]
  if (listed) return { chatId: listed.id, atCard: false, why: 'running' }
  const unread = [...f.unread].reverse().find(id => id !== f.current)
  if (unread) return { chatId: unread, atCard: false, why: 'unread' }
  return undefined
}
