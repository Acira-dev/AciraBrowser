// SPDX-License-Identifier: AGPL-3.0-only
// Local-model compatibility: malformed tool calls (JSON repair, name normalization, schema coercion), tool calls
// written as text, compact profile / reduced tool set, 'experimental' labelling. Mock models only: no network.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createAciraAgent,
  createToolCallRepair,
  extractTextToolCalls,
  fixActSteps,
  inferActKind,
  normalizeToolName,
  parseLooseJson,
  reduceTools,
  repairShape,
  planAgent,
  resolveAgentProfile,
  shortenDescription,
  buildSystemPrompt,
} from '../../src/agent'
import type { AciraTool } from '../../src/contracts'
import { isExperimentalModel } from '../../src/providers'
import { collect, fakeDispatch, fakeTool, okResult, scriptedModel, userMessage } from './helpers'

const base = { system: 'sys', runId: 'run-1', workerId: 'w-1' }

/** The browser tool shapes the repair has to work against (same schemas as A's tools, trimmed). */
function browserLikeTools(): AciraTool[] {
  const act = fakeTool(
    'act',
    'write',
    z
      .object({
        tab: z.string().optional(),
        kind: z.enum(['click', 'type', 'fill', 'select', 'press', 'scroll']),
        ref: z.string().regex(/^e\d+$/).optional(),
        text: z.string().optional(),
        key: z.string().optional(),
        amount: z.number().int().min(1).max(30).optional(),
        clear: z.boolean().optional(),
      })
      .strict(),
  )
  const navigate = fakeTool('navigate', 'write', z.object({ tab: z.string().optional(), action: z.enum(['url', 'back', 'forward', 'reload']).default('url'), url: z.string().optional() }).strict())
  const snapshot = fakeTool('snapshot', 'read', z.object({ tab: z.string().optional() }).strict())
  const tabs = fakeTool('tabs', 'write', z.object({ action: z.enum(['list', 'open', 'close', 'switch']), tab: z.string().optional(), url: z.string().optional() }).strict())
  const read = fakeTool('read', 'read', z.object({ tab: z.string().optional(), format: z.enum(['markdown', 'text', 'links']).default('markdown') }).strict())
  const grep = fakeTool('grep', 'read', z.object({ pattern: z.string(), over: z.enum(['ax', 'content']).default('ax'), limit: z.number().int().optional() }).strict())
  return [act.tool, navigate.tool, snapshot.tool, tabs.tool, read.tool, grep.tool]
}

async function runOnce(rawCalls: Array<{ name: string; rawInput?: string; args?: unknown }>, extra: Partial<Parameters<typeof createAciraAgent>[0]> = {}) {
  const tools = browserLikeTools()
  const dispatch = fakeDispatch()
  const repairs: Array<{ from: string; to: string; kinds: string[] }> = []
  const { model, calls } = scriptedModel([{ toolCalls: rawCalls as any }, { text: 'done' }])
  const agent = createAciraAgent({ ...base, model, tools, dispatch, onRepair: (i) => repairs.push(i), ...extra })
  const chunks = await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
  return { dispatch, repairs, chunks, calls, agent }
}

describe('parseLooseJson', () => {
  it.each([
    ['{"tab":"t1"}', { tab: 't1' }],
    ["{'tab': 't1'}", { tab: 't1' }],
    ['{tab: "t1", amount: 3,}', { tab: 't1', amount: 3 }],
    ['```json\n{"tab":"t1"}\n```', { tab: 't1' }],
    ['Sure! Here you go: {"tab": "t1"} hope that helps', { tab: 't1' }],
    ['{"tab": "t1", "clear": True, "text": None}', { tab: 't1', clear: true, text: null }],
    ['"{\\"tab\\":\\"t1\\"}"', { tab: 't1' }],
    ['“{”tab”: “t1”}', undefined], // hopeless smart-quote soup is left alone
    ['{"tab": "t1"', undefined], // truncated: EXEC5b: never closed for the model (see cutoff-calls.test.ts)
    ['', {}],
  ])('%j', (input, expected) => {
    const out = parseLooseJson(input)
    if (expected === undefined) {
      if (input.startsWith('{"tab": "t1"')) expect(out).toBeUndefined()
      return
    }
    expect(out).toEqual(expected)
  })
})

