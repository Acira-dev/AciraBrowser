// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { answerCard, ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { LiveMeta, StatusError, StatusLine } from './StatusLine'
import { ARM_MS } from '../approvals/arming'

/** past the 300 ms in which a card's answers are inert (approvals/arming.ts) */
const arms = () => act(async () => { await new Promise(r => setTimeout(r, ARM_MS + 40)) })

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  appStore.set(s => ({ ...s, tabs: [{ tabId: 't1', profileId: 'p1', url: 'https://other.example/', title: 'Other', visible: false }] }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const running: RunEvent[] = [
  { ...b(1), type: 'run.state', state: 'running' },
  { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' },
  { ...b(3), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed bestbuy.com', delivery: 'done', origin: 'https://www.bestbuy.com' } },
]

/** 98 D19: while Acira works, the run's facts are the live line's meta line (LiveMeta), not a bar in the dock. */
const meta = () => render(<LiveMeta run={runsStore.get().runs.r1!} />)

describe('live meta line: where, Recording, Revoke, Take over, Watch (the run bar is retired)', () => {
  it('names the site from the latest step origin (tabs.list only backs it up)', () => {
    ingestEvents(running)
    meta()
    expect(screen.getByRole('status')).toHaveTextContent(/Working on bestbuy.com · \d+:\d\d/)
  })

  it('the dock draws no run bar while Acira works (no .ap-runbar, no second Stop)', () => {
    ingestEvents(running)
    const { container } = render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(container.querySelector('.ap-runbar')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull()
  })

  // RULED 21 Dec 2026 (the agent's new design): Take over stands in the box's own row and Watch in "This page" (boxParts.test.tsx, features/pages/pages.test.tsx); the line under the live line only says things
  it('has no Take over, Watch or Stop of its own', () => {
    ingestEvents(running); meta()
    expect(screen.queryByRole('button', { name: /Take over|Watch|^Stop/ })).toBeNull()
  })

  it('shows Recording while recording is on, and a Revoke for every access the run holds', async () => {
    appStore.set(s => ({ ...s, settings: { ...s.settings, recordingEnabled: true } }))
    ingestEvents([...running, { ...b(4), type: 'grant.changed', change: 'created', grant: { id: 'g1', target: { name: 'Work', profileId: 'p2' } } } as unknown as RunEvent])
    meta()
    expect(screen.getByTestId('recording-tag')).toHaveTextContent('Recording')
    await act(async () => { fireEvent.click(screen.getByTestId('revoke-grant')) })
    expect(invoke).toHaveBeenCalledWith('grants.revoke', { grantId: 'g1' })
    appStore.set(s => ({ ...s, settings: { ...s.settings, recordingEnabled: false } }))
  })

  it('names the account only when it is not the home profile, in words (no avatar)', () => {
    const WORK: ProfileRef = { profileId: 'p2', label: 'B', name: 'Work', home: false }
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'tab.claimed', tabId: 't1', profile: WORK, workerId: 'w0', mode: 'owned' }])
    const { container } = meta()
    // GRT-5: "Using Work" (with the account badge) is its own small row
    expect(screen.getByTestId('live-who')).toHaveTextContent(/Using\s*Work/)
    expect(container.querySelector('.ap-badge__dot')).toBeNull()
  })

  it('while the person is in control, Hand back carries the optional note', async () => {
    ingestEvents([...running, { ...b(4), type: 'takeover', tabId: 't1', profile: HOME, state: 'user_control', reason: 'user_input_detected' }, { ...b(5), type: 'run.state', state: 'user_control' }])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(screen.getByRole('status')).toHaveTextContent("You’re in control of bestbuy.com")
    fireEvent.change(screen.getByLabelText('Note for the agent (optional)'), { target: { value: 'signed in' } })
    await arms()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Give back to agent' })) }) // RULED 14 Dec 2026 (founder: hand-back buttons say "agent")
    expect(invoke).toHaveBeenCalledWith('takeover.handback', { runId: 'r1', tabId: 't1', note: 'signed in' })
  })
})

describe('pending lease / memory / schedule cards in the run store', () => {
  const pending = (seq: number, e: Partial<RunEvent> & { type: RunEvent['type'] }) => ({ ...b(seq), ...e }) as RunEvent
  it('settle by id, else the oldest of that kind; unrelated kinds are untouched', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      pending(2, { type: 'memory.proposed', id: 'm1', text: 'a', tainted: false } as never),
      pending(3, { type: 'memory.proposed', id: 'm2', text: 'b', tainted: false } as never),
      pending(4, { type: 'lease.requested', pairingId: 'pr', client: 'x', origins: [], allowActions: false } as never),
    ])
    expect(runsStore.get().runs.r1!.pendingCards.map(c => c.kind)).toEqual(['memory', 'memory', 'lease'])
    answerCard('memory', ['m2'])
    expect(runsStore.get().runs.r1!.pendingCards.map(c => c.ids[0])).toEqual(['m1', 'pr'])
    answerCard('memory', ['unknown'])
    expect(runsStore.get().runs.r1!.pendingCards.map(c => c.ids[0])).toEqual(['pr'])
    answerCard('schedule', ['nope'])
    expect(runsStore.get().runs.r1!.pendingCards).toHaveLength(1)
    expect(runsStore.get().runs.r1!.settledCards).toHaveLength(2)
  })
})

