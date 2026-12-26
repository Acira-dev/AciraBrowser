// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (INPUT1 in the real panel): a reply typed under a decision opens the field to its words. Pressing one of the decision's own buttons moves focus there; the field used to fall
// back to one line on that press, the card's buttons dropped by the lines it lost and the release missed the button (Allow once did nothing). Focus that stays in the decision keeps it open.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { guideStore } from '../state/guide'
import { resetRunsForTests } from '../state/runs'
import { App } from '../app/App'
import { buildRegistry, setRegistryForTests } from '../app/registry'

let bridge: MockBridge
async function boot() {
  localStorage.clear()
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
  resetRunsForTests()
  guideStore.set({ done: true, seen: ['permission-card', 'approval-card', 'first-run'] })
  setRegistryForTests(buildRegistry({}))
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', activityRunId: undefined, shortcutsOpen: false, replayRunId: undefined, prefs: { [id]: defaultPrefs() }, providersLoaded: false, settingsLoaded: false, settings: {} }))
  const utils = render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return utils
}
afterEach(async () => { await bridge.invoke('acira-agent:stopAll'); setRegistryForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

describe('a reply typed under a decision', () => {
  it('stays open while focus moves to the decision’s own buttons, and folds when focus leaves the decision', async () => {
    const { container } = await boot()
    const box = screen.getByLabelText('Message to Acira')
    fireEvent.change(box, { target: { value: 'Order my usual coffee from bluebottle' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    await screen.findByRole('alertdialog', {}, { timeout: 8000 })
    const form = () => container.querySelector('[data-testid="approval-slot"] .ap-composer')!
    expect(form()).toHaveAttribute('data-collapsed')
    const field = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    await act(async () => { field.focus() })
    await act(async () => { fireEvent.change(field, { target: { value: 'Only if it is the oat milk one, otherwise ask me again' } }) })
    expect(form()).not.toHaveAttribute('data-collapsed')
    // the press on Allow once: focus goes to the button of the same decision
    const allow = screen.getByRole('button', { name: /^(Allow|Pay)/ })
    await waitFor(() => expect(allow).not.toBeDisabled(), { timeout: 4000 }) // the decision arms its buttons a moment after it shows
    await act(async () => { allow.focus() })
    expect(document.activeElement).toBe(allow)
    expect(form()).not.toHaveAttribute('data-collapsed')
    // focus leaves the decision (the thread's own controls): the field folds to its one line again, the draft kept
    const outside = container.querySelector<HTMLElement>('.ap-header button')!
    await act(async () => { outside.focus() })
    expect(form()).toHaveAttribute('data-collapsed')
    expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe('Only if it is the oat milk one, otherwise ask me again')
  }, 20000)
})
