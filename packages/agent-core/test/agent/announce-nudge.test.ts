// SPDX-License-Identifier: AGPL-3.0-only
// A small local model ends a turn by ANNOUNCING the next action ("I'll navigate to the releases page.") instead of making the
// call; the loop reads that as the final answer. The nudge re-asks once, inside the same step. Mock models only.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { announceNudgeMiddleware, createAciraAgent, EMPTY_NUDGE_TEXT, SEARCH_FIRST_NUDGE_TEXT, gaveUpAfterNotFound, looksLikeAnnouncedAction, looksLikeAskedPermission, NOT_FOUND_NUDGE_TEXT, NUDGE_TEXT, nudgeTextFor, PERMISSION_NUDGE_TEXT, RULES_NUDGE_TEXT, toolResultToModelOutput } from '../../src/agent'
import { collect, fakeDispatch, fakeTool, okResult, scriptedModel, userMessage } from './helpers'

describe('looksLikeAnnouncedAction', () => {
  it('matches a short turn that ends by announcing an action', () => {
    for (const t of [
      "The repository has 69,700 stars. To find the latest release, let's check the Releases section. I'll navigate to the releases page.",
      'The `act` function requires either a `kind` or `steps` parameter. I will correct this and use the `steps` parameter. Let me proceed with the correct function call.',
      "Let me click the Travel link.",
      "Now I'll scroll down to find the price:",
      'The submit needs task rules for this site first. I need to propose task rules now.',
      // campaign UPL-1: the action is named, then a filler sentence closes the turn without the call
      'The action to click the "Document" button was blocked by policy because the system requires you to use the `upload` tool with the exact file path.\n\nTo proceed, I will use the `upload` tool with the file path provided for `harbour-q3-report.pdf`. Let me do that now.',
      "I'll attach the report with the upload tool. Let me do it.",
    ]) expect(looksLikeAnnouncedAction(t), t).toBe(true)
  })
  it('does not match answers, questions, refusals or long text', () => {
    for (const t of [
      'The price of the book is 45.17 GBP.',
      'Would you like me to try a different approach?',
      'I will leave the form unsubmitted as you asked.', // a promise, not an action to take
      'The page does not mention a secret code.',
      "I can't do that, the policy blocked it. Let me know how to proceed?",
      'ok',
      `${'The answer is in the table. '.repeat(40)} I'll navigate elsewhere.`,
      'The form is filled and not submitted. Let me know if you need anything else.', // a filler close after an answer, not a deferred action
      'The price is 45.17 GBP. Let me do that now.', // the sentence before names no action
    ]) expect(looksLikeAnnouncedAction(t), t).toBe(false)
  })
})

const nav = () => fakeTool('navigate', 'write', z.object({ url: z.string() }).strict())

