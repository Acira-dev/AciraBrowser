// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// G's "Teach by showing": compact button in the empty chat and the chip row, and "/teach" in the composer's slash menu.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { App } from '../app/App'
import { buildRegistry, setRegistryForTests, type TeachPanelSlotProps } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { guideStore } from '../state/guide'
import { resetRunsForTests } from '../state/runs'

let bridge: MockBridge
function TeachStub({ compact, onSaved }: TeachPanelSlotProps) {
  return compact
    ? <button type="button" data-testid="teach-compact">Teach by showing (button)</button>
    : <div data-testid="teach-full"><span>Recording bar</span><button type="button" onClick={() => onSaved?.('Invoice export')}>Save taught skill</button></div>
}
const Ready = () => <div data-testid="gallery-empty">Ready-made tasks</div>

async function boot(features: Parameters<typeof buildRegistry>[0], startReply?: unknown) {
  localStorage.clear()
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true }] })
  if (startReply !== undefined) {
    const real = bridge.invoke.bind(bridge)
    bridge.invoke = async (channel, payload) => (channel === 'acira-agent:skills.save' && (payload as { teach?: unknown })?.teach ? (bridge.calls.push({ channel, payload }), startReply) : real(channel, payload))
  }
  window.aciraAgent = bridge
  setIpcForTests(undefined)
  resetRunsForTests()
  guideStore.set({ done: true, seen: [] })
  setRegistryForTests(buildRegistry(features))
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', toast: undefined, prefs: { [id]: defaultPrefs() }, providersLoaded: false, settingsLoaded: false, settings: {} }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
}
const teachCalls = () => bridge.calls.filter(c => c.channel === 'acira-agent:skills.save' && (c.payload as { teach?: unknown })?.teach)

afterEach(() => setRegistryForTests(undefined))
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

describe('Teach by showing in the chat', () => {
  it('shows the compact button in the empty chat and in the + menu', async () => {
    await boot({ g: { feature: {}, TeachPanel: TeachStub } })
    // 90 §1/§2: Teach by showing lives in the composer's + menu only (the empty chat has no extra buttons)
    expect(screen.getAllByTestId('teach-compact')).toHaveLength(1)
    expect(document.querySelector('[data-sheet="plus"] [data-testid="teach-compact"]')).not.toBeNull()
    expect(document.querySelector('.ap-empty [data-testid="teach-compact"]')).toBeNull()
  })

  it("does not duplicate the empty-state button when G’s emptyState already carries it", async () => {
    await boot({ g: { feature: { emptyState: Ready, TeachPanel: TeachStub } } })
    expect(screen.queryByTestId('gallery-empty')).toBeNull() // 90 §1: no ready-made cards in the empty chat
    expect(screen.getAllByTestId('teach-compact')).toHaveLength(1) // chip row only
  })

  it('nothing is drawn when the feature is not registered', async () => {
    await boot({})
    expect(screen.queryByTestId('teach-compact')).toBeNull()
    fireEvent.change(screen.getByLabelText('Message to Acira'), { target: { value: '/', selectionStart: 1 } })
    expect(screen.queryByRole('listbox', { name: 'Skills' })).toBeNull()
  })

  it('"/teach" is first in the slash menu and starts recording on the current tab, then shows the full panel', async () => {
    await boot({ g: { feature: {}, TeachPanel: TeachStub } })
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    await act(async () => { await Promise.resolve() })
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    const menu = await screen.findByRole('listbox', { name: 'Skills' })
    expect(menu.querySelector('li')).toHaveTextContent('Teach by showing')
    expect(menu).toHaveTextContent('Show Acira a task once on this tab')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(teachCalls()).toHaveLength(1)
    expect(teachCalls()[0]!.payload).toEqual({ teach: { action: 'start' } })
    expect(await screen.findByTestId('teach-full')).toBeInTheDocument()
    expect(document.querySelector('[data-sheet="plus"] [data-testid="teach-compact"]')).toBeNull() // no second button while the panel is open
    expect(box.value).toBe('') // the "/" is gone, no skill tag
    expect(appStore.get().toast?.text).toBe('Recording this tab. Do the task once, then press Stop and review.')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByTestId('teach-full')).toBeNull()
    expect(document.querySelector('[data-sheet="plus"] [data-testid="teach-compact"]')).not.toBeNull()
  })

  it('saving from the panel closes it with a plain confirmation', async () => {
    await boot({ g: { feature: {}, TeachPanel: TeachStub } })
    const box = screen.getByLabelText('Message to Acira')
    await act(async () => { await Promise.resolve() })
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    fireEvent.change(box, { target: { value: '/te', selectionStart: 3 } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await act(async () => { fireEvent.click(await screen.findByText('Save taught skill')) })
    expect(screen.queryByTestId('teach-full')).toBeNull()
    expect(appStore.get().toast?.text).toBe('Saved "Invoice export" as a skill.')
  })

  it("a refused start (not a web page, private window) says why in main’s words", async () => {
    await boot({ g: { feature: {}, TeachPanel: TeachStub } }, { ok: false, message: 'Open a normal web page to teach Acira.' })
    const box = screen.getByLabelText('Message to Acira')
    await act(async () => { await Promise.resolve() })
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await waitFor(() => expect(appStore.get().toast?.text).toBe('Open a normal web page to teach Acira.'))
  })
})
