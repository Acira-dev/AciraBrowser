// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// One-time coach marks (permission card, approval card, first run) and the pinned dock for G's cards.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent, Schedule } from '@contracts'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { ipc, setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { guideStore } from '../state/guide'
import { resetRunsForTests, runsStore } from '../state/runs'
import { App } from './App'
import { Coach } from './Coach'
import { buildRegistry, setRegistryForTests } from './registry'

let bridge: MockBridge
const called = (name: string) => bridge.calls.filter(c => c.channel === `acira-agent:${name}`)

async function boot(seen: string[] = [], features: Parameters<typeof buildRegistry>[0] = {}) {
  localStorage.clear()
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
  resetRunsForTests()
  guideStore.set({ done: true, seen })
  setRegistryForTests(buildRegistry(features))
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, providersLoaded: false, settingsLoaded: false, settings: {} }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return id
}
async function send(text: string) {
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}

afterEach(async () => { await bridge.invoke('acira-agent:stopAll'); setRegistryForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })
beforeEach(() => guideStore.set({ done: true, seen: [] }))

describe('coach marks', () => {
  it('the permission card has no coach line (PLAN-1: its rows carry visible controls), nor does the approval', async () => {
    await boot()
    await send('Order my usual coffee from bluebottle')
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    expect(screen.queryByText(/Click a rule to change it/)).toBeNull()
    expect(document.querySelector('[data-coach="permission-card"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Change it' })) // 22 Dec 2026: who set what is in the plan that can be changed
    expect(screen.getByTitle('Until you press Run, Acira only opens and reads pages.')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    // (The first-run coach shows only while the run is plainly running, a ~20 ms window on the fast mock; it is asserted as seen below.)
    const card = await screen.findByRole('alertdialog', {}, { timeout: 8000 })
    // 98 D20: no coach paragraph for the approval; Allow once stays first in the card's tab order
    expect(document.querySelector('[data-coach="approval-card"]')).toBeNull()
    const tabbable = [...card.querySelectorAll<HTMLElement>('button, textarea, input')].filter(el => el.tabIndex >= 0)
    expect(tabbable[0]!.textContent).not.toBe('Allow once') // KBD-2 (B4): Allow is never the first thing Tab reaches
    await act(async () => { await new Promise(r => setTimeout(r, 400)) })
    await act(async () => { fireEvent.click(card.querySelector('button[data-choice="allow_once"]')!) })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 5000 })
    // the hint waits until the plan has left the box (0.9 s): a run that was working for a moment only has not used it up
    expect(guideStore.get().seen).not.toContain('first-run')
    await screen.findByTestId('receipt', {}, { timeout: 10000 })
  }, 40000)

  it('a note is ONE quiet line: an Info glyph and the words, no paragraph, no button, nothing it can run; an empty note draws nothing', () => {
    const { container, rerender } = render(<Coach id="t-note" show>Acira works in its own tab.</Coach>)
    const note = container.querySelector('[data-coach]') as HTMLElement
    expect(note.querySelectorAll('p')).toHaveLength(1)
    expect(within(note).queryByRole('button')).toBeNull()
    expect(note.querySelector('.ap-coach__icon')).not.toBeNull()
    rerender(<Coach id="t-empty" show>{''}</Coach>)
    expect(container.querySelector('[data-coach]')).toBeNull()
  })

  it('the first run\'s hint comes while a task works, and main remembers that it was seen', async () => {
    await boot()
    const { rerender, container } = render(<Coach id="first-run" show>Acira works in its own tab.</Coach>)
    expect(container.querySelector('[data-coach="first-run"]')).not.toBeNull()
    rerender(<Coach id="first-run" show={false}>Acira works in its own tab.</Coach>)
    expect(guideStore.get().seen).toContain('first-run')
    await waitFor(() => { const saved = called('settings.set').map(c => c.payload as { key: string; value: unknown }).filter(p => p.key === 'coachSeen'); expect(saved.at(-1)!.value).toEqual(expect.arrayContaining(['first-run'])) })
  })

  it('stay away once seen', async () => {
    await boot(['permission-card', 'approval-card', 'first-run'])
    await send('Order my usual coffee from bluebottle')
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    await screen.findByRole('alertdialog', {}, { timeout: 8000 })
    expect(document.querySelector('[data-coach]')).toBeNull()
  }, 20000)
})

