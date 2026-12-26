// SPDX-License-Identifier: AGPL-3.0-only
// D2 finding: a tool-INPUT validation error must not end the run "with an error" when the model recovers, and the model gets a precise message, not "pick another model".
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAciraAgent } from '../../src/agent'
import { createScriptedModel } from '../../src/providers/mock-model'
import { toolInputProblemText } from '../../src/agent/tool-input-error'
import { collect, fakeDispatch, fakeTool, scriptedModel, userMessage } from './helpers'

const base = { system: 'sys', runId: 'run-1', workerId: 'w-1' }

describe('a rejected tool call is feedback, not a run failure', () => {
  const run = async (steps: any[], tools = [fakeTool('lookup', 'read', z.object({ city: z.string(), limit: z.number().optional() }).strict()).tool]) => {
    const m = scriptedModel(steps)
    const dispatch = fakeDispatch()
    const agent = createAciraAgent({ ...base, model: m.model, tools, dispatch, repairToolCalls: false })
    const chunks = (await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))) as any[]
    return { agent, chunks, dispatch, m }
  }

  it('wrong arguments, then a correct call, then an answer: the run ends normally (no error state, no stored error) and the rejection text is precise', async () => {
    const { agent, chunks, dispatch } = await run([
      { toolCalls: [{ name: 'lookup', args: { town: 'Lyon' } }] },
      { toolCalls: [{ name: 'lookup', args: { city: 'Lyon' } }] },
      { text: 'Lyon looked up.' },
    ])
    expect(dispatch).toHaveBeenCalledTimes(1) // the bad call never reached the dispatcher
    expect(agent.getStopReason()).toBeUndefined()
    expect(agent.getLastError()).toBeUndefined()
    const rejected = chunks.find((c) => c.type === 'tool-input-error')
    expect(rejected?.errorText).toContain('was rejected before it ran, nothing happened')
    expect(rejected?.errorText).toContain('call it again')
    expect(rejected?.errorText).not.toMatch(/pick another model|could not get past/i)
    expect(chunks.some((c) => c.type === 'error')).toBe(false)
  })

  it('an unknown tool is told which tools exist, and does not fail the run either', async () => {
    const { agent, chunks } = await run([{ toolCalls: [{ name: 'lookupp', args: { city: 'x' } }] }, { text: 'done' }])
    expect(agent.getStopReason()).toBeUndefined()
    const rejected = chunks.find((c) => c.type === 'tool-input-error')
    expect(rejected?.errorText).toContain('There is no tool called "lookupp"')
    expect(rejected?.errorText).toContain('lookup')
  })

  it('a real provider failure still sets the error state', async () => {
    const m = createScriptedModel({ steps: [{ error: 'upstream down', statusCode: 500 }] as any })
    const agent = createAciraAgent({ ...base, model: m.model, tools: [], dispatch: fakeDispatch() })
    const r = await agent.generate({ prompt: 'x' })
    expect(r.stopReason).toBe('error')
  })
})

describe('toolInputProblemText', () => {
  it('never throws and always says nothing happened and to call again', () => {
    for (const e of [undefined, 'x', new Error('boom'), {}]) expect(toolInputProblemText(e)).toMatch(/nothing happened/)
  })
})

describe('Q-AG (Gemini): a rejected call says what is wrong in plain words, with the expected shape, so one retry fixes it', () => {
  const progress = z.object({ items: z.array(z.object({ text: z.string().min(1).max(160), status: z.enum(['pending', 'in_progress', 'needs_review', 'done']) }).strict()).max(5) }).strict()
  const run = async (tool: ReturnType<typeof fakeTool>['tool'], steps: any[]) => {
    const m = scriptedModel(steps)
    const agent = createAciraAgent({ ...base, model: m.model, tools: [tool], dispatch: fakeDispatch(), repairToolCalls: false })
    return (await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))) as any[]
  }

  it('set_progress with plain strings (the Gemini call): "items[0]: expected an object, got a string" and the item shape', async () => {
    const chunks = await run(fakeTool('set_progress', 'read', progress).tool, [{ toolCalls: [{ name: 'set_progress', args: { items: ['Open checkboxes page', 'Verify and tick checkboxes'] } }] }, { text: 'ok' }])
    const text = chunks.find((c) => c.type === 'tool-input-error')?.errorText as string
    expect(text).toContain('items[0]: expected an object, got a string')
    expect(text).toContain('items[0] looks like {"text": "...", "status": "pending|in_progress|needs_review|done"}')
    expect(text).not.toMatch(/Type validation failed|AI_TypeValidationError/)
    expect(text.length).toBeLessThan(700)
  })

  it('propose_task_rules without element.origin (the Gemini call, the real schema): names the missing field and the element shape', async () => {
    const { proposeTaskRulesSchema } = await import('../../src/policy')
    const chunks = await run(fakeTool('propose_task_rules', 'read', proposeTaskRulesSchema as never).tool, [
      { toolCalls: [{ name: 'propose_task_rules', args: { plan: ['Open'], sites: ['the-internet.herokuapp.com'], rules: [{ element: { urlPattern: 'the-internet.herokuapp.com/checkboxes' }, reason: 'task_needs', origin: 'task', actionClass: 'click', decision: 'allow', scope: 'website' }] } }] },
      { text: 'ok' },
    ])
    const text = chunks.find((c) => c.type === 'tool-input-error')?.errorText as string
    expect(text).toContain('rules[0].element.origin: missing (required, a string)')
    expect(text).toMatch(/rules\[0\]\.element looks like \{"origin": "\.\.\."/)
  })

  it('unknown keys and enum values are named with what is allowed', async () => {
    const chunks = await run(fakeTool('set_progress', 'read', progress).tool, [{ toolCalls: [{ name: 'set_progress', args: { items: [{ text: 'a', status: 'started', note: 'x' }] } }] }, { text: 'ok' }])
    const text = chunks.find((c) => c.type === 'tool-input-error')?.errorText as string
    expect(text).toMatch(/items\[0\]\.status: must be one of "pending" \| "in_progress" \| "needs_review" \| "done", got "started"/)
    expect(text).toMatch(/items\[0\]: unknown key "note" \(remove it\)/)
  })
})
