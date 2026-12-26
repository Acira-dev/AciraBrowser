// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LIMUI1: the one note above the message box at 90 % of either limit (once per window, dismissible, none below that), the AI's limit line in the account menu, and the credits handed to the limits ring.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadUsage, setCredits, setUsageTransport } from '@browser/features/usage/usage'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { AccountChip } from './AccountChip'
import { creditsOf } from './creditsFeed'
import { resetGateForTests, setGateSnapshot } from './gate'
import { aiNoteKey, creditsNoteKey, noteWindowOf, resetNotesForTests } from './limitNote'
import { initialSnapshot, type AccountSnapshot, type GuardCredits } from './model'
import { LowTasksLine } from './TaskGateCards'

const CHAT = 'chat-1'
const NOW = Date.now()
const plan: ProviderInfo = { id: 'p3', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, subscription: { id: 'claude', name: 'Claude', planLabel: 'Claude plan', status: 'connected', account: 'me@example.com' } }
const win = (o: Record<string, unknown> = {}) => ({ id: 'five_hour', label: { kind: 'hours', n: 5 }, scope: 'quota', unit: 'percent', usedFraction: 0.91, resetsAt: NOW + 25 * 60_000, ...o })
const gc = (over: Partial<GuardCredits> = {}): GuardCredits => ({ limit: 10000, used: 3200, held: 0, left: 6800, factor: 20, periodStart: Date.UTC(2027, 0, 1), periodEnd: Date.UTC(2027, 1, 1), weights: { look: 1, change: 2, commit: 5, start: 3 }, ...over })
const signedIn = (over: Partial<AccountSnapshot> = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'plus', status: 'active' }, ...over }
}
let answer: unknown
async function feed(windows: unknown[], extra: Record<string, unknown> = {}) { answer = { reports: [{ key: 'p3', view: { state: 'ok', canRefresh: true, windows, ...extra } }] }; await act(async () => { await loadUsage({ force: true }) }) }
beforeEach(() => {
  resetGateForTests(); resetNotesForTests(); answer = { reports: [] }
  setUsageTransport(async () => answer)
  setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'] })
  appStore.set(s => ({ ...s, chatId: CHAT, providers: [plan], providersLoaded: true, prefs: {}, settings: { defaultProviderId: 'p3' }, codingAgent: undefined }))
})
afterEach(() => { cleanup(); setUsageTransport(undefined); setCredits(undefined); setIpcForTests(undefined) })

describe('the note above the message box', () => {
  it('none below 90 % of the AI\'s plan limit; from 90 % one note, named and with its reset', async () => {
    await feed([win({ usedFraction: 0.89 })])
    const a = render(<LowTasksLine />)
    expect(a.container.querySelector('.ap-composer__note')).toBeNull()
    a.unmount()
    await feed([win({ usedFraction: 0.9 })])
    render(<LowTasksLine />)
    const note = screen.getByTestId('limit-note-ai')
    expect(note).toHaveAttribute('role', 'status')
    expect(note.textContent).toMatch(/^Claude · 5-hour limit: 90% used · resets /)
    expect(document.querySelectorAll('.ap-composer__note')).toHaveLength(1)
  })

  it('dismissed, it stays away for that window (also in a new chat view); the next window brings it again', async () => {
    await feed([win()])
    const a = render(<LowTasksLine />)
    fireEvent.click(screen.getByTestId('limit-note-dismiss'))
    expect(a.container.querySelector('.ap-composer__note')).toBeNull()
    a.unmount()
    const b = render(<LowTasksLine />)
    expect(b.container.querySelector('.ap-composer__note')).toBeNull()
    b.unmount()
    // the window resets (a new reset time, hours later): a new window, a new note
    await feed([win({ resetsAt: NOW + 6 * 3_600_000 })])
    render(<LowTasksLine />)
    expect(screen.getByTestId('limit-note-ai')).toBeInTheDocument()
  })

  it('a reset time read again a few seconds apart is the same window', () => {
    const w = { id: 'five_hour', resetsAt: NOW + 25 * 60_000 }
    expect(aiNoteKey('p3', w)).toBe(aiNoteKey('p3', { ...w, resetsAt: w.resetsAt + 4000 }))
    expect(aiNoteKey('p3', w)).not.toBe(aiNoteKey('p3', { ...w, resetsAt: w.resetsAt + 5 * 3_600_000 }))
    expect(aiNoteKey('p3', w)).not.toBe(aiNoteKey('other', w))
  })

  it('a per-minute limit, a reading gone stale and an AI that reports nothing never make a note', async () => {
    expect(noteWindowOf(undefined)).toBeUndefined()
    await feed([win({ id: 'requests', scope: 'rate', label: { kind: 'requests' }, usedFraction: 0.95 })])
    const a = render(<LowTasksLine />)
    expect(a.container.querySelector('.ap-composer__note')).toBeNull()
    a.unmount()
    await feed([win()], { state: 'stale', updatedAt: Date.now() - 20 * 60_000 })
    const b = render(<LowTasksLine />)
    expect(b.container.querySelector('.ap-composer__note')).toBeNull()
    b.unmount()
    answer = { reports: [{ key: 'p3', noReport: true }] }
    await act(async () => { await loadUsage({ force: true }) })
    const c = render(<LowTasksLine />)
    expect(c.container.querySelector('.ap-composer__note')).toBeNull()
  })

  it('Acira credits at 90 %: the credits\' own line (dismissible, once per period); below 90 % nothing', () => {
    act(() => setGateSnapshot(signedIn({ guardCredits: gc({ used: 8900, left: 1100 }) })))
    const a = render(<LowTasksLine />)
    expect(a.container.querySelector('.ap-composer__note')).toBeNull()
    a.unmount()
    act(() => setGateSnapshot(signedIn({ guardCredits: gc({ used: 9100, left: 900 }) })))
    render(<LowTasksLine />)
    expect(screen.getByTestId('tasks-low')).toHaveTextContent('45 tasks left this month') /* PLANS: in tasks (900 credits, 20 a task) */
    fireEvent.click(screen.getByTestId('limit-note-dismiss'))
    expect(document.querySelector('.ap-composer__note')).toBeNull()
    expect(creditsNoteKey(Date.UTC(2027, 1, 1))).toBe(creditsNoteKey(Date.UTC(2027, 1, 1) + 1000))
  })

  it('both at 90 %: ONE note, the fuller limit first; the other one when that is dismissed', async () => {
    act(() => setGateSnapshot(signedIn({ guardCredits: gc({ used: 9100, left: 900 }) })))
    await feed([win({ usedFraction: 0.97 })])
    render(<LowTasksLine />)
    expect(document.querySelectorAll('.ap-composer__note')).toHaveLength(1)
    expect(screen.getByTestId('limit-note-ai')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('limit-note-dismiss'))
    expect(document.querySelectorAll('.ap-composer__note')).toHaveLength(1)
    expect(screen.getByTestId('tasks-low')).toBeInTheDocument()
  })
})

