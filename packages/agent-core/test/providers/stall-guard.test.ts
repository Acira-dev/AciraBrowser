// SPDX-License-Identifier: AGPL-3.0-only
// Q-REL (board finding 1): a provider that accepts a streamed model call and then goes silent must fail fast as a retryable `timeout`
// ("the model isn't responding"), not hang for undici's 300 s per attempt. Real HTTP servers on 127.0.0.1, the real factory and streamText.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { streamText } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import { createLanguageModel } from '../../src/providers/factory'
import { toChatError } from '../../src/providers/chat-error'
import { isLoopbackUrl, isStreamingModelRequest, ModelStallError, stallGuardFetch } from '../../src/providers/stall-guard'
import { describeFailure, failureOf, isAutoResumable } from '../../src/runtime/resume'

type Mode = 'silent' | 'one-chunk-then-silent' | 'answer' | 'json'
const servers: http.Server[] = []
const sockets = new Set<import('node:net').Socket>()
afterEach(() => {
  for (const s of sockets) s.destroy()
  sockets.clear()
  for (const s of servers.splice(0)) s.close()
})

const chunk = (content: string) => 'data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content } }] }) + '\n\n'

async function serve(mode: Mode): Promise<string> {
  const s = http.createServer((req, res) => {
    req.resume()
    if (mode === 'silent') return // accepted, never answered
    if (mode === 'json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(chunk('Hel'))
    if (mode === 'answer') {
      setTimeout(() => {
        res.write(chunk('lo'))
        res.write('data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n')
        res.end('data: [DONE]\n\n')
      }, 60)
    }
  })
  s.on('connection', (c) => sockets.add(c))
  servers.push(s)
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}

const LIMITS = { firstByteMs: 250, idleMs: 250 }
const streamed = (url: string, signal?: AbortSignal) => stallGuardFetch(fetch, LIMITS)(`${url}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'm', stream: true }), ...(signal ? { signal } : {}) })

describe('stall guard fetch', () => {
  it('no reply at all: rejects with ModelStallError(first_byte) after the first-byte limit', async () => {
    const url = await serve('silent')
    const t0 = Date.now()
    const err = await streamed(url).catch((e) => e)
    expect(err).toBeInstanceOf(ModelStallError)
    expect(err.phase).toBe('first_byte')
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  it('headers + one chunk, then silence: the body errors with ModelStallError(idle)', async () => {
    const url = await serve('one-chunk-then-silent')
    const res = await streamed(url)
    const reader = res.body!.getReader()
    expect((await reader.read()).done).toBe(false)
    const err = await reader.read().catch((e) => e)
    expect(err).toBeInstanceOf(ModelStallError)
    expect(err.phase).toBe('idle')
  })

  it('a normal stream passes through unchanged', async () => {
    const url = await serve('answer')
    const text = await (await streamed(url)).text()
    expect(text).toContain('Hel')
    expect(text).toContain('[DONE]')
  })

  it('Stop (the caller signal) is still an abort, never a stall', async () => {
    const url = await serve('silent')
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 30)
    const err = await streamed(url, ac.signal).catch((e) => e)
    expect(err).not.toBeInstanceOf(ModelStallError)
    expect(String(err?.name)).toMatch(/Abort/)
  })

  it('non-streaming requests are not guarded; streaming is detected from the body or the Gemini SSE URL', async () => {
    const url = await serve('json')
    const r = await stallGuardFetch(fetch, LIMITS)(`${url}/x`, { method: 'POST', body: JSON.stringify({ stream: false }) })
    expect(await r.json()).toEqual({ ok: true })
    expect(isStreamingModelRequest('https://g/v1beta/models/m:streamGenerateContent?alt=sse', { body: '{}' })).toBe(true)
    expect(isStreamingModelRequest('https://x/v1/messages', { body: '{"stream": true}' })).toBe(true)
    expect(isStreamingModelRequest('https://x/v1/messages', { body: '{"stream":false}' })).toBe(false)
    expect(isLoopbackUrl('http://127.0.0.1:8080/v1')).toBe(true)
    expect(isLoopbackUrl('http://[::1]:11434')).toBe(true)
    expect(isLoopbackUrl('https://api.openai.com/v1')).toBe(false)
  })
})

describe('stall through the real factory + streamText: a retryable timeout the runtime resumes', () => {
  for (const mode of ['silent', 'one-chunk-then-silent'] as const) {
    it(`${mode}: fails in well under a second with "the model isn't responding"`, async () => {
      const url = await serve(mode)
      const model = createLanguageModel({ kind: 'openai-compatible', model: 'stall', baseUrl: `${url}/v1` } as never, { stallGuard: LIMITS })
      const t0 = Date.now()
      let caught: unknown
      const r = streamText({ model, prompt: 'hi', maxRetries: 0, onError: ({ error }) => void (caught = error) })
      try {
        for await (const part of r.fullStream) if (part.type === 'error') caught ??= part.error
      } catch (error) {
        caught ??= error // the SDK can also throw it wrapped ("Failed to process successful response", cause = the stall)
      }
      expect(Date.now() - t0).toBeLessThan(3000)
      const e = toChatError(caught)
      expect(e).toMatchObject({ code: 'timeout', retryable: true, title: "The model isn't responding" })
      const f = failureOf(undefined, caught)
      expect(isAutoResumable(f)).toBe(true) // AC-16 announces + retries it
      expect(describeFailure(f)).toBe("the model isn't responding")
    })
  }
})
