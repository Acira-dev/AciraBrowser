// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity, FIX 4 (the team, 23 Dec 2026): after a restart a schedule card the person had saved came back as "Waiting for your decision: a schedule.", with "The schedule suggestion
// … is closed." in the box and a request announced as waiting. Now the replay agrees with what happened: the core's recorded answer (schedule.answered / memory.answered) settles the card and
// the turn says "Scheduled" (or "You didn't schedule …", or "Saved: …" / "Not saved"); a chat from before answers were recorded is settled from the proposals the core still holds open.
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { announcementsFor } from '../../app/Announcer'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { RunBlock } from '../../run/RunBlock'
import { appStore } from '../../state/app'
import { cardAnswerOf, ingestEvents, resetRunsForTests, runsStore, settleClosedProposals, type RunsState } from '../../state/runs'
import { feature as memory } from '../memory'
import { resetMemoryOutcomesForTests } from '../memory/answered'
import { feature as schedules } from '.'
import { schedulesStore } from './chatSchedules'
import type { ScheduleItem } from './model'

const CHAT = 'chat-reddit'
const live: ScheduleItem = { id: 'sch_live', chatId: CHAT, title: 'Reddit replies', prompt: 'Reply to the new comments under my post', rrule: 'FREQ=HOURLY;INTERVAL=1;BYMINUTE=5', profileId: 'p', posture: 'ask_first', nextRunAt: Date.now() + 3_600_000, enabled: true, description: 'Every hour at :05' } as ScheduleItem
const proposal = { id: 'prop_1', chatId: CHAT, title: 'Reddit replies', prompt: 'Reply to the new comments under my post', rrule: 'FREQ=HOURLY;INTERVAL=1;BYMINUTE=5', profileId: 'p', posture: 'ask_first' }
let seq = 0
const ev = (e: Record<string, unknown>, at = 1_000): RunEvent => ({ runId: 'r-setup', chatId: CHAT, seq: ++seq, at, ...e }) as RunEvent
const setupRun = (extra: RunEvent[] = []): RunEvent[] => [
  ev({ type: 'run.state', state: 'running' }),
  ev({ type: 'schedule.proposed', schedule: proposal }),
  ev({ type: 'run.state', state: 'done' }),
  ...extra,
]
let state: { schedules: ScheduleItem[]; proposals: unknown[] }
beforeEach(() => {
  seq = 0
  resetRunsForTests()
  resetMemoryOutcomesForTests()
  setRegistryForTests(buildRegistry({ schedules: { feature: schedules }, memory: { feature: memory } }))
  state = { schedules: [live], proposals: [] }
  schedulesStore.set({ loaded: true, schedules: state.schedules as never, missed: [] })
  const invoke = vi.fn(async (name: string) => (name === 'schedules.list' ? { ok: true, schedules: state.schedules, missed: [], proposals: state.proposals, startAtLogin: false } : name === 'memory.list' ? { ok: true, memories: [], proposals: [], disabledChats: [] } : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set(s => ({ ...s, surface: 'side', chatId: CHAT, view: 'chat', prefs: {} }))
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

const empty: RunsState = { runs: {}, order: [], runByMessage: {} }
const waitingWords = /Waiting for your decision/

describe('FIX 4: a schedule card answered before a restart replays as answered', () => {
  it('Save recorded: the card is settled, the turn says "Scheduled", nothing is announced as waiting', async () => {
    ingestEvents(setupRun([ev({ type: 'schedule.answered', proposalId: 'prop_1', saved: true, scheduleId: 'sch_live' }, 2_000)]))
    const run = runsStore.get().runs['r-setup']!
    expect(run.pendingCards).toEqual([])
    expect(cardAnswerOf(run, 'schedule', 'prop_1')).toEqual({ saved: true, scheduleId: 'sch_live' })
    expect(announcementsFor(empty, runsStore.get(), CHAT).map(a => a.text).join(' ')).not.toMatch(/request waiting/)
    render(<RunBlock runId="r-setup" />)
    expect(await screen.findByTestId('schedule-saved')).toHaveTextContent('Scheduled · Reddit replies')
    expect(screen.queryByText(waitingWords)).toBeNull()
  })
  it('Don\'t save recorded: the turn says it was not scheduled, even with another schedule in the chat', async () => {
    ingestEvents(setupRun([ev({ type: 'schedule.answered', proposalId: 'prop_1', saved: false }, 2_000)]))
    expect(runsStore.get().runs['r-setup']!.pendingCards).toEqual([])
    render(<RunBlock runId="r-setup" />)
    expect(await screen.findByTestId('schedule-not-saved')).toHaveTextContent('Reddit replies')
    expect(screen.queryByTestId('schedule-saved')).toBeNull()
    expect(screen.queryByText(waitingWords)).toBeNull()
  })
  it('a chat from before answers were recorded: a proposal the core no longer holds open is settled, and its live schedule says "Scheduled"', async () => {
    ingestEvents(setupRun())
    expect(runsStore.get().runs['r-setup']!.pendingCards).toHaveLength(1) // what the replay alone gave (the glitch)
    settleClosedProposals(CHAT, { schedule: new Set(), memory: new Set() }, 5_000)
    expect(runsStore.get().runs['r-setup']!.pendingCards).toEqual([])
    render(<RunBlock runId="r-setup" />)
    expect(await screen.findByTestId('schedule-saved')).toHaveTextContent('Scheduled · Reddit replies')
    expect(screen.queryByText(waitingWords)).toBeNull()
  })
  it('a chat from before, the proposal declined (no live schedule of it): "You didn\'t schedule …"', async () => {
    state.schedules = []
    schedulesStore.set({ loaded: true, schedules: [], missed: [] })
    ingestEvents(setupRun())
    settleClosedProposals(CHAT, { schedule: new Set(), memory: new Set() }, 5_000)
    render(<RunBlock runId="r-setup" />)
    expect(await screen.findByTestId('schedule-not-saved')).toHaveTextContent('Reddit replies')
  })
  it('a proposal still open stays waiting, and so does one newer than the moment the open list was read', () => {
    ingestEvents(setupRun())
    settleClosedProposals(CHAT, { schedule: new Set(['prop_1']), memory: new Set() }, 5_000)
    expect(runsStore.get().runs['r-setup']!.pendingCards).toHaveLength(1)
    settleClosedProposals(CHAT, { schedule: new Set(), memory: new Set() }, 500) // read before the card was made
    expect(runsStore.get().runs['r-setup']!.pendingCards).toHaveLength(1)
  })
  it('only the chat that was opened is touched', () => {
    ingestEvents(setupRun())
    settleClosedProposals('another-chat', { schedule: new Set(), memory: new Set() }, 5_000)
    expect(runsStore.get().runs['r-setup']!.pendingCards).toHaveLength(1)
  })
})

describe('FIX 4: a memory card answered before a restart replays as answered', () => {
  const memRun = (extra: RunEvent[] = []): RunEvent[] => [ev({ type: 'run.state', state: 'running' }), ev({ type: 'memory.proposed', id: 'mp_1', text: 'Prefers aisle seats', tainted: false }), ev({ type: 'run.state', state: 'done' }), ...extra]
  it('Save recorded: settled, and the turn says what was saved (the stored words)', () => {
    ingestEvents(memRun([ev({ type: 'memory.answered', id: 'mp_1', saved: true, text: 'Prefers aisle seats on long flights' }, 2_000)]))
    expect(runsStore.get().runs['r-setup']!.pendingCards).toEqual([])
    render(<RunBlock runId="r-setup" />)
    expect(screen.getByText(/Prefers aisle seats on long flights/)).toBeInTheDocument()
    expect(screen.queryByText(waitingWords)).toBeNull()
  })
  it('No recorded: "Not saved"', () => {
    ingestEvents(memRun([ev({ type: 'memory.answered', id: 'mp_1', saved: false }, 2_000)]))
    render(<RunBlock runId="r-setup" />)
    expect(document.querySelector('[data-memory-outcome="declined"]')).not.toBeNull()
    expect(screen.queryByText(waitingWords)).toBeNull()
  })
  it('a chat from before: a memory proposal the core no longer holds open is settled', () => {
    ingestEvents(memRun())
    settleClosedProposals(CHAT, { schedule: new Set(), memory: new Set() }, 5_000)
    expect(runsStore.get().runs['r-setup']!.pendingCards).toEqual([])
    render(<RunBlock runId="r-setup" />)
    expect(screen.queryByText(waitingWords)).toBeNull()
  })
})

describe('FIX 4: the other cards after a restart (plan card, Allow / pay / send questions)', () => {
  const HOME = { profileId: 'p', label: 'A', name: 'Personal', home: true }
  const question = (id: string, actionClass: string) => ({ id, runId: 'r-task', workerId: 'w0', principal: { kind: 'agent', chatId: CHAT }, profile: HOME, actionClass, tpl: 't', values: {}, origin: 'https://shop.test', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once'], notInRequest: false })
  const plan = { cardId: 'k1', runId: 'r-task', revision: 1, sites: [], profiles: [], rows: [{ rule: { id: 'r', revision: 1, layer: 'task', scope: 'general', actionClass: 'input_text', decision: 'allow', locked: false, runId: 'r-task', source: 'default', createdAt: 1 }, provenance: 'default' }], hiddenDefaults: 0, state: 'draft' }
  const t = (e: Record<string, unknown>): RunEvent => ({ runId: 'r-task', chatId: CHAT, seq: ++seq, at: 1_000 + seq, ...e }) as RunEvent
  it('answered questions (pay, send) and a plan card the person ran replay as answered; nothing reads as waiting', () => {
    ingestEvents([
      t({ type: 'run.state', state: 'awaiting_rules' }), t({ type: 'card', card: plan }), t({ type: 'card', card: { ...plan, state: 'applied' } }), t({ type: 'run.state', state: 'running' }),
      t({ type: 'approval.requested', approval: question('a-pay', 'pay') }), t({ type: 'approval.resolved', id: 'a-pay', choice: 'allow_once', via: 'panel' }),
      t({ type: 'approval.requested', approval: question('a-send', 'send_message') }), t({ type: 'approval.resolved', id: 'a-send', choice: 'deny', via: 'panel' }),
      t({ type: 'run.state', state: 'done' }),
    ])
    const run = runsStore.get().runs['r-task']!
    expect(Object.values(run.approvals).map(a => a.resolved?.choice)).toEqual(['allow_once', 'deny'])
    expect(run.cards.k1?.state).toBe('applied')
    expect(run.pendingCards).toEqual([])
    render(<RunBlock runId="r-task" />)
    expect(screen.queryByText(waitingWords)).toBeNull()
    expect(document.querySelector('[data-pc-run]')).toBeNull()
  })
  it('a question still open when Acira closed: the replay of the interrupted run reads it as cancelled, never waiting; an answered one keeps its answer', () => {
    ingestEvents([
      t({ type: 'run.state', state: 'running' }),
      t({ type: 'approval.requested', approval: question('a-open', 'pay') }),
      t({ type: 'approval.requested', approval: question('a-done', 'send_message') }), t({ type: 'approval.resolved', id: 'a-done', choice: 'allow_once', via: 'panel' }),
      t({ type: 'run.state', state: 'interrupted', reason: 'restart' }),
    ])
    const run = runsStore.get().runs['r-task']!
    expect(run.approvals['a-open']!.resolved).toMatchObject({ choice: 'cancelled_by_stop', via: 'stop' })
    expect(run.approvals['a-done']!.resolved).toMatchObject({ choice: 'allow_once', via: 'panel' })
    render(<RunBlock runId="r-task" />)
    expect(screen.queryByText(waitingWords)).toBeNull()
  })
})
