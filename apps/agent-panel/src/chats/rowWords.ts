// SPDX-License-Identifier: AGPL-3.0-only
// The words of a chat row, shared by the Chats popover and the chat page's history column (96-native-agent-design.md §4.2, §4.8):
// "2 min ago · Done", the browser History page's day groups (Today / Yesterday / Earlier), and the one open/closed state of the
// history column (remembered per viewer; the view renders correctly without storage).
import type { RunEnding } from '@contracts'
import { createStore, useStore } from '../state/store'

import { capital, currentLocale, tr } from '../ui/tr'
export const ago = (t: number, now = Date.now()): string => {
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return tr("livepr.menu.updatedNow")
  if (s < 3600) return tr("easyfiles.minAgo", { minutes: Math.floor(s / 60) })
  if (s < 86400) return tr("easyfiles.hAgo", { hours: Math.floor(s / 3600) })
  return tr("pn.chats.daysAgo", { days: Math.floor(s / 86400) })
}

/** How a chat ended, in one word, only when it is not plain Done (CHTP-5: "Done" on every row is noise; the time says the rest). Live chats say their state through the group. */
export function statusWord(state: string | undefined, ended?: RunEnding['as']): string {
  if (ended) return ended === 'needs_you' ? tr('nt.continueNeeds') : ended === 'away' ? tr('agent.chats.didntFinish') : capital(tr('pn.schedules.run.limit')) // RULED 25 Dec 2026 (R3; 'away': review round, finding 11)
  switch (state) {
    case 'stopped': return tr("agent.chats.stopped")
    case 'error': return tr("agent.chats.didntFinish")
    case 'interrupted': return tr("agent.chats.interrupted")
    default: return ''
  }
}
/** A live chat's state in a word (the row's meta says it, as the group heading does). */
export const liveWord = (group: 'needs' | 'running' | 'recent'): string => (group === 'needs' ? tr("nt.continueNeeds") : group === 'running' ? tr("agent.chats.running") : '')

/** R101 H2 (spec 2.12): the note at the end of a flat chat row: the time today, "Yesterday", the weekday this week ("Tue"), else the date ("18 Nov"). */
export function dateNote(t: number, now = Date.now()): string {
  const day0 = (x: number): number => { const d = new Date(x); d.setHours(0, 0, 0, 0); return d.getTime() }
  const diff = Math.round((day0(now) - day0(t)) / 86_400_000)
  const d = new Date(t)
  const locale = currentLocale()
  if (diff <= 0) return formatOf(locale, 'time').format(d)
  if (diff === 1) return tr("lib.yesterday")
  if (diff < 7) return formatOf(locale, 'weekday').format(d)
  return formatOf(locale, 'date').format(d)
}

/** The rename pause: toLocaleDateString makes a new formatter on every call, the costliest part of a chat row (2,500 rows: about 90 ms here, more on a slower laptop). One formatter per language and
 *  kind is kept; it says exactly what toLocaleTimeString / toLocaleDateString said with the same options. */
const FORMATS = { time: { hour: 'numeric', minute: '2-digit' }, weekday: { weekday: 'short' }, date: { day: 'numeric', month: 'short' } } as const satisfies Record<string, Intl.DateTimeFormatOptions>
const formats = new Map<string, Intl.DateTimeFormat>()
function formatOf(locale: string | undefined, kind: keyof typeof FORMATS): Intl.DateTimeFormat {
  const key = `${locale ?? ''}|${kind}`
  let f = formats.get(key)
  if (!f) { f = new Intl.DateTimeFormat(locale, FORMATS[kind]); formats.set(key, f) }
  return f
}

export type DayGroup = 'today' | 'yesterday' | 'earlier'
export const DAY_LABEL: Record<DayGroup, string> = { get today() { return tr("lib.today") }, get yesterday() { return tr("lib.yesterday") }, get earlier() { return tr("lib.earlier") } }

/** The History page's day groups, by the local calendar day of the chat's last activity. */
export function dayGroup(t: number, now = Date.now()): DayGroup {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const today = start.getTime()
  if (t >= today) return 'today'
  if (t >= today - 86_400_000) return 'yesterday'
  return 'earlier'
}

// ── The chat page's history column (audit 99 §26.3) ──────────────────────────────────────────────────────────────
// The column opens by itself when the Acira tab is 900 px wide or more, and it is the one list of chats there: in a split or a narrow pane it folds into the header's
// Chats button, and while the browser's own sidebar shows its Chats section the column stays closed (two lists of chats are never side by side). A person's own choice
// (the header's toggle) wins over the automatic one and is remembered (a convenience, so storage may fail). The numbers are in one block.
export const COLUMN = Object.freeze({
  /** The narrowest pane that has a column (also in page.css: the toggle is hidden below it). */
  minWidth: 900,
  /** The column opens by itself from this many chats: a list of one chat, the one on screen, is not worth moving the conversation for. */
  autoFromChats: 2,
})
export type ColumnChoice = 'open' | 'closed' | undefined
const KEY = 'acira.chatsColumn'
const read = (): ColumnChoice => { try { const v = localStorage.getItem(KEY); return v === 'open' || v === 'closed' ? v : undefined } catch { return undefined } }
export const chatsColumnStore = createStore<{ choice: ColumnChoice }>({ choice: read() })
export function setChatsColumn(open: boolean): void {
  chatsColumnStore.set(() => ({ choice: open ? 'open' : 'closed' }))
  try { localStorage.setItem(KEY, open ? 'open' : 'closed') } catch { /* private window: the column still opens */ }
}

