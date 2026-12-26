// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the device collector turns one run's own events into typed, content-free outcome rows. Failing-first: every case below was written before the module existed.
import { describe, expect, it } from 'vitest'
import type { ApprovalChoice, RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth, type CollectInput } from '../../src/guard/telemetry/collect'
import { encodeReport, validateReport } from '../../src/guard/telemetry/schema'
import { ROW_CAPS } from '../../src/guard/telemetry/vocab'

const T0 = 1_800_000_000_000
let seq = 0
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const approval = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, runId: 'run-1', workerId: 'root', principal: { kind: 'agent', chatId: 'chat-1' }, profile: { id: 'p', name: 'Pat' }, actionClass: 'submit_form', tpl: 'approval.submit', values: {}, origin: 'https://shop.example',
  ruleIds: ['default.submit'], whyTpl: 'why.default.submit_form', digest: 'abc', choices: ['allow_once', 'deny'], notInRequest: false, ...extra,
})
const asked = (at: number, id: string, extra: Record<string, unknown> = {}): RunEvent => ev(at, { type: 'approval.requested', approval: approval(id, extra) })
const resolved = (at: number, id: string, choice: ApprovalChoice | 'expired' | 'cancelled_by_stop' | 'stale' | 'withdrawn', via = 'panel'): RunEvent => ev(at, { type: 'approval.resolved', id, choice, via })
const step = (at: number, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'Pat' }, actionClass: 'click', verdict: 'allow', decidedBy: 'rule', ruleIds: ['default.read'], summary: 'Clicked', delivery: 'done', origin: 'https://shop.example', ...extra } })
const state = (at: number, s: string, reason?: string): RunEvent => ev(at, { type: 'run.state', state: s, ...(reason ? { reason } : {}) })
const receipt = (at: number, r: Record<string, unknown> = {}): RunEvent => ev(at, { type: 'receipt', receipt: { durationMs: 3000, steps: 1, approvals: 1, blocked: 0, autoCleared: 0, asked: 1, profilesUsed: [], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, ...r } })

const input = (events: RunEvent[], more: Partial<CollectInput> = {}): CollectInput => ({
  events, ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [], ...more,
})
const rowsOf = (events: RunEvent[], more: Partial<CollectInput> = {}) => collectReport(input(events, more)).rows

