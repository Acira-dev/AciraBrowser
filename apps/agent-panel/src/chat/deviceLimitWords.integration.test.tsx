// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026 (the team, before the public Beta 15): a computer is linked to the account at its FIRST TASK, not at the sign-in, so "too many computers" now meets the person at that first send.
// The whole panel (App, the real chat hook and transport) over the mock bridge, whose send is refused the way the core refuses it (`guard_device_limit: <sentence>` across the Electron boundary):
// the card says why (its own card, never the generic one), and the words the person typed stay in the box. The core side is packages/agent-core/test/integration/device-link-first-task.test.ts.
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, prefsOf } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { App } from '../app/App'

configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 40_000 })
const SENTENCE = 'Your plan allows fewer linked computers. Remove one from your account, or upgrade.'
const WORDS = 'Find a table for two at an Italian place near me tonight'

let bridge: MockBridge
let refuseSend = false
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  const real = bridge.invoke.bind(bridge)
  bridge.invoke = (async (channel: string, payload?: unknown) => {
    if (refuseSend && channel === 'acira-agent:send') {
      bridge.calls.push({ channel, payload })
      throw new Error(`Error invoking remote method 'acira-agent:send': Error: guard_device_limit: ${SENTENCE}`)
    }
    return real(channel, payload)
  }) as MockBridge['invoke']
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { configure({ asyncUtilTimeout: 1000 }); delete window.aciraAgent; setIpcForTests(undefined) })

describe('the first task over the plan\'s computers', () => {
  it('is refused with its own card, and the words the person typed stay in the box', async () => {
    resetRunsForTests()
    bridge.calls.length = 0
    const id = newChatId()
    appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, pageContext: undefined }))
    render(<App />)
    await screen.findByText(/What should I take care of\?/)
    refuseSend = true
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: WORDS } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await waitFor(() => expect(bridge.calls.some(c => c.channel === 'acira-agent:send')).toBe(true))
    expect(await screen.findByText(/all the computers its plan allows/)).toBeTruthy()
    expect(screen.queryByText(/Something went wrong/)).toBeNull()
    await waitFor(() => expect(prefsOf(appStore.get(), id).draft).toBe(WORDS))
    expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe(WORDS)
    refuseSend = false
  })
})