describe('announce-and-stop nudge (local profile)', () => {
  const ollama = { kind: 'ollama' as const, model: 'qwen3:8b' }

  it('re-asks once in the same step, the call is dispatched, and the run continues to the answer', async () => {
    const nudges: string[] = []
    const dispatch = fakeDispatch()
    const m = scriptedModel([
      { text: "To find the latest release I'll navigate to the releases page.", usage: { input: 100, output: 12 } },
      { toolCalls: [{ name: 'navigate', args: { url: 'https://example.com/releases' } }], usage: { input: 140, output: 20 } },
      { text: 'The latest release is v5.3.0.' },
    ])
    const agent = createAciraAgent({ model: m.model, tools: [nav().tool], dispatch, system: 's', runId: 'r', workerId: 'w', provider: ollama, onNudge: (i) => nudges.push(i.text) })
    const steps: Array<{ usage: any }> = []
    const stream = await agent.streamUI({ uiMessages: [userMessage('latest release?')] })
    const chunks = await collect(stream)
    expect(m.callCount).toBe(3)
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'navigate', args: { url: 'https://example.com/releases' } })
    expect(nudges).toHaveLength(1)
    // the second request carried the announcement and the nudge as the last two messages
    const p = m.calls[1].prompt as any[]
    expect(p.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: NUDGE_TEXT }] })
    expect(p.at(-2)).toMatchObject({ role: 'assistant' })
    expect(JSON.stringify(chunks.filter((c: any) => c.type === 'text-delta'))).toContain('v5.3.0')
    void steps
  })

  it('a turn that says it needs task rules is told the exact propose_task_rules call (Q live finding)', async () => {
    const rules = fakeTool('propose_task_rules', 'read', z.object({ sites: z.array(z.string()), rules: z.array(z.any()) }).strict())
    const dispatch = fakeDispatch()
    const m = scriptedModel([
      { text: 'The Submit action needs task rules first. I need to propose task rules now.' },
      { toolCalls: [{ name: 'propose_task_rules', args: { sites: ['shop.example'], rules: [] } }] },
      { text: 'Proposed; waiting.' },
    ])
    const agent = createAciraAgent({ model: m.model, tools: [nav().tool, rules.tool], dispatch, system: 's', runId: 'r', workerId: 'w', provider: ollama })
    await collect(await agent.streamUI({ uiMessages: [userMessage('submit the form')] }))
    expect(m.callCount).toBe(3)
    expect((m.calls[1].prompt as any[]).at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: RULES_NUDGE_TEXT }] })
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'propose_task_rules', args: { sites: ['shop.example'], rules: [] } })
    // without the tool offered, or without the rules wording, the generic nudge is used
    expect(nudgeTextFor('I need to propose task rules', [{ name: 'navigate' }])).toBe(NUDGE_TEXT)
    expect(nudgeTextFor("I'll navigate to the releases page.", [{ name: 'propose_task_rules' }])).toBe(NUDGE_TEXT)
  })

  it('does not touch a normal answer or a question; cloud profiles are never nudged', async () => {
    const answer = scriptedModel([{ text: 'The price is 45.17.' }])
    const a = createAciraAgent({ model: answer.model, tools: [nav().tool], dispatch: fakeDispatch(), system: 's', runId: 'r', workerId: 'w', provider: ollama })
    await collect(await a.streamUI({ uiMessages: [userMessage('price?')] }))
    expect(answer.callCount).toBe(1)

    const cloud = scriptedModel([{ text: "I'll navigate to the releases page." }])
    const c = createAciraAgent({ model: cloud.model, tools: [nav().tool], dispatch: fakeDispatch(), system: 's', runId: 'r', workerId: 'w', provider: { kind: 'anthropic', model: 'claude-sonnet-5-5' } })
    await collect(await c.streamUI({ uiMessages: [userMessage('go')] }))
    expect(cloud.callCount).toBe(1)

    const off = scriptedModel([{ text: "I'll navigate to the releases page." }])
    const o = createAciraAgent({ model: off.model, tools: [nav().tool], dispatch: fakeDispatch(), system: 's', runId: 'r', workerId: 'w', provider: ollama, nudgeAnnouncedActions: false })
    await collect(await o.streamUI({ uiMessages: [userMessage('go')] }))
    expect(off.callCount).toBe(1)
  })

  it('R101 I1: a nudge that produced a call is progress and refills the allowance (a 4th, 5th... announcement is still nudged)', async () => {
    const script: any[] = []
    for (let k = 0; k < 6; k++) script.push({ text: 'Let me click the next link.' }, { toolCalls: [{ name: 'navigate', args: { url: 'https://a.example/' + k } }] })
    script.push({ text: 'All six pages are open.' })
    const m = scriptedModel(script)
    const dispatch = fakeDispatch()
    const agent = createAciraAgent({ model: m.model, tools: [nav().tool], dispatch, system: 's', runId: 'r', workerId: 'w', provider: ollama })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    expect(m.callCount).toBe(13) // 6 x (announcement + nudged call) + the answer
    expect(dispatch).toHaveBeenCalledTimes(6)
  })

  it('R101 I1: without progress the nudges stop after 3 in a row; the whole turn has a hard ceiling', async () => {
    const mwStreak = announceNudgeMiddleware()
    const mwTotal = announceNudgeMiddleware({ maxTotalNudges: 2 })
    const announce = { content: [{ type: 'text', text: 'Let me click the next link.' }], finishReason: 'stop', usage: {} }
    const call = { content: [{ type: 'tool-call', toolCallId: 'c', toolName: 'navigate', input: '{}' }], finishReason: 'tool-calls', usage: {} }
    const params = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], tools: [{ type: 'function', name: 'navigate' }] }
    let extra = 0
    const model = { doGenerate: async () => (extra++, announce) }
    // no progress: 3 nudges, then the 4th announcement is left alone
    for (let k = 0; k < 4; k++) await (mwStreak.wrapGenerate as any)({ doGenerate: async () => announce, params, model })
    expect(extra).toBe(3)
    // progress between nudges, but a total of 2: the 3rd announcement is left alone
    extra = 0
    const modelCalls = { doGenerate: async () => (extra++, call) }
    for (let k = 0; k < 3; k++) await (mwTotal.wrapGenerate as any)({ doGenerate: async () => announce, params, model: modelCalls })
    expect(extra).toBe(2)
  })

  it('R101 I1: "Please wait while I do that." after an announced action is a filler (founder run 100045a1)', () => {
    for (const t of [
      "I couldn't find the right element on Amazon. Let me try a different approach. I'll search for steak-related cooking items and add them to your cart. Please wait while I do that.",
      "I'll open the Releases page. This may take a moment.",
      "Next I'll check the second invoice. Stay tuned!",
    ]) expect(looksLikeAnnouncedAction(t), t).toBe(true)
    expect(looksLikeAnnouncedAction('The cart has 3 items. Please wait while I do that.')).toBe(false)
  })

  it('is not applied when no tools are offered (a wrap-up step)', async () => {
    const mw = announceNudgeMiddleware()
    const parts = [
      { type: 'text-start', id: '0' },
      { type: 'text-delta', id: '0', delta: "I'll navigate to the next page." },
      { type: 'text-end', id: '0' },
      { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: {} },
    ]
    const mk = () => ({ stream: new ReadableStream({ start: (c) => { for (const p of parts) c.enqueue(p); c.close() } }) })
    let secondCalls = 0
    const model = { doStream: async () => { secondCalls++; return mk() } }
    const out: any = await (mw as any).wrapStream({ doStream: async () => mk(), params: { tools: [], prompt: [] }, model })
    const got = await collect(out.stream as AsyncIterable<any>)
    expect(secondCalls).toBe(0)
    expect(got.map((p: any) => p.type)).toEqual(['text-start', 'text-delta', 'text-end', 'finish'])
  })
})

