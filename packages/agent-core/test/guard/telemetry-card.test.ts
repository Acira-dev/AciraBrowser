// SPDX-License-Identifier: AGPL-3.0-only
// TELEM3 (B): the rules card ("security card" before the first step, "change to your rules" mid-run): one `card` row per card shown (T2) and the judgement numbers on the task row (T1): was the card right and timely?
// Failing-first. Closed words and counts only.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth, type CollectInput } from '../../src/guard/telemetry/collect'
import { validateReport } from '../../src/guard/telemetry/schema'

let seq = 0
const T0 = 1_700_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const step = (at: number, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'Pat' }, actionClass: 'read', verdict: 'allow', decidedBy: 'rule', ruleIds: ['default.read'], summary: 'x', delivery: 'done', origin: 'https://shop.example', ...extra } })
const state = (at: number, s: string): RunEvent => ev(at, { type: 'run.state', state: s })
const row = (id: string, actionClass: string, decision: string, provenance = 'from_message', extra: Record<string, unknown> = {}) => ({ rule: { id, revision: 1, layer: 'task', scope: 'general', actionClass, decision, locked: false }, provenance, suggested: false, ...extra })
const card = (at: number, cardId: string, revision: number, rows: unknown[], extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'card', card: { cardId, runId: 'run-1', revision, sites: [], profiles: [], rows, hiddenDefaults: 0, state: 'draft', target: 'task', ...extra } })
const asked = (at: number, id: string, actionClass: string, ruleIds: string[]): RunEvent =>
  ev(at, { type: 'approval.requested', approval: { id, runId: 'run-1', workerId: 'root', principal: { kind: 'agent' }, profile: { id: 'p', name: 'Pat' }, actionClass, tpl: 't', values: {}, origin: 'https://shop.example', ruleIds, whyTpl: 'w', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } })
const resolved = (at: number, id: string): RunEvent => ev(at, { type: 'approval.resolved', id, choice: 'allow_once', via: 'panel' })
const input = (events: RunEvent[]): CollectInput => ({ events, ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [] })
const run = (events: RunEvent[]) => {
  const r = collectReport(input(events))
  expect(validateReport(r).ok, JSON.stringify(validateReport(r))).toBe(true)
  return { cards: r.rows.filter((x) => x.k === 'card') as unknown as Array<Record<string, unknown>>, task: r.rows.find((x) => x.k === 'task') as unknown as Record<string, unknown> }
}

