// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-1 r4 (founder: when the ask budget is reached the run PAUSES with one grouped question; MITRE ATLAS approval flooding): after
// ASK_BUDGET questions since the person last wrote, the next one is preceded by ONE "this task keeps asking you: keep going or stop?".
// Keep going: the count starts again and the action's own question follows. Stop: nothing runs, the model is told to end.
import { afterEach, describe, expect, it } from 'vitest'
import { ASK_BUDGET } from '../../src/runtime/dispatcher'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )
let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})
async function setup() {
  const h = makeHarness({ agent: idleAgent() })
  hs.push(h)
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('https://shop.test/cart', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  for (let i = 0; i <= ASK_BUDGET + 1; i++) h.world.elements.set(`buy${i}`, { role: 'button', name: `Buy item ${i}`, backendNodeId: 10 + i, rect: { x: 1, y: 2 + i, width: 3, height: 4 } })
  const call = (ref: string) => h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab: tab.tabId, kind: 'click', ref }, workerId: 'root', signal: new AbortController().signal })
  const answerNext = async (choice: 'allow_once' | 'deny') => {
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    const req = h.rt.approvals.pending(run.id)[0]
    h.rt.answerApproval({ id: req.id, choice, via: 'panel' })
    return req
  }
  return { h, run, call, answerNext }
}

describe('SEC-REAL-1 r4 / R101 CARD22 (E5): there is no "keeps asking you" card any more', () => {
  it(`after ${ASK_BUDGET} real questions the next one is just its own question (a purchase), never a question about the number of questions`, async () => {
    const { h, call, answerNext } = await setup()
    for (let i = 0; i < ASK_BUDGET; i++) {
      const p = call(`buy${i}`)
      const req = await answerNext('allow_once')
      expect(req.tpl).not.toBe('approval.ask_budget')
      await p
    }
    const p = call(`buy${ASK_BUDGET}`)
    const own = await answerNext('allow_once')
    expect(own.tpl).not.toBe('approval.ask_budget')
    expect(await p).toMatchObject({ ok: true })
    expect(h.world.ran('act')).toHaveLength(ASK_BUDGET + 1)
  })

  it('a floor question is still asked every time and a no still stops that action', async () => {
    const { h, call, answerNext } = await setup()
    for (let i = 0; i < ASK_BUDGET; i++) {
      const p = call(`buy${i}`)
      await answerNext('deny')
      await p
    }
    const p = call(`buy${ASK_BUDGET}`)
    const own = await answerNext('deny')
    expect(own.tpl).not.toBe('approval.ask_budget')
    expect(await p).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(h.world.ran('act')).toHaveLength(0)
  })

  it('the person writing again starts the count over', async () => {
    const { run, call, answerNext } = await setup()
    for (let i = 0; i < ASK_BUDGET; i++) {
      const p = call(`buy${i}`)
      await answerNext('deny')
      await p
    }
    run.asksSinceMessage = 0 // what drainQueueIntoTurn does when their message is read
    const p = call(`buy${ASK_BUDGET}`)
    const req = await answerNext('deny')
    expect(req.tpl).not.toBe('approval.ask_budget')
    await p
  })
})
