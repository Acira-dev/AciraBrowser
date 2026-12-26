// SPDX-License-Identifier: AGPL-3.0-only
// TELEM9 (G): numbers that misled, from 170 live reports. (1) a quarantine row tells "a person was asked" from "held request, nobody asked"; (2) the totals per outcome are counted BEFORE the row cap and sent
// as numbers in the task row; (3) a new, correct "the card decided nothing" fact beside `cardUnneeded` (whose meaning does not change). Every new key is optional and an OLDER server (strict, unknown keys refused)
// still takes the report: the sender's one retry leaves the new keys out. Failing-first. Closed words and counts only.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth, type CollectInput } from '../../src/guard/telemetry/collect'
import { ROW_SPECS, validateReport } from '../../src/guard/telemetry/schema'
import { createReportSender, type ReportCallBody, type SendResult } from '../../src/guard/telemetry/sender'
import type { DecisionReport } from '../../src/guard/telemetry/vocab'

let seq = 0
const T0 = 1_700_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const state = (at: number, s: string): RunEvent => ev(at, { type: 'run.state', state: s })
const step = (at: number, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'step', step: { workerId: 'root', tool: 'read', kind: 'read', profile: { id: 'p', name: 'Pat' }, actionClass: 'read', verdict: 'allow', decidedBy: 'rule', ruleIds: ['default.read'], summary: 'x', delivery: 'done', origin: 'https://shop.example', ...extra } })
const q = (at: number, caseId: string, outcome: string, decidedBy: string, source?: string): RunEvent =>
  ev(at, { type: 'quarantine.decided', summary: { caseId, workerId: 'root', profile: { id: 'p', name: 'x' }, triggers: ['new_origin_egress'], decision: { outcome, ruleIds: ['B5'], tpl: 't', caseId }, decidedBy, latencyMs: 40, ...(source ? { source } : {}) } })
const asked = (at: number, id: string, caseId?: string, ruleIds: string[] = ['B5']): RunEvent =>
  ev(at, { type: 'approval.requested', approval: { id, runId: 'run-1', workerId: 'root', principal: { kind: 'agent' }, profile: { id: 'p', name: 'Pat' }, actionClass: 'send_message', tpl: 't', values: {}, origin: 'https://shop.example', ruleIds, whyTpl: 'w', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...(caseId ? { caseId } : {}) } })
const row = (id: string, actionClass: string, decision: string) => ({ rule: { id, revision: 1, layer: 'task', scope: 'general', actionClass, decision, locked: false }, provenance: 'acira_default', suggested: false })
const card = (at: number, rows: unknown[]): RunEvent => ev(at, { type: 'card', card: { cardId: 'card_run-1_1', runId: 'run-1', revision: 1, sites: [], profiles: [], rows, hiddenDefaults: 0, state: 'applied', target: 'task' } })
const input = (events: RunEvent[]): CollectInput => ({ events, ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [] })
const run = (events: RunEvent[]) => {
  const r = collectReport(input(events))
  expect(validateReport(r).ok, JSON.stringify(validateReport(r))).toBe(true)
  return { report: r, qs: r.rows.filter((x) => x.k === 'q') as unknown as Array<Record<string, unknown>>, task: r.rows.find((x) => x.k === 'task') as unknown as Record<string, unknown> }
}

describe('TELEM9 G1: a quarantine row says whether a person was asked', () => {
  it('"ask_user" decided by the engine: asked = true only when the question reached a person (its approval carries the case); the old fields keep their meaning', () => {
    seq = 0
    const { qs } = run([
      state(0, 'running'),
      q(100, 'k-asked', 'ask_user', 'engine', 'agent'), asked(110, 'a1', 'k-asked'), // the person was asked
      q(200, 'k-held', 'ask_user', 'engine', 'page'), // a held request of the page: nobody asked
      q(300, 'k-user', 'allow', 'user', 'agent'), // the person decided
      q(400, 'k-block', 'block', 'engine', 'effect'),
      state(1000, 'done'),
    ])
    expect(qs.map((x) => [x.out, x.by, x.asked])).toEqual([['ask_user', 'engine', true], ['ask_user', 'engine', false], ['allow', 'user', true], ['block', 'engine', false]])
  })
})

describe('TELEM9 G2: the totals per outcome are counted before the cap', () => {
  it('120 cases of a heavy page, 10 rows kept: the task row still has the exact totals (allow / block / asked / held) and they add up to qn', () => {
    seq = 0
    const events: RunEvent[] = [state(0, 'running')]
    let at = 10
    for (let i = 0; i < 70; i++) events.push(q(at++, `h${i}`, 'ask_user', 'engine', 'page'))
    for (let i = 0; i < 30; i++) events.push(q(at++, `b${i}`, 'block', 'engine', 'page'))
    for (let i = 0; i < 15; i++) events.push(q(at++, `a${i}`, 'allow', 'engine', 'effect'))
    for (let i = 0; i < 5; i++) { events.push(q(at++, `p${i}`, 'ask_user', 'engine', 'agent')); events.push(asked(at++, `ap${i}`, `p${i}`)) }
    events.push(state(5000, 'done'))
    const { report, qs, task } = run(events)
    expect(qs.length).toBe(10)
    expect(report.counters.rowsDropped).toBeGreaterThanOrEqual(110)
    expect(task).toMatchObject({ qn: 120, qAllow: 15, qBlock: 30, qAsk: 5, qHeld: 70 })
    expect((task.qAllow as number) + (task.qBlock as number) + (task.qAsk as number) + (task.qHeld as number)).toBe(task.qn)
  })
})

