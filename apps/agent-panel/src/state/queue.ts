// SPDX-License-Identifier: AGPL-3.0-only
// R101 E6: the messages a person typed while a task works wait in the tray above the composer (chat/QueueTray.tsx). They have not left the panel, so they must not be lost
// when the panel is reloaded or the person switches tab (a tab's side panel is its own view). The tray of each chat is kept as ONE agent setting, "chats.queue"
// ({[chatId]: [{id, text, at, selection?, files?}]}), written through the existing settings.set exactly like the chat marks (chats/marks.ts), and read again when a chat opens.
// An entry lives until it is sent (Send now, or the next one when the task finishes) or removed: a message handed over with Send now is main's and is never stored.
// What is stored is checked again at the edge. A message whose attachments are too big for a setting is kept in memory only (it survives a tab switch in the same view).
import { ipc } from '../ipc/client'
import type { PendingFile } from '../chat/attachments'
import { appStore, patchPrefs, prefsOf, type QueuedMessage } from './app'

export const QUEUE_KEY = 'chats.queue'
const MAX_CHATS = 50
const MAX_ITEMS = 20
const MAX_TEXT = 12_000
/** The most data-URL characters a stored message may carry in its files (about 1.1 MB of file). */
const MAX_FILE_CHARS = 1_500_000

type Stored = Record<string, QueuedMessage[]>
let stored: Stored = {}
/** One write at a time from this view (two changes in a row must land in order). */
let writing: Promise<void> = Promise.resolve()

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined)

function cleanFile(raw: unknown): PendingFile | undefined {
  const v = raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined
  const id = str(v?.id, 200), name = str(v?.name, 300), mediaType = str(v?.mediaType, 200), dataUrl = str(v?.dataUrl, MAX_FILE_CHARS)
  return id && name && mediaType && dataUrl && typeof v?.size === 'number' ? { id, name, mediaType, size: v.size, dataUrl } : undefined
}

function cleanItem(raw: unknown): QueuedMessage | undefined {
  const v = raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined
  const id = str(v?.id, 200), text = str(v?.text, MAX_TEXT)
  if (!v || !id || !text) return undefined
  const files = Array.isArray(v.files) ? v.files.map(cleanFile).filter((f): f is PendingFile => !!f).slice(0, 5) : []
  const sel = v.selection && typeof v.selection === 'object' ? v.selection as Record<string, unknown> : undefined
  const selection = sel && str(sel.text, 20_000) ? { text: sel.text as string, tabId: typeof sel.tabId === 'string' ? sel.tabId : null, url: typeof sel.url === 'string' ? sel.url.slice(0, 2000) : '' } : undefined
  const afterSchedule = str(v.afterSchedule, 200) // review CL-1 follow-up: the waiting mark (a scheduled run's id) and the draft a restart left (`closed`)
  return { id, text, ...(typeof v.at === 'number' ? { at: v.at } : {}), ...(files.length > 0 ? { files } : {}), ...(selection ? { selection } : {}), ...(afterSchedule ? { afterSchedule } : {}), ...(v.closed === true ? { closed: true as const } : {}) }
}

/** What was stored, checked again at the edge: anything that is not the promised shape is no message. */
export function cleanQueues(raw: unknown): Stored {
  const out: Stored = {}
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  for (const [chatId, list] of Object.entries(value).slice(0, MAX_CHATS)) {
    if (!chatId || chatId.length > 200 || !Array.isArray(list)) continue
    const items = list.map(cleanItem).filter((i): i is QueuedMessage => !!i).slice(0, MAX_ITEMS)
    if (items.length > 0) out[chatId] = items
  }
  return out
}

/** The trays as they are stored right now. Every view of the panel (another window's side panel, a chat page) writes the same setting, so what this view read earlier is never trusted:
 *  it is read again before a tray is written and when a chat opens. `undefined` = it could not be read (offline): the picture this view has is all there is. */
async function readStored(): Promise<Stored | undefined> {
  try { return cleanQueues(await ipc().invoke<unknown>('settings.get', { key: QUEUE_KEY })) } catch { return undefined }
}

