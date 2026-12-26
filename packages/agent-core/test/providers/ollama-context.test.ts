// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { derivedModelName, ensureOllamaContext, getOllamaContext, ollamaRoot, pickNumCtx } from '../../src/providers'

type Handler = (url: string, init: RequestInit | undefined) => unknown
function fakeOllama(routes: Record<string, Handler>) {
  const calls: Array<{ path: string; body?: any }> = []
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const path = url.replace(/^https?:\/\/[^/]+/, '')
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const h = routes[path]
    if (!h) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(h(url, init)), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fetch: f, calls }
}

describe('ollama context', () => {
  it('reads the context the running model is served with, and the model maximum', async () => {
    const { fetch } = fakeOllama({
      '/api/ps': () => ({ models: [{ name: 'qwen3:8b', model: 'qwen3:8b', context_length: 4096 }] }),
      '/api/show': () => ({ model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 } }),
    })
    expect(await getOllamaContext({ host: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', fetch })).toEqual({ served: 4096, max: 40960, tooSmall: true })
  })

  it('falls back to a PARAMETER num_ctx in the model file when it is not loaded; unknown stays unknown', async () => {
    const a = fakeOllama({ '/api/ps': () => ({ models: [] }), '/api/show': () => ({ model_info: { 'llama.context_length': 131072 }, parameters: 'num_ctx                        16384\nstop "x"' }) })
    expect(await getOllamaContext({ host: 'http://h', model: 'm', fetch: a.fetch })).toEqual({ served: 16384, max: 131072, tooSmall: false })
    const b = fakeOllama({})
    expect(await getOllamaContext({ host: 'http://h', model: 'm', fetch: b.fetch })).toEqual({ tooSmall: false })
  })

  it('naming + target size helpers', () => {
    expect(ollamaRoot('http://127.0.0.1:11434/v1/')).toBe('http://127.0.0.1:11434')
    expect(derivedModelName('qwen3:8b', 16384)).toBe('acira-qwen3-8b-16k')
    expect(derivedModelName('hf.co/Org/Model:latest', 32768)).toBe('acira-hf.co-org-model-32k')
    expect(pickNumCtx(8192)).toBe(8192)
    expect(pickNumCtx(undefined)).toBe(16384)
    expect(pickNumCtx(131072, 24576)).toBe(24576)
  })

  it('creates a derived model once (from the original, num_ctx set, no download) and reuses it', async () => {
    let created = false
    const o = fakeOllama({
      '/api/ps': () => ({ models: [{ model: 'qwen3:8b', context_length: 4096 }] }),
      '/api/show': () => ({ model_info: { 'qwen3.context_length': 40960 } }),
      '/api/tags': () => ({ models: [{ name: 'qwen3:8b' }, ...(created ? [{ name: 'acira-qwen3-8b-16k:latest' }] : [])] }),
      '/api/create': () => {
        created = true
        return { status: 'success' }
      },
    })
    const first = await ensureOllamaContext({ host: 'http://h', model: 'qwen3:8b', fetch: o.fetch })
    expect(first).toEqual({ model: 'acira-qwen3-8b-16k', numCtx: 16384, created: true })
    expect(o.calls.find((c) => c.path === '/api/create')?.body).toEqual({ model: 'acira-qwen3-8b-16k', from: 'qwen3:8b', parameters: { num_ctx: 16384 }, stream: false })
    const second = await ensureOllamaContext({ host: 'http://h', model: 'qwen3:8b', fetch: o.fetch })
    expect(second).toEqual({ model: 'acira-qwen3-8b-16k', numCtx: 16384, created: false })
    expect(o.calls.filter((c) => c.path === '/api/create')).toHaveLength(1)
  })

  it('leaves a model alone when it is already served with enough context; a failing create throws a short error', async () => {
    const ok = fakeOllama({ '/api/ps': () => ({ models: [{ model: 'big:1b', context_length: 32768 }] }), '/api/show': () => ({ model_info: { 'x.context_length': 32768 } }) })
    expect(await ensureOllamaContext({ host: 'http://h', model: 'big:1b', fetch: ok.fetch })).toEqual({ model: 'big:1b', numCtx: 32768, created: false })
    expect(ok.calls.some((c) => c.path === '/api/create')).toBe(false)

    const bad = fakeOllama({
      '/api/ps': () => ({ models: [] }),
      '/api/show': () => ({ model_info: { 'x.context_length': 40960 } }),
      '/api/tags': () => ({ models: [{ name: 'nope:latest' }] }),
      '/api/create': () => ({ error: 'model not found' }),
    })
    await expect(ensureOllamaContext({ host: 'http://h', model: 'nope', fetch: bad.fetch })).rejects.toThrow(/could not create acira-nope-16k: model not found/)
  })

  it('never makes a copy of a model the server does not have (Ollama would download the original first): nothing is created, nothing is pulled', async () => {
    // /api/show answers 404 for a model that is not on the machine (the fake returns 404 for every route that is not listed); /api/create would start a multi-gigabyte download
    const absent = fakeOllama({ '/api/ps': () => ({ models: [] }), '/api/tags': () => ({ models: [{ name: 'qwen3:8b' }] }), '/api/create': () => ({ status: 'success' }) })
    await expect(ensureOllamaContext({ host: 'http://h', model: 'qwen3:14b', fetch: absent.fetch })).rejects.toThrow(/does not have qwen3:14b on this computer/)
    expect(absent.calls.some((c) => c.path === '/api/create')).toBe(false)
    // a server that does not answer at all: its own error, never a create
    const down = { fetch: (async () => { throw new Error('ECONNREFUSED') }) as typeof fetch }
    await expect(ensureOllamaContext({ host: 'http://h', model: 'qwen3:14b', fetch: down.fetch })).rejects.toThrow(/ECONNREFUSED/)
  })
})