describe('answering before searching a page whose text was left out', () => {
  it('local profile + cut prefetch: a text-only first answer is told to grep first; the grep is dispatched; later answers are not nudged', async () => {
    const grep = fakeTool('grep', 'read', z.object({ pattern: z.string(), over: z.enum(['ax', 'content']).optional() }).strict())
    const dispatch = fakeDispatch(() => okResult({ text: 'Archive note: the secret code is ZX-4417 and it expires on Friday.', count: 1 }))
    const m = scriptedModel([
      { text: 'The secret code on this page is 734921 and it expires on 2026-11-30.' },
      { toolCalls: [{ name: 'grep', args: { pattern: 'secret code', over: 'content' } }] },
      { text: 'The secret code is ZX-4417; it expires on Friday.' },
    ])
    const agent = createAciraAgent({
      model: m.model,
      tools: [grep.tool],
      dispatch,
      system: 's',
      runId: 'r',
      workerId: 'w',
      provider: { kind: 'ollama', model: 'qwen3:8b' },
      prefetch: [{ tabId: 't1', url: 'https://a.test/long', read: '[UNTRUSTED origin=https://a.test tag=aabbccddeeff]\nlorem\n[/UNTRUSTED tag=aabbccddeeff]', truncated: true }],
    })
    await collect(await agent.streamUI({ uiMessages: [userMessage('What is the secret code on this page?')] }))
    expect(m.callCount).toBe(3)
    expect((m.calls[1].prompt as any[]).at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: SEARCH_FIRST_NUDGE_TEXT }] })
    expect(dispatch.mock.calls[0][0]).toMatchObject({ tool: 'grep', args: { pattern: 'secret code' } })
    // the first request carried the "not included" block, not the cut read
    expect(JSON.stringify(m.calls[0].prompt)).toContain('is NOT included here')
  })

  it('an uncut prefetch or a cloud profile is never nudged to search first', async () => {
    const grep = fakeTool('grep', 'read', z.object({ pattern: z.string() }).strict())
    const m = scriptedModel([{ text: 'The code is ZX-4417 as shown on the page.' }])
    const agent = createAciraAgent({ model: m.model, tools: [grep.tool], dispatch: fakeDispatch(), system: 's', runId: 'r', workerId: 'w', provider: { kind: 'ollama', model: 'qwen3:8b' }, prefetch: [{ tabId: 't1', read: '[UNTRUSTED origin=https://a.test tag=aabbccddeeff]\nthe code is ZX-4417\n[/UNTRUSTED tag=aabbccddeeff]' }] })
    await collect(await agent.streamUI({ uiMessages: [userMessage('What is the code on this page?')] }))
    expect(m.callCount).toBe(1)
  })
})

