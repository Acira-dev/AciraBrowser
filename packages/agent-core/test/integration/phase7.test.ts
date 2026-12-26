// SPDX-License-Identifier: AGPL-3.0-only
// Phase 7: local models and their real context window. Ollama serves a small default window (often 4,096 tokens) and ignores num_ctx on
// /v1, so "Prepare model" makes a derived model with a 16k window (metadata only); LM Studio reports the loaded window; the run, the
// planner and the tools get that window.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createAciraCore, createStore, type AciraCore, type AgentStore } from '../../src'
import { FakeHost, fakeAgentFactory, makeHarness, makeTools, scriptedModel, World, type Harness } from '../runtime/helpers'

const PANEL = { via: 'panel' } as const
const cores: AciraCore[] = []
const stores: AgentStore[] = []
const dirs: string[] = []
let hs: Harness[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const h of hs) await h.rt.dispose()
  hs = []
  for (const c of cores.splice(0)) await c.dispose()
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function coreWithProviders(): AciraCore {
  const dir = mkdtempSync(join(tmpdir(), 'acira-p7-'))
  dirs.push(dir)
  const store = createStore({ dir })
  stores.push(store)
  const core = createAciraCore({ host: new FakeHost(), store, secrets: { available: () => true, encrypt: (s) => `enc:${s}`, decrypt: (s) => s.slice(4) }, emit: () => undefined, emitChunk: () => undefined, browserTools: makeTools(new World(new FakeHost())), mcpPorts: [0] })
  cores.push(core)
  return core
}

/** A tiny Ollama / LM Studio: just the endpoints the context code talks to. */
function stubServers(opts: { ollamaServed?: number; ollamaMax?: number; lmLoaded?: number } = {}) {
  const created: string[] = []
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    const u = new URL(String(url))
    calls.push(`${u.port}${u.pathname}`)
    const json = (v: unknown) => ({ ok: true, status: 200, json: async () => v })
    if (u.port === '11434') {
      const body = init?.body ? (JSON.parse(init.body) as { model?: string; from?: string }) : {}
      if (u.pathname === '/api/ps') return json({ models: opts.ollamaServed ? [{ name: 'llama3.2:latest', model: 'llama3.2:latest', context_length: opts.ollamaServed }] : [] })
      if (u.pathname === '/api/show') {
        const derived = created.includes(body.model ?? '')
        return json({ model_info: { 'llama.context_length': opts.ollamaMax ?? 131072 }, ...(derived ? { parameters: 'num_ctx                        16384' } : {}) })
      }
      // like a real Ollama, the list holds the models that are ON the machine (the originals the tests use, and the copies made): a copy is only made of a model that is in it (R101 land7b)
      if (u.pathname === '/api/tags') return json({ models: [...['llama3.2:latest', 'qwen3:latest', 'tiny:latest'], ...created].map((name) => ({ name })) })
      if (u.pathname === '/api/create') {
        created.push(body.model ?? '')
        return json({ status: 'success' })
      }
    }
    if (u.port === '1234' && u.pathname === '/api/v0/models') return json({ data: [{ id: 'qwen2.5', state: 'loaded', loaded_context_length: opts.lmLoaded ?? 4096, max_context_length: 32768 }] })
    return { ok: false, status: 404, json: async () => ({}) }
  })
  return { created, calls }
}

