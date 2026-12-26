// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (19 Dec 2026), area review, O2 (RULED by the team, conservatively; review review attacks it): a schedule the agent proposed from a chat carried no plan, so every run
// of it had nothing approved and every step that needed the person's OK was not done (U10). Now the plan the person approved on THAT chat run's card goes with the schedule, filtered exactly like
// Save as skill. What must not change: an Allow a page or the model proposed, a "this task only" approval of a send / post / buy, a "You asked" send / submit, and anything from a run that read pages
// are never carried; the panel or an outside app cannot set a plan; changing the task text drops it; a Block the person set travels too.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from '../../src'
import type { Rule } from '../../src/contracts'
import { Scheduler } from '../../src/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const row = (over: Partial<Rule>): Rule => ({ id: `r${Math.random()}`, revision: 1, layer: 'task', scope: 'website', origin: 'https://forum.test', actionClass: 'post_publish', decision: 'allow', locked: false, source: 'user', createdAt: 0, runId: 'run_chat', ...over }) as Rule
const CARD: Rule[] = [
  row({}), // the person's own Allow to post on forum.test (approved on the card)
  row({ actionClass: 'delete', decision: 'block' }), // their Block
  row({ actionClass: 'purchase', source: 'ai_suggested' }), // an Allow the model proposed: never carried
  row({ actionClass: 'send_message', source: 'from_message' }), // a "You asked" send (NOFAT): never carried
  row({ actionClass: 'purchase', source: 'from_approval' }), // "allow for this task" on a buy: never carried
]

function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'hunt2-o2-'))
  dirs.push(dir)
  const store = createStore({ dir })
  const clock = { t: Date.UTC(2026, 11, 19, 7, 0), now() { return this.t } }
  const runtime = {
    startRun: vi.fn(async () => ({ runId: 'run_s1', chatId: 'chat_s1' })),
    emit: vi.fn(),
    onEvent: () => () => undefined,
    chatIdOf: () => 'chat_s1',
    startExternalRun: vi.fn(),
    appliedCard: vi.fn((runId: string) => (runId === 'run_chat' ? { rules: CARD } : undefined)),
  }
  const s = new Scheduler({ store, runtime: runtime as never, clock, tz: fixedOffsetTz(0) })
  return { s, runtime, store }
}
const input = { title: 'Weekly update', prompt: 'Post our weekly update on https://forum.test', profileId: 'p', spec: { kind: 'weekly', day: 1, hour: 9, minute: 0 } } as never

async function proposeAndSave(r: ReturnType<typeof rig>, untrusted = false) {
  const p = r.s.propose(input, { runId: 'run_chat', chatId: 'chat_1', untrusted })
  return r.s.answerProposal({ proposalId: p.proposalId, save: true, confirmPrompt: 'Post our weekly update on https://forum.test' })!
}
const seededOf = (r: ReturnType<typeof rig>) => (((r.runtime.startRun.mock.calls as unknown as unknown[][]).at(-1)?.[0] ?? {}) as { seedRules?: Array<{ actionClass: string; decision: string; source: string }> }).seedRules ?? []

describe('O2: a schedule proposed from a chat carries the plan the person approved', () => {
  it('the card shows it, Save keeps it, every run is seeded with it (marked "from skill"); the dropped kinds stay out', async () => {
    const r = rig()
    const p = r.s.propose(input, { runId: 'run_chat', chatId: 'chat_1' })
    expect(p.schedule.taskRules?.map((x) => [x.actionClass, x.decision]).sort()).toEqual([['delete', 'block'], ['post_publish', 'allow']])
    const saved = r.s.answerProposal({ proposalId: p.proposalId, save: true, confirmPrompt: 'Post our weekly update on https://forum.test' })!
    expect(saved.taskRules).toHaveLength(2)
    await r.s.runNow({ scheduleId: saved.id })
    expect(seededOf(r).map((x) => [x.actionClass, x.decision, x.source]).sort()).toEqual([['delete', 'block', 'skill'], ['post_publish', 'allow', 'skill']])
  })
  it('what must not change: a proposal from a run that read pages carries nothing (and runs read-only)', async () => {
    const r = rig()
    const saved = await proposeAndSave(r, true)
    expect(saved.taskRules).toBeUndefined()
    await r.s.runNow({ scheduleId: saved.id })
    expect(seededOf(r)).toEqual([])
  })
  it('what must not change: a run whose card was never applied carries nothing', async () => {
    const r = rig()
    const p = r.s.propose(input, { runId: 'run_other', chatId: 'chat_2' })
    expect(p.schedule.taskRules).toBeUndefined()
  })
  it('what must not change: the person changing the task text drops the plan; changing only the time keeps it', async () => {
    const r = rig()
    const saved = await proposeAndSave(r)
    const moved = r.s.upsert({ id: saved.id, title: saved.title, prompt: saved.prompt, profileId: 'p', spec: { kind: 'weekly', day: 2, hour: 9, minute: 0 } } as never)
    expect(moved.taskRules).toHaveLength(2)
    const edited = r.s.upsert({ id: saved.id, title: saved.title, prompt: 'Post our weekly update on https://other.test', profileId: 'p' } as never)
    expect(edited.taskRules).toBeUndefined()
  })
  it('what must not change: a plan cannot be set through a save from Settings (the input has no plan)', () => {
    const r = rig()
    const made = r.s.upsert({ ...(input as object), taskRules: CARD } as never)
    expect(made.taskRules).toBeUndefined()
  })
})
