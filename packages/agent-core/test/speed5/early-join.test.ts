// SPDX-License-Identifier: AGPL-3.0-only
// SPEED5 EARLY + SHOP4 + AWAY3 (the join, checked by meaning): the lead's first model call that runs beside the task card does NOTHING but ask the model. So with the card open:
//   - the safety server is not asked for any step (no tool is dispatched), whether it is away or not; a step the early answer asks for is decided only after Run, by the same checks as without the early call;
//   - Stop ends the call at once and nothing runs; the run's wait signal for the safety server (AWAY3) ends with it;
//   - a take-over of a tab of the run (AWAY3) ends the wait signal at once; the early answer's step on that tab does not run while the person holds it;
//   - a robot check that is the FIRST thing the early answer's first step meets becomes the same OFFER lock as without the early call (SHOP4): it is not a take-over, the run keeps its waits (AWAY3).
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AciraTool } from '../../src/contracts'
import { LocalDecisionClient } from '../../src/guard'
import { FakeHost, makeHarness, makeTools, scriptedModel, World, type Harness, type ScriptedStep } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs.splice(0)) await h.rt.dispose()
})
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const T = 30_000

const proposeRules: AciraTool = {
  name: 'propose_task_rules',
  description: 'x',
  inputSchema: z.object({}),
  effect: 'read',
  async facts() {
    return { tool: 'propose_task_rules', kind: 'meta', effect: 'read' }
  },
  async run() {
    return { ok: true, delivery: 'done', data: { text: 'ok' } }
  },
}

const TEXT = 'Buy the blue mug on https://shop.test'
const SNAP: ScriptedStep = { toolCalls: [{ name: 'snapshot', args: {} }] }

/** The card is a stub the test holds open (`release(true)` = Run, `release(false)` = Not now); the decisions client may be "away" (every call fails, as the server being away does). */
function rig(steps: ScriptedStep[], opts: { away?: boolean; check?: boolean } = {}) {
  const host = new FakeHost()
  const world = new World(host)
  const check = { on: false }
  const names: string[] = []
  const decisions = opts.away
    ? (new Proxy({}, { get: (_t, name) => async () => { names.push(String(name)); throw new Error('the safety server is away') } }) as never)
    : undefined
  let release: (run: boolean) => void = () => undefined
  const card = new Promise<boolean>((res) => { release = res })
  const tools = [
    ...makeTools(world).map((t) =>
      t.name === 'snapshot'
        ? {
            ...t,
            run: async (c: unknown, a: unknown, f: unknown) => {
              const r = (await (t as unknown as { run: (c: unknown, a: unknown, f: unknown) => Promise<{ ok: boolean; data?: Record<string, unknown> }> }).run(c, a, f))
              return r.ok && check.on ? { ...r, data: { ...r.data, humanCheck: { blocking: true } } } : r
            },
          }
        : t,
    ),
    proposeRules,
  ]
  const { model, calls } = scriptedModel(steps)
  const h = makeHarness({
    host,
    tools: tools as never,
    model: model as never,
    overrides: {
      ...(decisions ? { decisions, decisionTimeoutMs: 40 } : { decisions: new LocalDecisionClient() }),
      probeWall: async () => 'blocked',
      siteFacts: async () => ({ cookies: false, storage: false, httpAuth: false }) as never,
      autoRulesCard: (async (i: { runId: string; signal: AbortSignal }) => {
        const run = (h.rt as unknown as { runs: Map<string, { cardApplied: boolean }> }).runs.get(i.runId)!
        const ended = new Promise<boolean>((res) => i.signal.addEventListener('abort', () => res(false), { once: true })) // Stop ends the card
        if (await Promise.race([card, ended])) run.cardApplied = true
      }) as never,
    },
  })
  hs.push(h)
  return { h, world, host, calls, check, names, release: (run: boolean) => release(run) }
}

/** Starts the task on a tab of shop.test and waits until the card is open and the early call has been asked and has had every chance to run its tool. */
async function openCard(r: ReturnType<typeof rig>) {
  const tab = r.host.addTab('https://shop.test/', { active: true })
  const started = await r.h.rt.send({ chatId: 'c-join', text: TEXT, posture: 'ask_first' })
  const run = r.h.runObj(started.runId)
  await r.h.waitFor(() => run.preRunCardOpen === true, 4000)
  await r.h.waitFor(() => r.calls.length > 0, 4000)
  await sleep(150)
  return { run, tab }
}

