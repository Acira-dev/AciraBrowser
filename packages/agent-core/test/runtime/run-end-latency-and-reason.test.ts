// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 (B6 for B3): PRF-3, a plain answer with no tab ends (run.state done) right after its last word; ERR-3, a provider error that the SDK re-raises
// as a plain Error carrying the envelope text, after a tool step, is still classified: the run resumes, and when the resumes are used up the end reason is
// describeFailure's phrase, never the generic sentence.
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it } from 'vitest'
import { serializeChatError, toChatError } from '../../src/providers/chat-error'
import { MAX_AUTO_RESUMES } from '../../src/runtime/resume'
import { type Harness, makeHarness, scriptedModel } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } }

describe('PRF-3: the end of a plain answer is not held up', () => {
  it('done follows the last word within a few ms when the run holds no tab', async () => {
    const { model } = scriptedModel([{ text: 'Canberra is the capital of Australia.' }])
    const h = makeHarness({ model: model as never })
    hs.push(h)
    let lastWordAt = 0
    let doneAt = 0
    const push = h.chunks.push.bind(h.chunks)
    h.chunks.push = (...items) => {
      for (const c of items) if (c?.chunk?.type === 'text-delta' || c?.chunk?.type === 'text-end') lastWordAt = Date.now()
      return push(...items)
    }
    const pushEvent = h.events.push.bind(h.events)
    h.events.push = (...items: any[]) => {
      for (const e of items) if (e?.type === 'run.state' && e.state === 'done' && !doneAt) doneAt = Date.now()
      return pushEvent(...items)
    }
    const { runId } = await h.rt.send({ chatId: 'c-fast', text: 'what is the capital of australia' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    expect(lastWordAt).toBeGreaterThan(0)
    expect(doneAt - lastWordAt).toBeLessThan(150)
  })
})

describe('ERR-3: an envelope re-raised as a plain Error keeps its class', () => {
  it('toChatError of Error(envelope) is that envelope', () => {
    const envelope = serializeChatError({ code: 'provider_unavailable', title: 'Provider unavailable', message: 'upstream failure', retryable: true, statusCode: 500 })
    expect(toChatError(new Error(envelope))).toMatchObject({ code: 'provider_unavailable', retryable: true, statusCode: 500 })
    expect(toChatError(new Error('{"error": "not ours"}')).code).toBe('unknown')
  })

  it('after one tool step, five such errors: three resumes, then the run ends with the named reason', async () => {
    const envelope = serializeChatError({ code: 'provider_unavailable', title: 'Provider unavailable', message: 'upstream failure', retryable: true, statusCode: 500 })
    let n = 0
    const model = new MockLanguageModelV4({
      doStream: async () => {
        n++
        const chunks: any[] = [{ type: 'stream-start', warnings: [] }]
        if (n === 1) {
          chunks.push({ type: 'tool-call', toolCallId: 'call_1', toolName: 'tabs', input: JSON.stringify({ action: 'list' }) })
          chunks.push({ type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage })
        } else {
          chunks.push({ type: 'error', error: new Error(envelope) })
          chunks.push({ type: 'finish', finishReason: { unified: 'error', raw: undefined }, usage })
        }
        return { stream: simulateReadableStream({ chunks, chunkDelayInMs: 0, initialDelayInMs: 0 }) } as any
      },
    })
    const h = makeHarness({ model: model as never, overrides: { settings: { resumeDelayMs: 5 } } as never })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'c-err', text: 'list my tabs' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('error')
    const notices = h.events.filter((e: any) => e.type === 'notice' && e.runId === runId)
    expect(notices.filter((e: any) => e.tpl === 'notice.provider_retry')).toHaveLength(MAX_AUTO_RESUMES)
    const ended = h.events.filter((e: any) => e.type === 'run.state' && e.runId === runId && e.state === 'error').at(-1) as any
    expect(ended.reason).toBe('the model provider is overloaded or down')
  })
})