describe('TELEM3 B: the rules card and its judgement', () => {
  it('a card before the first step, edited twice (one tightened, one loosened), applied: one card row with rows by setting and by source, the edits, the time to decide; the task row judges it', () => {
    seq = 0
    const r1 = [row('c1', 'purchase', 'ask', 'from_message'), row('c2', 'delete', 'ask', 'acira_default'), row('c3', 'send_message', 'allow', 'your_default'), row('c4', 'post_public', 'block', 'ai_suggestion')]
    const r2 = [row('c1', 'purchase', 'block', 'from_message', { previousDecision: 'ask' }), row('c2', 'delete', 'ask', 'acira_default'), row('c3', 'send_message', 'allow', 'your_default'), row('c4', 'post_public', 'block', 'ai_suggestion')]
    const r3 = [row('c1', 'purchase', 'block', 'from_message'), row('c2', 'delete', 'allow', 'acira_default', { previousDecision: 'ask' }), row('c3', 'send_message', 'allow', 'your_default'), row('c4', 'post_public', 'block', 'ai_suggestion')]
    const events = [
      state(0, 'planning'), card(0, 'card_run-1_1', 1, r1), card(4000, 'card_run-1_2', 2, r2), card(9000, 'card_run-1_3', 3, r3, { state: 'applied' }), state(12_000, 'running'),
      step(13_000, { actionClass: 'send_message', verdict: 'ask', ruleIds: ['c3'] }), asked(13_100, 'a1', 'send_message', ['c3']), resolved(14_000, 'a1'),
      step(15_000, { actionClass: 'cart_add', ruleIds: ['default.cart'] }), // a changing class the card had no row for
      step(16_000, { actionClass: 'purchase', verdict: 'block', decidedBy: 'rule', ruleIds: ['c1'] }), // a block that came from a card row
      state(20_000, 'done'),
    ]
    const { cards, task } = run(events)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ ck: 'plan', when: 'before_first_step', n: 1, ra: 1, rk: 2, rb: 1, dec: 'run_edited', ed: 2, tight: 1, loose: 1, ms: 's3_10' })
    expect(cards[0]!.bysrc).toMatchObject({ from_message: 1, acira_default: 1, user: 1, ai_suggested: 1, skill: 0 })
    expect(task).toMatchObject({ cardOn: true, cardIdle: 2 /* delete + post_public never used */, cardMiss: 1 /* cart_add */, askedAsk: 0, askedNa: 1, blkCard: 1, rulesNeeded: 0, cardUnneeded: false, askNoCard: false })
  })

  it('a mid-run "change to your rules" card, then Stop with the card open: kind change, mid_run, stopped; one awaiting_rules pause after the first step', () => {
    seq = 0
    const events = [
      state(0, 'running'), step(1000), step(2000), step(3000),
      state(3500, 'awaiting_rules'), card(3600, 'rulechange_run-1_1', 1, [row('c1', 'purchase', 'ask', 'from_message')], { target: 'saved', change: { scope: 'saved', rows: [], loosens: false } }),
      state(9000, 'stopped'),
    ]
    const { cards, task } = run(events)
    expect(cards[0]).toMatchObject({ ck: 'change', when: 'mid_run', n: 4, dec: 'stopped', ed: 0, ms: 's3_10' })
    expect(task).toMatchObject({ rulesNeeded: 1, askNoCard: false })
  })

  it('no card but a question: askNoCard; a card in a task that changed nothing: cardUnneeded; a card nobody decided before the task ended: timed_out; a discarded card: cancelled', () => {
    seq = 0
    const a = run([state(0, 'running'), asked(100, 'a1', 'purchase', ['default.buy']), resolved(500, 'a1'), step(900), state(2000, 'done')])
    expect(a.task).toMatchObject({ cardOn: false, askNoCard: true })
    expect(a.cards).toHaveLength(0)
    const b = run([state(0, 'planning'), card(0, 'card_run-1_1', 1, [row('c1', 'purchase', 'ask')]), card(2000, 'card_run-1_2', 2, [row('c1', 'purchase', 'ask')], { state: 'applied' }), step(2500), state(4000, 'done')])
    expect(b.task).toMatchObject({ cardOn: true, cardUnneeded: true, cardIdle: 1 })
    expect(b.cards[0]).toMatchObject({ dec: 'run_untouched', ed: 0 })
    const c = run([state(0, 'planning'), card(0, 'card_run-1_1', 1, [row('c1', 'purchase', 'ask')]), state(70_000, 'error')])
    expect(c.cards[0]).toMatchObject({ dec: 'timed_out', ms: 'gt60s' })
    const d = run([state(0, 'planning'), card(0, 'card_run-1_1', 1, [row('c1', 'purchase', 'ask')]), card(1500, 'card_run-1_1', 1, [row('c1', 'purchase', 'ask')], { state: 'superseded' }), state(2000, 'done')])
    expect(d.cards[0]).toMatchObject({ dec: 'cancelled', ms: 's1_3' })
  })

  it('the card row holds no site, no rule id and no word of the task', () => {
    seq = 0
    const text = JSON.stringify(run([state(0, 'planning'), card(0, 'card_run-1_1', 1, [row('rule-secret-id', 'purchase', 'ask', 'from_message', { site: 'https://secret-shop.example', label: 'Pay secret' })], { sites: ['https://secret-shop.example'] }), state(100, 'done')]))
    for (const w of ['secret', 'rule-secret-id', 'shop.example']) expect(text).not.toContain(w)
  })
})
