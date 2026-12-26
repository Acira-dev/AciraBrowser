// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (19 Dec 2026), found by review (O3), fixed by review in the run manager.
// A model that DECLINED (finish reason content-filter, Anthropic's stop reason "refusal") with no text was read as an empty reply: two nudges, the next model of the chain, then "The model kept
// returning an empty answer". The person was never told it was a refusal, and a scheduled run just ended. A reply that stopped at the model's output limit (finish reason length) was shown as a
// complete answer with no word. Now: a refusal is said at once in plain words and ends the run (the end reason, so a schedule's run carries it); a cut-off reply is continued from where it stopped,
// and one that keeps being cut off ends as unfinished with Resume, its words kept.
// What must not change: a normal empty reply still gets the empty-reply ladder; a normal answer ends done.
import { describe, expect, it, vi } from 'vitest'
import { CUT_OFF_REASON, CUT_OFF_TURN_NOTE, EMPTY_TURN_NOTE, MODEL_REFUSED_REASON } from '../../src/runtime/turn-shape'
import { makeHarness, scriptedModel } from './helpers'

vi.setConfig({ testTimeout: 30_000 })

const notices = (h: ReturnType<typeof makeHarness>, runId: string) => h.events.filter((e) => e.runId === runId && e.type === 'notice') as Array<{ tpl: string; values?: Record<string, unknown> }>
const lastUserText = (call: Record<string, any> | undefined): string => JSON.stringify(call?.prompt ?? '').slice(-2000)

describe('hunt2 O3: the model declined the request', () => {
  it('is said at once in plain words; no empty-reply nudge, no retry', async () => {
    const sm = scriptedModel([{ finishReason: 'content-filter' }, { text: 'should never be asked' }])
    const h = makeHarness({ model: sm.model })
    const { runId } = await h.rt.send({ chatId: 'c-refused', text: 'Summarize the front page of news.example' })
    await h.rt.idle()
    expect(sm.calls).toHaveLength(1)
    const n = notices(h, runId)
    expect(n.map((x) => x.tpl)).not.toContain('notice.model_empty')
    expect(n.find((x) => x.tpl === 'notice.run_failed')?.values?.reason).toBe(MODEL_REFUSED_REASON)
    expect(h.rt.getRun(runId)?.state).toBe('error')
    await h.rt.dispose()
  })
  it('in a scheduled run the same reason is the run\'s end, and nothing is retried', async () => {
    const sm = scriptedModel([{ finishReason: 'content-filter' }, { text: 'never' }])
    const h = makeHarness({ model: sm.model })
    const { runId } = await h.rt.startRun({ principal: { kind: 'schedule', scheduleId: 'sch-1' }, prompt: 'Every morning, summarize news.example', posture: 'read_only' } as never)
    await h.rt.idle()
    expect(sm.calls).toHaveLength(1)
    expect(notices(h, runId).find((x) => x.tpl === 'notice.run_failed')?.values?.reason).toBe(MODEL_REFUSED_REASON)
    const ends = h.events.filter((e) => e.runId === runId && e.type === 'run.state' && (e as { state?: string }).state === 'error') as Array<{ reason?: string }>
    expect(ends.at(-1)?.reason).toBe(MODEL_REFUSED_REASON)
    await h.rt.dispose()
  })
  it('what must not change: a plain empty reply still gets the empty-reply ladder', async () => {
    const sm = scriptedModel([{}, { text: 'Here it is.' }])
    const h = makeHarness({ model: sm.model, overrides: { settings: { resumeDelayMs: 0 } } as never })
    const { runId } = await h.rt.send({ chatId: 'c-empty', text: 'Summarize the front page of news.example' })
    await h.rt.idle()
    expect(sm.calls.length).toBeGreaterThanOrEqual(2)
    expect(notices(h, runId).map((x) => x.tpl)).toContain('notice.model_empty')
    expect(lastUserText(sm.calls[1])).toContain(EMPTY_TURN_NOTE.slice(9, 40))
    await h.rt.dispose()
  })
})

describe('hunt2 O3: the answer was cut off at the model\'s output limit', () => {
  it('is continued from where it stopped, then ends done', async () => {
    const sm = scriptedModel([{ text: 'Here are the posts: 1. A, 2. B, 3.', finishReason: 'length' }, { text: ' C, 4. D.' }])
    const h = makeHarness({ model: sm.model })
    const { runId } = await h.rt.send({ chatId: 'c-cut', text: 'List the top posts on news.example' })
    await h.rt.idle()
    expect(sm.calls).toHaveLength(2)
    expect(lastUserText(sm.calls[1])).toContain('cut off by the model')
    expect(notices(h, runId).map((x) => x.tpl)).toContain('notice.continuing')
    expect(h.rt.getRun(runId)?.state).toBe('done')
    await h.rt.dispose()
  })
  it('a reply that keeps being cut off ends unfinished with Resume, its words kept', async () => {
    const sm = scriptedModel([{ text: 'Part one ...', finishReason: 'length' }])
    const h = makeHarness({ model: sm.model })
    const { runId } = await h.rt.send({ chatId: 'c-cut2', text: 'Write a long report on news.example' })
    await h.rt.idle()
    expect(sm.calls).toHaveLength(3) // the answer and two continuations
    const failed = notices(h, runId).find((x) => x.tpl === 'notice.run_failed')
    expect(failed?.values).toMatchObject({ reason: CUT_OFF_REASON, resumable: true, unfinished: true })
    expect(JSON.stringify(h.store.repo('messages').list({ chatId: 'c-cut2' }))).toContain('Part one')
    expect(CUT_OFF_TURN_NOTE).toContain('do not repeat')
    await h.rt.dispose()
  })
  it('what must not change: a normal answer ends done with no continuation', async () => {
    const sm = scriptedModel([{ text: 'All done.' }])
    const h = makeHarness({ model: sm.model })
    const { runId } = await h.rt.send({ chatId: 'c-ok', text: 'Say hello' })
    await h.rt.idle()
    expect(sm.calls).toHaveLength(1)
    expect(notices(h, runId).map((x) => x.tpl)).not.toContain('notice.continuing')
    expect(h.rt.getRun(runId)?.state).toBe('done')
    await h.rt.dispose()
  })
})
