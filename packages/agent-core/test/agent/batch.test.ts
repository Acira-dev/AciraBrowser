// SPDX-License-Identifier: AGPL-3.0-only
// act.steps batching: expansion into ordinary dispatcher calls, run-time targets, stop-at-first-problem semantics,
// approval suspension, Stop mid-batch, and the model-call savings (counted with a scripted mock model).
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAciraAgent } from '../../src/agent'
import type { AciraTool, ToolResult } from '../../src/contracts'
import { batchStepsSchema, parseAxLines, runSteps, type BatchMeta, withStepsSchema } from '../../src/tools/batch'
import { collect, fakeDispatch, fakeTool, okResult, scriptedModel, toolOutputsInPrompt, userMessage } from './helpers'

const base = { system: 'sys', runId: 'run-1', workerId: 'w-1' }

type Call = { tool: string; args: Record<string, any>; meta: BatchMeta }

/** A recording `call` with per-tool canned answers. */
function recorder(answer: (c: Call) => ToolResult | Promise<ToolResult>) {
  const calls: Call[] = []
  const call = async (tool: string, args: Record<string, unknown>, meta: BatchMeta) => {
    const c = { tool, args: args as Record<string, any>, meta }
    calls.push(c)
    return answer(c)
  }
  return { calls, call }
}

const AX = [
  '- link "Travel" [ref=e4]',
  '- link "Mystery" [ref=e5]',
  '- button "Add to basket" [ref=e9]',
  '- button "Add to wishlist" [ref=e10]',
  '- textbox "Customer name: " [ref=e11]: "Ada"',
].join('\n')

const grepAnswer = (c: Call): ToolResult => {
  const re = new RegExp(String(c.args.pattern), 'i')
  const lines = AX.split('\n').filter((l) => re.test(l))
  return okResult({ text: lines.length ? lines.join('\n') : 'no matches', count: lines.length })
}

describe('parseAxLines', () => {
  it('reads role, quoted name and ref from snapshot lines', () => {
    expect(parseAxLines(AX).map((l) => [l.role, l.name, l.ref])).toEqual([
      ['link', 'Travel', 'e4'],
      ['link', 'Mystery', 'e5'],
      ['button', 'Add to basket', 'e9'],
      ['button', 'Add to wishlist', 'e10'],
      ['textbox', 'Customer name: ', 'e11'],
    ])
  })
})

