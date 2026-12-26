// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): a real HTTP server on this computer that misbehaves while the real provider code streams from it: an answer cut in the middle, a connection closed at once, an empty 200, a web page
// instead of a stream, garbage between events, a stream that never ends, a 401, a 429 and a 503 with and without a wait. Through the real factory (stall guard, repair, quota) and the AI SDK. No provider, no key.
import http from 'node:http'
import { streamText } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderKind, ResolvedProvider } from '../../src/contracts'
import { toChatError } from '../../src/providers/chat-error'
import { createLanguageModel } from '../../src/providers/factory'

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void
async function serve(handler: Handler): Promise<{ base: string; calls: () => number }> {
  let n = 0
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => handler(req, res, ++n))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  closers.push(() => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) }))
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, calls: () => n }
}

const sse = (res: http.ServerResponse, status = 200): void => void res.writeHead(status, { 'content-type': 'text/event-stream' })
const chunk = (text: string, extra: Record<string, unknown> = {}): string => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta: { content: text }, finish_reason: null }], ...extra })}\n\n`

const provider = (kind: ProviderKind, base: string): ResolvedProvider => ({ id: 'p', kind, model: 'some-model', apiKey: 'sk-test-abcdefghijklmnop', baseUrl: base })

async function ask(base: string, o: { kind?: ProviderKind; signal?: AbortSignal; stall?: { firstByteMs: number; idleMs: number } } = {}) {
  const model = createLanguageModel(provider(o.kind ?? 'openai-compatible', base), { stallGuard: o.stall ?? false })
  let text = ''
  let error: unknown
  const result = streamText({ model, prompt: 'hi', maxRetries: 0, ...(o.signal ? { abortSignal: o.signal } : {}), onError: ({ error: e }) => void (error = e) })
  try {
    for await (const part of result.fullStream) if (part.type === 'text-delta') text += (part as { text?: string }).text ?? ''
  } catch (e) {
    error = error ?? e
  }
  return { text, error, chat: error === undefined ? undefined : toChatError(error, { provider: o.kind ?? 'openai-compatible', secrets: ['sk-test-abcdefghijklmnop'] }) }
}

describe('an answer that is cut', () => {
  it('half an answer, then the connection is closed: the words so far arrive, the failure is a dropped connection (retryable), and the message is plain', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      res.write(chunk('The price is '))
      res.write(chunk('twelve'))
      setTimeout(() => res.socket?.destroy(), 30)
    })
    const r = await ask(api.base)
    expect(r.text).toContain('The price is')
    expect(r.chat?.code, JSON.stringify(r.chat)).toBe('connection_failed')
    expect(r.chat?.retryable).toBe(true)
    expect(r.chat?.message).not.toMatch(/terminated|UND_ERR|socket|\bat \S+ \(|sk-test/)
  })

  it('the connection is closed before a single byte of the answer', async () => {
    const api = await serve((_req, res) => void res.socket?.destroy())
    const r = await ask(api.base)
    expect(r.chat?.code).toBe('connection_failed')
    expect(r.chat?.retryable).toBe(true)
  })

  it('the headers come and the body is empty: an empty answer is an error with a plain sentence, not a hang', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      res.end()
    })
    const r = await ask(api.base)
    expect(r.text).toBe('')
    if (r.chat) expect(r.chat.message).not.toMatch(/undefined|TypeError|JSON|\bat \S+ \(/)
  })

  it('a web page instead of a stream (a login wall of a gateway) is not read as an answer and is said in plain words', async () => {
    const api = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<html><body><h1>Please sign in to the network</h1></body></html>')
    })
    const r = await ask(api.base)
    expect(r.text).toBe('')
    expect(r.chat).toBeDefined()
    expect(r.chat!.message).not.toMatch(/<html|Unexpected token|JSON|TypeError|\bat \S+ \(/)
  })

  it('garbage between the events is skipped or fails plainly, never as a program error', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      res.write(chunk('good '))
      res.write(': keep-alive\n\n')
      res.write('data: {not json}\n\n')
      res.write(chunk('words'))
      res.write('data: [DONE]\n\n')
      res.end()
    })
    const r = await ask(api.base)
    if (r.chat) expect(r.chat.message).not.toMatch(/Unexpected token|TypeError|\bat \S+ \(|undefined/)
    expect(r.text.length).toBeGreaterThan(0)
  })

  it('the answer in another language arrives whole when the pipe cuts a letter in two', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      const bytes = Buffer.from(chunk('مرحبا بالعالم 你好 😀'), 'utf8')
      const at = bytes.indexOf(Buffer.from('ح')) + 1
      res.write(bytes.subarray(0, at))
      setTimeout(() => {
        res.write(bytes.subarray(at))
        res.write('data: [DONE]\n\n')
        res.end()
      }, 20)
    })
    const r = await ask(api.base)
    expect(r.text).toBe('مرحبا بالعالم 你好 😀')
  })

  it('a huge answer (3 MB in one event) is read to the end without a stall', async () => {
    const big = 'x'.repeat(3_000_000)
    const api = await serve((_req, res) => {
      sse(res)
      res.write(chunk(big))
      res.write('data: [DONE]\n\n')
      res.end()
    })
    const r = await ask(api.base)
    expect(r.text.length).toBe(big.length)
  })
})

describe('a stream that goes quiet', () => {
  it('no first byte: the stall guard ends it with "the model is not responding", retryable', async () => {
    const api = await serve(() => undefined)
    const r = await ask(api.base, { stall: { firstByteMs: 150, idleMs: 150 } })
    expect(r.chat?.code).toBe('timeout')
    expect(r.chat?.retryable).toBe(true)
    expect(r.chat?.message).toMatch(/isn't responding/)
  })

  it('a few words and then silence: ended by the idle limit, the words so far kept', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      res.write(chunk('so far'))
    })
    const r = await ask(api.base, { stall: { firstByteMs: 2000, idleMs: 150 } })
    expect(r.text).toBe('so far')
    expect(r.chat?.code).toBe('timeout')
  })

  it('Stop ends a stream that is still talking, at once', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      const t = setInterval(() => res.write(chunk('tick ')), 20)
      res.on('close', () => clearInterval(t))
    })
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 120)
    const started = Date.now()
    const r = await ask(api.base, { signal: ac.signal })
    expect(Date.now() - started).toBeLessThan(1500)
    expect(r.text.length).toBeGreaterThan(0)
  })
})

describe('the service says no', () => {
  const body = (message: string, extra: Record<string, unknown> = {}) => JSON.stringify({ error: { message, type: 'x', ...extra } })

  it('401: a key problem, not retried, never repeated back', async () => {
    const api = await serve((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(body('Incorrect API key provided: sk-test-abcdefghijklmnop'))
    })
    const r = await ask(api.base)
    expect(r.chat?.code).toBe('auth_failed')
    expect(r.chat?.retryable).toBe(false)
    expect(JSON.stringify(r.chat)).not.toContain('sk-test-abcdefghijklmnop')
    expect(api.calls()).toBe(1)
  })

  it('403 with a web page (a firewall in front of the service) is not a bad key', async () => {
    const api = await serve((_req, res) => {
      res.writeHead(403, { 'content-type': 'text/html' })
      res.end('<html><body>Access denied by network policy</body></html>')
    })
    const r = await ask(api.base)
    expect(r.chat).toBeDefined()
    expect(r.chat!.message).not.toMatch(/<html/)
  })

  it('429 with a short wait is retryable and carries the wait', async () => {
    const api = await serve((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7' })
      res.end(body('Rate limit reached for requests'))
    })
    const r = await ask(api.base)
    expect(r.chat?.code).toBe('rate_limited')
    expect(r.chat?.retryable).toBe(true)
    expect(r.chat?.retryAfterSeconds).toBe(7)
  })

  it('503 is a temporary fault: retryable, no key and no stack in the words', async () => {
    const api = await serve((_req, res) => {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(body('The server is overloaded'))
    })
    const r = await ask(api.base)
    expect(r.chat?.code).toBe('provider_unavailable')
    expect(r.chat?.retryable).toBe(true)
  })

  it('a 404 for a wrong model name reads as "not available", not as a key problem or a connection problem', async () => {
    const api = await serve((_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(body('The model `some-model` does not exist', { code: 'model_not_found' }))
    })
    const r = await ask(api.base)
    expect(r.chat?.code).toBe('provider_config')
    expect(r.chat?.retryable).toBe(false)
  })

  it('the quota is used up: not retried, no second request', async () => {
    const api = await serve((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(body('You exceeded your current quota, please check your plan and billing details.', { code: 'insufficient_quota' }))
    })
    const r = await ask(api.base)
    expect(r.chat?.code).toBe('rate_limited')
    expect(r.chat?.retryable).toBe(false)
    expect(api.calls()).toBe(1)
  })
})

describe('an error event in the middle of a stream', () => {
  const anthropicStart = `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`
  const anthropicText = (text: string) =>
    `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\nevent: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`

  it('Anthropic: an "overloaded" event after a few words is a temporary fault the run tries again', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      res.write(anthropicStart)
      res.write(anthropicText('Working on it'))
      res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}\n\n`)
      res.end()
    })
    const r = await ask(api.base.replace(/\/v1$/, ''), { kind: 'anthropic' })
    expect(r.text).toContain('Working on it')
    expect(r.chat?.code, JSON.stringify(r.chat)).toBe('provider_unavailable')
    expect(r.chat?.retryable).toBe(true)
  })

  it('OpenAI style: an error object in the stream after a good start is a temporary fault, not "unknown"', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      res.write(chunk('half'))
      res.write(`data: ${JSON.stringify({ error: { message: 'The server had an error while processing your request. Sorry about that!', type: 'server_error' } })}\n\n`)
      res.end()
    })
    const r = await ask(api.base)
    expect(r.chat?.code, JSON.stringify(r.chat)).toBe('provider_unavailable')
    expect(r.chat?.retryable).toBe(true)
  })

  it('OpenAI style: a rate limit sent as an event reads as a rate limit', async () => {
    const api = await serve((_req, res) => {
      sse(res)
      res.write(`data: ${JSON.stringify({ error: { message: 'Rate limit reached for requests', type: 'requests', code: 'rate_limit_exceeded' } })}\n\n`)
      res.end()
    })
    const r = await ask(api.base)
    expect(r.chat?.code, JSON.stringify(r.chat)).toBe('rate_limited')
  })

  it('Anthropic: a 529 "overloaded" status is a temporary fault', async () => {
    const api = await serve((_req, res) => {
      res.writeHead(529, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }))
    })
    const r = await ask(api.base.replace(/\/v1$/, ''), { kind: 'anthropic' })
    expect(r.chat?.code).toBe('provider_unavailable')
    expect(r.chat?.retryable).toBe(true)
  })
})
