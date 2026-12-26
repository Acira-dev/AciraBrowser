// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), R6, plus guards of the restart after a crash. The runtime's start (`recover`) read the whole event list of EVERY stored run to find the few left live or interrupted: about
// 80 ms per 1,000 finished runs of 80 events on every start, growing with the history. Only a run left live, or one already marked interrupted, has its events read now; what the restart writes is unchanged.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent, Store } from '../../src/contracts'
import { createAgentRuntime } from '../../src/runtime'
import { createStore } from '../../src/store'
import { FakeHost, makeTools, realAgentFactory, scriptedModel, World } from './helpers'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const rid = (n: number) => `run_${n.toString(16).padStart(16, '0')}`
const step = (runId: string, chatId: string, seq: number): RunEvent => ({ runId, chatId, seq, at: 1000 + seq, type: 'step', step: { workerId: 'root', tool: 'snapshot', kind: 'read', summary: `Read page ${seq}`, profile: { profileId: 'p', label: 'A', name: 'P', home: true } } } as never)

function seeded(finished: number) {
  const dir = mkdtempSync(join(tmpdir(), 'acira-hunt-recover-'))
  dirs.push(dir)
  const store = createStore({ dir })
  store.transaction(() => {
    for (let r = 0; r < finished; r++) {
      const id = rid(r)
      store.repo('runs').put({ id, chatId: `chat-${r}`, state: r % 3 ? 'done' : 'stopped', startedAt: 1000 + r, endedAt: 2000 + r, title: 'x', posture: 'ask_first', principal: { kind: 'agent', chatId: `chat-${r}` }, homeProfileId: 'p' } as never)
      for (let s = 1; s <= 20; s++) store.appendEvent(step(id, `chat-${r}`, s))
    }
    // left live by a crash: one running with a write in flight, one waiting on the person
    store.repo('runs').put({ id: rid(9001), chatId: 'chat-live', state: 'running', startedAt: 5000, title: 'x', posture: 'ask_first', principal: { kind: 'agent', chatId: 'chat-live' }, homeProfileId: 'p', inflight: [{ opId: 'op1', workerId: 'root', tool: 'act', effect: 'write' }] } as never)
    store.appendEvent(step(rid(9001), 'chat-live', 1))
    store.repo('runs').put({ id: rid(9002), chatId: 'chat-wait', state: 'awaiting_approval', startedAt: 5000, title: 'x', posture: 'ask_first', principal: { kind: 'agent', chatId: 'chat-wait' }, homeProfileId: 'p' } as never)
    // marked interrupted by the store before the runtime started, its closing events not written yet
    store.repo('runs').put({ id: rid(9003), chatId: 'chat-int', state: 'interrupted', startedAt: 5000, endedAt: 6000, title: 'x', posture: 'ask_first', principal: { kind: 'agent', chatId: 'chat-int' }, homeProfileId: 'p' } as never)
  })
  return store
}

function start(store: Store) {
  const host = new FakeHost()
  const model = scriptedModel([{ text: 'ok' }]).model
  return createAgentRuntime({ host, store, secrets: { available: () => true, encrypt: (s: string) => s, decrypt: (s: string) => s }, providers: () => ({ id: 'p1', kind: 'anthropic', model: 'mock' }), tools: makeTools(new World(host)), agent: realAgentFactory, emit: () => undefined, emitChunk: () => undefined, models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }), contentPolicy: { isLocal: () => true } } as never)
}

function counting(store: ReturnType<typeof createStore>): { calls: string[] } {
  const probe = { calls: [] as string[] }
  const events = store.events.bind(store)
  ;(store as { events: (id: string) => RunEvent[] }).events = (id) => { probe.calls.push(id); return events(id) }
  return probe
}

describe('R6: the runtime\'s start reads the events of the runs that need it only', () => {
  it('300 finished runs and 3 that a crash left: events are read for the 3, not for the 303', async () => {
    const store = seeded(300)
    const probe = counting(store)
    const rt = start(store)
    expect(probe.calls.sort()).toEqual([rid(9001), rid(9002), rid(9003)].sort())
    await rt.dispose()
    store.close()
  })

  it('guard: what the restart writes is unchanged: the live runs become interrupted with their closing events, a write in flight is "unknown", an interrupted run gets its closing event once', async () => {
    const store = seeded(5)
    const rt = start(store)
    const live = store.repo<any>('runs').get(rid(9001))
    expect(live).toMatchObject({ state: 'interrupted', inflight: [] })
    expect(typeof live.endedAt).toBe('number')
    const liveEvents = store.events(rid(9001))
    expect(liveEvents.filter((e) => e.type === 'step' && (e as { step: { delivery?: string } }).step.delivery === 'unknown')).toHaveLength(1)
    expect(liveEvents.at(-1)).toMatchObject({ type: 'run.state', state: 'interrupted', reason: 'restart' })
    expect(store.repo<any>('runs').get(rid(9002)).state).toBe('interrupted')
    expect(store.events(rid(9003)).at(-1)).toMatchObject({ type: 'run.state', state: 'interrupted' })
    for (let r = 0; r < 5; r++) expect(store.repo<any>('runs').get(rid(r)).state).toBe(r % 3 ? 'done' : 'stopped')
    await rt.dispose()
    // a second start (another restart) writes nothing more
    const counts = [rid(9001), rid(9002), rid(9003)].map((id) => store.events(id).length)
    const again = start(store)
    expect([rid(9001), rid(9002), rid(9003)].map((id) => store.events(id).length)).toEqual(counts)
    await again.dispose()
    store.close()
  })
})
