// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The header "…" menu's Audit log, Backtest and Vault rows: each opens its Settings page; Audit log and Backtest hand this chat over (its id / its sessions).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { guideStore } from '../state/guide'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { tr } from '../ui/tr'
import { App } from './App'
import { buildRegistry, setRegistryForTests } from './registry'

let bridge: MockBridge
const opened = () => bridge.calls.filter(c => c.channel === 'acira-agent:shell.expand').map(c => (c.payload as { openSettings?: string }).openSettings).filter(Boolean)
const focusSets = (key: string) => bridge.calls.filter(c => c.channel === 'acira-agent:settings.set' && (c.payload as { key?: string })?.key === key)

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
  return { ...utils, chatId: id }
}

afterEach(async () => { await bridge.invoke('acira-agent:stopAll'); setRegistryForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

describe('header menu: Audit log, Backtest, Vault', () => {
  it('the rows sit after Rules / after Settings and each opens its Settings page', async () => {
    await boot()
    const labels = screen.getAllByRole('menuitem').map(e => e.getAttribute('aria-label'))
    expect(labels.indexOf(tr('aciraSettings.auditlog'))).toBeGreaterThan(-1)
    expect(labels.indexOf(tr('aciraSettings.backtest'))).toBe(labels.indexOf(tr('aciraSettings.auditlog')) + 1)
    expect(labels.indexOf(tr('aciraSettings.vault'))).toBe(labels.indexOf('Settings') + 1)
    for (const [name, page] of [[tr('aciraSettings.auditlog'), 'auditlog'], [tr('aciraSettings.backtest'), 'backtest'], [tr('aciraSettings.vault'), 'vault']] as const) {
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })) })
      await waitFor(() => expect(opened().length).toBeGreaterThan(0))
      expect(opened().at(-1)).toBe(page)
    }
    // a chat with no run yet: nothing is handed over for the Audit log, the Backtest page opens with nothing picked
    expect(focusSets('auditFocus').every(c => (c.payload as { value: unknown }).value === null)).toBe(true)
  })

  it('in a chat that ran, the Audit log is handed this chat to filter by', async () => {
    const { chatId } = await boot()
    const box = screen.getByLabelText('Message to Acira')
    fireEvent.change(box, { target: { value: 'hello' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await waitFor(() => expect(bridge.calls.some(c => c.channel === 'acira-agent:chats.list')).toBe(true))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: tr('aciraSettings.auditlog') })) })
    await waitFor(() => expect(focusSets('auditFocus').some(c => (c.payload as { value?: { chatId?: string } }).value?.chatId === chatId)).toBe(true), { timeout: 5000 })
    expect(opened().at(-1)).toBe('auditlog')
  }, 20000)
})
