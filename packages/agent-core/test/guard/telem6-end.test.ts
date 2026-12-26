// SPDX-License-Identifier: AGPL-3.0-only
// TELEM6: WHY a run ended (one closed word, set where the run ends) and whether the person got a final answer, from REAL runs of the runtime (the scripted model, the real run manager and its limits), read from the
// facts the report is made from; plus the pure mapping of every end, and the collector's real seconds.
import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../src/providers/mock-model'
import { resetObserver, takeRunHealth } from '../../src/guard/telemetry/observer'
import { collectReport } from '../../src/guard/telemetry/collect'
import { validateReport } from '../../src/guard/telemetry/schema'
import { END_WHYS } from '../../src/guard/telemetry/vocab'
import { answeredOf, endWhyOf } from '../../src/runtime/end-why'
import { type Harness, makeHarness } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = []; resetObserver() })
const mk = (script: unknown[], over: Record<string, unknown> = {}) => {
  const h = makeHarness({ model: createScriptedModel(script as never).model as never, overrides: { settings: { resumeDelayMs: 5, ...over } } as never })
  hs.push(h)
  return h
}
const note = (text: string) => ({ toolCalls: [{ name: 'note', args: { text } }] })
const factsOf = (runId: string) => takeRunHealth(runId).facts!

describe('TELEM6: the end of a real run says why', () => {
  it('a run that ends on its own with an answer: finished, answered', async () => {
    const h = mk([{ text: 'Here is your answer.' }])
    const { runId } = await h.rt.send({ chatId: 'c1', text: 'say hi' })
    await h.rt.idle()
    expect(factsOf(runId)).toMatchObject({ endWhy: 'finished', answered: true })
  })
  it('our step limit ends it: limit_steps (the wrap-up answer is there, and it is still our limit)', async () => {
    const h = mk([...Array.from({ length: 12 }, (_, i) => note(`n${i}`)), { text: 'Here is what I have.' }], { limits: { maxSteps: 6 } })
    const { runId } = await h.rt.send({ chatId: 'c2', text: 'do many things' })
    await h.rt.idle()
    expect(factsOf(runId)).toMatchObject({ endWhy: 'limit_steps' })
  })
  it('our tool-call limit ends it: limit_tools', async () => {
    const h = mk([...Array.from({ length: 12 }, (_, i) => note(`n${i}`)), { text: 'Here is what I have.' }], { limits: { maxToolCalls: 5 } })
    const { runId } = await h.rt.send({ chatId: 'c3', text: 'do many things' })
    await h.rt.idle()
    expect(factsOf(runId).endWhy).toBe('limit_tools')
  })
  it('the person presses Stop: person_stop; an organisation stop: organisation', async () => {
    const a = mk([{ text: 'working', hang: true }])
    const { runId: r1 } = await a.rt.send({ chatId: 'c4', text: 'go' })
    await new Promise((r) => setTimeout(r, 40))
    await a.rt.stop(r1, 'user')
    await a.rt.idle()
    expect(factsOf(r1)).toMatchObject({ endWhy: 'person_stop', answered: false })
    const b = mk([{ text: 'working', hang: true }])
    const { runId: r2 } = await b.rt.send({ chatId: 'c5', text: 'go' })
    await new Promise((r) => setTimeout(r, 40))
    await b.rt.stop(r2, 'kill:managed')
    await b.rt.idle()
    expect(factsOf(r2).endWhy).toBe('organisation')
  })
  it('the model\'s key is rejected: model_sign_in; the provider breaks (not a retryable kind): model_error', async () => {
    const a = mk([{ error: 'invalid x-api-key', statusCode: 401 }])
    const { runId: r1 } = await a.rt.send({ chatId: 'c6', text: 'go' })
    await a.rt.idle()
    expect(factsOf(r1)).toMatchObject({ endWhy: 'model_sign_in', answered: false })
    const b = mk([{ error: 'bad request', statusCode: 400 }])
    const { runId: r2 } = await b.rt.send({ chatId: 'c7', text: 'go' })
    await b.rt.idle()
    expect(factsOf(r2).endWhy).toBe('model_error')
  })
})