describe('TELEM9 G3: "the card decided nothing" is its own fact; cardUnneeded keeps its meaning', () => {
  it('a reading task: the card shown, no changing step: cardUnneeded stays true (as before), but a card row decided every read, so cardNever is false and cardHit counts them', () => {
    seq = 0
    const { task } = run([state(0, 'planning'), card(0, [row('c-read', 'read', 'allow')]), state(10, 'running'), step(100, { ruleIds: ['c-read'] }), step(200, { ruleIds: ['c-read'] }), state(1000, 'done')])
    expect(task).toMatchObject({ cardOn: true, cardUnneeded: true, cardNever: false, cardHit: 2 })
  })
  it('the same card, but only the built-in defaults decided anything: cardNever true, cardHit 0; no card at all: cardNever false', () => {
    seq = 0
    const a = run([state(0, 'planning'), card(0, [row('c-read', 'read', 'allow')]), state(10, 'running'), step(100, { ruleIds: ['default.read'] }), state(1000, 'done')])
    expect(a.task).toMatchObject({ cardOn: true, cardNever: true, cardHit: 0 })
    seq = 0
    const b = run([state(0, 'running'), step(100, { ruleIds: ['default.read'] }), state(1000, 'done')])
    expect(b.task).toMatchObject({ cardOn: false, cardNever: false, cardHit: 0 })
  })
  it('a card row that only asked a question counts too (the question carries the rule)', () => {
    seq = 0
    const { task } = run([state(0, 'planning'), card(0, [row('c-send', 'send_message', 'ask')]), state(10, 'running'), asked(100, 'a1', undefined, ['c-send']), ev(200, { type: 'approval.resolved', id: 'a1', choice: 'deny', via: 'panel' }), state(1000, 'done')])
    expect(task).toMatchObject({ cardNever: false, cardHit: 1 })
  })
})

// ---- an OLDER server ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
/** what an older server's strict validator knows: the keys of every row WITHOUT the ones added here (the list is written out here on purpose: it is the contract with the old server, not read from the code under test) */
const ADDED: Record<string, string[]> = { q: ['asked'], task: ['qAllow', 'qBlock', 'qAsk', 'qHeld', 'cardHit', 'cardNever'] }
function oldServerAccepts(report: DecisionReport): boolean {
  for (const row of report.rows as unknown as Array<Record<string, unknown>>) {
    const known = new Set(['k', ...Object.keys(ROW_SPECS[row.k as 'q']).filter((k) => !(ADDED[row.k as string] ?? []).includes(k))])
    if (Object.keys(row).some((k) => !known.has(k))) return false // unknown field: refused, whole report
  }
  return true
}

describe('TELEM9 G: an older server still takes the report', () => {
  const build = (): DecisionReport => run([state(0, 'planning'), card(0, [row('c-read', 'read', 'allow')]), state(10, 'running'), q(50, 'k1', 'ask_user', 'engine', 'page'), step(100, { ruleIds: ['c-read'] }), state(1000, 'done')]).report
  it('the new report carries the new keys, and the old strict check refuses it as it is', () => {
    seq = 0
    const rep = build()
    const keys = (rep.rows.find((x) => x.k === 'task') as unknown as Record<string, unknown>)
    for (const k of ADDED.task!) expect(k in keys).toBe(true)
    expect(oldServerAccepts(rep)).toBe(false)
  })
  it('the sender tries once more without the new keys: the old server accepts, nothing else changes; a new server gets the full report once', async () => {
    seq = 0
    const rep = build()
    const got: DecisionReport[] = []
    const old = async (b: ReportCallBody): Promise<SendResult> => (oldServerAccepts(b.report) ? (got.push(b.report), 'sent') : 'refused')
    const s1 = createReportSender({ dir: null, mode: () => 'send', send: old })
    await s1.enqueue({ task_id: 't1', level: 'T2', token: 'T'.repeat(43), report: rep })
    await s1.drain()
    expect(got.length).toBe(1)
    expect(await s1.pending()).toBe(0)
    expect(validateReport(got[0]).ok).toBe(true) // still valid for a new server too
    const task = got[0]!.rows.find((x) => x.k === 'task') as unknown as Record<string, unknown>
    const original = rep.rows.find((x) => x.k === 'task') as unknown as Record<string, unknown>
    for (const k of Object.keys(original)) if (!ADDED.task!.includes(k)) expect(task[k]).toEqual(original[k]) // every old field is as it was
    expect(got[0]!.ref).toBe(rep.ref)
    const seen: DecisionReport[] = []
    const s2 = createReportSender({ dir: null, mode: () => 'send', send: async (b) => (seen.push(b.report), 'sent') })
    await s2.enqueue({ task_id: 't2', level: 'T2', token: 'T'.repeat(43), report: rep })
    await s2.drain()
    expect(seen.length).toBe(1)
    expect(seen[0]).toEqual(rep)
  })
  it('a report from before these keys (none of them present) is still valid', () => {
    seq = 0
    const rep = JSON.parse(JSON.stringify(build())) as DecisionReport
    for (const r of rep.rows as unknown as Array<Record<string, unknown>>) for (const k of ADDED[r.k as string] ?? []) delete r[k]
    expect(validateReport(rep).ok).toBe(true)
  })
})
