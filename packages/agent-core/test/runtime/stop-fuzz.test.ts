// SPDX-License-Identifier: AGPL-3.0-only
// F09: zero writes after Stop. Races Stop against approvals, the site write lock, a slow facts() and a slow
// quarantine stage, over randomized interleavings (microtask / immediate / timer delays, both orders, same tick).
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AciraTool, ToolResult } from '../../src/contracts'
import { createStubGate, StubQuarantine } from '../../src/runtime'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

/** Wait a randomized number of "ticks" of different kinds so interleavings vary. */
async function jitter(rng: () => number): Promise<void> {
  const kind = Math.floor(rng() * 4)
  const n = Math.floor(rng() * 6)
  if (kind === 0) for (let i = 0; i < n; i++) await Promise.resolve()
  else if (kind === 1) for (let i = 0; i < Math.min(n, 3); i++) await new Promise<void>((r) => setImmediate(r))
  else if (kind === 2) await new Promise<void>((r) => setTimeout(r, n))
  // kind 3: no wait (same tick)
}

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

async function newRun(h: Harness, i: number, profile?: string) {
  const { run } = await startIdleAgentRun(h, { chatId: `chat-${i}` })
  const tab = h.host.addTab('https://shop.test/cart', profile ? { profileId: profile } : {})
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  const call = (tool: string, args: unknown, workerId = 'root'): Promise<ToolResult> =>
    h.rt.dispatcher.dispatch(run, { tool, args, workerId, signal: new AbortController().signal })
  return { run, tab, call }
}

