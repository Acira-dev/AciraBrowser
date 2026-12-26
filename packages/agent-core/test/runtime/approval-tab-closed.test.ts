// SPDX-License-Identifier: AGPL-3.0-only
// C26 (cards area, real app): a question stayed on screen with Allow once after the tab it asks about was closed; pressing it ended with "could not be done on this page". A card that can still be answered
// for a page that is gone is a behaviour fault: the question is withdrawn when its tab closes (the card closes with one plain line, an answer after that does nothing, the phone side the same).
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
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
  const { run } = await startIdleAgentRun(h, { chatId: 'chat-1', text: 'Use shop.test please' })
  const a = h.host.addTab('https://shop.test/cart', { active: false })
  const b = h.host.addTab('https://shop.test/other', { active: false })
  for (const [name, tab] of [['root', a], ['second', b]] as const) { h.rt.tabs.claim(run, name, tab.tabId, 'owned'); await h.rt.tabs.whenReady(run.id, name) }
  h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2, rect: { x: 1, y: 2, width: 3, height: 4 } })
  const call = (tab: string, workerId = 'root') => h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab, kind: 'click', ref: 'buy' }, workerId, signal: new AbortController().signal })
  return { h, run, a, b, call }
}

describe('a question about a page is withdrawn when that page closes', () => {
  it('the request carries its tab; closing the tab closes the card with one plain event, an answer after that does nothing, and the step is not run', async () => {
    const { h, run, a, call } = await setup()
    const p = call(a.tabId)
    await h.waitFor(() => h.rt.approvals.pending(run.id).length >= 1)
    const [q] = h.rt.approvals.pending(run.id)
    expect(q.tabId).toBe(a.tabId)
    h.host.fireTabClosed?.(a.tabId)
    await h.waitFor(() => h.rt.approvals.pending(run.id).length === 0)
    const resolved = h.eventsOf('approval.resolved').filter((e) => (e as Extract<RunEvent, { type: 'approval.resolved' }>).id === q.id)
    expect(resolved).toHaveLength(1)
    expect(resolved[0]).toMatchObject({ choice: 'withdrawn' })
    // the phone and the panel: a late answer is refused and nothing runs
    expect(h.rt.answerApproval({ id: q.id, choice: 'allow_once', via: 'phone' })).toMatchObject({ ok: false })
    expect(h.rt.answerApproval({ id: q.id, choice: 'allow_once', via: 'panel' })).toMatchObject({ ok: false })
    const result = await p
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).toMatch(/page was closed/i)
    expect(h.world.ran('act')).toHaveLength(0)
  })

  it('a question about ANOTHER tab of the run stays', async () => {
    const { h, run, a, b, call } = await setup()
    const p = call(b.tabId, 'second')
    await h.waitFor(() => h.rt.approvals.pending(run.id).length >= 1)
    h.host.fireTabClosed?.(a.tabId)
    await new Promise((r) => setTimeout(r, 60))
    expect(h.rt.approvals.pending(run.id)).toHaveLength(1)
    h.rt.answerApproval({ id: h.rt.approvals.pending(run.id)[0]!.id, choice: 'deny', via: 'panel' })
    await p
  })
})
