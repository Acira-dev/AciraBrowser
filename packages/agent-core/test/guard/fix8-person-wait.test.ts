// SPDX-License-Identifier: AGPL-3.0-only
// FIX8 item 2 (real runtime): the guard's list of runs that wait for the PERSON is exactly the runs with an open question card (guard/person-wait.ts, fed by runtime/approvals.ts, where the card is counted in
// run.blockers.approvals), and a stop made by the guard (the lifecycle's `stopRun` is the runtime's `stop`, compose.ts) closes an open card: nothing is left that does nothing when clicked.
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { beginPersonWait, isPersonWaiting } from '../../src/guard/person-wait'
import { personWait } from '../../src/guard/call'
import { runInTask } from '../../src/guard/task-context'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'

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
  const { run } = await startIdleAgentRun(h, { chatId: 'chat-1', text: 'Use shop.test please' })
  const tab = h.host.addTab('https://shop.test/cart', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2, rect: { x: 1, y: 2, width: 3, height: 4 } })
  const click = () => h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab: tab.tabId, kind: 'click', ref: 'buy' }, workerId: 'root', signal: new AbortController().signal })
  return { h, run, click }
}

describe('a run is waiting for the person exactly while a question of it is open', () => {
  it('a card opens: the run waits; "allow once" answers it: the run no longer waits (one wait for one question)', async () => {
    const { h, run, click } = await setup()
    expect(isPersonWaiting(run.id)).toBe(false)
    const p = click()
    await h.waitFor(() => h.rt.approvals.pending(run.id).length >= 1)
    expect(h.rt.approvals.pending(run.id)).toHaveLength(1) // ONE question
    expect(isPersonWaiting(run.id)).toBe(true)
    const [q] = h.rt.approvals.pending(run.id)
    expect(h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'panel' })).toMatchObject({ ok: true })
    await p
    expect(isPersonWaiting(run.id)).toBe(false)
    expect(h.eventsOf('approval.requested')).toHaveLength(1) // the run carried on after the answer without asking again
  })

  it('a stop made by the guard (the expired sentence) closes the open card: it resolves as cancelled by the stop, an answer after that is refused, the run no longer waits', async () => {
    const { h, run, click } = await setup()
    const p = click()
    await h.waitFor(() => h.rt.approvals.pending(run.id).length >= 1)
    const [q] = h.rt.approvals.pending(run.id)
    expect(isPersonWaiting(run.id)).toBe(true)
    void h.rt.stop(run.id, 'guard_expired') // what `stopRun` of the guard lifecycle does (compose.ts)
    await h.waitFor(() => h.rt.approvals.pending(run.id).length === 0)
    const resolved = h.eventsOf('approval.resolved').filter((e) => (e as Extract<RunEvent, { type: 'approval.resolved' }>).id === q!.id)
    expect(resolved).toHaveLength(1)
    expect(resolved[0]).toMatchObject({ choice: 'cancelled_by_stop' })
    expect(h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'panel' })).toMatchObject({ ok: false }) // never a card that silently does nothing: it is gone
    await p.catch(() => undefined)
    expect(isPersonWaiting(run.id)).toBe(false)
  })
})

describe('the pause offer (`personWait`) is a person wait too; nothing else is', () => {
  it('personWait in a task context counts for that task while it lasts; outside a task context it counts for nobody; the end is idempotent', async () => {
    let release: () => void = () => undefined
    const p = runInTask('run-pw', () => personWait(() => new Promise<void>((r) => { release = r })))
    expect(isPersonWaiting('run-pw')).toBe(true)
    release()
    await p
    expect(isPersonWaiting('run-pw')).toBe(false)
    await personWait(async () => undefined) // no task context: nothing registered
    const a = beginPersonWait('run-x'); const b = beginPersonWait('run-x') // two open questions of one run
    a(); a()
    expect(isPersonWaiting('run-x')).toBe(true)
    b()
    expect(isPersonWaiting('run-x')).toBe(false)
  })
})