describe('the account menu line', () => {
  const open = () => { fireEvent.click(screen.getByTestId('account-chip')) }
  const chip = () => <AccountChip onSignIn={() => undefined} onSettings={() => undefined} />

  it('one muted line under the credits line for the AI in use; the credits line itself is unchanged', async () => {
    setGateSnapshot(signedIn({ guardCredits: gc() }), true)
    await feed([win({ usedFraction: 0.42 })])
    render(chip())
    open()
    expect(screen.getByTestId('chip-left')).toHaveTextContent('340 tasks left')
    expect(screen.getByTestId('chip-email')).toHaveTextContent(/^Plus · /) /* PLANS polish: said in tasks left, as everywhere else */ // RULED 2026-12-23: PAY2 spec 3.4: plan and number; the reset day is on the plan page
    expect(screen.getByTestId('chip-ai-limit').textContent).toMatch(/^Claude · 5-hour limit: 42% used · resets /)
    const lines = [...screen.getByTestId('account-chip-menu').querySelectorAll('[data-testid="chip-left"], [data-testid="chip-ai-limit"]')]
    expect(lines.map(l => l.getAttribute('data-testid'))).toEqual(['chip-left', 'chip-ai-limit'])
  })

  it('nothing for an AI that reports no limit', async () => {
    setGateSnapshot(signedIn({ guardCredits: gc() }), true)
    answer = { reports: [{ key: 'p3', noReport: true }] }
    await act(async () => { await loadUsage({ force: true }) })
    render(chip())
    open()
    expect(screen.queryByTestId('chip-ai-limit')).toBeNull()
    expect(screen.getByTestId('chip-left')).toBeInTheDocument()
  })
})

describe('the credits handed to the ring', () => {
  // RULED 14 Dec 2026 (founder, LIM1 E: "the used-credits number goes back and forth"; the team, DSNB2 item 2): the code is right, this expectation was the pre-LIM1-E meaning. `used` is what the server SETTLED; the reserve a running task holds is
  // `held`, shown beside it ("+N pending") and kept back from `left`. The ring's number therefore never goes up by a reserve and back down when the task settles for less.
  it('the snapshot of a signed-in account with credits: used is what the server settled, what running tasks hold is separate; the period end is the reset', () => {
    expect(creditsOf(signedIn({ guardCredits: gc({ used: 3000, held: 200, left: 6800 }) }))).toEqual({ used: 3000, limit: 10000, held: 200, left: 6800, resetsAt: Date.UTC(2027, 1, 1) })
  })
  it('the note at 90 % follows what is LEFT to spend (the reserve counts), the ring\'s number follows what was settled: a running task\'s reserve can bring the note forward but never moves the number', () => {
    act(() => setGateSnapshot(signedIn({ guardCredits: gc({ used: 8500, held: 600, left: 900 }) })))
    expect(creditsOf(signedIn({ guardCredits: gc({ used: 8500, held: 600, left: 900 }) }))?.used).toBe(8500)
    render(<LowTasksLine />)
    expect(screen.getByTestId('tasks-low')).toHaveTextContent('45 tasks left this month') /* PLANS: in tasks (900 credits, 20 a task) */
  })
  it('nothing when signed out, offline, without credits or before the account was read', () => {
    expect(creditsOf(null)).toBeUndefined()
    expect(creditsOf(initialSnapshot())).toBeUndefined()
    expect(creditsOf(signedIn())).toBeUndefined()
    const base = signedIn({ guardCredits: gc() })
    expect(creditsOf({ ...base, account: { ...base.account, offline: true } })).toBeUndefined()
  })
  it('follows the account gate: signing in gives the ring its credits, signing out takes them away', async () => {
    const { useCredits } = await import('@browser/features/usage/usage')
    await import('./creditsFeed')
    const Probe = () => { const c = useCredits(); return <span data-testid="probe">{c ? `${c.used}/${c.limit}` : 'none'}</span> }
    render(<Probe />)
    expect(screen.getByTestId('probe')).toHaveTextContent('none')
    act(() => setGateSnapshot(signedIn({ guardCredits: gc() }), true))
    expect(screen.getByTestId('probe')).toHaveTextContent('3200/10000')
    act(() => setGateSnapshot(initialSnapshot(), true))
    expect(screen.getByTestId('probe')).toHaveTextContent('none')
  })
})
