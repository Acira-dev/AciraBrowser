// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-2: with parallel helpers, two "purchase / asked_denied" rows of one task could not be told apart: Activity never said which helper acted. Each row of a helper now carries its label
// ("Helper 2"); the lead's own rows carry none.
import { describe, expect, it } from 'vitest'
import type { ApprovalRequest, RunEvent, StepEvent } from '../../src/contracts'
import { createActivityIpc } from '../../src/audit/activity-ipc'
import { MemStore } from '../runtime/helpers'

type Row = Record<string, unknown> & { id: string }
const T0 = Date.UTC(2026, 10, 21, 12, 0, 0)
const PROFILE = { profileId: 'p1', label: 'A', name: 'Personal', home: true } as never
const step = (over: Partial<StepEvent>): StepEvent => ({ workerId: 'root', tool: 'act', kind: 'click', profile: PROFILE, summary: 'Clicked button “Place order”', delivery: 'done', origin: 'https://shop.example', ...over }) as StepEvent
const approval = (over: Partial<ApprovalRequest>): ApprovalRequest =>
  ({ id: 'ap1', runId: 'r1', workerId: 'w1', principal: { kind: 'user' }, profile: PROFILE, actionClass: 'purchase', tpl: 'approval.purchase', values: {}, origin: 'https://shop.example', ruleIds: ['default.ask_first.purchase'], ...over }) as ApprovalRequest

describe('Activity names the helper that acted', () => {
  it('rows of helpers carry their label; the lead and a question that never reached a step as well', async () => {
    const store = new MemStore()
    const seqs = new Map<string, number>()
    const emit = (at: number, e: Record<string, unknown>) => {
      const seq = (seqs.get('r1') ?? 0) + 1
      seqs.set('r1', seq)
      store.appendEvent({ runId: 'r1', chatId: 'c1', seq, at, ...e } as RunEvent)
    }
    store.repo<Row>('chats').put({ id: 'c1', title: 'Buy it twice', createdAt: T0, updatedAt: T0, homeProfileId: 'p1' })
    store.repo<Row>('runs').put({ id: 'r1', chatId: 'c1', state: 'done', startedAt: T0, endedAt: T0 + 60_000, homeProfileId: 'p1' })
    emit(T0 + 100, { type: 'worker.state', workerId: 'w1', label: 'Helper 1', profile: PROFILE, state: 'running' })
    emit(T0 + 110, { type: 'worker.state', workerId: 'w2', label: 'Helper 2', profile: PROFILE, state: 'running' })
    emit(T0 + 1000, { type: 'approval.requested', approval: approval({ id: 'a1', workerId: 'w1' }) })
    emit(T0 + 1100, { type: 'approval.requested', approval: approval({ id: 'a2', workerId: 'w2' }) })
    emit(T0 + 3000, { type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' })
    emit(T0 + 3100, { type: 'step', step: step({ workerId: 'w1', actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', ruleIds: ['default.ask_first.purchase'] }) })
    emit(T0 + 4000, { type: 'approval.resolved', id: 'a2', choice: 'deny', via: 'panel' })
    emit(T0 + 4100, { type: 'step', step: step({ workerId: 'w2', actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', delivery: 'not_sent', ruleIds: ['default.ask_first.purchase'] }) })
    emit(T0 + 5000, { type: 'step', step: step({ workerId: 'root', kind: 'navigate', actionClass: 'navigate', verdict: 'allow', decidedBy: 'rule', summary: 'Opened a page' }) })
    const { handlers } = createActivityIpc({ store, scrub: (t: string) => t, rules: () => [], exportRun: async () => ({}) } as never)
    const out = (await handlers['activity.list']({ all: true }, undefined)) as { entries: Array<{ kind: string; decision: string; worker?: string }> }
    const purchases = out.entries.filter((e) => e.kind === 'purchase')
    expect(purchases.map((e) => ({ d: e.decision, w: e.worker })).sort((a, b) => String(a.w).localeCompare(String(b.w)))).toEqual([
      { d: 'asked_allowed', w: 'Helper 1' },
      { d: 'asked_denied', w: 'Helper 2' },
    ])
    expect(out.entries.filter((e) => e.kind !== 'purchase').every((e) => e.worker === undefined)).toBe(true)
  })
})
