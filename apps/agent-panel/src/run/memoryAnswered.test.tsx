// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The real path: the core emits a memory.proposed event, the pinned card is answered, the dock lets go of it, and the thread's line says what came of it
// ("Saved: <note>" with an Undo that stays, or "Not saved"), not the generic "You answered the request".
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { guideStore } from '../state/guide'
import { resetRunsForTests } from '../state/runs'
import { App } from '../app/App'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { feature as memory } from '../features/memory'
import { resetMemoryOutcomesForTests } from '../features/memory/answered'

let bridge: MockBridge
const base = (runId: string, chatId: string, seq: number) => ({ runId, chatId, seq, at: Date.now() + seq })

async function boot() {
  localStorage.clear()
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  const real = bridge.invoke.bind(bridge)
  const deleted: unknown[] = []
  bridge.invoke = vi.fn(async (channel: string, payload?: unknown) => {
    if (channel === 'acira-agent:memory.list') return { ok: true, memories: [], proposals: [{ id: 'm1', text: 'Your cat is called Miso', tainted: false, chatId: 'x' }], disabledChats: [] }
    if (channel === 'acira-agent:memory.answer') return { ok: true, ...((payload as { save?: boolean }).save ? { memory: { id: 'mem_9', text: 'Your cat is called Miso', source: 'agent', tainted: false, createdAt: 1 } } : {}) }
    if (channel === 'acira-agent:memory.delete') { deleted.push(payload); return { ok: true } }
    return real(channel, payload)
  }) as never
  ;(bridge as unknown as { deleted: unknown[] }).deleted = deleted
  window.aciraAgent = bridge
  setIpcForTests(undefined)
  resetRunsForTests()
  resetMemoryOutcomesForTests()
  guideStore.set({ done: true, seen: [] })
  setRegistryForTests(buildRegistry({ memory: { feature: memory } }))
  const id = newChatId()
  appStore.set((s) => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, providersLoaded: false, settingsLoaded: false, settings: {} }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  act(() => bridge.emitEvent({ ...base('rp', id, 1), type: 'run.state', state: 'running' }))
  act(() => bridge.emitEvent({ ...base('rp', id, 2), type: 'memory.proposed', id: 'm1', text: 'Your cat is called Miso', tainted: false }))
  return id
}
beforeEach(() => guideStore.set({ done: true, seen: [] }))
afterEach(async () => { await bridge.invoke('acira-agent:stopAll'); setRegistryForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

describe('an answered memory request says what happened', () => {
  it('Save: "Saved: <note>" with an Undo that stays on the row; Undo removes the note and says so', async () => {
    await boot()
    const card = await screen.findByTestId('memory-card')
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Save' })) })
    await waitFor(() => expect(document.querySelector('.ap-pinned')).toBeNull())
    const line = await waitFor(() => { const el = document.querySelector('[data-memory-outcome="saved"]'); expect(el).not.toBeNull(); return el as HTMLElement })
    expect(line).toHaveTextContent('Saved: Your cat is called Miso')
    expect(screen.queryByText(/You answered the request/)).toBeNull()
    await act(async () => { await new Promise((r) => setTimeout(r, 3000)) }) // not a toast: it is still there
    await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Undo' })) })
    await waitFor(() => expect(document.querySelector('[data-memory-outcome="removed"]')).toHaveTextContent('Note removed'))
    expect((bridge as unknown as { deleted: unknown[] }).deleted).toEqual([{ id: 'mem_9' }])
  }, 20000)

  it('No: "Not saved"', async () => {
    await boot()
    const card = await screen.findByTestId('memory-card')
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'No' })) })
    const line = await waitFor(() => { const el = document.querySelector('[data-memory-outcome="declined"]'); expect(el).not.toBeNull(); return el as HTMLElement })
    expect(line).toHaveTextContent('Not saved')
  }, 20000)
})
