// SPDX-License-Identifier: AGPL-3.0-only
// S2 (NG-6 "Ask again"): a follow-up turn in the same chat after a run was stopped while a tool call was still waiting (an unanswered card,
// an approval) must start normally: the interrupted call cannot break the next turn's transcript.
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AciraTool } from '../../src/contracts'
import { type Harness, makeHarness, scriptedModel } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const waiting: AciraTool = {
  name: 'wait_for_person',
  description: 'x',
  inputSchema: z.object({}),
  effect: 'read',
  async facts() {
    return { tool: 'wait_for_person', kind: 'meta', effect: 'read' }
  },
  async run(ctx) {
    await new Promise<void>((resolve) => {
      if (ctx.signal.aborted) return resolve()
      ctx.signal.addEventListener('abort', () => resolve(), { once: true })
    })
    return { ok: false, delivery: 'not_sent', code: 'cancelled', message: 'stopped', retryable: false }
  },
}

describe('follow-up after a Stop during a pending tool call', () => {
  it('the next turn of the chat runs (no transcript error)', async () => {
    const { model } = scriptedModel([{ toolCalls: [{ name: 'wait_for_person', args: {} }] }, { text: 'Fresh start.' }])
    const errors: string[] = []
    const h = makeHarness({ extraTools: [waiting], model, overrides: { onError: (w, e) => void errors.push(`${w}: ${e instanceof Error ? e.message : String(e)}`) } })
    hs.push(h)
    const first = await h.rt.send({ chatId: 'c-stop', text: 'Buy the item on shop.test' })
    // the model's call is in flight (the tool waits for a person who never answers)
    await h.waitFor(() => h.chunks.some((c) => c.runId === first.runId && c.chunk?.type === 'tool-input-available'))
    await new Promise((r) => setTimeout(r, 50))
    h.rt.stop(first.runId, 'wait_expired')
    await h.rt.idle()
    const second = await h.rt.send({ chatId: 'c-stop', text: 'Buy the item on shop.test' })
    await h.rt.idle()
    const state = h.runObj(second.runId).state
    const reason = (h.eventsOf('run.state', second.runId).at(-1) as { reason?: string } | undefined)?.reason
    const chunkErrors = h.chunks.filter((c) => c.runId === second.runId && c.chunk?.type === 'error').map((c) => c.chunk.errorText)
    expect(state, JSON.stringify({ reason, errors, chunkErrors })).toBe('done')
  })

  it('closeDanglingToolCalls: a call with no result becomes a "stopped" error result; one whose input never finished is dropped; the rest is untouched', async () => {
    const { closeDanglingToolCalls, STOPPED_TOOL_TEXT } = await import('../../src/runtime/history-repair')
    const done = { type: 'tool-act', toolCallId: 'a', state: 'output-available', input: {}, output: { ok: true } }
    const msgs = [
      { id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
      { id: 'm', role: 'assistant', parts: [{ type: 'text', text: 'ok' }, done, { type: 'tool-act', toolCallId: 'b', state: 'input-available', input: { x: 1 } }, { type: 'tool-act', toolCallId: 'c', state: 'input-streaming' }] },
    ] as never
    const out = closeDanglingToolCalls(msgs) as unknown as Array<{ parts: Array<Record<string, unknown>> }>
    expect(out[0]).toBe((msgs as unknown[])[0])
    expect(out[1].parts.map((p) => [p.toolCallId ?? p.type, p.state ?? '', p.errorText ?? ''])).toEqual([['text', '', ''], ['a', 'output-available', ''], ['b', 'output-error', STOPPED_TOOL_TEXT]])
    const clean = [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] as never
    expect(closeDanglingToolCalls(clean)).toBe(clean)
  })
})
