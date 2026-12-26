// SPDX-License-Identifier: AGPL-3.0-only
// "It finished while you weren't looking": a task that ends while the panel is closed gets, when the panel opens again, a toast with an Open action
// (the Windows notice, if any, is the shell's own: desktop/agent/waits.cjs). Text is fixed copy plus the chat's own title; nothing
// from a page or the model. A task the person stopped themselves is not announced.
import { getBehaviour } from '../features/behaviour/useBehaviour'
import { humanTitle } from '../chats/humanTitle'
import { stripInvisible } from '../ui/safeText'
import { appStore, openChat, showToast } from './app'
import { isTerminal, runsStore } from './runs'

import { tr } from '../ui/tr'
export interface Finished { runId: string; chatId: string; state: 'done' | 'error' | 'interrupted'; unknown: boolean }

let panelOpen = true
const live = new Set<string>()
/** FIX4 (item 1): the chats whose task ended while the panel was closed and that have not been in front since (oldest first). Independent of the "tell me" setting: a panel that opens must land on the answer even when no notification was wanted. */
const unread = new Map<string, Finished>()
export const unreadFinishedChats = (): string[] => [...unread.keys()]
let pending: Finished[] = []

/** The shell tells us when the panel is shown or hidden (push `visibility`, and `shell.info.open` at start). */
export function setPanelOpen(open: boolean): void {
  panelOpen = open
  if (open) flushFinished()
}
export const isPanelClosed = (): boolean => !panelOpen || (typeof document !== 'undefined' && document.visibilityState === 'hidden')

function titleOf(chatId: string): string {
  const t = appStore.get().chats.find(c => c.id === chatId)?.title
  const clean = humanTitle(stripInvisible(t ?? '')).replace(/\s+/g, ' ').trim() // an address reads as its host, like every list (audit 99 NTF-1)
  return clean ? (clean.length > 60 ? `${clean.slice(0, 57)}...` : clean) : tr("pn.state.finished.yourTask")
}

export function finishedText(f: Finished): string {
  const t = `"${titleOf(f.chatId)}"`
  if (f.state === 'error') return `${t} stopped with a problem.`
  if (f.state === 'interrupted') return `${t} was interrupted.`
  return f.unknown ? tr("pn.state.finished.finishedButOneResultIsn", { t: t }) : `${t} is done.`
}

/** SIMPLE1 (F3): the chats the person has in front: the one on screen, and the one whose replay is open. They are never announced as "finished while you were away". */
function chatsInFront(): Set<string> {
  const s = appStore.get()
  const front = new Set<string>([s.chatId])
  const replayChat = s.replayRunId ? (s.replayChatId ?? runsStore.get().runs[s.replayRunId]?.chatId) : undefined
  if (replayChat) front.add(replayChat)
  return front
}

/** Toast for what finished while the person was away (the panel closed, or the chat page in another tab) and is seen again. A chat in front (on screen or being replayed) needs no toast. */
export function flushFinished(): void {
  const front = chatsInFront()
  for (const id of front) unread.delete(id) // FIX4: the panel is open now: what is on screen has been seen
  const list = pending.filter(f => !front.has(f.chatId))
  pending = []
  if (list.length === 0) return
  const last = list[list.length - 1]!
  const chats = [...new Set(list.map(f => f.chatId))]
  if (list.length === 1) showToast(finishedText(last), { label: tr("app.open"), run: () => openChat(last.chatId) }, chats)
  else showToast(`${list.length} tasks finished while you were away.`, { label: tr("pn.state.finished.showLatest"), run: () => openChat(last.chatId) }, chats)
}

/** SIMPLE1 (F3): a finished-while-away toast that is still up when the person arrives at one of its chats (or starts replaying it) has nothing left to say: it goes. */
function dropToastForChatsInFront(): void {
  if (unread.size > 0 && !isPanelClosed()) { const seen = chatsInFront(); for (const id of [...unread.keys()]) if (seen.has(id)) unread.delete(id) } // FIX4: a chat in front of an OPEN panel is no longer unread (a hidden panel's chat is not in front)
  const t = appStore.get().toast
  if (!t?.forChats) return
  const front = chatsInFront()
  if (t.forChats.some(c => front.has(c))) appStore.set(s => (s.toast?.id === t.id ? { ...s, toast: undefined } : s))
}

function check(): void {
  const runs = runsStore.get().runs
  for (const runId of [...live]) {
    const run = runs[runId]
    if (!run) { live.delete(runId); continue }
    if (!isTerminal(run.state)) continue
    live.delete(runId)
    if (run.state === 'stopped' || !isPanelClosed()) continue
    const f: Finished = { runId, chatId: run.chatId, state: run.state as Finished['state'], unknown: (run.receipt?.unknownOutcomes ?? 0) > 0 }
    unread.delete(run.chatId); unread.set(run.chatId, f) // FIX4: it ended while nobody looked: the panel that opens next lands on it (state/landing.ts), whatever the notification setting says
    if (!getBehaviour('behaviour.notifyFinished')) continue // Settings > Acira > Behaviour: "Tell me when a task finishes"
    pending.push(f)
    // NOTIF2 (RULED 16 Dec 2026): no Windows notice from here. The shell announces a finished run from the run event itself (desktop/agent/waits.cjs: 60 s / needed you / left Acira), the one voice for finished tasks; this panel keeps its unread mark and its toast inside Acira.
  }
  for (const [runId, run] of Object.entries(runs)) if (!isTerminal(run.state)) live.add(runId)
}

export function installFinishedWatcher(): () => void {
  check()
  const off = runsStore.subscribe(check)
  const offChats = appStore.subscribe(dropToastForChatsInFront)
  const onVisible = () => { if (document.visibilityState === 'visible') { panelOpen = true; flushFinished() } }
  document.addEventListener('visibilitychange', onVisible)
  return () => { off(); offChats(); document.removeEventListener('visibilitychange', onVisible); live.clear(); pending = []; unread.clear(); panelOpen = true }
}
