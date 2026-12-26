// SPDX-License-Identifier: AGPL-3.0-only
// LONGRUN2: the two long tasks the first ledger did not fix.
//  A. long-crawl-50: the run ended on the TOOL-CALL cap (not steps / tokens / time) with no last step to answer in, repeated the budget notice for every refused call, and a list of 5 coarse
//     parts never raised the budget for a "50 pages" task.
//  B. long-research-nile: a run that stopped at a hand-over (robot check) left a last message without the findings.
import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../src/providers/mock-model'
import { partsHint } from '../../src/runtime/task-ledger'
import { type Harness, fakeAgentFactory, makeHarness, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})
const mk = (model: unknown, over: Record<string, unknown> = {}) => {
  const h = makeHarness({ model: model as never, overrides: { settings: { resumeDelayMs: 5, ...over } } as never })
  hs.push(h)
  return h
}
const track = (args: unknown) => ({ toolCalls: [{ name: 'track', args }] })
const note = (text: string) => ({ toolCalls: [{ name: 'note', args: { text } }] })
const lastMsg = (call: Record<string, any>): string => JSON.stringify((call.prompt as any[]).at(-1))
const allUser = (call: Record<string, any>): string => JSON.stringify((call.prompt as any[]).filter((p) => p.role === 'user'))

describe('A. the tool-call allowance is a budget like the others: a last step to answer in, one notice', () => {
  it('the run that is about to use up its tool calls gets the wrap-up step with the engine\'s account (no tools), and ONE budget notice', async () => {
    const script: unknown[] = [track({ items: ['A', 'B', 'C'] }), ...Array.from({ length: 8 }, (_, i) => note(`n${i + 1}`)), { text: 'A, B and C are not finished; here is what I have.' }]
    const m = createScriptedModel(script as never)
    const h = mk(m.model, { limits: { maxToolCalls: 10 } })
    const { runId } = await h.rt.send({ chatId: 'chat-cap', text: 'Do A, B and C.' })
    await h.rt.idle()
    expect(lastMsg(m.calls[9])).toContain("The engine's record of this task: 0 of 3 done, 3 left")
    expect(lastMsg(m.calls[9])).toContain('Do not call any tools')
    const notices = h.events.filter((e: any) => e.type === 'notice' && e.tpl === 'notice.budget' && e.runId === runId) as any[]
    expect(notices).toHaveLength(1)
    expect(notices[0].values).toMatchObject({ limit: 'max_tool_calls', done: 0, total: 3 })
    expect(h.runObj(runId).ledger.snapshot.lastStop).toBe('max_tool_calls')
  })

  it('a model that keeps calling tools after the cap is refused every call but the person hears ONE notice', async () => {
    const script: unknown[] = [track({ items: ['A', 'B'] }), ...Array.from({ length: 16 }, (_, i) => note(`n${i + 1}`)), { text: 'Partial answer.' }]
    const m = createScriptedModel(script as never)
    const h = mk(m.model, { limits: { maxToolCalls: 10 } })
    const { runId } = await h.rt.send({ chatId: 'chat-cap2', text: 'Do A and B.' })
    await h.rt.idle()
    const notices = h.events.filter((e: any) => e.type === 'notice' && e.tpl === 'notice.budget' && e.runId === runId)
    expect(notices.length).toBeLessThanOrEqual(1)
  })
})

