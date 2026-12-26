// SPDX-License-Identifier: AGPL-3.0-only
// TELEM3 (C): WHY a question was asked, as one closed word on the ask row (`why5`): the person's own rule, Acira's default, a locked class, quarantine's last resort, away mode (or none of them). Derived on the device from facts it
// already has (the question's reason codes and case, the rows of the task's cards, the away notices); no rule name leaves. Failing-first.
import { describe, expect, it } from 'vitest'
import type { ReasonCode } from '../../src/guard/reason-codes'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth } from '../../src/guard/telemetry/collect'
import { validateReport } from '../../src/guard/telemetry/schema'

let seq = 0
const T0 = 1_700_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const asked = (at: number, id: string, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'approval.requested', approval: { id, runId: 'run-1', workerId: 'root', principal: { kind: 'agent' }, profile: { id: 'p', name: 'Pat' }, actionClass: 'submit_form', tpl: 't', values: {}, origin: 'https://x.example', ruleIds: ['default.submit'], whyTpl: 'w', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...extra } })
const resolved = (at: number, id: string): RunEvent => ev(at, { type: 'approval.resolved', id, choice: 'allow_once', via: 'panel' })
const state = (at: number, s: string): RunEvent => ev(at, { type: 'run.state', state: s })
const notice = (at: number, tpl: string): RunEvent => ev(at, { type: 'notice', level: 'warn', tpl })
const cardWith = (rows: unknown[]): RunEvent => ev(0, { type: 'card', card: { cardId: 'card_run-1_1', runId: 'run-1', revision: 1, sites: [], profiles: [], rows, hiddenDefaults: 0, state: 'applied', target: 'task' } })
const crow = (id: string, provenance: string, locked = false) => ({ rule: { id, revision: 1, layer: 'task', scope: 'general', actionClass: 'submit_form', decision: 'ask', locked }, provenance, suggested: false })
const why = (events: RunEvent[], codes: Record<string, ReasonCode> = {}): string[] => {
  const r = collectReport({ events, ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: (id) => codes[id] ?? 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [] })
  expect(validateReport(r).ok, JSON.stringify(validateReport(r))).toBe(true)
  return r.rows.filter((x) => x.k === 'ask').map((x) => (x as unknown as { why5: string }).why5)
}

describe('TELEM3 C: why5 on the ask row', () => {
  it('the five causes and "other", each from facts the device already holds', () => {
    seq = 0
    const q = (events: RunEvent[]) => [state(0, 'running'), ...events, state(9000, 'done')]
    expect(why(q([asked(100, 'a', { ruleIds: ['rule_9'] }), resolved(200, 'a')]), { rule_9: 'saved_rule' })).toEqual(['person_rule']) // a saved rule of the person
    expect(why(q([cardWith([crow('m1', 'from_message')]), asked(100, 'a', { ruleIds: ['m1'] }), resolved(200, 'a')]), { m1: 'other' })).toEqual(['person_rule']) // a row of the card the person's words made
    expect(why(q([asked(100, 'a'), resolved(200, 'a')]))).toEqual(['acira_default']) // an Acira default row
    expect(why(q([cardWith([crow('d1', 'acira_default')]), asked(100, 'a', { ruleIds: ['d1'] }), resolved(200, 'a')]), { d1: 'other' })).toEqual(['acira_default'])
    expect(why(q([asked(100, 'a', { ruleIds: ['floor.file_download.executable'] }), resolved(200, 'a')]), { 'floor.file_download.executable': 'floor_exec_download' })).toEqual(['locked_class'])
    expect(why(q([cardWith([crow('l1', 'acira_default', true)]), asked(100, 'a', { ruleIds: ['l1'] }), resolved(200, 'a')]), { l1: 'other' })).toEqual(['locked_class']) // a locked row of the card
    expect(why(q([asked(100, 'a', { caseId: 'case-1', ruleIds: ['doubt_refused'] }), resolved(200, 'a')]), { doubt_refused: 'q_doubt_refused' })).toEqual(['quarantine_last_resort'])
    expect(why(q([notice(50, 'guard.away'), asked(100, 'a'), resolved(200, 'a'), notice(500, 'guard.back'), asked(600, 'b'), resolved(700, 'b')]))).toEqual(['away', 'acira_default']) // only inside the away window
    expect(why(q([asked(100, 'a', { ruleIds: ['ask.model'] }), resolved(200, 'a')]), { 'ask.model': 'own_answer' })).toEqual(['other']) // the question model's own answer: none of the five
  })

  it('an away window that never closed runs to the end of the task; the word is a closed one', () => {
    seq = 0
    expect(why([state(0, 'running'), notice(50, 'guard.away'), asked(100, 'a'), resolved(200, 'a'), state(900, 'done')])).toEqual(['away'])
  })
})
