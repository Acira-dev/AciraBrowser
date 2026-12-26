// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, PermissionCard, ProfileRef, RunEvent, RunState, StepEvent } from '@contracts'
import { activeRunOfChat, badgeCounts, ingestEvents, isWaitingOnUser, pendingApprovalIds, resetRunsForTests, runsStore } from './runs'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const base = (seq: number, runId = 'r1', chatId = 'c1') => ({ runId, chatId, seq, at: 1000 + seq })
const step = (seq: number, over: Partial<StepEvent> = {}): RunEvent => ({ ...base(seq), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed a.com', delivery: 'done', ...over } })
const state = (seq: number, s: RunState): RunEvent => ({ ...base(seq), type: 'run.state', state: s })
const approval = (id: string): ApprovalRequest => ({ id, runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 't', values: {}, origin: 'https://a.com', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false })

beforeEach(() => resetRunsForTests())

describe('run store: an older state never replaces a newer one', () => {
  it('a state event that arrives after the end but is older than it (a late or replayed read) changes nothing: the run stays stopped', () => {
    ingestEvents([state(1, 'planning'), state(4, 'stopped')])
    ingestEvents([state(2, 'running'), state(3, 'stopping')]) // the older ones come last
    const r = runsStore.get().runs.r1!
    expect(r.state).toBe('stopped')
    expect(activeRunOfChat(runsStore.get(), 'c1')).toBeUndefined()
    expect(badgeCounts(runsStore.get())).toEqual({ running: 0, needsYou: 0 })
  })

  it.each(['done', 'error', 'interrupted'] as const)('the same for a run that ended as %s', end => {
    ingestEvents([state(9, end)])
    ingestEvents([state(1, 'running'), state(3, 'awaiting_approval'), state(4, 'running'), state(5, 'stopping')])
    expect(runsStore.get().runs.r1!.state).toBe(end)
    expect(activeRunOfChat(runsStore.get(), 'c1')).toBeUndefined()
  })

  it('the run\'s end time and the word of who stopped it are not moved by an older event', () => {
    ingestEvents([{ ...state(1, 'running') }, { ...base(2), type: 'run.state', state: 'stopping', reason: 'user' } as RunEvent, state(3, 'stopped')])
    const before = runsStore.get().runs.r1!
    ingestEvents([state(0, 'running')])
    const after = runsStore.get().runs.r1!
    expect(after.state).toBe('stopped')
    expect(after.endedAt).toBe(before.endedAt)
    expect(after.stateReason).toBe('user')
  })

  it('events delivered out of order: a state with a lower number than the one shown does not replace it (a chat read that came in after the live push)', () => {
    ingestEvents([state(5, 'awaiting_approval')])
    ingestEvents([state(2, 'running')]) // the older read of the same run arrives second
    expect(runsStore.get().runs.r1!.state).toBe('awaiting_approval')
  })

  it('an older read that carries the middle of the run does not leave the run running either', () => {
    ingestEvents([state(1, 'planning'), state(2, 'running')]) // what the panel had
    ingestEvents([state(7, 'done')]) // the push of the end
    ingestEvents([state(3, 'running'), state(4, 'awaiting_approval'), state(5, 'running')]) // the chat read, taken earlier, arrives last
    expect(runsStore.get().runs.r1!.state).toBe('done')
  })

  it('a run that has not ended still moves through its states as before', () => {
    ingestEvents([state(1, 'planning'), state(2, 'awaiting_rules'), state(3, 'running'), state(4, 'awaiting_approval'), state(5, 'running')])
    expect(runsStore.get().runs.r1!.state).toBe('running')
  })

  it('the work clock starts at the first running state and an out-of-order older running does not move it back', () => {
    ingestEvents([{ ...state(5, 'running'), at: 5000 }])
    ingestEvents([{ ...state(2, 'running'), at: 2000 }])
    expect(runsStore.get().runs.r1!.state).toBe('running')
    expect(runsStore.get().runs.r1!.workStartedAt).toBe(5000)
  })

  it('another run of the same chat is not touched by the first one having ended', () => {
    ingestEvents([state(1, 'running'), state(2, 'done')])
    ingestEvents([{ ...base(1, 'r2'), type: 'run.state', state: 'running' } as RunEvent])
    expect(runsStore.get().runs.r2!.state).toBe('running')
    expect(runsStore.get().runs.r1!.state).toBe('done')
    expect(activeRunOfChat(runsStore.get(), 'c1')!.runId).toBe('r2')
  })
})

describe('run store', () => {
  it('is idempotent: replaying the same events changes nothing', () => {
    const evs = [state(1, 'running'), step(2), step(3, { summary: 'Read the page', kind: 'read' })]
    ingestEvents(evs)
    const first = runsStore.get().runs.r1!
    ingestEvents(evs)
    expect(runsStore.get().runs.r1).toBe(first)
    expect(first.steps).toBe(2)
  })

  it('a schedule / memory / lease proposal is still pending after the run ends or is stopped (the core keeps it until the person answers)', () => {
    const schedule = { id: 'sch1', title: 'Morning news', prompt: 'x', rrule: 'FREQ=DAILY', profileId: 'p1', posture: 'ask_first', nextRunAt: 0, enabled: true }
    ingestEvents([state(1, 'running'), { ...base(2), type: 'schedule.proposed', schedule } as RunEvent])
    expect(runsStore.get().runs.r1!.pendingCards).toHaveLength(1)
    ingestEvents([state(3, 'done')])
    expect(runsStore.get().runs.r1!.pendingCards).toHaveLength(1)
    expect(runsStore.get().runs.r1!.settledCards).toHaveLength(0)
  })

  it('tracks the other-account access a run holds (for the in-chat Revoke button) until it is revoked or expires', () => {
    const grant = { id: 'g1', revision: 1, createdAt: 1, expiresAt: 9, scope: 'task', runId: 'r1', home: HOME, target: { profileId: 'p2', label: 'B', name: 'Work', home: false }, sites: ['https://mail.example'], ops: ['read'], flows: [], maxTabs: 3, createdVia: 'consent_card', digest: 'd' }
    ingestEvents([state(1, 'running'), { ...base(2), type: 'grant.changed', grant, change: 'created' } as RunEvent])
    expect(runsStore.get().runs.r1!.grants).toEqual([{ id: 'g1', name: 'Work' }])
    ingestEvents([{ ...base(3), type: 'grant.changed', grant, change: 'used' } as RunEvent])
    expect(runsStore.get().runs.r1!.grants).toHaveLength(1)
    ingestEvents([{ ...base(4), type: 'grant.changed', grant, change: 'revoked' } as RunEvent])
    expect(runsStore.get().runs.r1!.grants).toEqual([])
  })

  it('keeps steps in seq order even when they arrive out of order', () => {
    ingestEvents([step(3, { summary: 'c' }), step(2, { summary: 'b' }), step(4, { summary: 'd' })])
    expect(runsStore.get().runs.r1!.timeline.map(t => (t.kind === 'step' ? t.step.summary : '?'))).toEqual(['b', 'c', 'd'])
  })

  it('tracks pending approvals and clears them on resolution, Stop and terminal states', () => {
    ingestEvents([state(1, 'running'), { ...base(2), type: 'approval.requested', approval: approval('a1') }, { ...base(3), type: 'approval.requested', approval: approval('a2') }])
    let run = runsStore.get().runs.r1!
    expect(pendingApprovalIds(run)).toEqual(['a1', 'a2'])
    expect(isWaitingOnUser(run)).toBe(true)
    ingestEvents([{ ...base(4), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' }])
    run = runsStore.get().runs.r1!
    expect(pendingApprovalIds(run)).toEqual(['a2'])
    ingestEvents([state(5, 'stopping')])
    expect(pendingApprovalIds(runsStore.get().runs.r1!)).toEqual([])
    expect(badgeCounts(runsStore.get())).toEqual({ running: 1, needsYou: 0 })
    ingestEvents([state(6, 'stopped')])
    expect(activeRunOfChat(runsStore.get(), 'c1')).toBeUndefined()
    expect(badgeCounts(runsStore.get())).toEqual({ running: 0, needsYou: 0 })
  })

  it('keeps one timeline entry per permission card id and stores the latest revision', () => {
    const card = (rev: number): PermissionCard => ({ cardId: 'k1', runId: 'r1', revision: rev, sites: [], profiles: [], rows: [], hiddenDefaults: 0, state: 'draft' })
    ingestEvents([state(1, 'awaiting_rules'), { ...base(2), type: 'card', card: card(1) }, { ...base(3), type: 'card', card: card(2) }])
    const run = runsStore.get().runs.r1!
    expect(run.timeline.filter(t => t.kind === 'event')).toHaveLength(1)
    expect(run.cards.k1!.revision).toBe(2)
    expect(isWaitingOnUser(run)).toBe(true)
  })

  it('RA-2: a newer draft task card settles the older draft (one open task card per run); a rule-change card and the applied card are not touched', () => {
    const card = (id: string, over: Partial<PermissionCard> = {}): PermissionCard => ({ cardId: id, runId: 'r1', revision: 1, sites: [], profiles: [], rows: [], hiddenDefaults: 0, state: 'draft', ...over })
    ingestEvents([
      state(1, 'awaiting_rules'),
      { ...base(2), type: 'card', card: card('rulechange_r1_1', { target: 'saved' }) },
      { ...base(3), type: 'card', card: card('card_r1_1') },
      { ...base(4), type: 'card', card: card('card_r1_c2_1') },
    ])
    const run = runsStore.get().runs.r1!
    expect(run.cards.card_r1_1!.state).toBe('superseded') // the stale first task card is not drawn with Run / Not now
    expect(run.cards.card_r1_c2_1!.state).toBe('draft')
    expect(run.cards.rulechange_r1_1!.state).toBe('draft') // a different kind of card
    // an answered card stays a record
    ingestEvents([{ ...base(5), type: 'card', card: card('card_r1_c2_1', { state: 'applied' }) }, { ...base(6), type: 'card', card: card('card_r1_c3_1') }])
    expect(runsStore.get().runs.r1!.cards.card_r1_c2_1!.state).toBe('applied')
  })

  it('counts running and needs-you runs across chats', () => {
    ingestEvents([
      state(1, 'running'),
      { ...base(1, 'r2', 'c2'), type: 'run.state', state: 'awaiting_approval' },
      { ...base(2, 'r2', 'c2'), type: 'approval.requested', approval: { ...approval('b1'), runId: 'r2' } },
    ])
    expect(badgeCounts(runsStore.get())).toEqual({ running: 2, needsYou: 1 })
  })
})

import { globalEventsStore } from './runs'
import type { Grant, GrantRequest } from '@contracts'

describe('pending account-access request (E)', () => {
  const B: ProfileRef = { profileId: 'p2', label: 'B', name: 'Work', home: false }
  const request: GrantRequest = { requestId: 'g1', runId: 'r1', target: B, sites: ['https://acme.com'], ops: ['read'], flows: [], inUserRequest: true, source: 'agent' }
  const grant = (profile: ProfileRef): Grant => ({ id: 'gr', revision: 1, createdAt: 1, expiresAt: 2, scope: 'task', home: HOME, target: profile, sites: [], ops: ['read'], flows: [], maxTabs: 2, createdVia: 'consent_card', digest: 'd' })
  const open = () => ingestEvents([state(1, 'running'), { ...base(2), type: 'grant.requested', request }])

  it('stays open for unrelated grant changes and closes only when that account is granted', () => {
    open()
    expect(runsStore.get().runs.r1!.pendingGrant).toBeDefined()
    ingestEvents([{ ...base(3), type: 'grant.changed', grant: grant(B), change: 'used' }, { ...base(4), type: 'grant.changed', grant: grant({ ...B, profileId: 'p3' }), change: 'created' }, { ...base(5), type: 'run.state', state: 'running' }])
    expect(runsStore.get().runs.r1!.pendingGrant).toBeDefined()
    ingestEvents([{ ...base(6), type: 'grant.changed', grant: grant(B), change: 'created' }])
    expect(runsStore.get().runs.r1!.pendingGrant).toBeUndefined()
  })

  it('closes on profile.request_closed for that request id, and when the run ends', () => {
    open()
    ingestEvents([{ ...base(3), type: 'notice', level: 'info', tpl: 'profile.request_closed', values: { requestId: 'other', outcome: 'denied' } }])
    expect(runsStore.get().runs.r1!.pendingGrant).toBeDefined()
    ingestEvents([{ ...base(4), type: 'notice', level: 'info', tpl: 'profile.request_closed', values: { requestId: 'g1', outcome: 'denied' } }])
    expect(runsStore.get().runs.r1!.pendingGrant).toBeUndefined()
    resetRunsForTests()
    open()
    ingestEvents([state(3, 'stopped')])
    expect(runsStore.get().runs.r1!.pendingGrant).toBeUndefined()
  })
})

describe('events without a run', () => {
  it('a schedule missed while Acira was closed (runId "") never creates a phantom running run', () => {
    ingestEvents([{ runId: '', chatId: '', seq: 1, at: 5, type: 'schedule.missed', scheduleId: 's1' }])
    expect(Object.keys(runsStore.get().runs)).toEqual([])
    expect(badgeCounts(runsStore.get())).toEqual({ running: 0, needsYou: 0 })
    expect(globalEventsStore.get().events).toHaveLength(1)
    ingestEvents([{ runId: '', chatId: '', seq: 1, at: 5, type: 'schedule.missed', scheduleId: 's1' }])
    expect(globalEventsStore.get().events).toHaveLength(1)
  })
})
