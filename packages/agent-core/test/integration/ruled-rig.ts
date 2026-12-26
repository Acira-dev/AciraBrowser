// SPDX-License-Identifier: AGPL-3.0-only
// The whole core (real policy engine, card, dispatcher, scheduler, store) with a scripted model, for the tests of the 25 Dec 2026 review round of scheduled tasks. Call `disposeRigs` from afterEach.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAciraCore, createStore, type AciraCore, type AgentStore, type RunEvent } from '../../src'
import type { AciraTool, Rule, StepEvent } from '../../src/contracts'
import { FakeHost, makeTools, PROFILE_A, scriptedModel, World, type ScriptedStep } from '../runtime/helpers'
import { fireByClock } from '../scheduler/fire'

export const PANEL = { via: 'panel' } as const
export const SITE = 'https://form-fx.test'
export const TASK = 'Fill in the daily check-in form on form-fx.test and submit it'

const dirs: string[] = []
const stores: AgentStore[] = []
const cores: AciraCore[] = []
export async function disposeRigs(): Promise<void> {
  for (const c of cores.splice(0)) await c.dispose()
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
}

export function rig(steps: ScriptedStep[], opts: { tools?: (tools: AciraTool[], world: World) => AciraTool[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acira-ruled-'))
  dirs.push(dir)
  const store = createStore({ dir })
  stores.push(store)
  const host = new FakeHost()
  const world = new World(host)
  world.elements.set('go', { role: 'button', name: 'Submit', backendNodeId: 1, formAction: `${SITE}/checkin`, fieldSet: 'fs1' } as never)
  const { model, calls } = scriptedModel(steps)
  const events: RunEvent[] = []
  const core = createAciraCore({
    host, store,
    secrets: { available: () => true, encrypt: (s) => s, decrypt: (s) => s },
    emit: (e) => events.push(e),
    emitChunk: () => undefined,
    browserTools: opts.tools ? opts.tools(makeTools(world), world) : makeTools(world),
    models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }),
    mcpPorts: [0],
  })
  cores.push(core)
  const waitFor = async (cond: () => boolean, ms = 6000) => {
    const start = Date.now()
    while (!cond()) {
      if (Date.now() - start > ms) throw new Error('waitFor timed out')
      await new Promise((r) => setTimeout(r, 4))
    }
  }
  const of = <T extends RunEvent['type']>(type: T, runId: string) => events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type && e.runId === runId)
  const stepsOf = (runId: string): StepEvent[] => of('step', runId).map((e) => (e as unknown as { step: StepEvent }).step)
  const save = (over: Record<string, unknown> = {}) => core.platform.scheduler.upsert({ title: 'Check-in', prompt: TASK, profileId: PROFILE_A, spec: { kind: 'daily', hour: 8, minute: 0 }, ...over } as never)
  /** as the clock starts it, to its end */
  const clock = async (scheduleId: string) => {
    const r = await fireByClock(core.platform.scheduler, scheduleId)
    await core.runtime.idle()
    return r.runId!
  }
  const stopReason = (runId: string) => of('run.state', runId).map((e) => e as unknown as { state: string; reason?: string }).find((e) => e.state === 'stopping')?.reason
  /** the person answers every card with Run and every question with Allow once, while `work` goes on */
  const answering = async (work: () => Promise<unknown>) => {
    const t = setInterval(() => {
      for (const e of events.filter((x) => x.type === 'card')) void core.ipc['card.apply']({ cardId: (e as { card: { cardId: string } }).card.cardId }, PANEL).catch(() => undefined)
      for (const e of events.filter((x) => x.type === 'approval.requested')) void core.ipc['approval.answer']({ id: (e as { approval: { id: string } }).approval.id, choice: 'allow_once' }, PANEL).catch(() => undefined)
    }, 20)
    try {
      await work()
    } finally {
      clearInterval(t)
    }
  }
  return { core, store, host, world, events, calls, waitFor, of, steps: stepsOf, save, clock, stopReason, answering }
}

export type Rig = ReturnType<typeof rig>

/** a saved task that carries the plan the person approved: submitting the form on this site is allowed */
export function planned(r: Rig) {
  return withPlan(r, r.save(), [{ scope: 'website', origin: SITE, actionClass: 'submit_form', decision: 'allow' }])
}

/** the plan rows a saved task carries (what `propose` keeps of the card the person ran), written on its row */
export function withPlan<S extends { id: string }>(r: Rig, s: S, rules: Array<Partial<Rule>>): S {
  const rows = (r.core.platform.scheduler as unknown as { schedules(): { get(id: string): object; put(row: unknown): void } }).schedules()
  rows.put({ ...rows.get(s.id), taskRules: rules.map((x, i) => ({ id: `plan${i + 1}`, revision: 1, layer: 'task', locked: false, source: 'skill', createdAt: 0, ...x })) })
  return s
}
