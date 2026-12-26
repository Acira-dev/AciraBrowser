// SPDX-License-Identifier: AGPL-3.0-only
// CREDIT16: a run that ends with notice.run_failed `guard_none_left: ...` (a task message at zero credits: the core ends the chat-only turn) shows the no-credits card, never a bare Retry.
import { describe, expect, it } from 'vitest'
import { noCreditsRun, runErrorView } from './ChatError'

const run = (reason: string, stateReason?: string) => ({
  runId: 'r1', chatId: 'c1', state: 'error', stateReason,
  timeline: [{ kind: 'event', event: { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason }, runId: 'r1', chatId: 'c1', seq: 1, at: 1 } }],
}) as never

describe('CREDIT16: guard_none_left on a run', () => {
  for (const stateReason of [undefined, 'The task ended with an error', 'error', 'aborted', 'The run was stopped', 'Request was aborted']) {
    it(`the card is the limit card with no Retry (state reason: ${String(stateReason)})`, () => {
      const v = runErrorView(run('guard_none_left: You have used all your tasks for this month.', stateReason))
      expect(v.kind).toBe('tasks_none_left')
      expect(v.canRetry).toBe(false)
      expect(v.actions.some((a) => a.id === 'retry')).toBe(false)
    })
  }
  it('whatever else the timeline holds, and whatever the notice sentence says around the code', () => {
    const r = run('x') as unknown as { timeline: unknown[] }
    r.timeline = [{ kind: 'event', event: { type: 'notice', tpl: 'notice.provider_retry', values: { code: '429', reason: 'slow' } } }, { kind: 'event', event: { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: 'Error: guard_none_left: used up' } } }]
    expect(runErrorView(r as never).kind).toBe('tasks_none_left')
    expect(noCreditsRun(r as never)).toBe(true)
  })
  it('a run with another failure is not touched', () => { expect(noCreditsRun(run('the model refused') as never)).toBe(false) })
})
