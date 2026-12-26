// SPDX-License-Identifier: AGPL-3.0-only
// "See in Activity" (a task's Details): Activity lives in the browser's Settings, a different surface from the chat, so the task to filter to travels in the one setting both surfaces
// share (the same way the chat marks do). The Activity page takes it once when it is shown, applies the filter and clears it. Nothing here reads or changes any activity.
import { ipc } from '../../ipc/client'
import { openSettings } from '../../state/app'

export const ACTIVITY_FOCUS_KEY = 'activityFocus'
/** A request older than this was not meant for the page that finds it. */
const FRESH_MS = 2 * 60_000

/** `entry`: a replay step row's own link (spec 105 section 2.21, "Replay step rows link to their entry"): the page opens filtered to the task AND on the entry of that step (the ledger event's seq). */
export async function seeInActivity(chatId: string, entry?: { runId: string; step: number }): Promise<void> {
  if (chatId) {
    try {
      const at = entry && entry.runId && Number.isFinite(entry.step) ? { runId: String(entry.runId).slice(0, 200), step: entry.step } : {}
      await ipc().invoke('settings.set', { key: ACTIVITY_FOCUS_KEY, value: { chatId: String(chatId).slice(0, 200), ...at, at: Date.now() } })
    } catch {
      /* the page still opens, unfiltered */
    }
  }
  openSettings('activity')
}

export interface ActivityFocus { chatId: string; /** the entry of this step of this run, when the request came from a replay row */ runId?: string; step?: number }

/** The task a "See in Activity" asked for (and, from a replay row, the step), once (it is cleared as it is read), or undefined. */
export async function takeActivityFocus(): Promise<ActivityFocus | undefined> {
  try {
    const v = await ipc().invoke<{ chatId?: unknown; runId?: unknown; step?: unknown; at?: unknown } | null | undefined>('settings.get', { key: ACTIVITY_FOCUS_KEY })
    if (!v || typeof v !== 'object' || typeof v.chatId !== 'string' || !v.chatId) return undefined
    await ipc().invoke('settings.set', { key: ACTIVITY_FOCUS_KEY, value: null }).catch(() => undefined)
    if (typeof v.at !== 'number' || Date.now() - v.at > FRESH_MS) return undefined
    return typeof v.runId === 'string' && v.runId && typeof v.step === 'number' ? { chatId: v.chatId, runId: v.runId, step: v.step } : { chatId: v.chatId }
  } catch {
    return undefined
  }
}

// ---- "Watch from here": Activity is in Settings, the replay is in a chat's own view: the request crosses the same way ------------------------------------------------------------
export const ACTIVITY_WATCH_KEY = 'activityWatch'

/** Opens the task's chat (its own tab) and leaves a note for that chat's view: open the replay of this run at this step (the replay stays inert). */
export async function watchFromHere(entry: { chatId: string; runId: string; step: number }): Promise<boolean> {
  if (!entry.chatId || !entry.runId) return false
  try {
    await ipc().invoke('settings.set', { key: ACTIVITY_WATCH_KEY, value: { chatId: entry.chatId.slice(0, 200), runId: entry.runId.slice(0, 200), step: entry.step, at: Date.now() } })
    const out = await ipc().invoke<{ ok?: boolean } | undefined>('shell.expand', { showChat: entry.chatId })
    return out?.ok !== false
  } catch {
    return false
  }
}

/** The note for THIS chat's view, once: its run and step, or undefined. */
export async function takeWatchFrom(chatId: string): Promise<{ runId: string; step: number } | undefined> {
  try {
    const v = await ipc().invoke<{ chatId?: unknown; runId?: unknown; step?: unknown; at?: unknown } | null | undefined>('settings.get', { key: ACTIVITY_WATCH_KEY })
    if (!v || typeof v !== 'object' || v.chatId !== chatId || typeof v.runId !== 'string' || !v.runId) return undefined
    await ipc().invoke('settings.set', { key: ACTIVITY_WATCH_KEY, value: null }).catch(() => undefined)
    return typeof v.at === 'number' && Date.now() - v.at <= FRESH_MS ? { runId: v.runId, step: typeof v.step === 'number' ? v.step : 0 } : undefined
  } catch {
    return undefined
  }
}
