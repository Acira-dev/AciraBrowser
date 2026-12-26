// SPDX-License-Identifier: AGPL-3.0-only
// PAY9: what a person typed or attached and did not send belongs to their account: signed out, or with another account, nothing of it stays in a message box or in a waiting tray (a tray would even go out by itself).
// Signing in from signed out is not a change: the words typed before the sign-in start by themselves after it (ChatView).
import { appStore, type ChatPrefs } from './app'
import { forgetAllQueues } from './queue'

export function forgetUnsent(): void {
  const clean = (p: ChatPrefs): ChatPrefs => ({ ...p, draft: '', files: [], attachments: [], selection: undefined, selectionDismissed: undefined, tag: undefined, skill: undefined, sendWhenConnected: false })
  appStore.set(s => ({ ...s, prefs: Object.fromEntries(Object.entries(s.prefs).map(([id, p]) => [id, clean(p)])) }))
  forgetAllQueues()
}