describe('AC-16: resume after a provider error', () => {
  const failed = (resumable: boolean): RunEvent[] => [
    ...running,
    { ...b(4), type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: 'the model provider is overloaded or down', ...(resumable ? { resumable: true } : {}) } } as RunEvent,
    { ...b(5), type: 'run.state', state: 'error' },
  ]

  // Audit 99 ERR-2: ONE main button, "Try again"; when the automatic resumes were used up it picks up from the checkpoint (sends Continue into the same chat)
  it('Try again continues from the checkpoint when the automatic resumes were used up (a transient provider error); no separate Continue button', async () => {
    ingestEvents(failed(true))
    const onContinue = vi.fn()
    const onRetry = vi.fn()
    // D11: the card is drawn by the Dock inside the composer's frame (StatusError); the status line itself draws nothing for a failed run
    const dock = render(<StatusLine chatId="c1" onRetry={onRetry} onContinue={onContinue} />)
    expect(dock.container.querySelector('[data-testid="error-card"]')).toBeNull()
    dock.unmount()
    render(<StatusError chatId="c1" onRetry={onRetry} onContinue={onContinue} />)
    expect(screen.queryByRole('button', { name: /^Continue/ })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Try again/ })) })
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Change model/ })).toBeInTheDocument()
  })

  it('for an error a retry cannot cure (e.g. a rejected key) the one button is Replace key and no code or developer text is shown', () => {
    ingestEvents([...running, { ...b(4), type: 'run.state', state: 'error', reason: '401 Unauthorized: invalid x-api-key' } as RunEvent])
    render(<StatusError chatId="c1" onRetry={() => undefined} onContinue={() => undefined} />)
    expect(screen.queryByRole('button', { name: /Try again|Continue/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Replace key/ })).toBeInTheDocument()
    expect(screen.getByTestId('error-card').textContent).not.toMatch(/401|x-api-key|Unauthorized/)
  })
})

describe('AC-11: cost unknown', () => {
  it('a budget event with costUnknown shows "Cost unknown for this model" and NO dollar figure', () => {
    ingestEvents([...running, { ...b(4), type: 'budget', steps: 2, maxSteps: 60, tokensIn: 1000, tokensOut: 50, elapsedMs: 4000, costUnknown: true } as RunEvent])
    meta()
    expect(screen.getByTestId('status-cost-unknown')).toHaveTextContent('Cost unknown for this model')
    expect(screen.queryByTestId('status-cost')).toBeNull()
  })

  it('a priced model still shows the estimate and not the unknown line', () => {
    ingestEvents([...running, { ...b(4), type: 'budget', steps: 2, maxSteps: 60, tokensIn: 1000, tokensOut: 50, elapsedMs: 4000, costUsd: 0.04 } as RunEvent])
    meta()
    expect(screen.getByTestId('status-cost')).toHaveTextContent('about $0.04 so far (estimate)')
    expect(screen.queryByTestId('status-cost-unknown')).toBeNull()
  })
})

describe('FOLLOW: the live line and Watch follow the one working tab of the run', () => {
  const two: RunEvent[] = [
    { ...b(1), type: 'run.state', state: 'running' },
    { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' },
    { ...b(3), type: 'tab.working', tabId: 't1', workerId: 'w0' },
    { ...b(4), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed bestbuy.com', delivery: 'done', origin: 'https://www.bestbuy.com' } },
    { ...b(5), type: 'tab.claimed', tabId: 't2', profile: HOME, workerId: 'w0', mode: 'owned' },
    { ...b(6), type: 'tab.working', tabId: 't2', workerId: 'w0', from: 't1' },
  ]
  beforeEach(() => {
    appStore.set(s => ({ ...s, tabs: [
      { tabId: 't1', profileId: 'p1', url: 'https://www.bestbuy.com/', title: 'Best Buy', visible: false },
      { tabId: 't2', profileId: 'p1', url: 'https://www.ebay.com/', title: 'eBay', visible: false },
    ] }))
  })

  it('names the site of the working tab the moment it changes, before the first step there', () => {
    ingestEvents(two)
    meta()
    expect(runsStore.get().runs.r1!.workingTab).toBe('t2')
    expect(screen.getByRole('status')).toHaveTextContent(/Working on ebay.com/)
  })

  it('going back to the first tab moves the line back with it', () => {
    ingestEvents([...two, { ...b(7), type: 'tab.working', tabId: 't1', workerId: 'w0', from: 't2' }])
    meta()
    expect(screen.getByRole('status')).toHaveTextContent(/Working on bestbuy.com/)
  })
})

// 14.10 (architecture review, an earlier pass): an answer with no id that matches settles only a card of the chat the person answered in, never another chat's
describe('answering a card never unpins another chat\'s card', () => {
  it('the fallback stays inside the chat named; no card of that chat: nothing settles', () => {
    resetRunsForTests()
    const in2 = (seq: number) => ({ runId: 'r2', chatId: 'c2', seq, at: 2000 + seq })
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      { ...b(2), type: 'memory.proposed', id: 'm1', text: 'a', tainted: false } as never,
      { ...in2(1), type: 'run.state', state: 'running' } as RunEvent,
      { ...in2(2), type: 'memory.proposed', id: 'm9', text: 'z', tainted: false } as never,
    ])
    answerCard('memory', [], 'c2')
    expect(runsStore.get().runs.r1!.pendingCards.map(c => c.ids[0]), 'chat c1 keeps its card').toEqual(['m1'])
    expect(runsStore.get().runs.r2!.pendingCards).toHaveLength(0)
    answerCard('memory', ['nope'], 'c3')
    expect(runsStore.get().runs.r1!.pendingCards.map(c => c.ids[0]), 'a chat with no such card settles nothing').toEqual(['m1'])
  })
})
