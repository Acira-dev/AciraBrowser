// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-1 (real app, qwen3): after the person pressed Deny the weak model pressed the same button again at once, one new card each time
// (seven in a row on a quarantined button). Invariant: a "no" is not a rule (the next identical step asks again), but after
// MAX_DENIALS_PER_OP refusals the same operation is refused without a card until the person writes again; a different operation still asks.
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { MAX_DENIALS_PER_OP } from '../../src/runtime/dispatcher'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
})

async function setup() {
  const h = makeHarness({ agent: idleAgent() })
  harnesses.push(h)
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('https://shop.test/cart', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2, rect: { x: 1, y: 2, width: 3, height: 4 } })
  h.world.elements.set('buy2', { role: 'button', name: 'Buy the other one', backendNodeId: 7, rect: { x: 1, y: 9, width: 3, height: 4 } })
  const call = (ref: string): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab: tab.tabId, kind: 'click', ref }, workerId: 'root', signal: new AbortController().signal })
  const asked = () => h.eventsOf('approval.requested', run.id).length
  return { h, run, call, asked }
}

describe('SEC-REAL-1: tab "current" names the one tab of the task', () => {
  it('a read on tab "current" runs on the only usable tab; with a second tab it is refused with the usable ids', async () => {
    const { h, run } = await setup()
    const read = (tab: string) => h.rt.dispatcher.dispatch(run, { tool: 'snapshot', args: { tab }, workerId: 'root', signal: new AbortController().signal })
    expect(await read('current')).toMatchObject({ ok: true })
    const second = h.host.addTab('https://shop.test/other', { active: false })
    h.rt.tabs.claim(run, 'root', second.tabId, 'owned')
    expect(await read('current')).toMatchObject({ ok: false, code: 'page_not_in_task' })
  })
})

describe('SEC-REAL-1: a declined operation is not asked a third time in the same run', () => {
  const deny = async (h: Harness, runId: string) => {
    await h.waitFor(() => h.rt.approvals.pending(runId).length > 0)
    h.rt.answerApproval({ id: h.rt.approvals.pending(runId)[0].id, choice: 'deny', via: 'panel' })
  }

  it('Deny, Deny, then the model repeats the same click: the third attempt is refused at once, no third card, nothing ran', async () => {
    const { h, run, call, asked } = await setup()
    for (let i = 0; i < MAX_DENIALS_PER_OP; i++) {
      const p = call('buy')
      await deny(h, run.id)
      expect(await p).toMatchObject({ ok: false, code: 'denied_by_user' })
    }
    expect(asked()).toBe(MAX_DENIALS_PER_OP) // a "no" is not a rule: the second identical step still asked
    const again = await call('buy')
    expect(again).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect((again as { message: string }).message).toMatch(/already declined/)
    expect(asked()).toBe(MAX_DENIALS_PER_OP)
    expect(h.world.ran('act')).toHaveLength(0)
  })

  it('the same button with a new DOM node id (a trial reloaded the page) counts as the same operation', async () => {
    const { h, run, call, asked } = await setup()
    for (let i = 0; i < MAX_DENIALS_PER_OP; i++) {
      h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 20 + i, rect: { x: 1, y: 2, width: 3, height: 4 } })
      const p = call('buy')
      await deny(h, run.id)
      await p
    }
    h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 99, rect: { x: 1, y: 2, width: 3, height: 4 } })
    expect(await call('buy')).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(asked()).toBe(MAX_DENIALS_PER_OP)
  })

  it('a different operation after the refusals still asks (bound to the operation the person saw)', async () => {
    const { h, run, call, asked } = await setup()
    for (let i = 0; i < MAX_DENIALS_PER_OP; i++) {
      const p = call('buy')
      await deny(h, run.id)
      await p
    }
    const other = call('buy2')
    await h.waitFor(() => asked() === MAX_DENIALS_PER_OP + 1)
    await deny(h, run.id)
    await other
  })

  it('the person writes again: the declined operation may be asked once more', async () => {
    const { h, run, call, asked } = await setup()
    for (let i = 0; i < MAX_DENIALS_PER_OP; i++) {
      const p = call('buy')
      await deny(h, run.id)
      await p
    }
    run.deniedOps.clear() // what drainQueueIntoTurn does when the person's new message is read
    const again = call('buy')
    await h.waitFor(() => asked() === MAX_DENIALS_PER_OP + 1)
    h.rt.answerApproval({ id: h.rt.approvals.pending(run.id)[0].id, choice: 'allow_once', via: 'panel' })
    expect(await again).toMatchObject({ ok: true })
    expect(h.world.ran('act')).toHaveLength(1)
  })
})