describe('a local model connected without Test (first-run "connect-local") learns its served window at save', () => {
  it('campaign RS-4: the saved Ollama row carries the 16k it is served with, so the run uses the real window, not the 32k default', async () => {
    const core = coreWithProviders()
    stubServers({ ollamaServed: 16384 })
    const id = ((await core.invoke('providers.save', { kind: 'ollama', model: 'llama3.2', baseUrl: 'http://127.0.0.1:11434' }, PANEL)) as { id: string }).id
    let listed: Array<{ id: string; contextWindow?: number }> = []
    for (let i = 0; i < 50; i++) {
      listed = (await core.invoke('providers.list')) as typeof listed
      if (listed.find((p) => p.id === id)?.contextWindow) break
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(listed.find((p) => p.id === id)).toMatchObject({ contextWindow: 16384 })
    expect(await core.providers.models('actor')).toMatchObject({ ok: true, contextWindow: 16384 })
  })
})

describe('Ollama: Prepare model', () => {
  it('creates a 16k derived model (metadata only), switches the provider to it and remembers the window; a second press reuses it', async () => {
    const core = coreWithProviders()
    const srv = stubServers({ ollamaServed: 4096 })
    const id = ((await core.invoke('providers.save', { kind: 'ollama', model: 'llama3.2', baseUrl: 'http://127.0.0.1:11434' }, PANEL)) as { id: string }).id
    const out = (await core.invoke('providers.prepare', { providerId: id }, PANEL)) as { ok: boolean; model?: string; numCtx?: number; created?: boolean; previousModel?: string }
    expect(out).toMatchObject({ ok: true, model: 'acira-llama3.2-16k', numCtx: 16384, created: true, previousModel: 'llama3.2' })
    expect(srv.created).toEqual(['acira-llama3.2-16k'])
    // the provider now uses the derived model and knows its window; the run's resolution carries it
    const listed = (await core.invoke('providers.list')) as Array<{ id: string; model: string; contextWindow?: number }>
    expect(listed.find((p) => p.id === id)).toMatchObject({ model: 'acira-llama3.2-16k', contextWindow: 16384 })
    const resolved = await core.providers.models('actor')
    expect(resolved).toMatchObject({ ok: true, contextWindow: 16384, provider: { model: 'acira-llama3.2-16k' } })
    // nothing is created twice
    const again = (await core.invoke('providers.prepare', { providerId: id }, PANEL)) as { ok: boolean; created?: boolean; model?: string }
    expect(again).toMatchObject({ ok: true, created: false, model: 'acira-llama3.2-16k' })
    expect(srv.created).toHaveLength(1)
  })

  it('MODEL-MENU3: a task on a plain Ollama model is made ready by itself: a copy with room is created once and used, the pick stays as the person made it; a model that cannot hold enough is a warning before the first step', async () => {
    const core = coreWithProviders()
    const srv = stubServers({ ollamaServed: 4096 })
    const id = ((await core.invoke('providers.save', { kind: 'ollama', model: 'llama3.2', baseUrl: 'http://127.0.0.1:11434' }, PANEL)) as { id: string }).id
    const notes: Array<{ tpl: string; level: string; values: Record<string, unknown> }> = []
    const first = await core.providers.models('actor', id, { onLocal: (n) => notes.push(n) })
    expect(first).toMatchObject({ ok: true, contextWindow: 16384, provider: { model: 'acira-llama3.2-16k' } })
    expect(srv.created).toEqual(['acira-llama3.2-16k'])
    expect(notes).toEqual([{ tpl: 'notice.local_prepared', level: 'info', values: { model: 'llama3.2', tokens: 16384, copy: 'acira-llama3.2-16k' } }])
    // the person's pick is untouched (the list and the chip still say llama3.2); nothing is created or said twice
    expect(((await core.invoke('providers.list')) as Array<{ id: string; model: string }>).find((p) => p.id === id)?.model).toBe('llama3.2')
    notes.length = 0
    expect(await core.providers.models('actor', id, { onLocal: (n) => notes.push(n) })).toMatchObject({ ok: true, provider: { model: 'acira-llama3.2-16k' } })
    expect(srv.created).toHaveLength(1)
    expect(notes).toEqual([])
    // a model that supports less than the agent needs cannot be raised: its real window is what the agent is told, and the person hears it before the first step
    stubServers({ ollamaServed: 2048, ollamaMax: 8192 })
    const small = ((await core.invoke('providers.save', { kind: 'ollama', model: 'tiny', baseUrl: 'http://127.0.0.1:11434' }, PANEL)) as { id: string }).id
    const warned: Array<{ tpl: string; level: string; values: Record<string, unknown> }> = []
    expect(await core.providers.models('actor', small, { onLocal: (n) => warned.push(n) })).toMatchObject({ ok: true, contextWindow: 8192, provider: { model: 'tiny' } })
    expect(warned).toEqual([{ tpl: 'notice.local_small', level: 'warn', values: { model: 'tiny', tokens: 8192 } }])
  })

  it('never goes above what the model supports; a failure is a plain message; only the panel can ask', async () => {
    const core = coreWithProviders()
    stubServers({ ollamaServed: 2048, ollamaMax: 8192 })
    const id = ((await core.invoke('providers.save', { kind: 'ollama', model: 'llama3.2', baseUrl: 'http://127.0.0.1:11434' }, PANEL)) as { id: string }).id
    await expect(core.invoke('providers.prepare', { providerId: id })).rejects.toThrow(/forbidden/)
    expect(await core.invoke('providers.prepare', { providerId: id }, PANEL)).toMatchObject({ ok: true, numCtx: 8192 })

    vi.stubGlobal('fetch', async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:11434')
    })
    const id2 = ((await core.invoke('providers.save', { kind: 'ollama', model: 'qwen3', baseUrl: 'http://127.0.0.1:11434' }, PANEL)) as { id: string }).id
    const failed = (await core.invoke('providers.prepare', { providerId: id2 }, PANEL)) as { ok: boolean; error?: string }
    expect(failed.ok).toBe(false)
    expect(failed.error).toMatch(/ECONNREFUSED|could not/i)
    // other kinds have nothing to prepare
    const anth = ((await core.invoke('providers.save', { kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'sk-ant-test-0000000000' }, PANEL)) as { id: string }).id
    expect(await core.invoke('providers.prepare', { providerId: anth }, PANEL)).toMatchObject({ ok: false })
  })
})

