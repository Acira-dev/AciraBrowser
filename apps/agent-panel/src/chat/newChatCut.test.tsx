// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GLIDE (e): "New chat" is a cut, and the empty chat it cuts to is complete in its FIRST frame. Its rows and its recording question used to arrive one frame later (two replies
// read again on every mount), which pushed the composer 88px up and then 58px down after it had been put in place.
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { App } from '../app/App'
import { buildRegistry, setRegistryForTests, type SkillRunFormSlotProps } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { appStore, defaultPrefs, newChat, newChatId } from '../state/app'
import { guideStore } from '../state/guide'
import { resetRunsForTests } from '../state/runs'
import { forgetStarters } from './ChatView'

let bridge: MockBridge
const FormStub = (_: SkillRunFormSlotProps) => <div data-testid="run-form" />
afterEach(() => { setRegistryForTests(undefined); document.documentElement.removeAttribute('data-chat-cut') })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

describe('New chat: the empty chat is complete in its first frame', () => {
  it('the starting rows are the ones the last empty chat settled on (no row joins a frame later), the swap is flagged as a cut, and a new profile starts them again', async () => {
    localStorage.clear()
    bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true }] })
    window.aciraAgent = bridge
    setIpcForTests(undefined)
    resetRunsForTests()
    forgetStarters()
    guideStore.set({ done: true, seen: [] })
    setRegistryForTests(buildRegistry({ g: { feature: {}, SkillRunForm: FormStub } }))
    const id = newChatId()
    // the chat page (no page beside it): its rows are the ready-made tasks and the generic ones, which are the rows that come from the two reads
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', surface: 'page', prefs: { [id]: defaultPrefs() }, providersLoaded: false, settingsLoaded: false, settings: {} }))
    render(<App />)
    await screen.findByText(/What should I take care of\?/)
    act(() => appStore.set(s => ({ ...s, surface: 'page', pageContext: undefined }))) // the chat page: no page beside it, so the rows are the ready-made tasks and the generic ones
    // the ready-made task list is read once the empty chat is on screen: wait for the row it brings
    await waitFor(() => expect(screen.getByText('Inbox triage')).toBeInTheDocument())
    const rows = () => [...document.querySelectorAll('.ap-starter')].map(b => b.textContent)
    const settled = rows()
    expect(settled.length).toBeGreaterThan(0)
    // the new chat's FIRST render (the synchronous flush of the swap, before any reply of the reads could arrive)
    act(() => { newChat() })
    expect(document.documentElement.dataset.chatCut).toBeDefined()
    expect(rows()).toEqual(settled)
    // a profile switch forgets them: the next empty chat does not show another profile's ready-made tasks
    forgetStarters()
    act(() => { newChat() })
    expect(rows()).not.toContain('Inbox triage')
  })
})
