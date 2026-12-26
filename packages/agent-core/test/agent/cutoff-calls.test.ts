// SPDX-License-Identifier: AGPL-3.0-only
// EXEC5b item 2: a tool call whose arguments were cut off is NEVER executed (hermes-agent turn_tool_validation.py 211-236). Mock models only.
import { describe, expect, it } from 'vitest'
import { InvalidToolInputError } from 'ai'
import { z } from 'zod'
import { createAciraAgent, extractTextToolCalls, isCutOffArguments, parseLooseJson } from '../../src/agent'
import { toolInputProblemText } from '../../src/agent/tool-input-error'
import type { AciraTool } from '../../src/contracts'
import { collect, fakeDispatch, fakeTool, scriptedModel, toolOutputsInPrompt, userMessage } from './helpers'

const base = { system: 'sys', runId: 'run-1', workerId: 'w-1' }

function tools(): AciraTool[] {
  const act = fakeTool('act', 'write', z.object({ kind: z.enum(['click', 'type', 'fill']), ref: z.string().optional(), text: z.string().optional(), url: z.string().optional() }).strict())
  const navigate = fakeTool('navigate', 'write', z.object({ action: z.enum(['url', 'back']).default('url'), url: z.string().optional() }).strict())
  return [act.tool, navigate.tool]
}

async function run(rawInput: string, name = 'act') {
  const dispatch = fakeDispatch()
  const { model, calls } = scriptedModel([{ toolCalls: [{ name, rawInput }] as any }, { text: 'done' }])
  const agent = createAciraAgent({ ...base, model, tools: tools(), dispatch })
  await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
  return { dispatch, calls }
}

describe('isCutOffArguments', () => {
  it.each([
    ['{"kind":"type","ref":"e3"', true], // cut between fields
    ['{"kind":"type","ref":"e3",', true], // cut after a comma
    ['{"kind":"type","text":"hello wor', true], // cut inside a string
    ['{"steps":[{"kind":"click","ref":"e1"},{"kind":"ty', true], // nested
    ['{"a":{"b":1}', true], // ends in } but a bracket is still open
    ['{"kind":"click","ref":"e1"}', false], // complete
    ['Sure: {"kind":"click","ref":"e1"} thanks', false], // complete with text around it
    ['```json\n{"kind":"click"}\n```', false],
    ['', false],
  ])('%j -> %s', (input, expected) => {
    expect(isCutOffArguments(input)).toBe(expected)
  })
})

describe('a cut-off call is refused, a complete one runs', () => {
  it('cut between fields: not executed, the model is told it was cut off', async () => {
    const { dispatch, calls } = await run('{"kind":"type","ref":"e3"')
    expect(dispatch).not.toHaveBeenCalled()
    const out = JSON.stringify(toolOutputsInPrompt(calls[1].prompt as any[]))
    expect(out).toMatch(/cut off/)
    expect(out).toMatch(/NOT run/)
  })
  it('cut inside a string: not executed', async () => {
    const { dispatch } = await run('{"kind":"type","ref":"e3","text":"half a sente')
    expect(dispatch).not.toHaveBeenCalled()
  })
  it('nested and cut: not executed', async () => {
    const { dispatch } = await run('{"kind":"fill","text":"x","extra":{"a":[1,2')
    expect(dispatch).not.toHaveBeenCalled()
  })
  it('cut after a complete object (extra text around it): runs', async () => {
    const { dispatch } = await run('{"kind":"click","ref":"e1"} (end of call)')
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'act', args: { kind: 'click', ref: 'e1' } })
  })
  it('a call that is merely malformed (trailing comma) is still repaired and runs', async () => {
    const { dispatch } = await run("{'action': 'url', 'url': 'https://example.com',}", 'navigate')
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
})

describe('the other readers never close an open object either', () => {
  it('parseLooseJson gives up on an unterminated object', () => {
    expect(parseLooseJson('{"tab": "t1", "text": "abc')).toBeUndefined()
    expect(parseLooseJson('{"tab": "t1"}')).toEqual({ tab: 't1' })
  })
  it('a text-form call with cut-off arguments makes no call; a complete one does', () => {
    const names = ['act', 'navigate', 'snapshot']
    expect(extractTextToolCalls('<function=act>{"kind":"type","ref":"e3"', names)).toEqual([])
    expect(extractTextToolCalls('<tool_call>{"name":"act","arguments":{"kind":"type","text":"abc', names)).toEqual([])
    expect(extractTextToolCalls('<function=snapshot></function>', names)).toHaveLength(1)
    expect(extractTextToolCalls('<function=act>{"kind":"click","ref":"e1"}</function>', names)).toHaveLength(1)
  })
  it('the model-facing text says cut off for a cut call and keeps the old text otherwise', () => {
    const cut = new InvalidToolInputError({ toolName: 'act', toolInput: '{"kind":"type"', cause: new Error('JSON parsing failed') })
    expect(toolInputProblemText(cut)).toMatch(/cut off/)
    const bad = new InvalidToolInputError({ toolName: 'act', toolInput: '{"kind":"type",,}', cause: new Error('JSON parsing failed') })
    expect(toolInputProblemText(bad)).not.toMatch(/cut off/)
  })
})
