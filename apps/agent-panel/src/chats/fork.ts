// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-6 (N3, spec 105 §4.3): "Fork chat" (the whole conversation) and "Fork from here" (up to and including one answer). The core (`chats.fork`) makes a NEW chat that
// carries only the conversation: no run, approval, grant, rule or page claim comes along, so the first task in the fork raises its own card. This side then gives the fork
// the parent's model and posture (the panel keeps those per chat), opens it through the same door as a chat row's "Open in new tab" (one more Acira tab; the browser puts it
// in the parent's group) and says so plainly when something went wrong. Nothing is typed, sent or run here.
import { ipc } from '../ipc/client'
import { appStore, loadChats, openChat, patchPrefs, prefsOf, rememberCare, showToast } from '../state/app'

import { tr } from '../ui/tr'
/** The chat being forked right now (a double click must not make two forks). */
const busy = new Set<string>()

/** The posture and model a fork starts with: the parent's, nothing else of its composer (no draft, attachments, tag, queue or selection). */
export function forkPrefsOf(chatId: string): { posture: ReturnType<typeof prefsOf>['posture']; providerId?: string; modelId?: string; effort?: string } {
  const from = prefsOf(appStore.get(), chatId)
  return { posture: from.posture, ...(from.providerId ? { providerId: from.providerId } : {}), ...(from.modelId ? { modelId: from.modelId } : {}), ...(from.effort ? { effort: from.effort } : {}) }
}

/** Forks `chatId` (up to and including message `uptoMessageId` when given) and opens the fork. Resolves with the new chat's id, or undefined when it could not be made (a toast says so). */
export async function forkChat(chatId: string, uptoMessageId?: string): Promise<string | undefined> {
  const key = `${chatId}\u0000${uptoMessageId ?? ''}`
  if (busy.has(key)) return undefined
  busy.add(key)
  try {
    const out = await ipc().invoke<{ chatId?: unknown } | undefined>('chats.fork', { chatId, ...(uptoMessageId ? { uptoMessageId } : {}) })
    const id = typeof out?.chatId === 'string' ? out.chatId : ''
    if (!id) throw new Error('no chat')
    patchPrefs(id, { ...forkPrefsOf(chatId), cared: true })
    rememberCare(id) // B15: the fork starts with the choice its parent shows, and the core keeps it with the fork
    await loadChats() // the fork is in the list (and says whose it is) before its tab shows it
    // the browser's own door for "a second chat tab": a new Acira tab right of this one, selected, in the parent's group; no door (or no window): the fork opens in this view
    let opened = false
    try {
      const r = await ipc().invoke<{ ok?: boolean } | boolean | undefined>('shell.expand', { openChat: id, newTab: true })
      opened = r === true || (typeof r === 'object' && r !== null && r.ok === true)
    } catch { opened = false }
    if (!opened) openChat(id)
    return id
  } catch {
    showToast(tr("pn.chats.fork.couldNotForkThisChat"))
    return undefined
  } finally {
    busy.delete(key)
  }
}
