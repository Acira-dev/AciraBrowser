// SPDX-License-Identifier: AGPL-3.0-only
// Cost reporting, Anthropic prompt caching, vision fallback gating + "stuck" hint, per-role default models.
import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { buildSystemPrompt, createAciraAgent, visionModeFor, withRollingCacheBreakpoint } from '../../src/agent'
import type { AciraTool, ToolResult } from '../../src/contracts'
import { defaultModelFor, estimateCostUsd, pricingFor } from '../../src/providers'
import { collect, fakeDispatch, fakeTool, okResult, scriptedModel, toolOutputsInPrompt, userMessage } from './helpers'
import { createScriptedModel } from '../../src/providers/mock-model'

const base = { system: 'sys', runId: 'run-1', workerId: 'w-1' }

describe('pricing + cost per run', () => {
  it('estimateCostUsd prices cache reads / writes separately and carves them out of the input total', () => {
    const p = { inPerM: 3, outPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75, estimate: true }
    // 1,000,000 total input = 600k plain + 300k cache read + 100k cache write; 100k output
    const usd = estimateCostUsd(p, { inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 300_000, cacheWriteTokens: 100_000 })
    expect(usd).toBeCloseTo(600_000 * 3e-6 + 300_000 * 0.3e-6 + 100_000 * 3.75e-6 + 100_000 * 15e-6, 6)
    expect(estimateCostUsd(p, { inputTokens: 1000, outputTokens: 0 })).toBeCloseTo(0.003, 6)
    expect(estimateCostUsd(p, { inputTokens: 100, cachedInputTokens: 5000 })).toBeGreaterThanOrEqual(0) // never negative
  })

  it('knows family prices (as estimates), local models are free, unknown stays unknown', () => {
    expect(pricingFor('anthropic', 'claude-sonnet-5-5')).toMatchObject({ inPerM: 3, outPerM: 15, estimate: true })
    expect(pricingFor('anthropic', 'claude-haiku-5-5')!.inPerM).toBeLessThan(pricingFor('anthropic', 'claude-sonnet-5-5')!.inPerM)
    expect(pricingFor('google', 'gemini-3.5-flash-lite')!.inPerM).toBeLessThan(pricingFor('google', 'gemini-3.5-flash')!.inPerM)
    expect(pricingFor('ollama', 'qwen3:14b')).toEqual({ inPerM: 0, outPerM: 0, estimate: false })
    expect(pricingFor('openrouter', 'x/y')).toBeUndefined()
    expect(pricingFor('acira', 'x')).toBeUndefined()
  })

  it('the budget snapshot (and onStep) report tokens, cached tokens and estimated cost per run', async () => {
    const { tool } = fakeTool('read')
    const steps: any[] = []
    const { model } = scriptedModel([
      { toolCalls: [{ name: 'read', args: {} }], usage: { input: 10_000, output: 200 } },
      { text: 'done', usage: { input: 12_000, output: 300 } },
    ])
    // scriptedModel's usage has no cache fields: use createScriptedModel directly for cache detail
    const scripted = createScriptedModel({
      steps: [
        { toolCalls: [{ name: 'read', args: {} }], usage: { input: 10_000, output: 200, cacheWrite: 8_000 } },
        { text: 'done', usage: { input: 12_000, output: 300, cacheRead: 8_000, cacheWrite: 3_000 } },
      ],
    })
    void model
    const agent = createAciraAgent({
      ...base,
      model: scripted.model,
      tools: [tool],
      dispatch: fakeDispatch(),
      provider: { kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' },
      onStep: (s) => void steps.push(s),
    })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const b = agent.getBudget()
    expect(b).toMatchObject({ steps: 2, tokensIn: 22_000, tokensOut: 500, cachedInputTokens: 8_000, cacheWriteTokens: 11_000 })
    const expected =
      estimateCostUsd(pricingFor('anthropic', 'claude-sonnet-5-5')!, { inputTokens: 10_000, outputTokens: 200, cacheWriteTokens: 8_000 }) +
      estimateCostUsd(pricingFor('anthropic', 'claude-sonnet-5-5')!, { inputTokens: 12_000, outputTokens: 300, cachedInputTokens: 8_000, cacheWriteTokens: 3_000 })
    expect(b.costUsd).toBeCloseTo(expected, 5)
    expect(steps[1].usage).toMatchObject({ inputTokens: 12_000, cachedInputTokens: 8_000, cacheWriteTokens: 3_000 })
    expect(steps[1].usage.costUsd).toBeGreaterThan(0)
  })

  it('no price known => no costUsd; pricing:null disables; an explicit table is honored', async () => {
    const run = async (extra: Record<string, unknown>, provider: any) => {
      const { model } = scriptedModel([{ text: 'x', usage: { input: 1_000_000, output: 0 } }])
      const agent = createAciraAgent({ ...base, model, tools: [], dispatch: fakeDispatch(), provider, ...extra })
      await agent.generate({ prompt: 'p' })
      return agent.getBudget()
    }
    expect((await run({}, { kind: 'openrouter', model: 'a/b', apiKey: 'k' })).costUsd).toBeUndefined()
    expect((await run({ pricing: null }, { kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' })).costUsd).toBeUndefined()
    expect((await run({ pricing: { inPerM: 2, outPerM: 8, estimate: false } }, { kind: 'openrouter', model: 'a/b', apiKey: 'k' })).costUsd).toBeCloseTo(2, 5)
    expect((await run({}, { kind: 'ollama', model: 'qwen3:14b' })).costUsd).toBe(0)
  })
})

describe('Anthropic prompt caching', () => {
  const marked = (m: any) => !!m.providerOptions?.anthropic?.cacheControl

  it('withRollingCacheBreakpoint keeps exactly one marker, on the last message', () => {
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'a', providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } },
      { role: 'assistant', content: 'b', providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' }, other: 1 } } },
      { role: 'user', content: 'c' },
    ]
    const out = withRollingCacheBreakpoint(msgs) as any[]
    expect(out.map(marked)).toEqual([false, false, true])
    expect(out[1].providerOptions.anthropic).toEqual({ other: 1 }) // unrelated options survive
    expect(withRollingCacheBreakpoint(out).filter(marked)).toHaveLength(1) // idempotent
    expect(withRollingCacheBreakpoint([])).toEqual([])
  })

  it('marks the system prompt and rolls ONE breakpoint along the transcript (never more than 2 in total)', async () => {
    const { tool } = fakeTool('read')
    const { model, calls } = scriptedModel([
      { toolCalls: [{ name: 'read', args: {} }] },
      { toolCalls: [{ name: 'read', args: {} }] },
      { toolCalls: [{ name: 'read', args: {} }] },
      { text: 'done' },
    ])
    const agent = createAciraAgent({ ...base, model, tools: [tool], dispatch: fakeDispatch(), provider: { kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    for (const [i, call] of calls.entries()) {
      const prompt = call.prompt as any[]
      const system = prompt.find((m) => m.role === 'system')
      expect(marked(system), `step ${i} system`).toBe(true)
      expect(prompt.filter(marked).length, `step ${i} total breakpoints`).toBeLessThanOrEqual(2)
      expect(marked(prompt.at(-1)), `step ${i} last message`).toBe(true)
    }
  })

  it('the real Anthropic provider serializes both breakpoints as cache_control in the request body', async () => {
    const { createLanguageModel } = await import('../../src/providers')
    let body: any
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      return new Response('{"error":{"message":"stop here"}}', { status: 401 })
    }) as unknown as typeof fetch
    const key = 'sk-ant-test-0000000000000000'
    const { tool } = fakeTool('read')
    const agent = createAciraAgent({
      ...base,
      system: 'You are Acira. '.repeat(50),
      model: createLanguageModel({ id: 'a', kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: key }, { fetch: fetchImpl }),
      tools: [tool],
      dispatch: fakeDispatch(),
      provider: { kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: key },
    })
    await agent.generate({ prompt: 'hello there' }) // 401 -> returns an error result; we only need the request
    expect(Array.isArray(body.system)).toBe(true)
    expect(body.system.at(-1).cache_control).toEqual({ type: 'ephemeral' })
    const last = body.messages.at(-1)
    const lastBlock = Array.isArray(last.content) ? last.content.at(-1) : undefined
    expect(lastBlock?.cache_control).toEqual({ type: 'ephemeral' })
    expect(JSON.stringify(body).match(/cache_control/g)!.length).toBe(2)
    expect(body.tools[0].name).toBe('read')
  })

  it('is off for other providers and when promptCaching:false', async () => {
    for (const [provider, extra] of [
      [{ kind: 'openai', model: 'gpt-5.6', apiKey: 'k' }, {}],
      [{ kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' }, { promptCaching: false }],
    ] as const) {
      const { model, calls } = scriptedModel([{ text: 'x' }])
      const agent = createAciraAgent({ ...base, model, tools: [], dispatch: fakeDispatch(), provider: provider as any, ...extra })
      await agent.generate({ prompt: 'p' })
      expect((calls[0].prompt as any[]).some(marked)).toBe(false)
    }
  })

  it('batches old-output pruning when caching (so the cached prefix survives most steps)', async () => {
    const { tool } = fakeTool('snapshot')
    const dispatch = fakeDispatch(() => okResult({ text: 'S'.repeat(5000) }))
    const script = [
      ...Array.from({ length: 6 }, (_, i) => ({ toolCalls: [{ name: 'snapshot', args: { q: String(i) } }] })),
      { text: 'done' },
    ]
    const stubsPerStep = async (provider: any) => {
      const { model, calls } = scriptedModel(script)
      const agent = createAciraAgent({ ...base, model, tools: [tool], dispatch, provider, wrapUpStep: false, budget: { maxSteps: 20 } })
      await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
      return calls.map((c) => toolOutputsInPrompt(c.prompt as any[]).filter((o) => /Earlier snapshot result omitted/.test(o.output.value)).length)
    }
    const cached = await stubsPerStep({ kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' })
    const plain = await stubsPerStep({ kind: 'openai', model: 'gpt-5.6', apiKey: 'k' })
    // Without caching old results are stubbed as soon as they fall out of the window; with caching only in batches.
    expect(cached.at(-1)).toBeGreaterThan(0)
    expect(plain.at(-1)).toBeGreaterThanOrEqual(cached.at(-1)!)
    expect(cached.some((n, i) => i > 0 && n === cached[i - 1])).toBe(true) // at least one step reused the same pruned prefix
  })
})

describe('vision fallback', () => {
  const screenshotTool = (withAnnotate: boolean): AciraTool => ({
    name: 'screenshot',
    description: 'Screenshot of the tab.',
    inputSchema: z.object({ tab: z.string().optional(), ...(withAnnotate ? { annotate: z.boolean().optional() } : {}) }).strict(),
    effect: 'read',
    facts: (async () => ({ tool: 'screenshot', kind: 'screenshot', effect: 'read' })) as any,
    run: (async () => okResult('x')) as any,
  })

  it('visionModeFor: annotated only when the tool has an annotate argument and the model can see', () => {
    expect(visionModeFor([screenshotTool(true)], true)).toBe('annotated')
    expect(visionModeFor([screenshotTool(false)], true)).toBe('screenshot')
    expect(visionModeFor([screenshotTool(true)], false)).toBe('none')
    expect(visionModeFor([fakeTool('snapshot').tool], true)).toBe('none')
  })

  it('a non-vision model never gets the screenshot tool (auto-disabled); a vision model does', async () => {
    const tools = [fakeTool('snapshot').tool, screenshotTool(true)]
    const mk = async (provider: any) => {
      const { model, calls } = scriptedModel([{ text: 'x' }])
      const agent = createAciraAgent({ ...base, model, tools, dispatch: fakeDispatch(), provider })
      await agent.generate({ prompt: 'p' })
      return { agent, offered: ((calls[0].tools as any[]) ?? []).map((t) => t.name) }
    }
    const blind = await mk({ kind: 'ollama', model: 'qwen3:14b' })
    expect(blind.agent.vision).toBe('none')
    expect(blind.offered).not.toContain('screenshot')
    const sighted = await mk({ kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' })
    expect(sighted.agent.vision).toBe('annotated')
    expect(sighted.offered).toContain('screenshot')
    // explicit override: a local VISION model (e.g. qwen2.5-vl) can be declared
    const { model, calls } = scriptedModel([{ text: 'x' }])
    const vl = createAciraAgent({ ...base, model, tools, dispatch: fakeDispatch(), provider: { kind: 'ollama', model: 'qwen2.5vl:7b' }, supportsImages: true })
    await vl.generate({ prompt: 'p' })
    expect(vl.vision).toBe('annotated')
    expect(((calls[0].tools as any[]) ?? []).map((t) => t.name)).toContain('screenshot')
  })

  it('the system prompt only mentions the fallback when it exists', () => {
    const names = ['snapshot', 'act', 'screenshot']
    const annotated = buildSystemPrompt({ toolNames: names, vision: 'annotated' })
    expect(annotated).toContain('annotate:true')
    expect(annotated).toMatch(/element_not_interactable/)
    expect(annotated).toMatch(/cannot click by position/)
    const plain = buildSystemPrompt({ toolNames: names, vision: 'screenshot' })
    expect(plain).not.toContain('annotate:true')
    expect(plain).toMatch(/call screenshot to look at the page/)
    expect(buildSystemPrompt({ toolNames: names })).not.toMatch(/call screenshot/)
    expect(buildSystemPrompt({ toolNames: ['snapshot', 'act'], vision: 'annotated' })).not.toContain('annotate:true') // no tool
    expect(buildSystemPrompt({ toolNames: names, vision: 'annotated', compact: true })).toContain('annotate:true')
  })

  const stuck = (code: any): ToolResult => ({ ok: false, delivery: 'not_sent', code, message: 'nope', retryable: false })

  it('after two stuck failures in a row the error tells a vision model to look (annotate) and a blind model to re-snapshot', async () => {
    const run = async (provider: any) => {
      const act = fakeTool('act', 'write')
      const dispatch = fakeDispatch(() => stuck('element_not_interactable'))
      const { model, calls } = scriptedModel([
        { toolCalls: [{ name: 'act', args: { q: 'a' } }] },
        { toolCalls: [{ name: 'act', args: { q: 'b' } }] },
        { text: 'giving up' },
      ])
      const agent = createAciraAgent({ ...base, model, tools: [act.tool, screenshotTool(true)], dispatch, provider })
      await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
      const outs = toolOutputsInPrompt(calls.at(-1)!.prompt as any[]).map((o) => o.output.value as string)
      return outs
    }
    const sighted = await run({ kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' })
    expect(sighted[0]).not.toMatch(/in a row/) // first failure: no hint yet
    expect(sighted[1]).toMatch(/2 times in a row/)
    expect(sighted[1]).toContain('annotate:true')
    const blind = await run({ kind: 'ollama', model: 'qwen3:14b' })
    expect(blind[1]).toMatch(/2 times in a row/)
    expect(blind[1]).not.toMatch(/screenshot/)
    expect(blind[1]).toMatch(/fresh snapshot/)
  })

  it('a success on act resets the streak', async () => {
    const act = fakeTool('act', 'write')
    let n = 0
    const dispatch = fakeDispatch(() => (++n === 2 ? okResult('clicked') : stuck('stale_ref')))
    const { model, calls } = scriptedModel([
      { toolCalls: [{ name: 'act', args: { q: '1' } }] },
      { toolCalls: [{ name: 'act', args: { q: '2' } }] },
      { toolCalls: [{ name: 'act', args: { q: '3' } }] },
      { text: 'ok' },
    ])
    const agent = createAciraAgent({ ...base, model, tools: [act.tool], dispatch, provider: { kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const outs = toolOutputsInPrompt(calls.at(-1)!.prompt as any[]).map((o) => String(o.output.value))
    expect(outs.some((v) => /in a row/.test(v))).toBe(false)
  })
})

describe('per-role default models (actor vs investigator)', () => {
  it('investigator gets the cheap fast model where the provider has one, else the actor model', () => {
    expect(defaultModelFor('anthropic')?.id).toBe('claude-sonnet-5-5')
    expect(defaultModelFor('anthropic', 'investigator')?.id).toBe('claude-haiku-5-5')
    expect(defaultModelFor('openai', 'investigator')?.id).toBe('gpt-5.4-mini')
    expect(defaultModelFor('google', 'investigator')?.id).toBe('gemini-3.5-flash-lite')
    expect(defaultModelFor('google')?.id).toBe('gemini-3.5-flash')
    // no distinct cheap model: reuse the actor's
    expect(defaultModelFor('openrouter', 'investigator')?.id).toBe(defaultModelFor('openrouter')?.id)
    expect(defaultModelFor('ollama', 'investigator')?.id).toBe(defaultModelFor('ollama')?.id)
  })

  it('previous_result: the monitoring line appears only when that tool exists', () => {
    expect(buildSystemPrompt({ toolNames: ['snapshot', 'previous_result'] })).toContain('call previous_result first and report only what changed since then')
    expect(buildSystemPrompt({ toolNames: ['snapshot'] })).not.toContain('previous_result')
    expect(buildSystemPrompt({ toolNames: ['snapshot', 'previous_result'], compact: true })).toContain('previous_result')
  })
})