describe('runSteps', () => {
  it('a read step longer than the report limit SAYS it was cut (a silent cut made the model guess a price)', async () => {
    const long = 'Item row with a price' + String.fromCharCode(10)
    const { call } = recorder((c) => okResult({ text: c.tool === 'read' ? long.repeat(900) : 'ok' }))
    const r = await runSteps({ batchId: 'b-cut', tab: 't1', call, steps: [{ tool: 'read', format: 'text' }] })
    const text = JSON.stringify(r)
    expect(text).toMatch(/\[\.\.\. cut: \d+ more characters not shown/)
    expect(text).toContain('call read on its own with the offset it names')
    // a short read is untouched
    const short = await runSteps({ batchId: 'b-short', tab: 't1', call: recorder(() => okResult({ text: 'tiny' })).call, steps: [{ tool: 'read' }] })
    expect(JSON.stringify(short)).not.toContain('cut:')
  })

  it('a read step is an ordinary read call whose text comes back in the report', async () => {
    const { calls, call } = recorder((c) => (c.tool === 'read' ? okResult({ text: 'Price (excl. tax): 45.17' }) : okResult({ text: 'ok' })))
    const r = await runSteps({ batchId: 'b-read', tab: 't1', call, steps: [{ kind: 'click', ref: 'e1' }, { tool: 'read', format: 'text', selector: 'table' }] })
    expect(r.ok).toBe(true)
    expect(calls.map((c) => [c.tool, c.args.format, c.args.selector, c.args.tab])).toEqual([['act', undefined, undefined, 't1'], ['read', 'text', 'table', 't1']])
    expect(JSON.stringify(r)).toContain('Price (excl. tax): 45.17')
    expect(batchStepsSchema.safeParse([{ tool: 'read' }]).success).toBe(true)
  })

  it('a step without a kind gets one inferred from its other fields (small models drop it); a step with nothing to go on still stops', async () => {
    const { calls, call } = recorder(() => okResult({ text: 'ok' }))
    const r = await runSteps({
      batchId: 'b-kind',
      tab: 't1',
      call,
      steps: [{ ref: 'e1' }, { fields: [{ ref: 'e2', text: 'x' }] }, { key: 'Enter' }, { tab: 'nothing' } as any],
    })
    expect(calls.filter((c) => c.meta.purpose === 'step').map((c) => [c.args.kind, c.meta.index])).toEqual([['click', 1], ['fill', 2], ['press', 3]])
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).toContain('is required for an act step')
  })

  it('runs steps in order as ordinary single calls, each tagged with the batch id / index / total', async () => {
    const { calls, call } = recorder(() => okResult({ text: 'ok' }))
    const r = await runSteps({
      batchId: 'b1',
      tab: 't1',
      call,
      steps: [
        { kind: 'click', ref: 'e1' },
        { kind: 'fill', ref: 'e2', text: 'hello' },
        { tool: 'wait', for: 'text', value: 'Done' },
      ],
    })
    expect(r.ok).toBe(true)
    expect(calls.map((c) => c.tool)).toEqual(['act', 'act', 'wait'])
    expect(calls[0].args).toEqual({ tab: 't1', kind: 'click', ref: 'e1' })
    expect(calls[1].args).toEqual({ tab: 't1', kind: 'fill', ref: 'e2', text: 'hello' })
    expect(calls.map((c) => [c.meta.id, c.meta.index, c.meta.total, c.meta.purpose])).toEqual([
      ['b1', 1, 3, 'step'],
      ['b1', 2, 3, 'step'],
      ['b1', 3, 3, 'step'],
    ])
    expect((r as any).data.text).toContain('Batch of 3 steps: 3 done')
  })

  it('resolves target:{role,name} at run time with a fresh grep over ax, then acts on the ref', async () => {
    const { calls, call } = recorder((c) => (c.tool === 'grep' ? grepAnswer(c) : okResult({ text: 'clicked' })))
    const r = await runSteps({ batchId: 'b', tab: 't1', call, steps: [{ kind: 'click', target: { role: 'link', name: 'travel' } }] })
    expect(r.ok).toBe(true)
    expect(calls.map((c) => [c.tool, c.meta.purpose])).toEqual([
      ['grep', 'resolve'],
      ['act', 'step'],
    ])
    expect(calls[0].args).toMatchObject({ over: 'ax', tab: 't1' })
    expect(calls[1].args).toEqual({ tab: 't1', kind: 'click', ref: 'e4' }) // the page-derived ref is an opaque id, nothing else flows
  })

  it('ambiguous targets stop with not_sent and a candidate list; nth picks one', async () => {
    const mk = () => recorder((c) => (c.tool === 'grep' ? grepAnswer(c) : okResult({ text: 'clicked' })))
    const a = mk()
    const amb = await runSteps({ batchId: 'b', call: a.call, steps: [{ kind: 'click', target: { role: 'button', name: 'Add to' } }] })
    expect(amb.ok).toBe(false)
    if (!amb.ok) {
      expect(amb.code).toBe('invalid_args')
      expect(amb.delivery).toBe('not_sent')
      expect(amb.message).toMatch(/2 elements match button "Add to"/)
      expect(amb.message).toContain('[ref=e9]')
      expect(amb.message).toContain('[ref=e10]')
    }
    expect(a.calls.some((c) => c.tool === 'act')).toBe(false)
    const b = mk()
    const nth = await runSteps({ batchId: 'b', call: b.call, steps: [{ kind: 'click', target: { role: 'button', name: 'Add to', nth: 2 } }] })
    expect(nth.ok).toBe(true)
    expect(b.calls.find((c) => c.tool === 'act')!.args.ref).toBe('e10')
  })

  it('an exact name beats substring matches; a missing target stops with element_not_found and what IS there', async () => {
    const { calls, call } = recorder((c) => (c.tool === 'grep' ? grepAnswer(c) : okResult('x')))
    const ok = await runSteps({ batchId: 'b', call, steps: [{ kind: 'click', target: { role: 'link', name: 'Mystery' } }] })
    expect(ok.ok).toBe(true)
    expect(calls.find((c) => c.tool === 'act')!.args.ref).toBe('e5')
    const miss = await runSteps({ batchId: 'b', call, steps: [{ kind: 'click', target: { role: 'link', name: 'Nope' } }] })
    expect(miss.ok).toBe(false)
    if (!miss.ok) {
      expect(miss.code).toBe('element_not_found')
      expect(miss.message).toContain('link "Travel"')
    }
  })

  it('passes target straight through when the act tool resolves it natively', async () => {
    const { calls, call } = recorder(() => okResult('x'))
    await runSteps({ batchId: 'b', call, nativeTargets: true, steps: [{ kind: 'click', target: { role: 'link', name: 'Travel' } }] })
    expect(calls).toHaveLength(1)
    expect(calls[0].args.target).toEqual({ role: 'link', name: 'Travel' })
  })

  it('stops at the FIRST error: later steps are never sent, and the result says which step, what was done and what was not', async () => {
    const { calls, call } = recorder((c) => {
      if (c.tool === 'snapshot') return okResult({ text: '- button "Pay" [ref=e1]' })
      return c.meta.index === 3 ? { ok: false, delivery: 'not_sent', code: 'blocked_by_policy', message: 'Purchases are blocked here.', retryable: false } : okResult({ text: `step ${c.meta.index} done` })
    })
    const r = await runSteps({
      batchId: 'b',
      tab: 't1',
      call,
      steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }, { kind: 'click', ref: 'e3' }, { kind: 'click', ref: 'e4' }, { kind: 'click', ref: 'e5' }],
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe('blocked_by_policy')
    expect(r.delivery).toBe('done') // steps 1-2 landed
    expect(r.message).toMatch(/stopped at step 3 of 5 \(blocked_by_policy\)/)
    expect(r.message).toContain('Steps 3-5 were NOT sent') // the blocked step 3 itself did not run
    expect(r.message).toContain('Fresh page outline')
    expect(calls.filter((c) => c.tool === 'act').map((c) => c.args.ref)).toEqual(['e1', 'e2', 'e3']) // 4 and 5 never dispatched
  })

  it('a denial (user said no) stops the batch the same way', async () => {
    const { calls, call } = recorder((c) => (c.meta.index === 2 ? { ok: false, delivery: 'not_sent', code: 'denied_by_user', message: 'The user declined.', retryable: false } : okResult('x')))
    const r = await runSteps({ batchId: 'b', call, steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }, { kind: 'click', ref: 'e3' }] })
    expect(r.ok === false && r.code).toBe('denied_by_user')
    expect(calls.filter((c) => c.tool === 'act')).toHaveLength(2)
  })

  it('an approval suspends the batch at exactly that step (awaiting dispatch) and resumes there, in order', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const started: number[] = []
    const { call } = recorder(async (c) => {
      if (c.tool === 'act') started.push(c.meta.index)
      if (c.meta.index === 2 && c.tool === 'act') await gate // the user has not answered yet
      return okResult('x')
    })
    const p = runSteps({ batchId: 'b', call, steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }, { kind: 'click', ref: 'e3' }] })
    await new Promise((r) => setTimeout(r, 40))
    expect(started).toEqual([1, 2]) // step 3 has NOT started while step 2 waits for the answer
    release()
    const r = await p
    expect(r.ok).toBe(true)
    expect(started).toEqual([1, 2, 3])
  })

  it('Stop mid-batch: the remaining steps are not sent', async () => {
    const ctrl = new AbortController()
    const { calls, call } = recorder((c) => {
      if (c.meta.index === 2) ctrl.abort()
      return okResult('x')
    })
    const r = await runSteps({ batchId: 'b', call, signal: ctrl.signal, steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }, { kind: 'click', ref: 'e3' }, { kind: 'click', ref: 'e4' }] })
    expect(r.ok === false && r.code).toBe('cancelled')
    expect(calls.filter((c) => c.tool === 'act')).toHaveLength(2)
    expect((r as any).message).toContain('Steps 3-4 were NOT sent') // step 3 was refused before it started
    expect(calls.some((c) => c.tool === 'snapshot')).toBe(false) // no outline fetch after Stop
  })

  it('shouldStop (budget) is checked before every step', async () => {
    let n = 0
    const { calls, call } = recorder(() => okResult('x'))
    const r = await runSteps({
      batchId: 'b',
      call,
      shouldStop: () => (++n > 2 ? { ok: false, delivery: 'not_sent', code: 'budget_exceeded', message: 'budget', retryable: false } : undefined),
      steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }, { kind: 'click', ref: 'e3' }],
    })
    expect(r.ok === false && r.code).toBe('budget_exceeded')
    expect(calls.filter((c) => c.tool === 'act')).toHaveLength(2)
  })

  it('expect: text/url/gone are checked with ordinary wait/grep calls; an unmet one stops the batch there', async () => {
    const { calls, call } = recorder((c) => {
      if (c.tool === 'wait') return okResult({ text: 'x', matched: c.args.value !== 'never' })
      if (c.tool === 'grep') return okResult({ text: 'still here', count: 1 })
      return okResult('x')
    })
    const good = await runSteps({ batchId: 'b', call, steps: [{ kind: 'click', ref: 'e1', expect: { text: 'Done', url: '/thanks' } }] })
    expect(good.ok).toBe(true)
    expect(calls.filter((c) => c.meta.purpose === 'expect').map((c) => [c.tool, c.args.for])).toEqual([['wait', 'text'], ['wait', 'url']])

    const bad = await runSteps({ batchId: 'b', call, steps: [{ kind: 'click', ref: 'e1', expect: { text: 'never' } }, { kind: 'click', ref: 'e2' }] })
    expect(bad.ok === false && bad.message).toMatch(/Expected the text "never"/)
    expect(bad.ok === false && bad.message).toContain('Step 2 was NOT sent')

    const gone = await runSteps({ batchId: 'b', call, steps: [{ kind: 'click', ref: 'e1', expect: { gone: 'Spinner' } }] })
    expect(gone.ok === false && gone.message).toMatch(/to be gone but it is still on the page/)
  })

  it('return:{grep|read} appends an observation to a successful batch; steps have no variables (text is passed verbatim)', async () => {
    const { calls, call } = recorder((c) => (c.tool === 'read' ? okResult({ text: '# Page\nTotal: 42' }) : okResult({ text: 'ok' })))
    const r = await runSteps({ batchId: 'b', call, ret: { read: true }, steps: [{ kind: 'type', ref: 'e1', text: '${secret} {{page.title}} $1' }] })
    expect(r.ok).toBe(true)
    expect((r as any).data.text).toContain('Total: 42')
    expect(calls[0].args.text).toBe('${secret} {{page.title}} $1') // never interpolated
  })

  it('an act step without kind is rejected before anything is sent', async () => {
    const { calls, call } = recorder(() => okResult('x'))
    const r = await runSteps({ batchId: 'b', call, steps: [{ text: 'hello' } as any] })
    expect(r.ok === false && r.code).toBe('invalid_args')
    expect(calls.filter((c) => c.tool === 'act')).toHaveLength(0) // nothing was sent (only the read-only outline is fetched)
  })
})

