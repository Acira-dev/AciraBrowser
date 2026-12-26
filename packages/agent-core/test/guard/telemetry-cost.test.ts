// SPDX-License-Identifier: AGPL-3.0-only
// TELEM3 (A): the cost of a task as numbers on the task row (T1): model requests, tokens (rounded to 100), the biggest share of the context window, compactions, helpers, tabs, sites, tool calls by kind, searches,
// four time buckets, the kind of model. Failing-first. Content-free: counts and closed words only (no site name, no model name).
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth, type CollectInput } from '../../src/guard/telemetry/collect'
import { validateReport } from '../../src/guard/telemetry/schema'
import { ACTION_KINDS, ctxBucketOf, providerClassOf, timeBucketOf, zeroFacts } from '../../src/guard/telemetry/vocab'

let seq = 0
const T0 = 1_700_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const step = (at: number, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'Pat' }, actionClass: 'click', verdict: 'allow', decidedBy: 'rule', ruleIds: ['default.read'], summary: 'Clicked', delivery: 'done', origin: 'https://shop.example', ...extra } })
const budget = (at: number, e: Record<string, unknown>): RunEvent => ev(at, { type: 'budget', steps: 1, maxSteps: 50, tokensIn: 0, tokensOut: 0, elapsedMs: at, ...e })
const state = (at: number, s: string): RunEvent => ev(at, { type: 'run.state', state: s })
const input = (events: RunEvent[], more: Partial<CollectInput> = {}): CollectInput => ({
  events, ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [], ...more,
})
const taskOf = (events: RunEvent[], more: Partial<CollectInput> = {}) => {
  const r = collectReport(input(events, more))
  expect(validateReport(r).ok, JSON.stringify(validateReport(r))).toBe(true)
  return r.rows.find((x) => x.k === 'task') as unknown as Record<string, unknown>
}