describe('A. a task that names many parts earns the budget for them, and its notes are not cut at 4,000 characters', () => {
  it('partsHint reads the number of parts from the person\'s own words', () => {
    expect(partsHint(['Go through ALL the pages of the catalogue (page-1.html and so on, 50 pages of 20 books).'])).toBe(50)
    expect(partsHint(['length of the Nile in at least 12 different sources'])).toBe(12)
    expect(partsHint(['Open pages 1 to 40 of the list'])).toBe(40)
    expect(partsHint(['What is 2 plus 2?'])).toBe(0)
    expect(partsHint(['Count the 5 books on page 3'])).toBe(0)
    expect(partsHint(['Visit 5000 pages'])).toBeLessThanOrEqual(200)
    expect(partsHint(['Visit all 50 pages', 'continue'])).toBe(50) // a bare "continue" keeps the last real request
  })

  it('50 pages named: twice the steps and tool calls from the start; a model that lists only 3 coarse parts and notes every page keeps ALL 50 notes in front of it', async () => {
    const pad = 'x'.repeat(48)
    const script: unknown[] = [track({ items: ['Inspect', 'Check all 50 pages and record totals', 'Combine'] }), ...Array.from({ length: 50 }, (_, i) => note(`page ${i + 1}: one-star ${(i + 1) % 5}, under-15 ${(i + 1) % 7}, dearest 5-star Title ${i + 1} 59.${i + 1} ${pad}`)), { text: 'Totals from the notes.' }]
    const m = createScriptedModel(script as never)
    const h = mk(m.model)
    const { runId } = await h.rt.send({ chatId: 'chat-50', text: 'Go through ALL the pages of the catalogue (50 pages of 20 books) and tell me three totals.' })
    await h.rt.idle()
    const run = h.runObj(runId)
    expect(run.budget.maxSteps).toBe(600) // RULED 14 Dec 2026 (founder: LIM1 C, the run budget is a brake against a runaway, not a quota: a 200-step task passes)
    expect(run.budget.maxToolCalls).toBe(1500) // RULED 14 Dec 2026 (founder: LIM1 C, the run budget is a brake against a runaway, not a quota: a 200-step task passes)
    const last = allUser(m.calls[m.calls.length - 1]!)
    expect(last).toContain('page 1:')
    expect(last).toContain('page 25:')
    expect(last).toContain('page 50:')
  })

  it('a plan or a setting that names its own cap is never raised', async () => {
    const m = createScriptedModel([{ text: 'ok' }])
    const h = mk(m.model, { limits: { maxSteps: 40 } })
    const { runId } = await h.rt.send({ chatId: 'chat-50c', text: 'Go through ALL the pages of the catalogue (50 pages of 20 books).' })
    await h.rt.idle()
    expect(h.runObj(runId).budget.maxSteps).toBe(40)
  })
})

describe('B. a run that stops at a hand-over leaves a last message with everything found so far and what is missing', () => {
  const idleAgent = () =>
    fakeAgentFactory(
      (opts) =>
        new Promise<void>((resolve) => {
          if (opts.signal?.aborted) return resolve()
          opts.signal?.addEventListener('abort', () => resolve(), { once: true })
        }),
    )
  const messages = (h: Harness) => [...(h.store.tables.get('messages')?.values() ?? [])] as any[]

  it('a robot check, two of three sources found, Stop: the last message holds both results, the missing one and the reason', async () => {
    const h = makeHarness({ agent: idleAgent() })
    hs.push(h)
    const { run } = await startIdleAgentRun(h, { text: 'Find the length of the Nile in 3 sources and compare them.' })
    ;(h.rt.dispatcher as unknown as { offerCheck: unknown }).offerCheck = async () => undefined // SHOP4 (REAL39): a model-asked robot-check help on a fresh site is first an OFFER (shop4-checks.test.ts); this test is about the real hand-over that Stop ends
    const tab = h.host.addTab('https://encyclopedia.test/nile')
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    run.ledger.register(['Source one', 'Source two', 'Source three'])
    run.ledger.complete('Source one', 'Nile 6,650 km')
    run.ledger.complete('Source two', 'Nile 6,695 km')
    run.notes.add('Source one also says the Nile drains 3.4 million km2')
    const waiting = h.rt.dispatcher.dispatch(run, { tool: 'request_user_help', args: { tabId: tab.tabId, reason: 'Robot check', kind: 'captcha' }, workerId: 'root', signal: new AbortController().signal })
    await h.waitFor(() => run.takeoverFor(tab.tabId) !== undefined)
    h.rt.stop(run.id)
    await waiting
    await h.rt.idle()
    const last = messages(h).filter((m) => m.role === 'assistant').sort((a, b) => a.ord - b.ord).at(-1)
    expect(last).toBeTruthy()
    const text = JSON.stringify(last.ui)
    expect(text).toContain('6,650')
    expect(text).toContain('6,695')
    expect(text).toContain('Source three')
    expect(text).toMatch(/robot check|CAPTCHA/i)
    expect(text).toContain('3.4 million')
  })

  it('no hand-over, no engine message: a plain Stop adds nothing', async () => {
    const h = makeHarness({ agent: idleAgent() })
    hs.push(h)
    const { run } = await startIdleAgentRun(h, { text: 'Find the length of the Nile in 3 sources.' })
    run.ledger.register(['Source one', 'Source two'])
    run.ledger.complete('Source one', 'Nile 6,650 km')
    h.rt.stop(run.id)
    await h.rt.idle()
    expect(messages(h).filter((m) => m.role === 'assistant')).toHaveLength(0)
  })
})