describe('LM Studio: the loaded window', () => {
  it('reports the loaded context, warns below 8k, creates nothing, and remembers the window', async () => {
    const core = coreWithProviders()
    const srv = stubServers({ lmLoaded: 4096 })
    const id = ((await core.invoke('providers.save', { kind: 'lmstudio', model: 'qwen2.5', baseUrl: 'http://127.0.0.1:1234/v1' }, PANEL)) as { id: string }).id
    const out = (await core.invoke('providers.prepare', { providerId: id }, PANEL)) as { ok: boolean; served?: number; warning?: string; created?: boolean }
    expect(out).toMatchObject({ ok: true, served: 4096 })
    expect(out.warning).toMatch(/4,096 tokens.*at least 8,192/)
    expect(out.created).toBeUndefined()
    expect(srv.created).toEqual([])
    expect(await core.providers.models('actor')).toMatchObject({ ok: true, contextWindow: 4096 })

    stubServers({ lmLoaded: 16384 })
    expect(((await core.invoke('providers.prepare', { providerId: id }, PANEL)) as { warning?: string }).warning).toBeUndefined()
  })
})

describe('the run, the planner and the tools get the window', () => {
  it('createAciraAgent, planAgent and ToolContext see the provider context window', async () => {
    const seen: { agent?: number; plan?: number; tool?: number } = {}
    const base = fakeAgentFactory((o) => new Promise<void>((resolve) => o.signal?.addEventListener('abort', () => resolve(), { once: true })))
    const agent = {
      ...base,
      planAgent: (input: { contextWindow?: number; tools: unknown[] }) => {
        seen.plan = input.contextWindow
        return { profile: undefined as never, tools: input.tools as never, vision: 'none' as const, promptOptions: {} as never }
      },
      createAciraAgent: (opts: Parameters<typeof base.createAciraAgent>[0] & { contextWindow?: number }) => {
        seen.agent = opts.contextWindow
        return base.createAciraAgent(opts)
      },
    }
    const { model } = scriptedModel([{ text: 'x' }])
    const h = makeHarness({ agent: agent as never, model, overrides: { models: async () => ({ ok: true, model: model as never, provider: { id: 'p', kind: 'ollama', model: 'llama3.2' }, contextWindow: 6000 }) } })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'chat-ctx', text: 'hello' })
    await h.waitFor(() => seen.agent !== undefined)
    h.rt.registerTool(
      {
        name: 'peek',
        description: 'x',
        inputSchema: z.object({}).strict(),
        effect: 'read',
        async facts() {
          return { tool: 'peek', kind: 'meta', effect: 'read' }
        },
        async run(ctx: { contextWindow?: number }) {
          seen.tool = ctx.contextWindow
          return { ok: true, delivery: 'done', data: { text: 'ok' } }
        },
      } as never,
      { replace: true },
    )
    await h.rt.dispatcher.dispatch(h.runObj(runId), { tool: 'peek', args: {}, workerId: 'root', signal: new AbortController().signal })
    expect(seen).toEqual({ plan: 6000, agent: 6000, tool: 6000 })
    h.rt.stop(runId)
    await h.rt.idle()
  })
})
