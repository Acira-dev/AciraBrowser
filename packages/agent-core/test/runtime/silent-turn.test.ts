// SPDX-License-Identifier: AGPL-3.0-only
// Dogfood (E, round 4): runs ended "Done in 0:02, 0 steps" with no text and no error. A task never ends silently: an empty reply is retried
// once with a trusted note, and a second empty reply ends the run with a plain-language error the person can act on.
import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../src/providers/mock-model'
import { EMPTY_TURN_NOTE, EMPTY_TURN_REASON, NO_ANSWER_NOTE, turnShape } from '../../src/runtime/turn-shape'
import { type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})
const mk = (model: unknown) => {
  const h = makeHarness({ model: model as never, overrides: { settings: { resumeDelayMs: 5 } } as never }) // EXEC5b: the empty-reply wait (5 s, jittered) is shortened for tests
  hs.push(h)
  return h
}
const notices = (h: Harness, runId: string) => h.events.filter((e: any) => e.type === 'notice' && e.runId === runId) as any[]
const text = (h: Harness) => h.chunks.map((c: any) => c.chunk).filter((c: any) => c.type === 'text-delta').map((c: any) => c.delta).join('')

describe('turnShape', () => {
  it('reads what a finished turn left for the person', () => {
    const part = (type: string, extra: object = {}) => ({ type, ...extra }) as never
    expect(turnShape({ parts: [] })).toBe('empty')
    expect(turnShape(undefined)).toBe('empty')
    expect(turnShape({ parts: [part('step-start'), part('reasoning', { text: 'hmm' }), part('text', { text: '  ' })] })).toBe('empty')
    expect(turnShape({ parts: [part('text', { text: 'The price is 5.' })] })).toBe('answered')
    expect(turnShape({ parts: [part('text', { text: 'Let me look.' }), part('tool-snapshot', { state: 'output-available' })] })).toBe('tools_only')
    expect(turnShape({ parts: [part('tool-snapshot'), part('step-start'), part('text', { text: 'It says 5.' })] })).toBe('answered')
    expect(turnShape({ parts: [part('dynamic-tool')] })).toBe('tools_only')
    expect(turnShape({ parts: [part('text', { text: '<think></think>' })] })).toBe('empty')
  })
})

describe('run manager: a silent turn is retried once, then said out loud', () => {
  it('an empty reply: the model is told once and answers; the run is done and the empty message was never saved or shown', async () => {
    const scripted = createScriptedModel({ steps: [{ text: '' }, { text: 'The capital is Lisbon.' }] })
    const h = mk(scripted.model)
    const { runId } = await h.rt.send({ chatId: 'chat-empty-1', text: 'Capital of Portugal?' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    expect(scripted.callCount).toBe(2)
    expect(JSON.stringify(scripted.calls[1].prompt)).toContain(EMPTY_TURN_NOTE.slice(0, 40))
    expect(notices(h, runId).map((n) => n.tpl)).toContain('notice.model_empty')
    expect(notices(h, runId).map((n) => n.tpl)).not.toContain('notice.run_failed')
    expect(text(h)).toContain('Lisbon')
  })

  it('empty every time: the run ends in error with ONE plain sentence (no tool or provider words) after the ladder (EXEC5b: 3 retries), not a loop', async () => {
    const scripted = createScriptedModel({ steps: [{ text: '' }, { text: '' }, { text: '' }, { text: '' }, { text: 'never reached' }] })
    const h = makeHarness({ model: scripted.model as never, overrides: { settings: { resumeDelayMs: 5 } } as never })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'chat-empty-2', text: 'Capital of Portugal?' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('error')
    expect(scripted.callCount).toBe(4) // the first call and three retries, then the card
    const failed = notices(h, runId).find((n) => n.tpl === 'notice.run_failed')
    expect(failed.values.reason).toBe(EMPTY_TURN_REASON)
    expect(failed.values.reason).not.toMatch(/tool|parameter|itemId|token|json/i)
  })

  it('the run ends "done" after a turn that did steps but wrote nothing: asked once to write the answer, then an honest notice (not an error)', async () => {
    const scripted = createScriptedModel({
      steps: [{ toolCalls: [{ name: 'tabs', args: { action: 'open', url: 'https://shop.test/' } }] }, { text: '' }, { text: '' }],
    })
    const h = mk(scripted.model)
    const { runId } = await h.rt.send({ chatId: 'chat-noans', text: 'What is on shop.test?' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    expect(JSON.stringify(scripted.calls.at(-1)!.prompt)).toContain(NO_ANSWER_NOTE.slice(0, 40))
    const tpls = notices(h, runId).map((n) => n.tpl)
    expect(tpls).toContain('notice.model_no_answer')
    expect(tpls).toContain('notice.no_answer')
    expect(tpls).not.toContain('notice.run_failed')
  })

  it('a normal answer and a Stop are never mistaken for silence', async () => {
    const scripted = createScriptedModel({ steps: [{ text: 'Done: nothing to change.' }] })
    const h = mk(scripted.model)
    const { runId } = await h.rt.send({ chatId: 'chat-ok', text: 'hello' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    expect(scripted.callCount).toBe(1)
    expect(notices(h, runId).map((n) => n.tpl)).not.toContain('notice.model_empty')
  })
})