describe('TELEM3 A: the cost of a task', () => {
  it('model requests, tokens rounded to 100, cached, compactions, helpers, tabs, distinct sites (a count), tool calls by kind, searches and refused searches', () => {
    seq = 0
    const health = emptyHealth()
    health.facts = { ...zeroFacts(), modelSteps: 3, peakPct: 62, compactions: 2, stepMs: 9000, checkMs: 700 }
    const events = [
      state(0, 'running'),
      step(100, { kind: 'navigate', tool: 'navigate', origin: 'https://a.example', durationMs: 200 }),
      budget(200, { steps: 1, tokensIn: 1234, tokensOut: 321, cachedInputTokens: 449, model: 'acira/some-model' }),
      step(300, { kind: 'tab_open', tool: 'tab_open', origin: 'https://b.example', durationMs: 1000 }),
      step(400, { kind: 'click', workerId: 'w2', origin: 'https://b.example', durationMs: 500 }),
      step(500, { kind: 'read', tool: 'search', origin: 'https://search.example', durationMs: 300, searchNums: { tok: 3, own: 3, seen: 0, other: 0, carried: 'own_words' } }),
      step(600, { kind: 'read', tool: 'search', origin: 'https://search.example', verdict: 'block', decidedBy: 'rule', durationMs: 100, searchNums: { tok: 9, own: 1, seen: 0, other: 8, carried: 'composed' } }),
      budget(700, { steps: 3, tokensIn: 5678, tokensOut: 980, cachedInputTokens: 1200, model: 'acira/some-model' }),
      state(900, 'done'),
    ]
    const t = taskOf(events, { health })
    expect(t).toMatchObject({ mc: 3, tin: 5700, tout: 1000, tca: 1200, ctx: 'p50_75', cmp: 2, hlp: 1, tabs: 1, sites: 3, srch: 2, srchRef: 1, pk: 'hosted_plan', qn: 0 })
    const tools = t.tools as Record<string, number>
    expect(Object.keys(tools).sort()).toEqual([...ACTION_KINDS].sort())
    expect(tools).toMatchObject({ navigate: 1, tab_open: 1, click: 1, read: 2, drag: 0 })
  })

  it('four time buckets: the person (questions + takeover), Acira\'s checks (measured), pages (tool time less checks and the person), the model (loop time outside the tools)', () => {
    seq = 0
    const health = emptyHealth()
    health.facts = { ...zeroFacts(), modelSteps: 2, stepMs: 130_000, checkMs: 4000 }
    const events = [
      state(0, 'running'),
      step(1000, { durationMs: 12_000 }), // 12 s inside a tool: 4 s of it Acira's checks, the rest pages (the person's wait is below)
      ev(2000, { type: 'approval.requested', approval: { id: 'a1', runId: 'run-1', workerId: 'root', principal: { kind: 'agent' }, profile: { id: 'p', name: 'Pat' }, actionClass: 'submit_form', tpl: 't', values: {}, origin: 'https://x.example', ruleIds: ['default.submit'], whyTpl: 'w', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } }),
      ev(72_000, { type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' }), // 70 s on the person
      step(73_000, { durationMs: 70_500 }),
      state(80_000, 'done'),
    ]
    const t = taskOf(events, { health })
    expect(t.wPer).toBe('m1_5') // 70 s
    expect(t.wChk).toBe('s1_10') // 4 s
    expect(t.wMod).toBe('s10_60') // 130 s loop - 82.5 s in tools = 47.5 s
    expect(t.wPag).toBe('s1_10') // 82.5 s in tools - 4 s - 70 s = 8.5 s
  })

  it('the run measured nothing (an external agent, an older run): zeros, the window unknown, the provider unknown; never a made-up number', () => {
    seq = 0
    const t = taskOf([state(0, 'running'), state(1000, 'done')])
    expect(t).toMatchObject({ mc: 0, tin: 0, tout: 0, tca: 0, ctx: 'unknown', cmp: 0, hlp: 0, tabs: 0, sites: 0, srch: 0, srchRef: 0, wMod: 'lt1s', wChk: 'lt1s', wPag: 'lt1s', wPer: 'lt1s', pk: 'unknown', qn: 0 })
  })

  it('the closed scales and the kind of model (no model name, no free text)', () => {
    expect([ctxBucketOf(-1), ctxBucketOf(0), ctxBucketOf(24.9), ctxBucketOf(25), ctxBucketOf(74), ctxBucketOf(75), ctxBucketOf(90), ctxBucketOf(250)]).toEqual(['unknown', 'lt25', 'lt25', 'p25_50', 'p50_75', 'p75_90', 'gt90', 'gt90'])
    expect([timeBucketOf(0), timeBucketOf(999), timeBucketOf(1000), timeBucketOf(10_000), timeBucketOf(60_000), timeBucketOf(300_000), timeBucketOf(1_200_000)]).toEqual(['lt1s', 'lt1s', 's1_10', 's10_60', 'm1_5', 'm5_20', 'gt20m'])
    expect([providerClassOf('acira/x'), providerClassOf('anthropic/claude'), providerClassOf('openrouter/m'), providerClassOf('ollama/qwen'), providerClassOf('lmstudio/m'), providerClassOf('acp/codex'), providerClassOf('weird/thing'), providerClassOf(undefined)])
      .toEqual(['hosted_plan', 'api_key', 'api_key', 'local_model', 'local_model', 'external_agent', 'unknown', 'unknown'])
  })

  it('no site name, model name or word of the run is in the report', () => {
    seq = 0
    const events = [state(0, 'running'), step(100, { origin: 'https://secret-shop.example', summary: 'Bought a ring' }), budget(200, { model: 'anthropic/claude-secret-model-9', tokensIn: 100 }), state(300, 'done')]
    const text = JSON.stringify(collectReport(input(events)))
    for (const w of ['secret-shop', 'secret-model', 'claude', 'ring', 'anthropic']) expect(text).not.toContain(w)
  })
})

describe('TELEM3 A: the sources of the measured numbers', () => {
  it('the loop, the compaction and the connection each hand their own number to the task (and the task forgets them at its end)', async () => {
    const { noteCompaction, noteModelStep, noteTaskEnd, resetObserver, takeRunHealth } = await import('../../src/guard/telemetry/observer')
    resetObserver()
    noteModelStep({ inputTokens: 40_000, window: 100_000, wallMs: 3000 }, 'r1')
    noteModelStep({ inputTokens: 91_000, window: 100_000, wallMs: 5000 }, 'r1')
    noteModelStep({ inputTokens: 10, wallMs: 100 }, 'r1') // no window known for this one: it cannot lower or raise the peak
    noteCompaction('r1')
    noteTaskEnd('r1', { stats: () => ({ wait_ms: 700, sign_in: 1 }) })
    const h = takeRunHealth('r1')
    expect(h.facts).toMatchObject({ modelSteps: 3, peakPct: 91, compactions: 1, stepMs: 8100, checkMs: 700, signIn: 1 })
    expect(takeRunHealth('r1').facts).toMatchObject({ modelSteps: 0, peakPct: -1 })
    noteModelStep({ inputTokens: 5 }, undefined) // outside a task: nothing is kept
    expect(takeRunHealth('r2').facts).toMatchObject({ modelSteps: 0 })
  })
})
