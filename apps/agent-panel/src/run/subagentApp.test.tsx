// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAR-U3, in the real panel (scripted backend): opening a helper's view lays a sheet over the chat and nothing else: the real composer keeps its element, its draft and its place in the page; Back and Esc
// take the sheet away; the helper's view has no message box of its own.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { App } from '../app/App'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, closeHelper, defaultPrefs, newChatId, openHelper } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let bridge: MockBridge
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

describe('a helper’s view over the real chat', () => {
  it('leaves the composer, its draft and the chat’s scroll alone; Back and Esc close it; there is no second message box', async () => {
    await bridge.invoke('acira-agent:stopAll')
    resetRunsForTests()
    const chatId = newChatId()
    appStore.set(s => ({ ...s, chatId, view: 'chat', viewHelper: undefined, prefs: { [chatId]: defaultPrefs() } }))
    render(<App />)
    await screen.findByText(/What should I take care of\?/)
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'and also the cheapest salt' } })
    const events = [
      { runId: 'r1', chatId, seq: 1, at: 1000, type: 'run.state', state: 'running' },
      { runId: 'r1', chatId, seq: 2, at: 1001, type: 'worker.state', workerId: 'w1', label: 'Helper 1', profile: HOME, state: 'running', goal: 'Compare ribeye prices', site: 'amazon.com', startedAt: 1001 },
    ] as RunEvent[]
    act(() => { ingestEvents(events) })
    const scroller = document.querySelector<HTMLElement>('.ap-messages') ?? document.body
    scroller.scrollTop = 41

    act(() => { openHelper('r1', 'w1') })
    const view = await screen.findByTestId('subagent-view')
    expect(within(view).queryByLabelText('Message to Acira')).toBeNull()
    expect(view.querySelector('textarea, input')).toBeNull()
    expect(view.querySelector('h2')).toHaveTextContent('Compare ribeye prices')

    fireEvent.click(within(view).getAllByRole('button', { name: 'Back' })[0]!)
    expect(screen.queryByTestId('subagent-view')).toBeNull()
    expect(screen.getByLabelText('Message to Acira')).toBe(box) // the same element: the chat was never re-created
    expect(box.value).toBe('and also the cheapest salt')
    expect(scroller.scrollTop).toBe(41)

    act(() => { openHelper('r1', 'w1') })
    await screen.findByTestId('subagent-view')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByTestId('subagent-view')).toBeNull()
    expect(box.value).toBe('and also the cheapest salt')
    closeHelper()
  })
})