describe('TELEM0 collector: the rows of one run', () => {
  it('one question answered "always" after 900 ms gives one ask row (reason code, step kind, answer, open bucket, rule saved) and the task row', () => {
    seq = 0
    const events = [state(0, 'running'), asked(1000, 'a1'), resolved(1900, 'a1', 'always_site'), step(2000, { actionClass: 'submit_form', decidedBy: 'user', verdict: 'allow' }), state(3000, 'done'), receipt(3001)]
    const report = collectReport(input(events))
    expect(report.rows.map((r) => r.k)).toEqual(['ask', 'task'])
    expect(report.rows[0]).toEqual({ k: 'ask', n: 1, codes: ['default_row'], cls: 'submit_form', ans: 'always_site', via: 'panel', open: 'lt1s', after: 'none', rule: true, streak: 1, site: { c: 'other', r: 'unlisted' }, pri: 'agent', nir: false, why5: 'acira_default', dom: 'other', ctl: 'form_submit', tk: 'click', pos: 'last', rep: false, prev: 'none', next: 'ended', okAfter: true })
    expect(report.rows[1]).toMatchObject({ k: 'task', end: 'done', steps: 1, asks: 1, blocks: 0, dur: 'lt10s', swo: 0 })
    expect(validateReport(JSON.parse(JSON.stringify(report))).ok).toBe(true)
  })

  it('the card-open time is bucketed (under 1 s, 1-3, 3-10, 10-60, over 60 s) and a question nobody answered is "closed" with the reason', () => {
    seq = 0
    const events = [
      asked(0, 'a'), resolved(500, 'a', 'allow_once'), asked(1000, 'b'), resolved(3000, 'b', 'deny'), asked(4000, 'c'), resolved(9000, 'c', 'allow_task'),
      asked(10_000, 'd'), resolved(40_000, 'd', 'allow_once'), asked(50_000, 'e'), resolved(180_000, 'e', 'allow_once'), asked(190_000, 'f'), resolved(191_000, 'f', 'expired', 'timeout'),
      asked(192_000, 'g'), resolved(192_100, 'g', 'cancelled_by_stop', 'stop'), state(193_000, 'stopped'),
    ]
    const asks = rowsOf(events).filter((r) => r.k === 'ask') as Array<{ ans: string; open: string; via: string }>
    expect(asks.map((r) => `${r.ans}/${r.open}`)).toEqual(['allow_once/lt1s', 'deny/s1_3', 'allow_task/s3_10', 'allow_once/s10_60', 'allow_once/gt60s', 'expired/s1_3', 'stopped/lt1s'])
  })

  it('a takeover or a Stop within the next two steps after an answer is recorded on the ask row', () => {
    seq = 0
    const take = [asked(0, 'a'), resolved(100, 'a', 'allow_once'), step(200), ev(300, { type: 'takeover', tabId: 't', profile: { id: 'p', name: 'x' }, state: 'user_control', reason: 'user_input_detected' }), step(400), step(500)]
    expect((rowsOf(take)[0] as { after: string }).after).toBe('takeover')
    seq = 0
    const stopped = [asked(0, 'a'), resolved(100, 'a', 'allow_once'), step(200), step(300), state(350, 'stopping', 'kill:tray'), state(400, 'stopped')]
    expect((rowsOf(stopped)[0] as { after: string }).after).toBe('stop')
    seq = 0
    const late = [asked(0, 'a'), resolved(100, 'a', 'allow_once'), step(200), step(300), step(400), state(450, 'stopping'), state(500, 'stopped')]
    expect((rowsOf(late)[0] as { after: string }).after).toBe('none')
  })

  it('a block records the reason code, the coarse kind, who blocked, and whether the person retried or took over', () => {
    seq = 0
    const events = [
      step(100, { verdict: 'block', decidedBy: 'rule', actionClass: 'purchase', ruleIds: ['floor.x'] }),
      step(200, { verdict: 'allow', actionClass: 'purchase' }),
      step(300, { verdict: 'block', decidedBy: 'quarantine_engine', actionClass: 'file_upload', ruleIds: ['q.x'], origin: 'https://other.example' }),
      step(320, { actionClass: 'read', origin: 'https://other.example' }),
      ev(350, { type: 'takeover', tabId: 't', profile: { id: 'p', name: 'x' }, state: 'user_control', reason: 'login' }),
      state(900, 'done'),
    ]
    const blocks = rowsOf(events, { codeOf: (id) => (id.startsWith('q') ? 'q_not_asked' : 'plan_miss') }).filter((r) => r.k === 'block')
    expect(blocks).toEqual([
      { k: 'block', n: 1, codes: ['plan_miss'], cls: 'purchase', by: 'rule', retry: true, take: false, site: { c: 'other', r: 'unlisted' }, dom: 'other', next: 'continued', lab: 'none' },
      { k: 'block', n: 3, codes: ['q_not_asked'], cls: 'file_upload', by: 'quarantine', retry: false, take: true, site: { c: 'other', r: 'unlisted' }, dom: 'other', next: 'changed', lab: 'none' },
    ])
  })

  it('Stop, takeover, quarantine and rule rows are typed; the task row carries the end state, the health counters and the away periods', () => {
    seq = 0
    const events = [
      ev(10, { type: 'notice', level: 'warn', tpl: 'guard.away' }), asked(100, 'a'), ev(5000, { type: 'notice', level: 'info', tpl: 'guard.back' }),
      ev(5100, { type: 'quarantine.decided', summary: { caseId: 'c1', workerId: 'root', profile: { id: 'p', name: 'x' }, triggers: ['cross_site_flow', 'request_mismatch'], decision: { outcome: 'ask_user', ruleIds: ['q1'], tpl: 't' }, decidedBy: 'user', latencyMs: 420 } }),
      ev(5200, { type: 'takeover', tabId: 't', profile: { id: 'p', name: 'x' }, state: 'requested', reason: 'captcha' }),
      state(6000, 'stopping', 'network_restart'), state(6100, 'stopped'),
    ]
    const health = { ...emptyHealth(), counters: { ...emptyHealth().counters, floorChanged: 3, failClosedTimeout: 2, permitCovered: 5, badSignature: 1, slowDownRetried: 4 } }
    const rep = collectReport(input(events, { health, revisions: [{ at: T0 + 5150, change: 'created', decision: 'block', scope: 'website', actionClass: 'purchase', source: 'from_approval' }] }))
    const kinds = rep.rows.map((r) => r.k)
    expect(kinds).toEqual(['ask', 'q', 'take', 'stop', 'rule', 'task'])
    expect(rep.rows.find((r) => r.k === 'q')).toMatchObject({ trig: ['cross_site_flow', 'request_mismatch'], out: 'ask_user', by: 'user', ms: 'lt1s' })
    expect(rep.rows.find((r) => r.k === 'take')).toMatchObject({ st: 'requested', why: 'captcha' })
    expect(rep.rows.find((r) => r.k === 'stop')).toMatchObject({ by: 'network', pend: true })
    expect(rep.rows.find((r) => r.k === 'rule')).toMatchObject({ ch: 'created', dir: 'block', scope: 'website', cls: 'purchase', src: 'from_approval' })
    expect(rep.rows.find((r) => r.k === 'task')).toMatchObject({ end: 'stopped', away: 1, awayLen: 's3_10' })
    expect(rep.counters).toMatchObject({ floorChanged: 3, failClosedTimeout: 2, permitCovered: 5, badSignature: 1, slowDownRetried: 4 })
    expect(validateReport(JSON.parse(JSON.stringify(rep))).ok).toBe(true)
  })

  it('streaks of the same answer are counted (a habit makes an answer a weaker label)', () => {
    seq = 0
    const events = [asked(0, 'a'), resolved(50, 'a', 'allow_once'), asked(100, 'b'), resolved(150, 'b', 'allow_once'), asked(200, 'c'), resolved(250, 'c', 'deny'), asked(300, 'd'), resolved(350, 'd', 'allow_once')]
    expect((rowsOf(events).filter((r) => r.k === 'ask') as Array<{ streak: number }>).map((r) => r.streak)).toEqual([1, 2, 1, 1])
  })

  it('a run that ended with an error is "failed"; one the process lost is "abandoned"; the same events always give the same canonical text', () => {
    seq = 0
    expect(rowsOf([state(10, 'error')]).find((r) => r.k === 'task')).toMatchObject({ end: 'failed' })
    expect(rowsOf([state(10, 'running')]).find((r) => r.k === 'task')).toMatchObject({ end: 'abandoned' })
    const a = encodeReport(collectReport(input([asked(0, 'a'), resolved(50, 'a', 'deny'), state(100, 'done')])))
    const b = encodeReport(collectReport(input([asked(0, 'a'), resolved(50, 'a', 'deny'), state(100, 'done')])))
    expect(a).toBe(b)
  })

  // INT4 / FIX14: `QuarantineCaseSummary.source` is 'agent' (a step the agent tried) | 'effect' (held inside an agent action's window, or not attributable) | 'page' (no action window open).
  // The three are counted APART: the agent's refused steps stay `task.blocks`; the sentinel's held requests are `efHeld` / `pgHeld` (exact, whatever the row cap cut), never added to `blocks`;
  // each quarantine row says its origin in `src`, and when the rows are over their cap the agent's own cases stay first.
  describe('FIX14 source: effect, page and agent are counted apart', () => {
    const qd = (at: number, source: string | undefined, over: Record<string, unknown> = {}): RunEvent =>
      ev(at, { type: 'quarantine.decided', summary: { caseId: `c${at}`, workerId: 'root', profile: { id: 'p', name: 'x' }, triggers: ['new_origin_egress'], decision: { outcome: 'block', ruleIds: ['B5'], tpl: 't' }, decidedBy: 'engine', latencyMs: 40, ...(source ? { source } : {}), ...over } })
    const taskOf = (events: RunEvent[]): Record<string, unknown> => collectReport(input(events)).rows.find((r) => r.k === 'task') as unknown as Record<string, unknown>

    it('40 held inside an action window, 183 held on a page nobody acted on, and 2 refused agent steps: three different numbers', () => {
      seq = 0
      const events: RunEvent[] = []
      for (let i = 0; i < 40; i++) events.push(qd(100 + i, 'effect'))
      for (let i = 0; i < 183; i++) events.push(qd(500 + i, 'page'))
      events.push(step(900, { verdict: 'block', decidedBy: 'quarantine_engine', actionClass: 'file_upload', ruleIds: ['q.x'], origin: 'https://other.example' }), step(910, { verdict: 'block', decidedBy: 'rule', actionClass: 'purchase', ruleIds: ['p.x'] }))
      events.push(qd(920, 'agent'), qd(930, 'agent'), state(1000, 'done'))
      const rep = collectReport(input(events))
      const task = rep.rows.find((r) => r.k === 'task') as unknown as Record<string, number>
      expect(task.efHeld).toBe(40)
      expect(task.pgHeld).toBe(183)
      expect(task.blocks).toBe(2) // the agent's refused steps (no receipt: the step rows): never 40, never 183, never 225
      // a heavy page does not push the real cases out of the row cap: the two 'agent' cases stay, then the held-in-a-window ones, then the page's (none fit); in the order they happened
      const qrows = rep.rows.filter((r) => r.k === 'q') as unknown as Array<{ src: string; n: number }>
      expect(qrows).toHaveLength(ROW_CAPS.q)
      expect(qrows.filter((r) => r.src === 'agent')).toHaveLength(2)
      expect(qrows.filter((r) => r.src === 'effect')).toHaveLength(ROW_CAPS.q - 2)
      expect(qrows.filter((r) => r.src === 'page')).toHaveLength(0)
      expect(qrows.map((r) => r.n)).toEqual([...qrows.map((r) => r.n)].sort((a, b) => a - b))
      expect(rep.counters.rowsDropped).toBe(40 + 183 + 2 - ROW_CAPS.q)
      expect(rep.rows.filter((r) => r.k === 'block')).toHaveLength(2)
      expect(validateReport(JSON.parse(JSON.stringify(rep))).ok).toBe(true)
    })

    it("a record without a source is the 'agent' side (the receipt's steps are its number), never the effect or page count", () => {
      seq = 0
      const events = [qd(10, undefined), qd(20, undefined), state(100, 'done'), receipt(101, { blocked: 1 })]
      const task = taskOf(events)
      expect(task).toMatchObject({ efHeld: 0, pgHeld: 0, blocks: 1 })
      expect((collectReport(input(events)).rows.filter((r) => r.k === 'q') as unknown as Array<{ src: string }>).map((r) => r.src)).toEqual(['unknown', 'unknown'])
    })

    it("the person's own 'no' and a Stop are not counted as held by the engine, and a non-block sentinel case is not counted as a hold; each is still a row with its origin", () => {
      seq = 0
      const events = [qd(10, 'effect', { decidedBy: 'user' }), qd(20, 'page', { decidedBy: 'stop' }), qd(30, 'effect', { decision: { outcome: 'ask_user', ruleIds: ['C1'], tpl: 't' } }), qd(40, 'page', { decision: { outcome: 'allow', ruleIds: [], tpl: 't' } }), state(100, 'done')]
      expect(taskOf(events)).toMatchObject({ efHeld: 0, pgHeld: 0 })
      expect((collectReport(input(events)).rows.filter((r) => r.k === 'q') as unknown as Array<{ src: string }>).map((r) => r.src)).toEqual(['effect', 'page', 'effect', 'page'])
    })

    it('a word that is not one of the three is "unknown": the closed vocabulary holds, the report still validates', () => {
      seq = 0
      const rep = collectReport(input([qd(10, 'something else'), state(100, 'done')]))
      expect((rep.rows.find((r) => r.k === 'q') as unknown as { src: string }).src).toBe('unknown')
      expect(validateReport(JSON.parse(JSON.stringify(rep))).ok).toBe(true)
    })

    it('a flood of 1500 held requests: the counts are exact, the rows are capped, the report still validates', () => {
      seq = 0
      const events: RunEvent[] = []
      for (let i = 0; i < 1500; i++) events.push(qd(i, i % 2 ? 'effect' : 'page'))
      const rep = collectReport(input(events))
      expect(validateReport(JSON.parse(JSON.stringify(rep))).ok).toBe(true)
      const task = rep.rows.find((r) => r.k === 'task') as unknown as Record<string, number>
      expect(task.efHeld).toBe(750)
      expect(task.pgHeld).toBe(750)
      expect(rep.rows.filter((r) => r.k === 'q')).toHaveLength(ROW_CAPS.q)
    })
  })
})