// Audit 99 D5: the column comes where the person ARRIVES at a chat (the page loads, a chat is opened, a new chat is started) and never while they watch one. It looks at how
// many OTHER chats there are at the arrival; a chat that joins the list afterwards (the one on screen being saved when its run starts, another tab's run, a delete) never moves
// the conversation sideways in the middle of a task. The list is read a moment after a load, so the count follows for ARRIVAL.settleMs, then it is held. A page that arrived from
// the New Tab box (`box`) is a hand-off with a chat already running on it: the column does not join it afterwards (the person opens it with the header's toggle).
export const ARRIVAL = Object.freeze({ settleMs: 1500 })
export const arrivalStore = createStore<{ key: string; since: number; others: number; box: boolean }>({ key: '', since: 0, others: 0, box: false })
/** The arrival of `key` (surface + chat) has `others` other chats to list; the first sight starts the window, later changes inside it update the count, after it they are ignored.
 *  `box`: this arrival came from the New Tab box (seen at any moment, it marks the arrival for good). */
export function noteArrival(key: string, others: number, box = false, now = Date.now()): void {
  arrivalStore.set(cur => {
    if (cur.key !== key) return { key, since: now, others, box }
    const nextBox = cur.box || box
    const nextOthers = cur.others !== others && now - cur.since <= ARRIVAL.settleMs ? others : cur.others
    return nextBox === cur.box && nextOthers === cur.others ? cur : { ...cur, others: nextOthers, box: nextBox }
  })
}

/** The browser's sidebar, as main tells the agent view (shell.info.sidebar and the push { type: 'sidebar', value }): is it on screen? Unknown reads as no sidebar. */
export const sidebarStore = createStore<{ open: boolean }>({ open: false })
/** The pane's width (the view's own: a split pane is narrower than the window). */
export const paneStore = createStore<{ width: number }>({ width: typeof window === 'undefined' ? 1200 : window.innerWidth })

/** `entering`: the page has just arrived from the New Tab box (html[data-entering="box"], page.css / enteringMs): the box glides down to the composer, so the column stays shut until that has landed and then slides in by itself (B2: the hand-off is a pure move). */
export interface ColumnInputs { surface: string; width: number; split: boolean; sidebarSection: boolean; chats: number; choice: ColumnChoice; entering?: boolean }
/** Whether the column can exist here at all (the header's toggle is offered only then), and whether it is open. */
export function columnState(i: ColumnInputs): { available: boolean; open: boolean } {
  const available = i.surface === 'page' && i.width >= COLUMN.minWidth && !i.split && !i.sidebarSection
  const open = available && i.entering !== true && (i.choice ? i.choice === 'open' : i.chats >= COLUMN.autoFromChats)
  return { available, open }
}

/** "All chats": the full list inside the Acira tab (search, status filter, pin, rename, archive, delete). Opened by the Chats popover, the header, and the browser's doors. */
export const allChatsStore = createStore<{ open: boolean }>({ open: false })
let allChatsClosedAt = 0
export const setAllChats = (open: boolean): void => { if (!open && allChatsStore.get().open) allChatsClosedAt = Date.now(); allChatsStore.set(() => ({ open })) }
/** Main asks for the view more than once while the page loads (at once, 400 ms and 1.5 s later): a repeat never re-opens a view the person has just closed, and never toggles an open one. */
export const ALL_CHATS_REPEAT_MS = 2000
export const shouldOpenAllChats = (now = Date.now()): boolean => !allChatsStore.get().open && now - allChatsClosedAt > ALL_CHATS_REPEAT_MS
export const useAllChats = (): boolean => useStore(allChatsStore, s => s.open)

// UX pass FA (U1-01): All chats is a view the person LEAVES, not a sticky mode. The agent view is one app shared by every Acira tab of the window, so a list left open used to be
// what the next arrival (a New Tab hand-off, a Continue row, a chat row, the toolbar menu, a new chat) landed on instead of the chat it asked for. Every arrival at a chat, and every
// change of the surface the view is on, now ends it, except for the moment right after the browser's own "All chats" door asked for it (the door's message and the surface it
// brings forward can arrive in either order). The door repeats its message for about 1.6 s while the page loads, so the grace outlasts that.
export const ALL_CHATS_DOOR_GRACE_MS = 1800
let allChatsAskedAt = 0
/** Main's "All chats" door message arrived (it comes more than once while the page loads): an arrival right after it is the door's own, not a reason to leave the list. */
export const noteAllChatsAsked = (now = Date.now()): void => { allChatsAskedAt = now }
/** Arrived at a chat (or on another surface): the list closes, unless the door has just asked for it. */
export const leaveAllChats = (now = Date.now()): void => { if (allChatsStore.get().open && now - allChatsAskedAt > ALL_CHATS_DOOR_GRACE_MS) setAllChats(false) }