describe('TELEM6: the pure mapping (every end has exactly one closed word)', () => {
  const W = (i: Parameters<typeof endWhyOf>[0]) => endWhyOf(i)
  it('maps stops, limits, failures and tags; every word is on the closed list', () => {
    const words = [
      W({ state: 'done' }), W({ state: 'done', budgetStop: 'max_tokens' }), W({ state: 'done', budgetStop: 'guard_ceiling' }),
      W({ state: 'stopped' }), W({ state: 'stopped', stopReason: 'user' }), W({ state: 'stopped', stopReason: 'phone' }), W({ state: 'stopped', stopReason: 'kill:managed' }), W({ state: 'stopped', stopReason: 'kill:phone' }), W({ state: 'stopped', stopReason: 'kill:other' }),
      W({ state: 'stopped', stopReason: 'network_restart' }), W({ state: 'stopped', stopReason: 'guard_ceiling' }), W({ state: 'stopped', stopReason: 'guard_credits_out' }), W({ state: 'stopped', stopReason: 'guard_signed_out' }), W({ state: 'stopped', stopReason: 'guard_expired' }),
      W({ state: 'error', failureCode: 'auth_failed' }), W({ state: 'error', failureCode: 'rate_limited' }), W({ state: 'error' }), W({ state: 'error', tag: 'server_away' }), W({ state: 'error', tag: 'unfinished' }), W({ state: 'error', budgetStop: 'max_steps' }), W({ state: 'interrupted' }),
    ]
    expect(words).toEqual(['finished', 'limit_tokens', 'limit_server', 'person_stop', 'person_stop', 'person_stop', 'organisation', 'person_stop', 'system_stop', 'app_closed', 'limit_server', 'plan_limit', 'account_sign_in', 'system_stop',
      'model_sign_in', 'model_error', 'internal', 'server_away', 'unfinished', 'limit_steps', 'app_closed']) // TELEM9: an error with no word of its own is 'internal' (was 'other')
    for (const w of words) expect((END_WHYS as readonly string[]).includes(w)).toBe(true)
  })
  it('an answer is a non-empty text of the last assistant message after the last user message', () => {
    const u = { role: 'user', parts: [{ type: 'text', text: 'q' }] }
    const a = (text: string) => ({ role: 'assistant', parts: [{ type: 'text', text }] })
    expect(answeredOf([u, a('Here.')])).toBe(true)
    expect(answeredOf([u, a('   ')])).toBe(false)
    expect(answeredOf([u, { role: 'assistant', parts: [{ type: 'tool-note' }] }])).toBe(false)
    expect(answeredOf([a('old answer'), u])).toBe(false) // the person asked again: the old answer does not count
    expect(answeredOf([])).toBe(false)
  })
})

describe('TELEM6: the collector writes real seconds and the end word into the report', () => {
  const at = 1_700_000_000_000
  const ev = (seq: number, ms: number, x: Record<string, unknown>) => ({ runId: 'r', chatId: 'c', seq, at: at + ms, ...x }) as never
  it('81 s and 171 s are not the same: whole seconds for the total, model, checks, websites, waiting and the first step; the end word; finished without an answer', () => {
    const health = { counters: undefined as never, facts: { labelPaths: [], modelSteps: 3, peakPct: -1, compactions: 0, stepMs: 60_000, checkMs: 4_000, signIn: 0, again: false, endWhy: 'finished' as const, answered: false } }
    health.counters = Object.fromEntries(['floorChanged', 'failClosedError', 'failClosedTimeout', 'failClosedInvalid', 'permitCovered', 'tablesRefused', 'refusedRecords', 'badSignature', 'slowDownRetried', 'slowDownGaveUp', 'queueFull', 'deadlineInQueue', 'deadlineOnWire', 'heldCap', 'ceilingHit', 'decisions', 'frames', 'rowsDropped'].map((k) => [k, 0])) as never
    const events = [ev(1, 0, { type: 'run.state', state: 'running' }), ev(2, 7_400, { type: 'step', step: { workerId: 'w', tool: 'click', kind: 'click', durationMs: 20_000, delivery: 'done', verdict: 'allow', profile: { id: 'p', name: 'p' } } }), ev(3, 171_000, { type: 'run.state', state: 'done' })]
    const report = collectReport({ events, ref: '0123456789abcdef0123456789abcdef', health, codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }) })
    expect(validateReport(report).ok).toBe(true)
    const t = report.rows.at(-1) as unknown as Record<string, unknown>
    expect(t).toMatchObject({ tTot: 171, tFirst: 7, tChk: 4, why: 'finished_no_answer', answered: false })
    expect(t.tMod).toBe(40) // 60 s in the loop minus 20 s inside tool calls
    expect(t.tWeb).toBe(16) // 20 s in tool calls minus 4 s of checks
    expect(t.tPer).toBe(0)
    const short = collectReport({ events: [ev(1, 0, { type: 'run.state', state: 'running' }), ev(2, 81_000, { type: 'run.state', state: 'done' })], ref: '0123456789abcdef0123456789abcdef', health: { ...health, facts: { ...health.facts, answered: true } }, codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }) })
    expect((short.rows.at(-1) as unknown as Record<string, unknown>)).toMatchObject({ tTot: 81, why: 'finished', answered: true, tFirst: 0 })
  })
  it('a run the runtime did not label still gets a derived word (an external agent, an old path): never missing', () => {
    const r = collectReport({ events: [ev(1, 0, { type: 'run.state', state: 'running' }), ev(2, 5_000, { type: 'run.state', state: 'stopped', reason: 'user' })], ref: '0123456789abcdef0123456789abcdef', health: { counters: undefined as never }, codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }) } as never)
    expect(validateReport(r).ok).toBe(true)
    expect(r.rows.at(-1)).toMatchObject({ why: 'person_stop' })
  })
})
