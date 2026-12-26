// SPDX-License-Identifier: AGPL-3.0-only
// "Take me to the chat of this run". Inside a chat (side panel / page) the chat is simply shown. Settings is another
// surface than the chat (it is the browser's own Settings page): there the chat is opened through main, the same way
// Activity's "Open task" does it (shell.expand { showChat }): the chat's own tab when it has one, else a new one.
import { ipc } from '../ipc/client'
import { tr } from '../ui/tr'
import { appStore, openChat, showToast } from './app'

export function goToChat(chatId: string): void {
  if (!chatId) return
  if (appStore.get().surface !== 'settings') return openChat(chatId)
  const failed = () => showToast(tr('al.chatFail'))
  void ipc().invoke<{ ok?: boolean } | undefined>('shell.expand', { showChat: chatId }).then((r) => { if (r && r.ok === false) failed() }, failed)
}