describe('SPEED5 EARLY with the safety server away and the card open', () => {
  it('the early call asks the safety server for nothing and no tool runs; Stop ends it at once and the wait signal with it', async () => {
    const r = rig([SNAP, { text: 'never' }], { away: true })
    const { run } = await openCard(r)
    expect(r.calls).toHaveLength(1) // the model WAS asked (beside the card)
    expect(r.world.ran('snapshot'), 'its step did not run').toHaveLength(0)
    const stepAsks = r.names.filter((n) => n !== 'tables' && n !== 'permit') // the task's permit and the tables are the task's start, not a step
    expect(stepAsks, `the server was asked about a step while the card was open: ${r.names.join(',')}`).toEqual([])
    const wait = r.h.rt.stopSignalOf(run.id)
    expect(wait.aborted).toBe(false)
    await r.h.rt.stop(run.id, 'user')
    await r.h.rt.idle()
    expect(wait.aborted).toBe(true)
    expect(['stopped', 'cancelled']).toContain(run.state)
    expect(r.world.ran('snapshot')).toHaveLength(0)
    expect(r.calls).toHaveLength(1) // no second call
  }, T)

  it('Run with the server away: the early answer\'s buying step is checked only now, strictly (a question, nothing runs unasked), exactly as without the early call', async () => {
    const r = rig([{ toolCalls: [{ name: 'act', args: { kind: 'click', ref: 'buy' } }] }, { text: 'never' }], { away: true })
    r.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2, rect: { x: 10, y: 20, width: 100, height: 40 } } as never)
    const { run } = await openCard(r)
    expect(r.world.ran('act'), 'while the card is open nothing runs').toHaveLength(0)
    expect(r.h.events.filter((e) => e.type === 'approval.requested'), 'and nothing is asked yet').toHaveLength(0)
    r.release(true)
    await r.h.waitFor(() => r.h.events.some((e) => e.type === 'approval.requested'), 5000) // only after Run is the step put to the checks: the server is away, so it is a question
    expect(r.world.ran('act'), 'the buy click waits for the person: it did not run unasked').toHaveLength(0)
    await r.h.rt.stop(run.id, 'user')
    await r.h.rt.idle()
    expect(r.world.ran('act')).toHaveLength(0)
  }, T)
})

describe('SPEED5 EARLY with a take-over while the card is open', () => {
  it('the person takes the tab over while the early call is in flight: the wait signal ends at once; Run does not run the step of the early answer on the held tab', async () => {
    const r = rig([SNAP, { text: 'never' }])
    const { run, tab } = await openCard(r)
    const wait = r.h.rt.stopSignalOf(run.id)
    ;(r.h.rt as unknown as { takeover: { lock(run: unknown, tab: unknown, o: unknown): unknown } }).takeover.lock(run, tab.tabId, { reason: 'user_input_detected', kind: 'user_input', workerId: 'root' })
    await sleep(150)
    expect(wait.aborted).toBe(true)
    r.release(true)
    await sleep(300)
    expect(r.world.ran('snapshot'), 'the held tab is not touched').toHaveLength(0)
    await r.h.rt.stop(run.id, 'user')
  })
})

describe('SPEED5 EARLY + SHOP4/AWAY3: a robot check as the first thing that happens', () => {
  it('Run: the early answer\'s first step meets a robot check: the same OFFER lock as without the early call; it is not a take-over, so the run keeps its waits and its retry', async () => {
    const r = rig([SNAP, { hang: true }])
    r.check.on = true
    const { run } = await openCard(r)
    expect(r.world.ran('snapshot')).toHaveLength(0)
    expect([...run.takeovers.values()]).toHaveLength(0)
    const signal = r.h.rt.stopSignalOf(run.id)
    r.release(true)
    await r.h.waitFor(() => run.takeovers.size > 0, 5000)
    expect([...run.takeovers.values()].map((l: { offer?: boolean }) => l.offer)).toEqual([true])
    expect(r.world.ran('snapshot')).toHaveLength(1) // it ran once
    await sleep(150) // longer than the signal's own tick
    expect(signal.aborted, 'an offer lock is not a take-over').toBe(false)
    expect(r.h.rt.stopSignalOf(run.id).aborted).toBe(false)
    expect(run.state).toBe('running')
    await r.h.rt.stop(run.id, 'user')
  })

  it('Not now with a robot check waiting in the thrown-away answer: nothing runs, no offer is made, the model is asked again', async () => {
    const r = rig([SNAP, { text: 'Found the mug.' }])
    r.check.on = true
    const { run } = await openCard(r)
    r.release(false)
    await r.h.rt.idle()
    expect(r.world.ran('snapshot')).toHaveLength(0)
    expect(run.takeovers.size).toBe(0)
    expect(r.calls).toHaveLength(2)
  })
})