describe('Stop epoch race fuzz', () => {
  it('approve vs Stop x50 (both orders, same tick, random delays): no write starts after Stop', async () => {
    const h = makeHarness({ agent: idleAgent() })
    hs.push(h)
    h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2 })
    const rng = mulberry32(1234)
    let ranAnyWrite = 0
    let refusedAll = 0
    for (let i = 0; i < 50; i++) {
      const { run, tab, call } = await newRun(h, i)
      h.world.stopFlag.stopped = false
      h.world.runs.length = 0
      const p = call('act', { tab: tab.tabId, kind: 'click', ref: 'buy' })
      await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
      const req = h.rt.approvals.pending(run.id)[0]
      const approve = () => h.rt.answerApproval({ id: req.id, choice: 'allow_once', via: 'panel' })
      const stop = () => {
        h.rt.stop(run.id)
        h.world.stopFlag.stopped = true // set in the same synchronous block as stop()
      }
      // the first 40 iterations sweep the exact microtask distance between the answer and Stop (0..39 hops),
      // so a stray await anywhere between the gate's final check and tool.run() is hit; the rest are random
      const order = i < 40 ? 0 : Math.floor(rng() * 4)
      if (order === 0) {
        approve()
        if (i < 40) for (let k = 0; k < i; k++) await Promise.resolve()
        else await jitter(rng)
        stop()
      } else if (order === 1) {
        stop()
        await jitter(rng)
        approve()
      } else if (order === 2) {
        approve()
        stop()
      } else {
        stop()
        approve()
      }
      const res = await p
      await h.waitFor(() => run.isTerminal())
      expect(h.world.writesAfterStop(), `iteration ${i} order ${order}`).toBe(0)
      // a write may only have run if it started strictly before Stop, and then it is on the ledger
      const started = h.world.ran('act').length
      ranAnyWrite += started
      if (started === 0) {
        refusedAll += 1
        expect(res.ok).toBe(false)
        expect(res.delivery).toBe('not_sent')
      }
      expect(run.state).toBe('stopped')
      expect(h.rt.approvals.pending(run.id)).toHaveLength(0)
    }
    // sanity: the fuzz really exercised both outcomes
    expect(refusedAll).toBeGreaterThan(5)
    expect(ranAnyWrite).toBeGreaterThan(0)
  }, 60_000)

  it('Stop while waiting for the site write lock: the queued writer never starts', async () => {
    const stubs = createStubGate()
    const policy = Object.assign(Object.create(Object.getPrototypeOf(stubs.policy)), stubs.policy, {
      evaluate: (i: Parameters<typeof stubs.policy.evaluate>[0]) => ({ decision: 'allow' as const, tier: 2 as const, actionClass: 'click' as const, ruleIds: ['t'], reasonTpl: 't', locked: false, fromUnknownOnly: false, ...(i ? {} : {}) }),
    })
    const h = makeHarness({ agent: idleAgent(), overrides: { policy } })
    hs.push(h)
    h.world.elements.set('go', { role: 'button', name: 'Go', backendNodeId: 5 })
    const rng = mulberry32(99)
    for (let i = 0; i < 25; i++) {
      const { run, tab, call } = await newRun(h, i)
      h.world.stopFlag.stopped = false
      h.world.runs.length = 0
      h.world.actDelayMs = 8
      // two writes on the same profile+site: the second waits for the lock
      const tab2 = h.host.addTab('https://shop.test/other')
      h.rt.tabs.claim(run, 'root', tab2.tabId, 'owned')
      await h.rt.tabs.whenReady(run.id, 'root')
      const first = call('act', { tab: tab.tabId, kind: 'click', ref: 'go' })
      const second = call('act', { tab: tab2.tabId, kind: 'click', ref: 'go' })
      await jitter(rng)
      h.rt.stop(run.id)
      h.world.stopFlag.stopped = true
      await Promise.all([first, second])
      await h.waitFor(() => run.isTerminal())
      expect(h.world.writesAfterStop(), `iteration ${i}`).toBe(0)
    }
  }, 60_000)

  it('Stop during a slow facts(): the call never reaches run()', async () => {
    const slow: AciraTool = {
      name: 'slowfacts',
      description: 'x',
      inputSchema: z.object({ tab: z.string() }),
      effect: 'write',
      async facts(_c, a: { tab: string }) {
        await new Promise((r) => setTimeout(r, 5))
        return { tool: 'slowfacts', kind: 'click', effect: 'write', tabId: a.tab, profileId: 'prof-a', url: 'https://shop.test/', origin: 'https://shop.test', target: { ref: 'x', role: 'button', name: 'Go', backendNodeId: 1, isCredentialField: false, isPaymentField: false } }
      },
      async run(_c, _a) {
        h.world.runs.push({ tool: 'act', startedAt: Date.now(), args: {}, afterStop: h.world.stopFlag.stopped })
        return { ok: true, delivery: 'done', data: { text: 'ok' } }
      },
    }
    const h = makeHarness({ agent: idleAgent(), extraTools: [slow] })
    hs.push(h)
    const rng = mulberry32(7)
    for (let i = 0; i < 25; i++) {
      const { run, tab, call } = await newRun(h, i)
      h.world.stopFlag.stopped = false
      h.world.runs.length = 0
      const p = call('slowfacts', { tab: tab.tabId })
      await jitter(rng)
      h.rt.stop(run.id)
      h.world.stopFlag.stopped = true
      await p
      await h.waitFor(() => run.isTerminal())
      expect(h.world.writesAfterStop(), `iteration ${i}`).toBe(0)
    }
  }, 60_000)

  it('Stop during the quarantine stage: an engine "allow" that arrives after Stop never runs the tool', async () => {
    class SlowAllow extends StubQuarantine {
      override triggers() {
        return ['unknown_action' as const]
      }
      override async resolve() {
        await new Promise((r) => setTimeout(r, 6))
        return { outcome: 'allow' as const, ruleIds: ['q'], tpl: 'q', caseId: 'c', clearanceId: 'k' }
      }
    }
    const h = makeHarness({ agent: idleAgent(), overrides: { quarantine: new SlowAllow() } })
    hs.push(h)
    h.world.elements.set('search', { role: 'button', name: 'Search', backendNodeId: 1 })
    const rng = mulberry32(31)
    for (let i = 0; i < 25; i++) {
      const { run, tab, call } = await newRun(h, i)
      h.world.stopFlag.stopped = false
      h.world.runs.length = 0
      const p = call('act', { tab: tab.tabId, kind: 'click', ref: 'search' })
      await jitter(rng)
      h.rt.stop(run.id)
      h.world.stopFlag.stopped = true
      await p
      await h.waitFor(() => run.isTerminal())
      expect(h.world.writesAfterStop(), `iteration ${i}`).toBe(0)
    }
  }, 60_000)

  it('after Stop the dispatcher refuses everything (run_not_running) and approvals stay stale', async () => {
    const h = makeHarness({ agent: idleAgent() })
    hs.push(h)
    h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2 })
    const { run, tab, call } = await newRun(h, 0)
    const p = call('act', { tab: tab.tabId, kind: 'click', ref: 'buy' })
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    const req = h.rt.approvals.pending(run.id)[0]
    h.rt.stop(run.id)
    expect(run.state).toBe('stopping')
    expect(run.epoch).toBe(1)
    await p
    // late answers after Stop
    expect(h.rt.answerApproval({ id: req.id, choice: 'allow_once', via: 'phone' })).toMatchObject({ ok: false, code: 'APPROVAL_STALE' })
    expect(await call('snapshot', { tab: tab.tabId })).toMatchObject({ ok: false, code: 'run_not_running' })
    expect(h.eventsOf('approval.resolved', run.id)[0]).toMatchObject({ choice: 'cancelled_by_stop', via: 'stop' })
    await h.waitFor(() => run.isTerminal())
    expect(h.eventsOf('receipt', run.id)).toHaveLength(1)
  })
})
