// SPDX-License-Identifier: AGPL-3.0-only
// TELEM9: a new app with an OLDER server. An older server's validator refuses a report whose end word it does not know (a refusal is final: the report would be lost). The sender therefore tries once more with the
// old word each new word stands for; nothing else about the report changes. A server that knows the word gets it as it is.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectReport, emptyHealth } from '../../src/guard/telemetry/collect'
import { resetObserver } from '../../src/guard/telemetry/observer'
import { validateReport } from '../../src/guard/telemetry/schema'
import { createReportSender, type ReportCallBody, type SendResult } from '../../src/guard/telemetry/sender'
import type { DecisionReport } from '../../src/guard/telemetry/vocab'

beforeEach(() => resetObserver())
afterEach(() => resetObserver())
const T0 = 1_800_000_000_000
const OLD = ['finished', 'finished_no_answer', 'person_stop', 'organisation', 'app_closed', 'limit_steps', 'limit_tokens', 'limit_time', 'limit_tools', 'limit_cost', 'limit_server', 'plan_limit', 'model_error', 'model_sign_in', 'account_sign_in', 'server_away', 'refused', 'unfinished', 'system_stop', 'other']
const reportWith = (endWhy: string): DecisionReport => {
  const health = emptyHealth()
  health.facts!.endWhy = endWhy as never
  const r = collectReport({ events: [{ runId: 'r1', chatId: 'c1', seq: 1, at: T0, type: 'run.state', state: 'running' }, { runId: 'r1', chatId: 'c1', seq: 2, at: T0 + 300, type: 'run.state', state: 'error' }] as never, ref: '0123456789abcdef0123456789abcdef', health, codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }) })
  expect(validateReport(r).ok).toBe(true)
  return r
}
const whyOf = (r: DecisionReport): string => String((r.rows.find((x) => x.k === 'task') as unknown as { why: string }).why)

describe('TELEM9: a new end word and an older server', () => {
  it('an older server refuses the new word: the same report goes once more with the old word and is accepted', async () => {
    const seen: string[] = []
    const send = async (b: ReportCallBody): Promise<SendResult> => { seen.push(whyOf(b.report)); return OLD.includes(whyOf(b.report)) ? 'sent' : 'refused' }
    const sender = createReportSender({ dir: null, mode: () => 'send', send })
    await sender.enqueue({ task_id: 't1', level: 'T1', token: 'T'.repeat(43), report: reportWith('no_model') })
    await sender.drain()
    expect(seen[0]).toBe('no_model')
    expect(seen).toContain('model_error')
    expect(await sender.pending()).toBe(0)
  })
  it('a server that knows the word gets it as it is, once', async () => {
    const seen: string[] = []
    const sender = createReportSender({ dir: null, mode: () => 'send', send: async (b) => { seen.push(whyOf(b.report)); return 'sent' } })
    await sender.enqueue({ task_id: 't2', level: 'T1', token: 'T'.repeat(43), report: reportWith('network') })
    await sender.drain()
    expect(seen).toEqual(['network'])
  })
})
