// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import type { ChatSummary } from '../ipc/types'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { groupChats } from './ChatsPopover'
import { humanTitle } from './humanTitle'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const ev = (runId: string, chatId: string, seq: number): { runId: string; chatId: string; seq: number; at: number } => ({ runId, chatId, seq, at: seq })
const chat = (id: string, title: string, updatedAt: number): ChatSummary => ({ id, title, updatedAt, state: 'idle' })
const approval = (runId: string): ApprovalRequest => ({ id: `a-${runId}`, runId, workerId: 'w0', principal: { kind: 'agent', chatId: 'x' }, profile: HOME, actionClass: 'purchase', tpl: 't', values: {}, origin: 'https://a.com', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once'], notInRequest: false })

beforeEach(() => resetRunsForTests())

describe('Chats popover grouping', () => {
  it('groups Running / Needs you / Recent from live run state and filters by search', () => {
    const events: RunEvent[] = [
      { ...ev('r1', 'c1', 1), type: 'run.state', state: 'running' },
      { ...ev('r2', 'c2', 1), type: 'run.state', state: 'awaiting_approval' },
      { ...ev('r2', 'c2', 2), type: 'approval.requested', approval: approval('r2') },
      { ...ev('r3', 'c3', 1), type: 'run.state', state: 'done' },
    ]
    ingestEvents(events)
    const chats = [chat('c1', 'Compare prices', 3), chat('c2', 'Order coffee', 2), chat('c3', 'Summarize news', 1), chat('c4', 'Old chat', 0)]
    const rows = groupChats(chats, runsStore.get(), '')
    expect(Object.fromEntries(rows.map(r => [r.id, r.group]))).toEqual({ c1: 'running', c2: 'needs', c3: 'recent', c4: 'recent' })
    expect(groupChats(chats, runsStore.get(), 'coffee').map(r => r.id)).toEqual(['c2'])
  })

  it('shows chats that only exist as live runs', () => {
    ingestEvents([{ ...ev('r9', 'c9', 1), type: 'run.state', state: 'running' }])
    expect(groupChats([], runsStore.get(), '').map(r => r.id)).toEqual(['c9'])
  })
})

import { repeatAsks } from '../chat/Dock'
describe('two-strike counting', () => {
  it('counts earlier allow-once answers for the same class and site only', () => {
    const a = (id: string, origin: string, actionClass: ApprovalRequest['actionClass'] = 'submit_form'): ApprovalRequest => ({ ...approval('r1'), id, origin, actionClass })
    ingestEvents([
      { ...ev('r1', 'c1', 1), type: 'run.state', state: 'running' },
      { ...ev('r1', 'c1', 2), type: 'approval.requested', approval: a('x1', 'https://a.com') },
      { ...ev('r1', 'c1', 3), type: 'approval.resolved', id: 'x1', choice: 'allow_once', via: 'panel' },
      { ...ev('r1', 'c1', 4), type: 'approval.requested', approval: a('x2', 'https://a.com') },
      { ...ev('r1', 'c1', 5), type: 'approval.resolved', id: 'x2', choice: 'allow_once', via: 'panel' },
      { ...ev('r1', 'c1', 6), type: 'approval.requested', approval: a('x3', 'https://b.com') },
      { ...ev('r1', 'c1', 7), type: 'approval.resolved', id: 'x3', choice: 'deny', via: 'panel' },
      { ...ev('r1', 'c1', 8), type: 'approval.requested', approval: a('x4', 'https://a.com') },
    ])
    const run = runsStore.get().runs.r1!
    expect(repeatAsks(run, a('x4', 'https://a.com'))).toBe(2)
    expect(repeatAsks(run, a('x4', 'https://a.com', 'send_message'))).toBe(0)
    expect(repeatAsks(run, a('x4', 'https://b.com'))).toBe(0)
  })
})

// Audit 99 D12: the core's own cut mark ("…" at 40 characters) never reaches a title; the row cuts by width, with the browser's fade.
describe('humanTitle (D12)', () => {
  it('drops the mark the core puts on a title it cut, and the half-cut word or address with it', () => {
    // UX pass FA (U3-28, U1-35): and never an open ending ("on", "at", "and", "the"): a title that stopped before its address reads as the phrase that is whole
    expect(humanTitle('Fill in the name Riley Quinn on …')).toBe('Fill in the name Riley Quinn')
    expect(humanTitle('Compare two laptops and tell me whi…')).toBe('Compare two laptops and tell me')
    expect(humanTitle('Read the install guide at http://docs-f…')).toBe('Read the install guide')
    expect(humanTitle('Buy the item on http://s2-fx.test:6403/checkout and pay…')).toBe('Buy the item on s2-fx.test')
    expect(humanTitle('what can I cook with eggs, spinach and …')).toBe('what can I cook with eggs, spinach')
    expect(humanTitle('Press the Go button on http://qua-fx.tes…')).toBe('Press the Go button')
  })
  it('keeps a short name the person wrote, even one that ends in dots, and still reads an address as its host', () => {
    expect(humanTitle('Wait...')).toBe('Wait...')
    expect(humanTitle('Summarise this…')).toBe('Summarise this…')
    expect(humanTitle('Read https://www.docs-fx.test:8443/a/b?x=1 and summarise it')).toBe('Read docs-fx.test and summarise it')
  })
})