const filesSize = (m: QueuedMessage): number => (m.files ?? []).reduce((n, f) => n + f.dataUrl.length, 0)
/** The messages of a tray that are worth keeping: not handed over yet, and small enough to be a setting. */
const keepable = (queued: QueuedMessage[]): QueuedMessage[] => queued.filter(q => !q.sent && filesSize(q) <= MAX_FILE_CHARS).slice(0, MAX_ITEMS)

/** A chat opened (or the panel loaded): its stored tray comes back, unless the view already holds one. Nothing is sent by coming back: the person sees the row and decides. */
export async function restoreQueue(chatId: string): Promise<void> {
  const fresh = await readStored()
  if (fresh) stored = fresh
  const items = stored[chatId]
  if (!items?.length) return
  patchPrefs(chatId, p => {
    const have = new Set(p.queued.map(q => q.id))
    const add = items.filter(i => !have.has(i.id))
    return add.length > 0 ? { queued: [...p.queued, ...add] } : {}
  })
}

function persist(chatId: string, queued: QueuedMessage[]): Promise<void> {
  const write = async (): Promise<void> => {
    // only THIS chat's entry changes: the rest is what is stored now (other views' trays), not what this view saw when it started
    const base = (await readStored()) ?? stored
    const next = cleanQueues({ [chatId]: keepable(queued) })[chatId] ?? [] // as it will read back (the same checks as at the edge), so the two can be compared
    if (JSON.stringify(next) === JSON.stringify(base[chatId] ?? [])) { stored = base; return }
    if (next.length > 0) stored = { ...base, [chatId]: next }
    else { const { [chatId]: _gone, ...rest } = base; stored = rest }
    // the oldest chats' trays go first when there are too many
    const keys = Object.keys(stored)
    if (keys.length > MAX_CHATS) for (const k of keys.slice(0, keys.length - MAX_CHATS)) delete stored[k]
    await ipc().invoke('settings.set', { key: QUEUE_KEY, value: stored }).catch(() => undefined)
    // another view may have written between this view's read and write: read it back, and when what is stored is not what was written, lay this chat's entry on top of THAT (a few tries)
    for (let attempt = 0; attempt < 3; attempt++) {
      const now = await readStored()
      if (!now || JSON.stringify(now) === JSON.stringify(stored)) return
      const theirs = { ...now }
      if (next.length > 0) theirs[chatId] = next; else delete theirs[chatId]
      stored = theirs
      await ipc().invoke('settings.set', { key: QUEUE_KEY, value: stored }).catch(() => undefined)
    }
  }
  writing = writing.then(write, write)
  return writing
}

/** A deleted chat leaves no tray behind. */
export function forgetQueue(chatId: string): void {
  patchPrefs(chatId, { queued: [] })
  void persist(chatId, [])
}

/** PAY9: another account: no waiting message of the one before is kept, shown or sent (a message already handed over is the running task's). */
export function forgetAllQueues(): void {
  stored = {}
  appStore.set(s => ({ ...s, prefs: Object.fromEntries(Object.entries(s.prefs).map(([id, p]) => [id, p.queued.some(q => !q.sent) ? { ...p, queued: p.queued.filter(q => q.sent) } : p])) }))
  // after any write in flight (each one reads the setting afresh), so the account before's trays are never written back over the empty one
  const clear = (): Promise<void> => ipc().invoke('settings.set', { key: QUEUE_KEY, value: {} }).then(() => undefined, () => undefined)
  writing = writing.then(clear, clear)
}

/** Keeps the stored trays in step with the panel's: an entry goes when it is sent or removed. Installed once per view; returns the stop function. */
export function installQueuePersistence(): () => void {
  const seen = new Map<string, string>()
  const look = (): void => {
    const prefs = appStore.get().prefs
    for (const chatId of Object.keys(prefs)) {
      const queued = prefsOf(appStore.get(), chatId).queued
      const sig = JSON.stringify(keepable(queued).map(q => q.id + '|' + q.text))
      if (seen.get(chatId) === sig) continue
      // a chat first seen with an empty tray has simply not been restored yet: that is not "the person removed everything"
      const first = !seen.has(chatId)
      seen.set(chatId, sig)
      if (first && queued.length === 0) continue
      void persist(chatId, queued)
    }
  }
  const off = appStore.subscribe(look)
  look()
  return off
}

export function resetQueueForTests(): void { stored = {}; writing = Promise.resolve() }