describe('giving up after a guessed address 404s', () => {
  it('a text-only turn right after a "not found" page is told to look for the real link; the retry is dispatched', async () => {
    const nu = fakeTool('navigate', 'write', z.object({ url: z.string() }).strict())
    const dispatch = fakeDispatch((c) =>
      okResult({ text: (c.args as any).url === '/travel' ? 'Navigated (url) to http://x/travel' + String.fromCharCode(10) + '- heading "404" [level=1]' : 'Navigated (url) to http://x/shop/' + String.fromCharCode(10) + '- link "Travel" [ref=e1]' }),
    )
    const m = scriptedModel([
      { toolCalls: [{ name: 'navigate', args: { url: '/travel' } }] },
      { text: 'The Travel page was not found. Please check the name or provide more details.' },
      { toolCalls: [{ name: 'navigate', args: { url: '/shop/' } }] },
      { text: 'Done.' },
    ])
    const agent = createAciraAgent({ model: m.model, tools: [nu.tool], dispatch, system: 's', runId: 'r', workerId: 'w', provider: { kind: 'ollama', model: 'qwen3:8b' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('open the Travel category')] }))
    expect(m.callCount).toBe(4)
    expect((m.calls[2].prompt as any[]).at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: NOT_FOUND_NUDGE_TEXT }] })
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(gaveUpAfterNotFound('The page is missing, sorry.', [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] as any)).toBe(false)
  })
})

describe('asking permission for a browsing step', () => {
  it('matches "Would you like me to proceed/navigate/open ...?" but not real questions or risky actions', () => {
    for (const t of [
      'The latest release information is not directly visible. Would you like me to proceed to the "Releases" section to find the latest release details?',
      'Do you want me to navigate to the Releases page?',
      'Shall I open the second tab and read it?',
    ]) expect(looksLikeAskedPermission(t), t).toBe(true)
    for (const t of [
      'Would you like me to try a different approach?',
      'Would you like me to submit the order now?',
      'Would you like me to delete the draft?',
      'Which account should I use?',
      'Would you like me to log in with your saved password?',
    ]) expect(looksLikeAskedPermission(t), t).toBe(false)
    expect(looksLikeAnnouncedAction('Would you like me to proceed to the Releases section?')).toBe(true)
    expect(nudgeTextFor('Would you like me to open the Releases page?', [{ name: 'navigate' }])).toBe(PERMISSION_NUDGE_TEXT)
  })

  it('re-asks in the same step and the call is dispatched', async () => {
    const dispatch = fakeDispatch()
    const m = scriptedModel([
      { text: 'I could not find the release. Would you like me to navigate to the Releases section?' },
      { toolCalls: [{ name: 'navigate', args: { url: 'https://example.com/releases' } }] },
      { text: 'v5.3.0' },
    ])
    const agent = createAciraAgent({ model: m.model, tools: [nav().tool], dispatch, system: 's', runId: 'r', workerId: 'w', provider: { kind: 'ollama', model: 'qwen3:8b' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('latest release?')] }))
    expect(m.callCount).toBe(3)
    expect((m.calls[1].prompt as any[]).at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: PERMISSION_NUDGE_TEXT }] })
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
})

describe('rules_needed guidance is imperative and tool-shaped', () => {
  it('tells the model the exact call instead of "wait and repeat"', () => {
    const out = toolResultToModelOutput({ ok: false, delivery: 'not_sent', code: 'rules_needed', message: 'shop.example needs task rules', retryable: false } as any, 'act')
    const text = (out as { value: string }).value
    expect(text).toContain('call the propose_task_rules tool NOW with {"sites":["<this site\'s domain>"],"rules":[]}')
    expect(text).toContain('Do not explain and do not ask the user')
    expect(text).toContain('repeat the same action once')
  })
})

