// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L1 (hole 4, the reverse channel): a task that holds pages of a site that stays on this computer does not send a message or post on a SILENT allow (a saved rule): the ordinary
// question of the action is asked instead. An ordinary task is unchanged (nothing asked), and the question is the action's own card, not a new one.
import { afterEach, describe, expect, it } from 'vitest'
import type { ActionFacts, PolicyInput, Verdict } from '../../src/contracts'
import { createStubGate } from '../../src/runtime'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => {
  if (opts.signal?.aborted) return resolve()
  opts.signal?.addEventListener('abort', () => resolve(), { once: true })
}))
const allow = (cls: string): Verdict => ({ decision: 'allow', tier: 1, actionClass: cls, ruleIds: ['t.rule'], reasonTpl: 'why.rule.allow', locked: false } as never)

async function setup() {
  const stubs = createStubGate()
  const classOf = (f: ActionFacts) => (f.target?.name === 'Send' ? 'send_message' : 'click')
  const policy = Object.assign(Object.create(Object.getPrototypeOf(stubs.policy)), stubs.policy, {
    classify: (f: ActionFacts) => ({ actionClass: classOf(f), tier: 1 }),
    evaluate: (i: PolicyInput) => allow(classOf(i.facts)),
  })
  const h = makeHarness({ agent: idleAgent(), overrides: { policy } as never })
  hs.push(h)
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('https://shop.test/inbox', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  h.world.elements.set('send', { role: 'button', name: 'Send', backendNodeId: 7, rect: { x: 1, y: 2, width: 3, height: 4 } } as never)
  const send = () => h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab: tab.tabId, kind: 'click', ref: 'send' }, workerId: 'root', signal: new AbortController().signal })
  return { h, run, send }
}
const BANK = 'https://bank-fx.test/statement'

describe('a task that holds pages that stay on this computer: a send is never a silent allow', () => {
  it('an ordinary task: the saved rule runs the send silently (nothing asked)', async () => {
    const { h, run, send } = await setup()
    const r = await send()
    expect(r.ok).toBe(true)
    expect(h.rt.approvals.pending(run.id)).toEqual([])
  })

  it('after a model on this computer read the bank page: the same send asks, with the action\'s own card and the reason', async () => {
    const { h, run, send } = await setup()
    await h.rt.taskGuards.content.noteLocalRead({ run, facts: { tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId: 't', url: BANK, origin: new URL(BANK).origin }, result: { ok: true, delivery: 'done', data: {} } })
    const done = send()
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    const q = h.rt.approvals.pending(run.id)[0]!
    expect(q.whyTpl).toBe('approval.why.content_held')
    expect(q.tpl).not.toBe('approval.content_site') // the action's own question, not a new kind
    h.rt.answerApproval({ id: q.id, choice: 'deny', via: 'panel' })
    expect((await done).ok).toBe(false)
  })

  it('a saved OK for a cloud model on that site lifts it (the task no longer holds pages that must stay)', async () => {
    const { h, run, send } = await setup()
    await h.rt.taskGuards.content.noteLocalRead({ run, facts: { tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId: 't', url: BANK, origin: new URL(BANK).origin }, result: { ok: true, delivery: 'done', data: {} } })
    h.store.repo<{ id: string; decision: string; at: number }>('content_sites').put({ id: 'bank-fx.test', decision: 'allow_cloud', at: 1 })
    const r = await send()
    expect(r.ok).toBe(true)
    expect(h.rt.approvals.pending(run.id)).toEqual([])
  })
})