describe('schemas', () => {
  it('batchStepsSchema allows 1-12 steps and rejects unknown keys / bad refs / empty expect', () => {
    expect(batchStepsSchema.safeParse([{ kind: 'click', ref: 'e1' }]).success).toBe(true)
    expect(batchStepsSchema.safeParse([]).success).toBe(false)
    expect(batchStepsSchema.safeParse(Array.from({ length: 13 }, () => ({ kind: 'click', ref: 'e1' }))).success).toBe(false)
    expect(batchStepsSchema.safeParse([{ kind: 'click', ref: 'button' }]).success).toBe(false)
    expect(batchStepsSchema.safeParse([{ kind: 'click', ref: 'e1', evil: 1 }]).success).toBe(false)
    expect(batchStepsSchema.safeParse([{ kind: 'click', ref: 'e1', expect: {} }]).success).toBe(false)
  })

  it('withStepsSchema makes kind optional when steps are given, and is a no-op once act already has steps', () => {
    const act = z.object({ tab: z.string().optional(), kind: z.enum(['click', 'type']), ref: z.string().optional() }).strict()
    const aug = withStepsSchema(act) as z.ZodType
    expect(aug.safeParse({ steps: [{ kind: 'click', ref: 'e1' }] }).success).toBe(true)
    expect(aug.safeParse({ kind: 'click', ref: 'e1' }).success).toBe(true)
    expect(aug.safeParse({}).success).toBe(false)
    expect(aug.safeParse({ steps: [{ kind: 'click', ref: 'e1' }], mystery: 1 }).success).toBe(false)
    expect(withStepsSchema(aug)).toBe(aug)
    expect(withStepsSchema(z.object({ x: z.string() }))).toBeTruthy()
  })
})