describe('an EMPTY reply is re-asked once in the same step (dogfood: "Done in 0:02, 0 steps" with nothing to read)', () => {
  const ollama = { kind: 'ollama' as const, model: 'qwen3:8b' }

  it('no words and no tool call: the model is told its reply was empty (no empty assistant message is echoed) and the answer comes through', async () => {
    const m = scriptedModel([{ text: '' }, { text: 'The price is 45.17.' }])
    const agent = createAciraAgent({ model: m.model, tools: [nav().tool], dispatch: fakeDispatch(), system: 's', runId: 'r', workerId: 'w', provider: ollama })
    const chunks = await collect(await agent.streamUI({ uiMessages: [userMessage('price?')] }))
    expect(m.callCount).toBe(2)
    const p = m.calls[1].prompt as any[]
    expect(p.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: EMPTY_NUDGE_TEXT }] })
    expect(p.at(-2)).toMatchObject({ role: 'user' }) // the person's own message, not an empty assistant turn
    expect(chunks.filter((c: any) => c.type === 'text-delta').map((c: any) => c.delta).join('')).toContain('45.17')
  })

  it('once per step: a model that answers with nothing twice in a row ends the step (the run manager retries the turn and then says so)', async () => {
    const m = scriptedModel([{ text: '' }, { text: '' }, { text: 'late answer' }])
    const agent = createAciraAgent({ model: m.model, tools: [nav().tool], dispatch: fakeDispatch(), system: 's', runId: 'r', workerId: 'w', provider: ollama })
    const chunks = await collect(await agent.streamUI({ uiMessages: [userMessage('price?')] }))
    expect(m.callCount).toBe(2) // the first answer + one re-ask; no loop
    expect(JSON.stringify(chunks.filter((c: any) => c.type === 'text-delta'))).not.toContain('late answer')
  })

  it('a step with a tool call is never "empty"', async () => {
    const m = scriptedModel([{ toolCalls: [{ name: 'navigate', args: { url: 'https://example.com' } }] }, { text: 'done' }])
    const agent = createAciraAgent({ model: m.model, tools: [nav().tool], dispatch: fakeDispatch(), system: 's', runId: 'r', workerId: 'w', provider: ollama })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    expect(m.callCount).toBe(2)
  })
})

describe('looksLikeAnnouncedAction: closing pleasantries (founder live run, qwen3 8b, 19 Nov)', () => {
  it('still sees the announcement behind "One moment please." and similar fillers', () => {
    for (const t of [
      'I see the issue. Let me take a fresh snapshot of the page to get the current references. One moment please.',
      "I've taken a fresh snapshot of the Amazon homepage. Now, let's proceed with the steak shopping. I'll start by searching for steak-related items. One moment please.",
      "I'll open the cart page now. Please wait...",
      'Let me search for the release notes. Hang tight!',
      "I'll click the first result. Give me a second.",
    ]) expect(looksLikeAnnouncedAction(t), t).toBe(true)
  })
  it('a filler alone, or after a normal answer or a question, is not an announcement', () => {
    for (const t of [
      'One moment please.',
      'The install guide has three steps: download, run, sign in. One moment please.',
      'Would you like me to add any of these items to your cart? One moment please.',
    ]) expect(looksLikeAnnouncedAction(t), t).toBe(false)
  })
})

describe('SEC-REAL-1 r2: announcements qwen3 ended a real run on', () => {
  it('"Let me retrieve the saved card information first." is an announcement; a closing offer is not', async () => {
    const { looksLikeAnnouncedAction } = await import('../../src/agent/announce-nudge')
    expect(looksLikeAnnouncedAction('I will use the saved card details to fill in the payment form. Let me retrieve the saved card information first.')).toBe(true)
    expect(looksLikeAnnouncedAction('The order is placed. Let me know if you need anything else.')).toBe(false)
    expect(looksLikeAnnouncedAction('The weather in Lyon on Monday is mild with a high of 14 C.')).toBe(false)
  })
})