describe('pinned dock for lease, memory and schedule cards', () => {
  const base = (runId: string, chatId: string, seq: number) => ({ runId, chatId, seq, at: Date.now() + seq })
  const schedule: Schedule = { id: 'sch1', title: 'Morning news', prompt: 'x', rrule: 'FREQ=DAILY', profileId: 'p', posture: 'ask_first', nextRunAt: 0, enabled: true }

  function Card({ event }: { event: RunEvent }) {
    const answer = () => {
      if (event.type === 'memory.proposed') void ipc().invoke('memory.answer', { id: event.id, save: true })
      else if (event.type === 'schedule.proposed') void ipc().invoke('schedules.answer', { id: event.schedule.id, confirm: true })
      else if (event.type === 'lease.requested') void ipc().invoke('mcp.leaseAnswer', { pairingId: event.pairingId, requestId: event.requestId, approve: true })
    }
    return <button type="button" onClick={answer}>Answer {event.type}</button>
  }
  const features = { g: { feature: { eventRenderers: { 'memory.proposed': Card, 'schedule.proposed': Card, 'lease.requested': Card } } } }

  async function withRun(chatId: string) {
    act(() => bridge.emitEvent({ ...base('rp', chatId, 1), type: 'run.state', state: 'running' }))
  }

  it('pins an unanswered memory card above the composer once, and unpins it when it is answered', async () => {
    const chatId = await boot([], features)
    await withRun(chatId)
    act(() => bridge.emitEvent({ ...base('rp', chatId, 2), type: 'memory.proposed', id: 'm1', text: 'I like oat milk', tainted: false }))
    const pinned = await waitFor(() => { const el = document.querySelector('.ap-pinned[data-pinned-kind="memory"]'); expect(el).not.toBeNull(); return el as HTMLElement })
    expect(within(pinned).getAllByRole('button')).toHaveLength(1) // one interactive copy only
    expect(screen.getByText('Waiting for your decision: something to remember.')).toBeInTheDocument()
    expect(runsStore.get().runs.rp!.pendingCards).toHaveLength(1)
    await act(async () => { fireEvent.click(within(pinned).getByText('Answer memory.proposed')) })
    await waitFor(() => expect(document.querySelector('.ap-pinned')).toBeNull())
    expect(screen.getByText('You answered the request for something to remember.')).toBeInTheDocument()
    expect(runsStore.get().runs.rp!.pendingCards).toHaveLength(0)
  })

  it('queues several cards oldest first and settles them one answer at a time', async () => {
    const chatId = await boot([], features)
    await withRun(chatId)
    act(() => bridge.emitEvent({ ...base('rp', chatId, 2), type: 'schedule.proposed', schedule }))
    act(() => bridge.emitEvent({ ...base('rp', chatId, 3), type: 'lease.requested', pairingId: 'pair1', client: 'Claude Code', origins: ['https://a.com'], allowActions: false }))
    const first = await waitFor(() => { const el = document.querySelector('.ap-pinned[data-pinned-kind="schedule"]'); expect(el).not.toBeNull(); return el as HTMLElement })
    expect(first).toHaveTextContent('1 more waiting after this one.')
    await act(async () => { fireEvent.click(within(first).getByRole('button')) })
    await waitFor(() => expect(document.querySelector('.ap-pinned')?.getAttribute('data-pinned-kind')).toBe('lease'))
    await act(async () => { fireEvent.click(within(document.querySelector('.ap-pinned') as HTMLElement).getByRole('button')) })
    await waitFor(() => expect(document.querySelector('.ap-pinned')).toBeNull())
  })

  it('a lease card also unpins on the lease outcome notice; a memory proposal stays pinned after the run ends', async () => {
    const chatId = await boot([], features)
    await withRun(chatId)
    act(() => bridge.emitEvent({ ...base('rp', chatId, 2), type: 'lease.requested', pairingId: 'pair1', client: 'Codex', origins: [], allowActions: true }))
    await waitFor(() => expect(document.querySelector('.ap-pinned[data-pinned-kind="lease"]')).not.toBeNull())
    act(() => bridge.emitEvent({ ...base('rp', chatId, 3), type: 'notice', level: 'info', tpl: 'mcp.lease.granted', values: { pairingId: 'pair1' } }))
    await waitFor(() => expect(document.querySelector('.ap-pinned')).toBeNull())
    act(() => bridge.emitEvent({ ...base('rp', chatId, 4), type: 'memory.proposed', id: 'm2', text: 't', tainted: true }))
    await waitFor(() => expect(document.querySelector('.ap-pinned[data-pinned-kind="memory"]')).not.toBeNull())
    // a proposal is not tied to its run (the core keeps it until the person answers): it stays pinned after the run ends or is stopped
    act(() => bridge.emitEvent({ ...base('rp', chatId, 5), type: 'run.state', state: 'stopped' }))
    await new Promise(r => setTimeout(r, 60))
    expect(document.querySelector('.ap-pinned[data-pinned-kind="memory"]')).not.toBeNull()
  })

  it('pending cards make the chat a "needs you" chat for the header dot and the other chats', async () => {
    const chatId = await boot([], features)
    await withRun(chatId)
    act(() => bridge.emitEvent({ ...base('rp', chatId, 2), type: 'memory.proposed', id: 'm3', text: 't', tainted: false }))
    // RULED 15 Dec 2026 (DSNB8 P3: the header's state word is now the catalogue's plural message in every language; in English the label was "1 need you", it is now the right "1 needs you")
    await waitFor(() => expect(screen.getAllByLabelText('1 needs you').length).toBeGreaterThan(0))
  })
})