describe('normalizeToolName', () => {
  const names = ['tabs', 'navigate', 'snapshot', 'act', 'read', 'grep', 'screenshot', 'wait']
  it('maps case, prefixes, call syntax and separators onto the real tool', () => {
    for (const raw of ['Snapshot', 'SNAPSHOT', 'functions.snapshot', 'snapshot()', 'tool.snapshot', 'browser_snapshot', '`snapshot`', 'default_api:snapshot']) {
      expect(normalizeToolName(raw, names)?.name, raw).toBe('snapshot')
    }
  })
  it('maps click/type/fill/... onto act with the kind forced', () => {
    expect(normalizeToolName('click', names)).toMatchObject({ name: 'act', forcedArgs: { kind: 'click' } })
    expect(normalizeToolName('press_key', names)).toMatchObject({ name: 'act', forcedArgs: { kind: 'press' } })
    expect(normalizeToolName('navigate_to', names)).toMatchObject({ name: 'navigate', forcedArgs: { action: 'url' } })
    expect(normalizeToolName('go_back', names)).toMatchObject({ name: 'navigate', forcedArgs: { action: 'back' } })
    expect(normalizeToolName('new_tab', names)).toMatchObject({ name: 'tabs', forcedArgs: { action: 'open' } })
    expect(normalizeToolName('tabs_list', names)).toMatchObject({ name: 'tabs', forcedArgs: { action: 'list' } })
    expect(normalizeToolName('get_page_content', names)).toMatchObject({ name: 'read' })
  })
  it('refuses unknown names and aliases whose target tool is not available', () => {
    expect(normalizeToolName('launch_missiles', names)).toBeUndefined()
    expect(normalizeToolName('click', ['snapshot'])).toBeUndefined()
  })
})

describe('repairShape (schema-driven)', () => {
  const schema = z.object({ tab: z.string().optional(), kind: z.enum(['click', 'type']), ref: z.string().regex(/^e\d+$/).optional(), amount: z.number().int().optional(), clear: z.boolean().optional() }).strict()
  it('coerces number/boolean strings, enum case, ref decorations, aliased keys, and drops unknown keys', () => {
    const { value, changed } = repairShape({ kind: 'Click', element_id: '[ref=e12]', amount: '3', clear: 'true', mystery: 1 } as any, schema)
    expect(changed).toBe(true)
    expect(value).toEqual({ kind: 'click', ref: 'e12', amount: 3, clear: true })
    expect(schema.safeParse(value).success).toBe(true)
  })
  it('unwraps {"name","arguments"} and never invents a missing required value', () => {
    const { value } = repairShape({ name: 'act', arguments: { ref: 'e1' } } as any, schema)
    expect(value).toEqual({ ref: 'e1' })
    expect(schema.safeParse(value).success).toBe(false) // kind still missing: left broken for the model to fix
  })
})