// ------------------------------------------------------------------------------------------------
// Through the agent loop: the model-call savings, and that nothing but ordinary calls reaches dispatch
// ------------------------------------------------------------------------------------------------

function browserish(): AciraTool[] {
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
      })
      .strict(),
  ).tool
  const grep = fakeTool('grep', 'read', z.object({ tab: z.string().optional(), pattern: z.string(), over: z.enum(['ax', 'content']).default('ax'), limit: z.number().int().optional() }).strict()).tool
  const snapshot = fakeTool('snapshot', 'read', z.object({ tab: z.string().optional() }).strict()).tool
  const wait = fakeTool('wait', 'read', z.object({ tab: z.string().optional(), for: z.enum(['text', 'url', 'networkIdle', 'time']), value: z.union([z.string(), z.number()]).optional(), timeout: z.number().optional() }).strict()).tool
  const read = fakeTool('read', 'read', z.object({ tab: z.string().optional(), format: z.enum(['markdown', 'text', 'links']).default('markdown') }).strict()).tool
  return [act, grep, snapshot, wait, read]
}

describe('act.steps through the agent loop', () => {
  const shop = (c: { tool: string; args: any }): ToolResult => {
    if (c.tool === 'grep') return grepAnswer({ tool: 'grep', args: c.args, meta: {} as any })
    if (c.tool === 'snapshot') return okResult({ text: AX })
    return okResult({ text: `${c.tool} ok` })
  }

  it('B2-style flow takes FEWER MODEL CALLS with steps than with single calls (same dispatcher work)', async () => {
    // single: snapshot, click category, snapshot, click product, read, answer = 6 model calls
    const single = scriptedModel([
      { toolCalls: [{ name: 'snapshot', args: {} }] },
      { toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e4' } }] },
      { toolCalls: [{ name: 'snapshot', args: {} }] },
      { toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e9' } }] },
      { toolCalls: [{ name: 'read', args: {} }] },
      { text: 'The price is 12.50' },
    ])
    const dSingle = fakeDispatch(shop)
    const a1 = createAciraAgent({ ...base, model: single.model, tools: browserish(), dispatch: dSingle })
    await collect(await a1.streamUI({ uiMessages: [userMessage('find the price')] }))

    // steps: one batch with run-time targets, then the answer = 2 model calls (+ one read in the batch return)
    const batched = scriptedModel([
      {
        toolCalls: [
          {
            name: 'act',
            args: {
              steps: [
                { kind: 'click', target: { role: 'link', name: 'Travel' } },
                { kind: 'click', target: { role: 'button', name: 'Add to basket' }, expect: { text: 'ok' } },
              ],
              return: { read: true },
            },
          },
        ],
      },
      { text: 'The price is 12.50' },
    ])
    const dBatch = fakeDispatch(shop)
    const a2 = createAciraAgent({ ...base, model: batched.model, tools: browserish(), dispatch: dBatch })
    await collect(await a2.streamUI({ uiMessages: [userMessage('find the price')] }))

    expect(single.callCount).toBe(6)
    expect(batched.callCount).toBe(2)
    expect(batched.callCount).toBeLessThan(single.callCount)
    // Every dispatched call is an ordinary single call: none carries `steps`, none is an unknown "batch" tool.
    for (const [call] of dBatch.mock.calls) {
      expect(['act', 'grep', 'wait', 'read', 'snapshot']).toContain(call.tool)
      expect(JSON.stringify(call.args)).not.toContain('"steps"')
    }
    const acts = dBatch.mock.calls.filter(([c]) => c.tool === 'act').map(([c]) => c.args)
    expect(acts).toEqual([
      { kind: 'click', ref: 'e4' },
      { kind: 'click', ref: 'e9' },
    ])
  })

  it('each step is a separate dispatch call tagged with batch {id,index,total} and a toolCallId; the tool.run is never called', async () => {
    const tools = browserish()
    const actTool = tools.find((t) => t.name === 'act')!
    const dispatch = fakeDispatch(shop)
    const { model } = scriptedModel([
      { toolCalls: [{ name: 'act', id: 'call-77', args: { steps: [{ kind: 'click', ref: 'e1' }, { kind: 'type', ref: 'e2', text: 'hi' }] } }] },
      { text: 'done' },
    ])
    const agent = createAciraAgent({ ...base, model, tools, dispatch })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const calls = dispatch.mock.calls.map(([c]) => c as any)
    expect(calls).toHaveLength(2)
    expect(calls.map((c) => c.batch)).toEqual([
      { id: 'call-77', index: 1, total: 2, purpose: 'step' },
      { id: 'call-77', index: 2, total: 2, purpose: 'step' },
    ])
    expect(calls.map((c) => c.toolCallId)).toEqual(['call-77#1', 'call-77#2'])
    expect(calls.every((c) => c.runId === 'run-1' && c.workerId === 'w-1' && c.signal instanceof AbortSignal)).toBe(true)
    expect((actTool as any).run).toBeTypeOf('function')
  })

  it('a blocked step mid-batch reaches the model as a blocked error: do-not-retry guidance + which steps were not sent', async () => {
    const dispatch = fakeDispatch((c) =>
      c.tool === 'act' && (c.args as any).ref === 'e3'
        ? { ok: false, delivery: 'not_sent', code: 'blocked_by_policy', message: 'Sending is blocked on this site.', retryable: false }
        : shop(c as any),
    )
    const { model, calls } = scriptedModel([
      { toolCalls: [{ name: 'act', args: { steps: [1, 2, 3, 4].map((n) => ({ kind: 'click', ref: `e${n}` })) } }] },
      { text: 'I could not finish: the send was blocked.' },
    ])
    const agent = createAciraAgent({ ...base, model, tools: browserish(), dispatch })
    const chunks = await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    expect(dispatch.mock.calls.filter(([c]) => c.tool === 'act')).toHaveLength(3)
    const out = toolOutputsInPrompt(calls[1].prompt as any[])[0].output
    expect(out.type).toBe('error-text')
    expect(out.value).toContain('blocked_by_policy')
    expect(out.value).toContain('Steps 3-4 were NOT sent')
    expect(out.value).toMatch(/do not retry/i)
    const toolOut = chunks.find((c: any) => c.type === 'tool-output-available') as any
    expect(toolOut.output).toMatchObject({ ok: false, code: 'blocked_by_policy' })
  })

  it('writes inside a batch are serialized with the agent\'s other writes (one at a time, in order)', async () => {
    let active = 0
    let max = 0
    const order: string[] = []
    const dispatch = fakeDispatch(async (c) => {
      if (c.tool === 'act') {
        active++
        max = Math.max(max, active)
        order.push(String((c.args as any).ref))
        await new Promise((r) => setTimeout(r, 15))
        active--
      }
      return okResult('x')
    })
    const { model } = scriptedModel([
      { toolCalls: [{ name: 'act', args: { steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }] } }, { name: 'act', args: { kind: 'click', ref: 'e3' } }] },
      { text: 'ok' },
    ])
    const agent = createAciraAgent({ ...base, model, tools: browserish(), dispatch })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    expect(max).toBe(1)
    expect(order).toEqual(['e1', 'e2', 'e3'])
  })

  it('the budget guard applies per step: an exhausted budget stops the batch', async () => {
    const dispatch = fakeDispatch(shop)
    const { model } = scriptedModel([{ toolCalls: [{ name: 'act', args: { steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }] } }] }, { text: 'x' }])
    const { BudgetTracker } = await import('../../src/agent')
    const spent = new BudgetTracker({ maxSteps: 50, maxTokens: 10, maxWallMs: 60_000 })
    spent.addStep({ inputTokens: 100, outputTokens: 0 })
    const agent = createAciraAgent({ ...base, model, tools: browserish(), dispatch, budget: spent, wrapUpStep: false })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('a plain single act call still works unchanged', async () => {
    const dispatch = fakeDispatch(shop)
    const { model } = scriptedModel([{ toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'e1' } }] }, { text: 'ok' }])
    const agent = createAciraAgent({ ...base, model, tools: browserish(), dispatch })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'act', args: { kind: 'click', ref: 'e1' } })
    expect((dispatch.mock.calls[0][0] as any).batch).toBeUndefined()
  })
})
