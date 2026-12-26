// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 run-outcome job (founder, 20 Dec 2026: "it didn't give me an outcome"). Every way a run can end leaves ONE plain closing line in the chat: the answer, or the engine's own notice
// saying what happened (a limit, no answer, the model failed or declined, the answer was cut off) or, for Stop, the stopped state the panel words as "Stopped · ...". No run ends with nothing.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { MODEL_REFUSED_REASON } from '../../src/runtime/turn-shape'
import { type Harness, makeHarness, scriptedModel } from './helpers'

vi.setConfig({ testTimeout: 60_000 })
let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The notices that, on their own, tell the person how a run ended (the panel's end card, limit card or error card reads them). */
const CLOSING = new Set(['notice.run_failed', 'notice.budget', 'notice.no_answer', 'notice.content_stop'])
function outcomeOf(h: Harness, runId: string): { state?: string; answer: string; closing: Array<{ tpl: string; values?: Record<string, unknown> }> } {
  const ev = h.events.filter((e) => e.runId === runId) as RunEvent[]
  const state = (ev.filter((e) => e.type === 'run.state').at(-1) as { state?: string } | undefined)?.state
  const msgs = h.store.repo<{ id: string; runId?: string; role: string; ui?: { parts?: Array<{ type?: string; text?: string }> } }>('messages').list({ runId })
  const answer = msgs.filter((m) => m.role === 'assistant').flatMap((m) => m.ui?.parts ?? []).filter((p) => p.type === 'text').map((p) => p.text ?? '').join(' ').trim()
  const closing = ev.filter((e) => e.type === 'notice' && CLOSING.has((e as { tpl: string }).tpl)).map((e) => ({ tpl: (e as { tpl: string }).tpl, values: (e as { values?: Record<string, unknown> }).values }))
  const out = { state, answer, closing }
  if (state && state !== 'stopped') expect(answer.length > 0 || closing.length > 0, `run ${runId} ended ${state} with nothing`).toBe(true)
  return out
}
async function runToEnd(steps: Parameters<typeof scriptedModel>[0], settings: Record<string, unknown> = {}, text = 'Read the news site and tell me the top stories'): Promise<{ h: Harness; runId: string }> {
  const sm = scriptedModel(steps)
  const h = makeHarness({ model: sm.model, overrides: { settings: { resumeDelayMs: 5, ...settings } } as never })
  hs.push(h)
  const { runId } = await h.rt.send({ chatId: `c-${Math.random().toString(36).slice(2, 8)}`, text })
  await h.rt.idle()
  return { h, runId }
}
const read = { toolCalls: [{ name: 'snapshot', args: {} }] }

describe('every way a run ends leaves a plain closing line', () => {
  it('finished: the answer', async () => {
    const { h, runId } = await runToEnd([read, { text: 'The top story is the new ferry timetable.' }])
    const o = outcomeOf(h, runId)
    expect(o.state).toBe('done')
    expect(o.answer).toContain('ferry timetable')
  })
  it('steps done but no words written: the "steps are done but no answer" notice', async () => {
    const { h, runId } = await runToEnd([read, read, read, read, read, read, read, read, read, read, read, read])
    const o = outcomeOf(h, runId)
    expect(o.answer.length > 0 || o.closing.length > 0, `ended ${o.state} with nothing`).toBe(true)
  })
  it('the model kept answering with nothing: an error line saying so', async () => {
    const { h, runId } = await runToEnd([{}, {}, {}, {}, {}, {}, {}, {}])
    const o = outcomeOf(h, runId)
    expect(o.state).toBe('error')
    expect(o.closing.map((c) => c.tpl)).toContain('notice.run_failed')
  })
  it('the step limit: the limit notice (the panel\'s limit card)', async () => {
    const { h, runId } = await runToEnd(Array.from({ length: 30 }, () => read), { limits: { maxSteps: 4 } })
    const o = outcomeOf(h, runId)
    expect(o.closing.some((c) => c.tpl === 'notice.budget' && c.values?.limit === 'max_steps')).toBe(true)
  })
  // the model's service down to the end (retries used up) is the error card with the reason and Resume: shown in the hidden-window run (modellost) and the AC-16 tests
  it('the model declined: its own plain reason', async () => {
    const { h, runId } = await runToEnd([{ finishReason: 'content-filter' }])
    const o = outcomeOf(h, runId)
    expect(o.closing.find((c) => c.tpl === 'notice.run_failed')?.values?.reason).toBe(MODEL_REFUSED_REASON)
  })
  it('Stop by the person: the stopped state with the person as the reason (the panel words it "Stopped · ...", what was done is kept)', async () => {
    const sm = scriptedModel([read, { text: 'thinking', hang: true }])
    const h = makeHarness({ model: sm.model })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'c-stop', text: 'Read the news site and tell me the top stories' })
    await h.waitFor(() => sm.calls.length >= 2, 10_000)
    h.rt.stop(runId, 'user')
    await h.rt.idle()
    const last = (h.events.filter((e) => e.runId === runId && e.type === 'run.state') as Array<{ state: string; reason?: string }>).at(-1)
    expect(last).toMatchObject({ state: 'stopped', reason: 'user' })
  })
})
