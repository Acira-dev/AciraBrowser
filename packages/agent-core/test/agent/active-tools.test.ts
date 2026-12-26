// SPDX-License-Identifier: AGPL-3.0-only
// AC-07c (lazy tool loading): createAciraAgent({ activeTools }) decides which of the tools it was given the MODEL sees at each step. A tool the model
// loads in one step (through connector_tools) is offered from the next step on; a tool that was never loaded is not offered at all.
import { describe, expect, it } from 'vitest'
import { createAciraAgent } from '../../src/agent'
import { collect, fakeDispatch, fakeTool, okResult, scriptedModel, userMessage } from './helpers'

const base = { system: 'sys', runId: 'run-1', workerId: 'w-1' }
const offered = (call: any): string[] => ((call.tools ?? []) as Array<{ name: string }>).map((t) => t.name).sort()

describe('activeTools', () => {
  it('offers only the listed tools at every step; a tool loaded by an earlier step shows up on the next one and can be called', async () => {
    const tools = ['snapshot', 'connector_tools', 'gmail__send', 'gmail__search', 'crm__lookup'].map((n) => fakeTool(n).tool)
    const active = new Set(['snapshot', 'connector_tools'])
    const dispatch = fakeDispatch((c) => {
      if (c.tool === 'connector_tools') active.add('gmail__send')
      return okResult({ text: `ran ${c.tool}` })
    })
    const { model, calls } = scriptedModel([
      { toolCalls: [{ name: 'connector_tools', args: { q: 'send' } }] },
      { toolCalls: [{ name: 'gmail__send', args: { q: 'hello' } }] },
      { text: 'done' },
    ])
    const agent = createAciraAgent({ ...base, model, tools, dispatch, activeTools: () => [...active] })
    await collect(await agent.streamUI({ uiMessages: [userMessage('send a mail')] }))

    expect(offered(calls[0])).toEqual(['connector_tools', 'snapshot'])
    expect(offered(calls[1])).toEqual(['connector_tools', 'gmail__send', 'snapshot'])
    expect(offered(calls[2])).toEqual(['connector_tools', 'gmail__send', 'snapshot'])
    expect(dispatch.mock.calls.map((c) => c[0].tool)).toEqual(['connector_tools', 'gmail__send'])
    // the others were never offered, so never callable
    for (const c of calls) expect(offered(c)).not.toContain('crm__lookup')
  })

  it('without activeTools everything is offered, as before; a throwing selector offers everything rather than nothing', async () => {
    const tools = ['a', 'b', 'c'].map((n) => fakeTool(n).tool)
    const plain = scriptedModel([{ text: 'ok' }])
    await collect(await createAciraAgent({ ...base, model: plain.model, tools, dispatch: fakeDispatch() }).streamUI({ uiMessages: [userMessage('x')] }))
    expect(offered(plain.calls[0])).toEqual(['a', 'b', 'c'])

    const broken = scriptedModel([{ text: 'ok' }])
    const agent = createAciraAgent({
      ...base,
      model: broken.model,
      tools,
      dispatch: fakeDispatch(),
      activeTools: () => {
        throw new Error('selector failed')
      },
    })
    await collect(await agent.streamUI({ uiMessages: [userMessage('x')] }))
    expect(offered(broken.calls[0])).toEqual(['a', 'b', 'c'])
  })

  it('names that are not tools of the agent are ignored; the wrap-up step still offers none', async () => {
    const tools = ['a', 'b'].map((n) => fakeTool(n).tool)
    const { model, calls } = scriptedModel([{ text: 'ok' }])
    const agent = createAciraAgent({ ...base, model, tools, dispatch: fakeDispatch(), activeTools: () => ['a', 'ghost'] })
    await collect(await agent.streamUI({ uiMessages: [userMessage('x')] }))
    expect(offered(calls[0])).toEqual(['a'])
  })
})
