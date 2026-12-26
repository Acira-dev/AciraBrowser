// SPDX-License-Identifier: AGPL-3.0-only
// RA-2 (real-model run, bug 8): the mode a chat was started in (the New Tab box's "Act freely") belongs to THAT chat. A new chat starts from the saved default (setting `defaultPosture`),
// which only first-run setup and Settings write.
import { describe, expect, it } from 'vitest'
import { appStore, newChatId, patchPrefs, prefsOf } from './app'

describe('the mode of one chat is not the default of the next', () => {
  it('adopting Act freely for a chat (the shell open-chat message) leaves new chats on the saved default', () => {
    appStore.set(s => ({ ...s, settings: { ...s.settings, defaultPosture: 'ask_first' } }))
    const first = newChatId()
    patchPrefs(first, { posture: 'skip_confirmations' })
    expect(prefsOf(appStore.get(), first).posture).toBe('skip_confirmations')
    const next = newChatId()
    expect(prefsOf(appStore.get(), next).posture).toBe('ask_first')
    expect(appStore.get().settings.defaultPosture).toBe('ask_first')
  })
  it('the explicit default (first-run setup / Settings) is what a new chat starts with', () => {
    appStore.set(s => ({ ...s, settings: { ...s.settings, defaultPosture: 'read_only' } }))
    expect(prefsOf(appStore.get(), newChatId()).posture).toBe('read_only')
    appStore.set(s => ({ ...s, settings: { ...s.settings, defaultPosture: 'ask_first' } }))
  })
})