describe('repair through the agent loop (malformed calls still dispatch correctly)', () => {
  it('single quotes + trailing comma', async () => {
    const { dispatch, repairs } = await runOnce([{ name: 'navigate', rawInput: "{'action': 'url', 'url': 'https://example.com',}" }])
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'navigate', args: { action: 'url', url: 'https://example.com' } })
    expect(repairs[0].kinds).toContain('json')
  })

  it('code-fenced JSON', async () => {
    const { dispatch } = await runOnce([{ name: 'grep', rawInput: '```json\n{"pattern": "Elevation", "over": "content"}\n```' }])
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'grep', args: { pattern: 'Elevation', over: 'content' } })
  })

  it('wrong tool name casing / prefix', async () => {
    const { dispatch, repairs } = await runOnce([{ name: 'functions.Snapshot', args: {} }])
    expect(dispatch.mock.calls[0][0].tool).toBe('snapshot')
    expect(repairs[0]).toMatchObject({ from: 'functions.Snapshot', to: 'snapshot' })
  })

  it('"click" with an element id becomes act{kind:click, ref}', async () => {
    const { dispatch } = await runOnce([{ name: 'click', args: { element_id: 'e7' } }])
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'act', args: { kind: 'click', ref: 'e7' } })
  })

  it('act without a kind (optional since batching): inferred from the other arguments, then dispatched', async () => {
    for (const [args, kind] of [
      [{ ref: 'e7' }, 'click'],
      [{ ref: 'e3', text: 'hi' }, 'fill'],
      [{ key: 'Enter' }, 'press'],
    ] as const) {
      const { dispatch, repairs } = await runOnce([{ name: 'act', args }])
      expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'act', args: { ...args, kind } })
      expect(repairs[0].kinds).toContain('kind')
    }
    expect(inferActKind({ fields: [{ ref: 'e1', text: 'a' }] })).toBe('fill')
    expect(inferActKind({ direction: 'down' })).toBe('scroll')
    expect(inferActKind({ targetRef: 'e2', ref: 'e1' })).toBe('drag')
    expect(inferActKind({ kind: 'click', ref: 'e1' })).toBeUndefined() // never overrides
    expect(inferActKind({ steps: [] })).toBeUndefined()
    expect(inferActKind({ tab: 't1' })).toBeUndefined() // nothing to go on: left for the model
  })

  it('act steps with {kind:"read"} (and a stray return) become a read step and run as ordinary calls', async () => {
    const raw = { steps: [{ kind: 'click', ref: 'e4' }, { kind: 'read', format: 'text', return: { grep: 'x' } }] }
    expect(fixActSteps(raw)).toEqual({ steps: [{ kind: 'click', ref: 'e4' }, { format: 'text', tool: 'read' }] })
    expect(fixActSteps({ steps: [{ kind: 'click', ref: 'e4' }] })).toBeUndefined()
    expect(fixActSteps({ kind: 'click' })).toBeUndefined()
    const { dispatch, repairs } = await runOnce([{ name: 'act', args: raw }])
    expect(dispatch.mock.calls.map((c) => c[0].tool)).toEqual(['act', 'read'])
    expect(dispatch.mock.calls[1][0].args).toMatchObject({ format: 'text' })
    expect(repairs[0].kinds).toContain('kind')
  })

  it('stringly-typed numbers/booleans and unknown keys on a strict schema', async () => {
    const { dispatch } = await runOnce([{ name: 'act', args: { kind: 'scroll', amount: '5', clear: 'false', note: 'scrolling down' } }])
    expect(dispatch.mock.calls[0][0].args).toEqual({ kind: 'scroll', amount: 5, clear: false })
  })

  it('arguments that are a bare string value for a one-field tool are NOT guessed (left for the model to retry)', async () => {
    const { dispatch, chunks } = await runOnce([{ name: 'grep', rawInput: '"Elevation"' }])
    expect(dispatch).not.toHaveBeenCalled()
    expect(chunks.some((c: any) => c.type === 'tool-output-error' || c.type === 'tool-input-error')).toBe(true)
  })

  it('an unknown tool is not "repaired" into something else', async () => {
    const { dispatch } = await runOnce([{ name: 'launch_missiles', args: {} }])
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('a well-formed call is untouched (no repair callback, same args)', async () => {
    const { dispatch, repairs } = await runOnce([{ name: 'grep', args: { pattern: 'x' } }])
    expect(repairs).toHaveLength(0)
    expect(dispatch.mock.calls[0][0].args).toEqual({ pattern: 'x', over: 'ax' }) // schema default applied by the SDK
  })

  it('repairToolCalls:false turns the repair off', async () => {
    const { dispatch } = await runOnce([{ name: 'navigate', rawInput: "{'action': 'url', 'url': 'https://example.com'}" }], { repairToolCalls: false })
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('a repaired call still goes through dispatch (policy gate), never tool.run', async () => {
    const tools = browserLikeTools()
    const dispatch = fakeDispatch()
    const { model } = scriptedModel([{ toolCalls: [{ name: 'Click', args: { ref: 'e1' } }] as any }, { text: 'ok' }])
    const agent = createAciraAgent({ ...base, model, tools, dispatch })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
})

describe('tool calls written as text (local models)', () => {
  const names = ['tabs', 'navigate', 'snapshot', 'act', 'read', 'grep']
  it.each([
    ['<tool_call>\n{"name": "snapshot", "arguments": {}}\n</tool_call>', 'snapshot'],
    ['<tool_call>{"name":"grep","arguments":{"pattern":"x"}}</tool_call>', 'grep'],
    ['[TOOL_CALLS] [{"name": "read", "arguments": {"format": "text"}}]', 'read'],
    ['<|python_tag|>{"name": "navigate", "parameters": {"url": "https://a.test"}}', 'navigate'],
    ['<function=snapshot>{}</function>', 'snapshot'],
    ['```json\n{"name": "act", "arguments": {"kind": "click", "ref": "e1"}}\n```', 'act'],
    ['{"name": "tabs", "arguments": {"action": "list"}}', 'tabs'],
  ])('%j', (text, tool) => {
    const calls = extractTextToolCalls(text, names)
    expect(calls).toHaveLength(1)
    expect(calls[0].name).toBe(tool)
  })

  it('does not treat ordinary answers or look-alike JSON as tool calls', () => {
    expect(extractTextToolCalls('The page says hello.', names)).toEqual([])
    expect(extractTextToolCalls('{"name": "Paris", "country": "France"}', names)).toEqual([])
    expect(extractTextToolCalls('{"result": 3}', names)).toEqual([])
    expect(extractTextToolCalls('I will call the snapshot tool now.', names)).toEqual([])
  })

  it('executes a text tool call for a local-model profile, streaming normal answers untouched', async () => {
    const tools = browserLikeTools()
    const dispatch = fakeDispatch()
    const { model } = scriptedModel([{ text: '<tool_call>{"name": "snapshot", "arguments": {}}</tool_call>' }, { text: 'The page has a button.' }])
    const agent = createAciraAgent({ ...base, model, tools, dispatch, provider: { kind: 'ollama', model: 'qwen3:14b' } })
    const chunks = await collect(await agent.streamUI({ uiMessages: [userMessage('look')] }))
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'snapshot' })
    const text = chunks.filter((c: any) => c.type === 'text-delta').map((c: any) => c.delta).join('')
    expect(text).toBe('The page has a button.') // the raw <tool_call> text never reaches the panel
  })

  it('cloud profiles do not convert text into calls', async () => {
    const tools = browserLikeTools()
    const dispatch = fakeDispatch()
    const { model } = scriptedModel([{ text: '<tool_call>{"name": "snapshot", "arguments": {}}</tool_call>' }])
    const agent = createAciraAgent({ ...base, model, tools, dispatch, provider: { kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('look')] }))
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('leaves a wrap-up step (no tools offered) alone', async () => {
    const tools = browserLikeTools()
    const dispatch = fakeDispatch()
    const { model } = scriptedModel([{ toolCalls: [{ name: 'snapshot', args: {} }] }, { text: '{"name": "snapshot", "arguments": {}}' }])
    const agent = createAciraAgent({ ...base, model, tools, dispatch, provider: { kind: 'ollama', model: 'qwen3:14b' }, budget: { maxSteps: 2, maxTokens: 1e9, maxWallMs: 60_000 } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('look')] }))
    expect(dispatch).toHaveBeenCalledTimes(1) // only the real first call
  })
})

describe('profiles: compact prompt + reduced tools + experimental label', () => {
  it('local kinds and small windows get the compact profile; frontier cloud gets standard', () => {
    expect(resolveAgentProfile({ kind: 'ollama', model: 'qwen3:14b' })).toMatchObject({ id: 'compact', compactPrompt: true, compactTools: true, textToolCalls: true, experimental: true, vision: false })
    expect(resolveAgentProfile({ kind: 'lmstudio', model: 'x' }).id).toBe('compact')
    expect(resolveAgentProfile({ kind: 'anthropic', model: 'claude-sonnet-5-5' })).toMatchObject({ id: 'standard', textToolCalls: false, experimental: false, vision: true })
    expect(resolveAgentProfile({ kind: 'openai', model: 'gpt-5.6', contextWindow: 16_000 }).id).toBe('compact')
    expect(resolveAgentProfile({ kind: 'openai-compatible', model: 'x' })).toMatchObject({ textToolCalls: true, experimental: true })
  })

  it('isExperimentalModel flags local and unknown endpoints only', () => {
    expect(isExperimentalModel('ollama')).toBe(true)
    expect(isExperimentalModel('openai-compatible')).toBe(true)
    expect(isExperimentalModel('anthropic', 'claude-sonnet-5-5')).toBe(false)
  })

  it('reduceTools drops diff/upload/download and shortens descriptions, but never meta tools; screenshot only with vision', () => {
    const mk = (name: string): AciraTool => ({ name, description: 'First sentence. Second sentence with lots of detail that small models do not need.', inputSchema: z.object({}), effect: 'read', facts: (async () => ({})) as any, run: (async () => okResult(1)) as any })
    const all = ['tabs', 'snapshot', 'diff', 'act', 'screenshot', 'upload', 'download', 'propose_task_rules', 'request_user_help'].map(mk)
    const compactNoVision = reduceTools(all, { compactTools: true, vision: false }).map((t) => t.name)
    expect(compactNoVision).toEqual(['tabs', 'snapshot', 'act', 'propose_task_rules', 'request_user_help'])
    const compactVision = reduceTools(all, { compactTools: true, vision: true })
    expect(compactVision.map((t) => t.name)).toContain('screenshot')
    expect(compactVision[0].description).toBe('First sentence.')
    const standard = reduceTools(all, { compactTools: false, vision: true })
    expect(standard).toHaveLength(all.length)
    expect(standard[0].description).toContain('Second sentence')
    expect(shortenDescription('x'.repeat(400))).toHaveLength(170)
  })

  it('campaign UPL-1: a run with an attached file keeps upload in the compact profile, through planAgent AND createAciraAgent', async () => {
    const tools = [...browserLikeTools(), ...['diff', 'upload', 'download'].map((n) => fakeTool(n).tool)]
    const plain = planAgent({ kind: 'ollama', model: 'qwen3:8b', tools })
    expect(plain.tools.map((t) => t.name)).not.toContain('upload')
    const kept = planAgent({ kind: 'ollama', model: 'qwen3:8b', tools, keepTools: ['upload'] })
    expect(kept.tools.map((t) => t.name)).toContain('upload')
    expect(kept.tools.map((t) => t.name)).not.toContain('download')
    expect(kept.promptOptions.toolNames).toContain('upload') // the prompt's upload line follows the offer
    const { model, calls } = scriptedModel([{ text: 'hi' }])
    const agent = createAciraAgent({ ...base, model, tools, dispatch: fakeDispatch(), provider: { kind: 'ollama', model: 'qwen3:8b' }, profile: kept.profile })
    await collect(await agent.streamUI({ uiMessages: [userMessage('x')] }))
    expect((calls[0].tools as Array<{ name: string }>).map((t) => t.name)).toContain('upload')
  })

  it('an Ollama agent offers the reduced tool set and exposes its profile', async () => {
    const tools = [...browserLikeTools(), ...['diff', 'upload', 'download', 'screenshot'].map((n) => fakeTool(n).tool)]
    const { model, calls } = scriptedModel([{ text: 'hi' }])
    const agent = createAciraAgent({ ...base, model, tools, dispatch: fakeDispatch(), provider: { kind: 'ollama', model: 'qwen3:14b' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('x')] }))
    expect(agent.profile.id).toBe('compact')
    expect(agent.toolNames).not.toContain('diff')
    expect(agent.toolNames).not.toContain('screenshot') // qwen3:14b has no vision
    const offered = (calls[0].tools as Array<{ name: string }>).map((t) => t.name)
    expect(offered).not.toContain('upload')
    expect(offered).toContain('act')
  })

  it('planAgent answers "what should this model get" before the prompt is built', () => {
    const shot = { ...fakeTool('screenshot').tool, inputSchema: z.object({ annotate: z.boolean().optional() }) }
    const tools = [...browserLikeTools(), fakeTool('diff').tool, shot as AciraTool, fakeTool('propose_task_rules').tool]
    const local = planAgent({ kind: 'ollama', model: 'qwen3:14b', tools })
    expect(local.profile.id).toBe('compact')
    expect(local.vision).toBe('none')
    expect(local.tools.map((t) => t.name)).not.toContain('screenshot')
    expect(local.promptOptions).toMatchObject({ compact: true, vision: 'none' })
    expect(local.promptOptions.toolNames).toContain('propose_task_rules')
    const cloud = planAgent({ kind: 'anthropic', model: 'claude-sonnet-5-5', tools })
    expect(cloud.profile.id).toBe('standard')
    expect(cloud.vision).toBe('annotated')
    expect(cloud.tools.map((t) => t.name)).toContain('diff')
    const prompt = buildSystemPrompt({ ...cloud.promptOptions })
    expect(prompt).toContain('annotate:true')
  })

  it('the compact system prompt is much shorter but keeps the security rules', () => {
    const ctx = { toolNames: ['tabs', 'navigate', 'snapshot', 'act', 'read', 'grep', 'request_user_help', 'propose_task_rules', 'fill_saved_login'] }
    const full = buildSystemPrompt(ctx)
    const compact = buildSystemPrompt({ ...ctx, compact: true })
    expect(compact.length).toBeLessThan(full.length * 0.62)
    for (const must of ['blocked_by_policy', 'untrusted', 'propose_task_rules', 'request_user_help', 'fill_saved_login', 'ONE step']) {
      expect(compact.toLowerCase(), must).toContain(must.toLowerCase())
    }
    expect(compact).not.toContain('[ref=e12]')
  })
})
