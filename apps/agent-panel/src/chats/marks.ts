// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 §26.3: the All chats view lets the person pin and archive chats. The agent has no such fields on a chat, so the two marks are kept as ONE agent setting,
// "chats.marks" ({pinned: [chatId], archived: [chatId]}), written through the existing settings.set. Main reads the same setting for the browser's own doors (the
// sidebar's Chats section, the Acira toolbar button's menu, the New Tab's Continue strip: desktop/agent/continue-strip.cjs), so every door agrees. A mark is a view
// of the list, never part of a chat: archiving hides a chat from the lists (a chat that is running or needs the person is never hidden), pinning puts it first.
import { ipc } from '../ipc/client'
import { createStore, useStore } from '../state/store'

export interface ChatMarks { pinned: string[]; archived: string[] }
const KEY = 'chats.marks'
const MAX = 400

const ids = (raw: unknown): string[] => [...new Set((Array.isArray(raw) ? raw : []).filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200))].slice(0, MAX)
/** What was stored, checked again at the edge: anything that is not the promised shape is no marks. */
export function cleanMarks(raw: unknown): ChatMarks {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return { pinned: ids(value.pinned), archived: ids(value.archived) }
}

export const marksStore = createStore<ChatMarks>({ pinned: [], archived: [] })
export const useMarks = (): ChatMarks => useStore(marksStore, s => s)

/** Reads the stored marks (a list, the column, the popover or the All chats view just opened; another agent view may have changed them). */
export async function loadMarks(): Promise<void> {
  try {
    const next = cleanMarks(await ipc().invoke<unknown>('settings.get', { key: KEY }))
    const now = marksStore.get()
    if (JSON.stringify(next) !== JSON.stringify(now)) marksStore.set(() => next)
  } catch { /* offline: the marks stay as they were */ }
}

// OPEN-1 (agent review): the marks of ALL chats are ONE stored setting and every view of the panel (each window's side panel, each chat page, the All chats view) writes it. A view that wrote back its own old
// picture erased the pins and archives another view had stored, and a toggle worked out from a stale picture could do the opposite of what the person pressed. So a press changes THIS view at once (from its
// own picture), and then, one at a time: reads the stored marks, applies the person's INTENT to them ("pin this chat", "archive this chat", "forget this chat"; never "flip whatever is stored"), writes
// only when that changes them, reads them back (another view may have written at the same moment) and puts the view on what is stored. Offline (the setting cannot be read): this view's own picture is saved.
let marking: Promise<void> = Promise.resolve()
const same = (a: ChatMarks, b: ChatMarks): boolean => JSON.stringify(a) === JSON.stringify(b)
const withId = (list: string[], id: string): string[] => (list.includes(id) ? list : [...list, id].slice(-MAX))
const without = (list: string[], id: string): string[] => list.filter(x => x !== id)

async function readMarks(): Promise<ChatMarks | undefined> {
  try { return cleanMarks(await ipc().invoke<unknown>('settings.get', { key: KEY })) } catch { return undefined }
}

function mark(intent: (marks: ChatMarks) => ChatMarks): void {
  marksStore.set(now => intent(now)) // this view shows the change at once
  const run = async (): Promise<void> => {
    const fresh = await readMarks()
    if (!fresh) { await ipc().invoke('settings.set', { key: KEY, value: marksStore.get() }).catch(() => undefined); return } // offline: this view's own picture (it already shows the change)
    let base = fresh
    for (let attempt = 0; attempt < 3; attempt++) {
      const next = intent(base)
      if (!same(next, base)) await ipc().invoke('settings.set', { key: KEY, value: next }).catch(() => undefined)
      const back = await readMarks()
      if (!back || same(back, next)) { if (!same(marksStore.get(), next)) marksStore.set(() => next); return }
      base = back // another view wrote in between: the intent is laid on top of what is stored now
    }
    const last = await readMarks()
    if (last && !same(marksStore.get(), last)) marksStore.set(() => last)
  }
  marking = marking.then(run, run)
}

export function togglePin(chatId: string): void {
  const pin = !marksStore.get().pinned.includes(chatId)
  mark(m => ({ pinned: pin ? withId(m.pinned, chatId) : without(m.pinned, chatId), archived: m.archived }))
}
/** Archiving a pinned chat unpins it (an archived chat is out of the lists; unarchiving brings it back plain). */
export function toggleArchive(chatId: string): void {
  const archive = !marksStore.get().archived.includes(chatId)
  mark(m => ({ pinned: archive ? without(m.pinned, chatId) : m.pinned, archived: archive ? withId(m.archived, chatId) : without(m.archived, chatId) }))
}
/** A deleted chat leaves no mark behind (also one only another view had stored). */
export function forgetChat(chatId: string): void {
  mark(m => ({ pinned: without(m.pinned, chatId), archived: without(m.archived, chatId) }))
}

/** Chats the person has just deleted: hidden at once, so a late run event or a list that has not reloaded yet can never bring one back (CHTP-2). */
const deleted = new Set<string>()
export const isDeleted = (chatId: string): boolean => deleted.has(chatId)
export function noteDeleted(chatId: string): void { deleted.add(chatId); if (deleted.size > 500) deleted.delete(deleted.values().next().value as string) }
/** REVIEW H10: Undo on the "deleted" toast, before the chat was removed for good, brings it back. */
export function unnoteDeleted(chatId: string): void { deleted.delete(chatId) }
